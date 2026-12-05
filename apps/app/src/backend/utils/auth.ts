import { cimd } from '@better-auth/cimd';
import { fetchClientMetadataResource } from '@better-auth/cimd/node';
import { mcp } from '@better-auth/mcp';
import {
  AFFILIATE_HEADER,
  AFFILIATE_OAUTH_STATE_KEY,
  getAffiliateCodeFromCookieHeader,
  parseAffiliateCode,
} from '@vemetric/common/affiliate';
import { getBaseDomain, getMcpUrl, getVemetricUrl } from '@vemetric/common/env';
import { getDripSequence, getStepDelay } from '@vemetric/email/email-drip-sequences';
import { emailDripQueue } from '@vemetric/queues/email-drip-queue';
import { addToQueue } from '@vemetric/queues/queue-utils';
import type { BetterAuthOptions } from 'better-auth';
import { betterAuth } from 'better-auth';
import { prismaAdapter } from 'better-auth/adapters/prisma';
import { getOAuthState } from 'better-auth/api';
import { customSession, emailOTP, lastLoginMethod } from 'better-auth/plugins';
import { dbOrganization, prismaClient } from 'database';
import { logger } from './backend-logger';
import { sendEmailVerificationLink, sendPasswordResetLink } from './email';
import { MCP_SCOPES, OAUTH_ACCESS_TOKEN_PREFIX, OAUTH_CONSENT_PAGE, OAUTH_REFRESH_TOKEN_PREFIX } from './oauth-consts';
import { emailVerificationRateLimiter } from './rate-limit';
import { vemetric } from './vemetric-client';

export const TRUSTED_ORIGINS = [getVemetricUrl('app'), getVemetricUrl()];

const isLocalhost = getBaseDomain().includes('localhost');

const options = {
  basePath: '/_api/auth',
  trustedOrigins: TRUSTED_ORIGINS,
  database: prismaAdapter(prismaClient, {
    provider: 'postgresql',
  }),
  user: {
    changeEmail: {
      enabled: true,
    },
    additionalFields: {
      receiveEmailTips: {
        type: 'boolean',
        input: false,
      },
      affiliateCode: {
        type: 'string',
        required: false,
        input: false,
      },
    },
  },
  account: {
    accountLinking: {
      enabled: true,
      trustedProviders: ['google', 'github', 'email-password'],
      allowDifferentEmails: true,
    },
  },
  socialProviders: {
    google: {
      clientId: process.env.GOOGLE_CLIENT_ID as string, //!expecting client id from env file
      clientSecret: process.env.GOOGLE_CLIENT_SECRET as string, //!expecting client secret from env file
    },
    github: {
      clientId: process.env.GITHUB_CLIENT_ID as string, //!expecting client id from env file
      clientSecret: process.env.GITHUB_CLIENT_SECRET as string, //!expecting client secret from env file
    },
  },
  emailAndPassword: {
    enabled: true,
    minPasswordLength: 8,
    requireEmailVerification: isLocalhost ? false : true,
    sendResetPassword: async ({ user, url }) => {
      await sendPasswordResetLink(user.email, user.name, url);
    },
  },
  emailVerification: {
    sendOnSignUp: true,
    sendOnSignIn: false,
    autoSignInAfterVerification: true,
    sendVerificationEmail: async ({ user, url }) => {
      if (!emailVerificationRateLimiter.tryAcquire(user.email)) {
        return;
      }
      const isChangeEmailVerification = url.includes('changeEmail');
      const verificationCode = isChangeEmailVerification ? undefined : await createEmailVerificationOtp(user.email);
      if (!isChangeEmailVerification && !verificationCode) {
        logger.error({ email: user.email }, 'Failed to resolve verification OTP for combined verification email');
        throw new Error('Failed to resolve verification OTP');
      }
      await sendEmailVerificationLink(user.email, url, verificationCode);
    },
    async afterEmailVerification(user) {
      await queueNoProjectDrip(user.id);
    },
  },
  databaseHooks: {
    user: {
      create: {
        before: async (user, ctx) => {
          const affiliateCode = await getAffiliateCodeForSignup(ctx?.headers);
          if (!affiliateCode) {
            return;
          }
          return { data: { ...user, affiliateCode } };
        },
        after: async (user) => {
          if (!user.emailVerified) {
            return;
          }
          // OAuth users are often created as already verified and never hit afterEmailVerification.
          await queueNoProjectDrip(user.id);
        },
      },
    },
    account: {
      create: {
        after: async (account) => {
          await vemetric.trackEvent('Signup', {
            userIdentifier: account.userId,
            eventData: { provider: account.providerId === 'credential' ? 'email' : account.providerId },
          });
        },
      },
    },
  },
  onAPIError: {
    errorURL: getVemetricUrl('app'),
  },
  plugins: [
    lastLoginMethod(),
    // OAuth 2.1 authorization server for MCP clients (Claude, ChatGPT, Cursor, …).
    mcp({
      resource: getMcpUrl(),
      resources: [
        {
          identifier: getMcpUrl(),
          name: 'Vemetric MCP server',
          allowedScopes: [...MCP_SCOPES],
        },
      ],
      scopes: [...MCP_SCOPES],
      // Users authorize clients; there are no machine-to-machine clients (`client_credentials`).
      grantTypes: ['authorization_code', 'refresh_token'],
      loginPage: '/login',
      consentPage: OAUTH_CONSENT_PAGE,
      // Opaque access tokens only: `/mcp` looks them up by their hash, so disconnecting an app takes effect right away.
      disableJwtPlugin: true,
      prefix: { opaqueAccessToken: OAUTH_ACCESS_TOKEN_PREFIX, refreshToken: OAUTH_REFRESH_TOKEN_PREFIX },
      // MCP clients register themselves (public clients with PKCE). Clients that don't say whether they're native apps
      // (e.g. Cursor with a loopback redirect) would be rejected as web apps otherwise.
      allowDynamicClientRegistration: true,
      allowUnauthenticatedClientRegistration: true,
      clientRegistrationDefaultApplicationType: 'infer',
    }),
    // Client ID Metadata Documents: newer MCP clients use an https URL to their metadata as client_id.
    cimd({ fetchClientMetadataResource, metadataProfile: 'mcp-2026-07-28' }),
    emailOTP({
      sendVerificationOnSignUp: false,
      sendVerificationOTP: async ({ email, type }) => {
        logger.error(
          { email, type },
          'Unexpected OTP-only verification email request. Use sendVerificationEmail flow.',
        );
        throw new Error('OTP-only verification email flow is disabled.');
      },
    }),
  ],
  advanced: {
    cookiePrefix: 'auth',
    ipAddress: {
      // Behind Cloudflare + Coolify/Traefik, `x-forwarded-for` contains multiple hops which Better Auth rejects without
      // `trustedProxies`, causing all requests to fall back to a single shared rate-limit bucket.
      // Assumes the origin (Traefik) only accepts traffic from Cloudflare IPs so `cf-connecting-ip` cannot be spoofed
      // directly; self-hosted deployments outside Cloudflare should make sure this header is stripped or overridden.
      ipAddressHeaders: ['cf-connecting-ip', 'x-real-ip', 'x-forwarded-for'],
    },
    crossSubDomainCookies: {
      enabled: true,
      domain: getBaseDomain().split(':')[0], // remove port if present
    },
  },
} satisfies BetterAuthOptions;

