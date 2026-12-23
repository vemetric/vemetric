import { cimd } from '@better-auth/cimd';
import { fetchClientMetadataResource } from '@better-auth/cimd/node';
import { mcp } from '@better-auth/mcp';
import { getBaseDomain, getMcpUrl, getVemetricUrl } from '@vemetric/common/env';
import { getDripSequence, getStepDelay } from '@vemetric/email/email-drip-sequences';
import { emailDripQueue } from '@vemetric/queues/email-drip-queue';
import { addToQueue } from '@vemetric/queues/queue-utils';
import type { BetterAuthOptions } from 'better-auth';
import { betterAuth } from 'better-auth';
import { prismaAdapter } from 'better-auth/adapters/prisma';
import { createAuthMiddleware } from 'better-auth/api';
import { customSession, emailOTP, lastLoginMethod } from 'better-auth/plugins';
import { dbOrganization, prismaClient } from 'database';
import {
  enforceEmailVerificationRequestGuard,
  handleSendPasswordReset,
  handleSendVerificationEmail,
  handleSendVerificationOtp,
  throwDeferredRequestError,
} from './auth-email';
import { logger } from './backend-logger';
import { MCP_SCOPES, OAUTH_ACCESS_TOKEN_PREFIX, OAUTH_CONSENT_PAGE, OAUTH_REFRESH_TOKEN_PREFIX } from './oauth-consts';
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
    sendResetPassword: async ({ user, url }, request) => {
      await handleSendPasswordReset({ email: user.email, name: user.name, url, request });
    },
  },
  emailVerification: {
    sendOnSignUp: true,
    sendOnSignIn: false,
    autoSignInAfterVerification: true,
    sendVerificationEmail: async ({ user, url, token }, request) => {
      await handleSendVerificationEmail(
        { email: user.email, url, token, request },
        {
          sendVerificationOtp: async (email) => {
            await auth.api.sendVerificationOTP({
              body: {
                email,
                type: 'email-verification',
              },
            });
          },
        },
      );
    },
    async afterEmailVerification(user) {
      await queueNoProjectDrip(user.id);
    },
  },
  hooks: {
    before: createAuthMiddleware(async (ctx) => {
      enforceEmailVerificationRequestGuard(ctx);
    }),
    after: createAuthMiddleware(async (ctx) => {
      throwDeferredRequestError(ctx);
    }),
  },
  databaseHooks: {
    user: {
      create: {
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
    // Signup verification is OTP-only (no clickable GET verification link that corporate email scanners can consume).
    // `overrideDefaultEmailVerification` is intentionally left `false` because Better Auth 1.7.x overwrites
    // `emailVerification.sendVerificationEmail` in plugin init, which breaks `user.changeEmail`. Instead,
    // `emailVerification.sendVerificationEmail` above routes change-email tokens to the change-email link flow and
    // delegates all signup/verification requests to `auth.api.sendVerificationOTP`.
    emailOTP({
      disableSignUp: true,
      sendVerificationOnSignUp: false,
      expiresIn: 600,
      allowedAttempts: 5,
      resendStrategy: 'reuse',
      sendVerificationOTP: async ({ email, otp, type }, ctx) => {
        const normalizedEmail = email.trim().toLowerCase();
        await handleSendVerificationOtp(
          { email, otp, type, request: ctx?.request },
          {
            isEmailAlreadyVerified: async () => {
              const record = await ctx?.context.internalAdapter.findUserByEmail(normalizedEmail);
              return Boolean(record?.user.emailVerified);
            },
            cleanupUnusedOtp: async () => {
              await ctx?.context.internalAdapter.deleteVerificationByIdentifier(
                `email-verification-otp-${normalizedEmail}`,
              );
            },
          },
        );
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
