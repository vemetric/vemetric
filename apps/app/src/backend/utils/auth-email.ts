import { AsyncLocalStorage } from 'node:async_hooks';
import { APIError } from 'better-auth/api';
import { logger } from './backend-logger';
import { sendEmailChangeVerificationLink, sendEmailVerificationOtp, sendPasswordResetLink } from './email';
import { emailVerificationRateLimiter } from './rate-limit';

type RateLimiter = typeof emailVerificationRateLimiter;

const EMAIL_VERIFICATION_OTP_TYPE = 'email-verification';

const DEFERRED_ERROR_PATHS = new Set([
  '/email-otp/send-verification-otp',
  '/send-verification-email',
  '/change-email',
  '/request-password-reset',
]);

// Better Auth 1.7.x wraps email callbacks (`sendVerificationOTP`, `sendVerificationEmail` in `/change-email`,
// and `sendResetPassword`) in `runInBackgroundOrAwait`, which catches and swallows every thrown error before
// returning HTTP 200. We record callback APIErrors here and rethrow them from `hooks.after` (or directly via
// `runWithEmailErrorCapture` for nested `auth.api.sendVerificationOTP` calls) so clients receive the real error.
const deferredRequestErrors = new WeakMap<Request, APIError>();
const emailErrorStore = new AsyncLocalStorage<{ error?: APIError }>();

export function recordDeferredRequestError(request: Request | undefined, error: APIError): void {
  const capture = emailErrorStore.getStore();
  if (capture) {
    capture.error = error;
  }
  if (request) {
    deferredRequestErrors.set(request, error);
  }
}

export function consumeDeferredRequestError(request: Request | undefined): APIError | undefined {
  if (!request) {
    return undefined;
  }
  const error = deferredRequestErrors.get(request);
  if (error) {
    deferredRequestErrors.delete(request);
  }
  return error;
}

export async function runWithEmailErrorCapture(fn: () => Promise<unknown>): Promise<void> {
  const capture: { error?: APIError } = {};
  await emailErrorStore.run(capture, fn);
  if (capture.error) {
    throw capture.error;
  }
}

export function throwDeferredRequestError(ctx: { path?: string; request?: Request }): void {
  if (!ctx.request || !ctx.path || !DEFERRED_ERROR_PATHS.has(ctx.path)) {
    return;
  }
  const error = consumeDeferredRequestError(ctx.request);
  if (error) {
    throw error;
  }
}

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
  params: { email: string; url: string; token: string; request?: Request },
  deps: {
    sendVerificationOtp: (email: string) => Promise<void>;
    sendEmailChangeLink?: typeof sendEmailChangeVerificationLink;
    limiter?: RateLimiter;
  },
): Promise<void> {
  const { email, url, token, request } = params;
  const {
    sendVerificationOtp,
    sendEmailChangeLink = sendEmailChangeVerificationLink,
    limiter = emailVerificationRateLimiter,
  } = deps;

  if (isChangeEmailVerificationToken(token)) {
    const rateLimitKey = `change-email:${email.trim().toLowerCase()}`;
    try {
      acquireEmailVerificationRateLimit(rateLimitKey, 'change-email', limiter);
    } catch (err) {
      if (err instanceof APIError) {
        recordDeferredRequestError(request, err);
      }
      throw err;
    }

    try {
      await sendEmailChangeLink(email, url);
    } catch {
      limiter.reset(rateLimitKey);
      const apiError = new APIError('INTERNAL_SERVER_ERROR', {
        code: 'EMAIL_SEND_FAILED',
        message: 'Failed to send verification email. Please try again.',
      });
      recordDeferredRequestError(request, apiError);
      throw apiError;
    }
    return;
  }

  await runWithEmailErrorCapture(() => sendVerificationOtp(email));
}

export async function handleSendVerificationOtp(
  params: { email: string; otp: string; type: string; request?: Request },
  deps: {
    isEmailAlreadyVerified?: () => Promise<boolean>;
    cleanupUnusedOtp?: () => Promise<void>;
    sendOtpEmail?: typeof sendEmailVerificationOtp;
    limiter?: RateLimiter;
  } = {},
): Promise<void> {
  const { email, otp, type, request } = params;
  const {
    isEmailAlreadyVerified,
    cleanupUnusedOtp,
    sendOtpEmail = sendEmailVerificationOtp,
    limiter = emailVerificationRateLimiter,
  } = deps;

  if (type !== EMAIL_VERIFICATION_OTP_TYPE) {
    logger.error({ type }, 'Rejected unsupported OTP email request');
    const apiError = new APIError('BAD_REQUEST', {
      code: 'UNSUPPORTED_OTP_TYPE',
      message: 'Unsupported verification type.',
    });
    recordDeferredRequestError(request, apiError);
    throw apiError;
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
    const apiError = new APIError('INTERNAL_SERVER_ERROR', {
      code: 'EMAIL_SEND_FAILED',
      message: 'Failed to send verification email. Please try again.',
    });
    recordDeferredRequestError(request, apiError);
    throw apiError;
  }
}

export async function handleSendPasswordReset(
  params: { email: string; name: string; url: string; request?: Request },
  deps: { sendResetEmail?: typeof sendPasswordResetLink } = {},
): Promise<void> {
  const { email, name, url, request } = params;
  const { sendResetEmail = sendPasswordResetLink } = deps;

  try {
    await sendResetEmail(email, name, url);
  } catch {
    const apiError = new APIError('INTERNAL_SERVER_ERROR', {
      code: 'EMAIL_SEND_FAILED',
      message: 'Failed to send password reset email. Please try again.',
    });
    recordDeferredRequestError(request, apiError);
    throw apiError;
  }
}