export const auth = betterAuth({
  ...options,
  plugins: [
    ...options.plugins,
    customSession(async ({ user, session }) => {
      const userOrganizations = await dbOrganization.getUserOrganizationsWithProjects(user.id);
      const allProjects = userOrganizations.flatMap(({ organization }) => {
        return organization.project.map((project) => ({
          id: String(project.id),
          name: project.name,
          domain: project.domain,
          token: project.token,
          organizationId: project.organizationId,
        }));
      });

      return {
        user,
        session,
        organizations: userOrganizations.map((userOrg) => ({
          ...userOrg.organization,
          role: userOrg.role,
        })),
        projects: allProjects,
      };
    }, options),
  ],
});

async function createEmailVerificationOtp(email: string): Promise<string | undefined> {
  try {
    return await auth.api.createVerificationOTP({
      body: {
        email,
        type: 'email-verification',
      },
    });
  } catch (err) {
    logger.warn({ err, email }, 'Failed to create verification OTP, attempting to reuse existing OTP');
  }

  try {
    const existing = await auth.api.getVerificationOTP({
      query: {
        email,
        type: 'email-verification',
      },
    });
    return existing.otp ?? undefined;
  } catch (err) {
    logger.error({ err, email }, 'Failed to read existing email verification OTP');
    return undefined;
  }
}

// The affiliate code of the link the visit started with (social login: OAuth state, email signup: header),
// otherwise the one the visitor agreed to remember in a cookie on the website.
async function getAffiliateCodeForSignup(headers: Headers | undefined) {
  let oauthCode: unknown = null;
  try {
    oauthCode = (await getOAuthState())?.[AFFILIATE_OAUTH_STATE_KEY];
  } catch {
    // no OAuth flow in this request
  }

  return (
    parseAffiliateCode(typeof oauthCode === 'string' ? oauthCode : null) ??
    parseAffiliateCode(headers?.get(AFFILIATE_HEADER)) ??
    getAffiliateCodeFromCookieHeader(headers?.get('cookie'))
  );
}

async function queueNoProjectDrip(userId: string) {
  try {
    const sequence = getDripSequence('NO_PROJECT');
    logger.info({ userId, queueName: emailDripQueue.name, sequence }, 'Queuing user for email drip sequence');
    await addToQueue(
      emailDripQueue,
      {
        userId,
        sequenceType: sequence.type,
        stepNumber: 0,
      },
      {
        delay: getStepDelay(sequence.type, 0),
      },
    );
  } catch (err) {
    logger.error(
      {
        err,
        userId,
      },
      'Failed to queue user for email drip sequence',
    );
  }
}
