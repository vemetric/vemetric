import { APIError } from 'better-auth/api';
import { logger } from './backend-logger';
import { sendEmailChangeVerificationLink, sendEmailVerificationOtp } from './email';
import { emailVerificationRateLimiter } from './rate-limit';

type RateLimiter = typeof emailVerificationRateLimiter;

const EMAIL_VERIFICATION_OTP_TYPE = 'email-verification';

/**
 * Better Auth mints an HS256 JWT for both signup verification and change-email verification.
 * Only change-email tokens include the `updateTo` claim in their payload; checking this claim
 * instead of `url.includes('changeEmail')` prevents a caller from forging a clickable
 * verification link by passing a custom `callbackURL` to `/send-verification-email`.
 */
export function isChangeEmailVerificationToken(token: string): boolean {
  const parts = token.split('.');
  if (parts.length !== 3 || !parts[1]) {
    return false;
  }

  try {
    const payload = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8')) as {
      updateTo?: unknown;
    };
    return typeof payload.updateTo === 'string' && payload.updateTo.length > 0;
  } catch {
    return false;
  }
}

export function acquireEmailVerificationRateLimit(
  rateLimitKey: string,
  action: 'email-verification' | 'change-email',
  limiter: RateLimiter = emailVerificationRateLimiter,
): void {
  const remainingMs = limiter.getRemainingMs(rateLimitKey);
  if (remainingMs > 0) {
    const remainingSeconds = Math.max(1, Math.ceil(remainingMs / 1000));
    const unit = remainingSeconds === 1 ? 'second' : 'seconds';
    const item = action === 'email-verification' ? 'verification code' : 'verification email';

    logger.warn({ action, remainingSeconds }, 'Email verification rate limited');
    throw new APIError('TOO_MANY_REQUESTS', {
      code: 'EMAIL_VERIFICATION_RATE_LIMITED',
      message: `Please wait ${remainingSeconds} ${unit} before requesting another ${item}.`,
    });
  }

  limiter.record(rateLimitKey);
}

/**
 * Guards external HTTP verification requests before Better Auth queries the user or creates an OTP:
 * - Rejects unsupported OTP endpoints/types (only `email-verification` OTP is enabled).
 * - Applies the per-email resend cooldown uniformly so rapid resends return 429 without leaking
 *   whether an account exists or is unverified.
 */
export function enforceEmailVerificationRequestGuard(
  ctx: { path?: string; request?: Request; body?: unknown },
  limiter: RateLimiter = emailVerificationRateLimiter,
): void {
  if (!ctx.request) {
    return;
  }

  if (ctx.path === '/email-otp/request-password-reset' || ctx.path === '/forget-password/email-otp') {
    logger.warn({ path: ctx.path }, 'Rejected disabled password-reset OTP endpoint');
    throw new APIError('BAD_REQUEST', {
      code: 'UNSUPPORTED_OTP_TYPE',
      message: 'Unsupported verification type.',
    });
  }

  if (ctx.path !== '/email-otp/send-verification-otp' && ctx.path !== '/send-verification-email') {
    return;
  }

  const body = typeof ctx.body === 'object' && ctx.body !== null ? (ctx.body as Record<string, unknown>) : undefined;

  if (
    ctx.path === '/email-otp/send-verification-otp' &&
    typeof body?.type === 'string' &&
    body.type !== EMAIL_VERIFICATION_OTP_TYPE
  ) {
    logger.warn({ type: body.type }, 'Rejected unsupported OTP type request');
    throw new APIError('BAD_REQUEST', {
      code: 'UNSUPPORTED_OTP_TYPE',
      message: 'Unsupported verification type.',
    });
  }

  if (typeof body?.email === 'string' && body.email.trim().length > 0) {
    acquireEmailVerificationRateLimit(body.email.trim().toLowerCase(), 'email-verification', limiter);
  }
}

export async function handleSendVerificationEmail(
  params: { email: string; url: string; token: string },
  deps: {
    sendVerificationOtp: (email: string) => Promise<void>;
    sendEmailChangeLink?: typeof sendEmailChangeVerificationLink;
    limiter?: RateLimiter;
  },
): Promise<void> {
  const { email, url, token } = params;
  const {
    sendVerificationOtp,
    sendEmailChangeLink = sendEmailChangeVerificationLink,
    limiter = emailVerificationRateLimiter,
  } = deps;

  if (isChangeEmailVerificationToken(token)) {
    const rateLimitKey = `change-email:${email.trim().toLowerCase()}`;
    acquireEmailVerificationRateLimit(rateLimitKey, 'change-email', limiter);

    try {
      await sendEmailChangeLink(email, url);
    } catch (err) {
      limiter.reset(rateLimitKey);
      throw err;
    }
    return;
  }

  await sendVerificationOtp(email);
}

export async function handleSendVerificationOtp(
  params: { email: string; otp: string; type: string },
  deps: {
    isEmailAlreadyVerified?: () => Promise<boolean>;
    cleanupUnusedOtp?: () => Promise<void>;
    sendOtpEmail?: typeof sendEmailVerificationOtp;
    limiter?: RateLimiter;
  } = {},
): Promise<void> {
  const { email, otp, type } = params;
  const {
    isEmailAlreadyVerified,
    cleanupUnusedOtp,
    sendOtpEmail = sendEmailVerificationOtp,
    limiter = emailVerificationRateLimiter,
  } = deps;

  if (type !== EMAIL_VERIFICATION_OTP_TYPE) {
    logger.error({ type }, 'Rejected unsupported OTP email request');
    throw new APIError('BAD_REQUEST', {
      code: 'UNSUPPORTED_OTP_TYPE',
      message: 'Unsupported verification type.',
    });
  }

  if (isEmailAlreadyVerified && (await isEmailAlreadyVerified())) {
    logger.info('Skipping verification OTP for already verified user');
    if (cleanupUnusedOtp) {
      await cleanupUnusedOtp();
    }
    return;
  }

  const normalizedEmail = email.trim().toLowerCase();
  limiter.record(normalizedEmail);

  try {
    await sendOtpEmail(email, otp);
  } catch {
    limiter.reset(normalizedEmail);
    throw new APIError('INTERNAL_SERVER_ERROR', {
      code: 'EMAIL_SEND_FAILED',
      message: 'Failed to send verification email. Please try again.',
    });
  }
}
