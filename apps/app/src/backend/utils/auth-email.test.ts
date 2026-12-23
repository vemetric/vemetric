import { betterAuth } from 'better-auth';
import { memoryAdapter } from 'better-auth/adapters/memory';
import { APIError, createAuthMiddleware } from 'better-auth/api';
import { emailOTP } from 'better-auth/plugins';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  acquireEmailVerificationRateLimit,
  enforceEmailVerificationRequestGuard,
  handleSendPasswordReset,
  handleSendVerificationEmail,
  handleSendVerificationOtp,
  isChangeEmailVerificationToken,
  throwDeferredRequestError,
} from './auth-email';
import { createRateLimiter } from './rate-limit';

const { mockLoggerInfo, mockLoggerWarn, mockLoggerError } = vi.hoisted(() => ({
  mockLoggerInfo: vi.fn(),
  mockLoggerWarn: vi.fn(),
  mockLoggerError: vi.fn(),
}));

vi.mock('./backend-logger', () => ({
  logger: {
    info: mockLoggerInfo,
    warn: mockLoggerWarn,
    error: mockLoggerError,
  },
}));

vi.mock('./email', () => ({
  sendEmailChangeVerificationLink: vi.fn(),
  sendEmailVerificationOtp: vi.fn(),
}));

function makeFakeJwt(payload: Record<string, unknown>): string {
  const header = Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).toString('base64url');
  const body = Buffer.from(JSON.stringify(payload)).toString('base64url');
  return `${header}.${body}.signature`;
}

describe('auth-email', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  describe('isChangeEmailVerificationToken', () => {
    it('returns true only when JWT payload contains a non-empty updateTo claim', () => {
      const changeToken = makeFakeJwt({
        email: 'old@example.com',
        updateTo: 'new@example.com',
        requestType: 'change-email-verification',
      });
      const signupToken = makeFakeJwt({
        email: 'user@example.com',
        userId: 'user-1',
      });

      expect(isChangeEmailVerificationToken(changeToken)).toBe(true);
      expect(isChangeEmailVerificationToken(signupToken)).toBe(false);
      expect(isChangeEmailVerificationToken(makeFakeJwt({ email: 'a@b.com', updateTo: '' }))).toBe(false);
      expect(isChangeEmailVerificationToken('not-a-jwt')).toBe(false);
    });
  });

  describe('enforceEmailVerificationRequestGuard', () => {
    it('ignores internal auth.api calls without an HTTP request', () => {
      const limiter = createRateLimiter(60_000);

      expect(() =>
        enforceEmailVerificationRequestGuard(
          {
            path: '/email-otp/send-verification-otp',
            request: undefined,
            body: { email: 'user@example.com', type: 'email-verification' },
          },
          limiter,
        ),
      ).not.toThrow();

      expect(limiter.isAllowed('user@example.com')).toBe(true);
    });

    it('rejects unsupported OTP types and disabled password-reset OTP endpoints', () => {
      const limiter = createRateLimiter(60_000);
      const req = new Request('https://app.vemetric.com/_api/auth/email-otp/send-verification-otp', { method: 'POST' });

      expect(() =>
        enforceEmailVerificationRequestGuard(
          {
            path: '/email-otp/send-verification-otp',
            request: req,
            body: { email: 'user@example.com', type: 'sign-in' },
          },
          limiter,
        ),
      ).toThrow(APIError);

      expect(() =>
        enforceEmailVerificationRequestGuard(
          {
            path: '/email-otp/request-password-reset',
            request: req,
            body: { email: 'user@example.com' },
          },
          limiter,
        ),
      ).toThrow(APIError);
    });

    it('rate-limits rapid resends uniformly (case-insensitively) with 429', () => {
      const limiter = createRateLimiter(60_000);
      const req = new Request('https://app.vemetric.com/_api/auth/email-otp/send-verification-otp', { method: 'POST' });

      enforceEmailVerificationRequestGuard(
        {
          path: '/email-otp/send-verification-otp',
          request: req,
          body: { email: 'User@Example.com', type: 'email-verification' },
        },
        limiter,
      );

      vi.advanceTimersByTime(15_000);

      let thrown: unknown;
      try {
        enforceEmailVerificationRequestGuard(
          {
            path: '/email-otp/send-verification-otp',
            request: req,
            body: { email: 'user@example.com', type: 'email-verification' },
          },
          limiter,
        );
      } catch (err) {
        thrown = err;
      }

      expect(thrown).toBeInstanceOf(APIError);
      expect((thrown as APIError).statusCode).toBe(429);
      expect((thrown as APIError).message).toBe('Please wait 45 seconds before requesting another verification code.');
    });
  });

  describe('handleSendVerificationEmail', () => {
    it('routes signup verification to OTP-only flow even if callbackURL contains changeEmail', async () => {
      const sendVerificationOtp = vi.fn().mockResolvedValue(undefined);
      const sendEmailChangeLink = vi.fn().mockResolvedValue(undefined);
      const signupToken = makeFakeJwt({ email: 'user@example.com', userId: 'u1' });

      await handleSendVerificationEmail(
        {
          email: 'user@example.com',
          url: 'https://app.vemetric.com/_api/auth/verify-email?token=x&callbackURL=https://app.vemetric.com/?changeEmail=true',
          token: signupToken,
        },
        { sendVerificationOtp, sendEmailChangeLink, limiter: createRateLimiter(60_000) },
      );

      expect(sendVerificationOtp).toHaveBeenCalledWith('user@example.com');
      expect(sendEmailChangeLink).not.toHaveBeenCalled();
    });

    it('sends change-email link only for tokens with updateTo and resets rate limit on failure', async () => {
      const limiter = createRateLimiter(60_000);
      const sendVerificationOtp = vi.fn();
      const sendEmailChangeLink = vi
        .fn()
        .mockRejectedValueOnce(new Error('Postmark error'))
        .mockResolvedValueOnce(undefined);
      const changeToken = makeFakeJwt({
        email: 'old@example.com',
        updateTo: 'new@example.com',
        requestType: 'change-email-verification',
      });

      await expect(
        handleSendVerificationEmail(
          {
            email: 'new@example.com',
            url: 'https://app.vemetric.com/_api/auth/verify-email?token=x&callbackURL=https://app.vemetric.com/?changeEmail=true',
            token: changeToken,
          },
          { sendVerificationOtp, sendEmailChangeLink, limiter },
        ),
      ).rejects.toMatchObject({ statusCode: 500, body: { code: 'EMAIL_SEND_FAILED' } });

      // Failed send must not lock out immediate retry
      expect(limiter.isAllowed('change-email:new@example.com')).toBe(true);

      await handleSendVerificationEmail(
        {
          email: 'new@example.com',
          url: 'https://app.vemetric.com/_api/auth/verify-email?token=x&callbackURL=https://app.vemetric.com/?changeEmail=true',
          token: changeToken,
        },
        { sendVerificationOtp, sendEmailChangeLink, limiter },
      );

      expect(sendEmailChangeLink).toHaveBeenCalledTimes(2);
      expect(sendVerificationOtp).not.toHaveBeenCalled();
      expect(limiter.isAllowed('change-email:new@example.com')).toBe(false);
    });
  });

  describe('handleSendVerificationOtp', () => {
    it('rejects non-email-verification OTP types', async () => {
      const sendOtpEmail = vi.fn();

      await expect(
        handleSendVerificationOtp({ email: 'user@example.com', otp: '123456', type: 'sign-in' }, { sendOtpEmail }),
      ).rejects.toThrow(APIError);

      expect(sendOtpEmail).not.toHaveBeenCalled();
    });

    it('skips sending and cleans up unused OTP when user is already verified', async () => {
      const sendOtpEmail = vi.fn();
      const cleanupUnusedOtp = vi.fn().mockResolvedValue(undefined);

      await handleSendVerificationOtp(
        { email: 'verified@example.com', otp: '123456', type: 'email-verification' },
        {
          isEmailAlreadyVerified: async () => true,
          cleanupUnusedOtp,
          sendOtpEmail,
          limiter: createRateLimiter(60_000),
        },
      );

      expect(sendOtpEmail).not.toHaveBeenCalled();
      expect(cleanupUnusedOtp).toHaveBeenCalledOnce();
    });

    it('records rate limit on success and resets rate limit + throws APIError when sending fails', async () => {
      const limiter = createRateLimiter(60_000);
      const sendOtpEmail = vi.fn().mockRejectedValueOnce(new Error('Postmark down')).mockResolvedValueOnce(undefined);

      await expect(
        handleSendVerificationOtp(
          { email: 'User@Example.com', otp: '123456', type: 'email-verification' },
          { isEmailAlreadyVerified: async () => false, sendOtpEmail, limiter },
        ),
      ).rejects.toMatchObject({ statusCode: 500 });

      expect(limiter.isAllowed('user@example.com')).toBe(true);

      await handleSendVerificationOtp(
        { email: 'User@Example.com', otp: '123456', type: 'email-verification' },
        { isEmailAlreadyVerified: async () => false, sendOtpEmail, limiter },
      );

      expect(sendOtpEmail).toHaveBeenCalledWith('User@Example.com', '123456');
      expect(limiter.isAllowed('user@example.com')).toBe(false);
    });
  });

  describe('acquireEmailVerificationRateLimit', () => {
    it('uses singular second when 1 second remains', () => {
      const limiter = createRateLimiter(60_000);
      acquireEmailVerificationRateLimit('a@b.com', 'email-verification', limiter);

      vi.advanceTimersByTime(59_500);

      expect(() => acquireEmailVerificationRateLimit('a@b.com', 'email-verification', limiter)).toThrow(
        'Please wait 1 second before requesting another verification code.',
      );
    });
  });
});

describe('Better Auth handler error surfacing across runInBackgroundOrAwait', () => {
  function createTestAuth(deps: {
    sendOtpEmail: (email: string, otp: string) => Promise<void>;
    sendEmailChangeLink: (email: string, url: string) => Promise<void>;
    sendResetEmail: (email: string, name: string, url: string) => Promise<void>;
    limiter?: ReturnType<typeof createRateLimiter>;
  }) {
    const db: Record<string, unknown[]> = {
      user: [],
      session: [],
      account: [],
      verification: [],
    };
    const limiter = deps.limiter ?? createRateLimiter(60_000);

    const testAuth = betterAuth({
      baseURL: 'https://app.vemetric.com',
      basePath: '/_api/auth',
      secret: 'test-secret-that-is-at-least-32-characters-long',
      database: memoryAdapter(db),
      user: {
        changeEmail: { enabled: true },
      },
      emailAndPassword: {
        enabled: true,
        requireEmailVerification: true,
        sendResetPassword: async ({ user, url }, request) => {
          await handleSendPasswordReset(
            { email: user.email, name: user.name, url, request },
            { sendResetEmail: deps.sendResetEmail },
          );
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
                await testAuth.api.sendVerificationOTP({
                  body: { email, type: 'email-verification' },
                });
              },
              sendEmailChangeLink: deps.sendEmailChangeLink,
              limiter,
            },
          );
        },
      },
      hooks: {
        before: createAuthMiddleware(async (ctx) => {
          enforceEmailVerificationRequestGuard(ctx, limiter);
        }),
        after: createAuthMiddleware(async (ctx) => {
          throwDeferredRequestError(ctx);
        }),
      },
      plugins: [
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
                sendOtpEmail: deps.sendOtpEmail,
                limiter,
              },
            );
          },
        }),
      ],
    });

    const postJson = (path: string, body: Record<string, unknown>, cookie?: string) => {
      const headers: Record<string, string> = {
        'content-type': 'application/json',
        origin: 'https://app.vemetric.com',
      };
      if (cookie) {
        headers.cookie = cookie;
      }
      return testAuth.handler(
        new Request(`https://app.vemetric.com/_api/auth${path}`, {
          method: 'POST',
          headers,
          body: JSON.stringify(body),
        }),
      );
    };

    return { testAuth, limiter, postJson };
  }

  it('returns HTTP 500 EMAIL_SEND_FAILED on /email-otp/send-verification-otp when Postmark fails and allows immediate retry', async () => {
    const sendOtpEmail = vi
      .fn()
      .mockResolvedValueOnce(undefined) // initial signup send
      .mockRejectedValueOnce(new Error('Postmark rejected recipient')) // first resend fails
      .mockResolvedValueOnce(undefined); // immediate retry succeeds
    const limiter = createRateLimiter(60_000);
    const { postJson } = createTestAuth({
      sendOtpEmail,
      sendEmailChangeLink: vi.fn(),
      sendResetEmail: vi.fn(),
      limiter,
    });

    const signUpRes = await postJson('/sign-up/email', {
      email: 'alice@example.com',
      password: 'password123',
      name: 'Alice',
    });
    expect(signUpRes.status).toBe(200);
    expect(sendOtpEmail).toHaveBeenCalledTimes(1);

    // Clear initial signup cooldown so the resend reaches Postmark
    limiter.reset('alice@example.com');

    const failedResend = await postJson('/email-otp/send-verification-otp', {
      email: 'alice@example.com',
      type: 'email-verification',
    });
    expect(failedResend.status).toBe(500);
    expect(await failedResend.json()).toMatchObject({ code: 'EMAIL_SEND_FAILED' });

    // Cooldown must have been cleared by the failed send so an immediate retry succeeds
    const retryResend = await postJson('/email-otp/send-verification-otp', {
      email: 'alice@example.com',
      type: 'email-verification',
    });
    expect(retryResend.status).toBe(200);
    expect(sendOtpEmail).toHaveBeenCalledTimes(3);
  });

  it('returns HTTP 500 EMAIL_SEND_FAILED on /send-verification-email when Postmark fails', async () => {
    const sendOtpEmail = vi
      .fn()
      .mockResolvedValueOnce(undefined) // initial signup
      .mockRejectedValueOnce(new Error('Postmark outage')); // /send-verification-email fails
    const sendEmailChangeLink = vi.fn();
    const limiter = createRateLimiter(60_000);
    const { postJson } = createTestAuth({
      sendOtpEmail,
      sendEmailChangeLink,
      sendResetEmail: vi.fn(),
      limiter,
    });

    await postJson('/sign-up/email', {
      email: 'bob@example.com',
      password: 'password123',
      name: 'Bob',
    });
    limiter.reset('bob@example.com');

    const res = await postJson('/send-verification-email', {
      email: 'bob@example.com',
      callbackURL: 'https://app.vemetric.com/?changeEmail=true',
    });
    expect(res.status).toBe(500);
    expect(await res.json()).toMatchObject({ code: 'EMAIL_SEND_FAILED' });
    expect(sendEmailChangeLink).not.toHaveBeenCalled();
  });

  it('returns HTTP 500 on /change-email send failure and HTTP 429 on /change-email rate limit', async () => {
    let capturedOtp = '';
    const sendOtpEmail = vi.fn(async (_email: string, otp: string) => {
      capturedOtp = otp;
    });
    const sendEmailChangeLink = vi
      .fn()
      .mockRejectedValueOnce(new Error('Postmark down')) // 1st attempt fails -> 500 & clears cooldown
      .mockResolvedValueOnce(undefined); // 2nd attempt succeeds -> starts cooldown
    const { postJson } = createTestAuth({
      sendOtpEmail,
      sendEmailChangeLink,
      sendResetEmail: vi.fn(),
    });

    await postJson('/sign-up/email', {
      email: 'carol@example.com',
      password: 'password123',
      name: 'Carol',
    });
    expect(capturedOtp).toHaveLength(6);

    const verifyRes = await postJson('/email-otp/verify-email', {
      email: 'carol@example.com',
      otp: capturedOtp,
    });
    expect(verifyRes.status).toBe(200);
    const cookie = verifyRes.headers.get('set-cookie')?.split(';')[0];
    expect(cookie).toBeTruthy();

    // 1st change-email attempt fails at Postmark -> must return 500 (not 200) and reset cooldown
    const failedChange = await postJson(
      '/change-email',
      { newEmail: 'carol-new@example.com', callbackURL: 'https://app.vemetric.com/?changeEmail=true' },
      cookie,
    );
    expect(failedChange.status).toBe(500);
    expect(await failedChange.json()).toMatchObject({ code: 'EMAIL_SEND_FAILED' });

    // 2nd attempt succeeds immediately because failed attempt cleared cooldown
    const okChange = await postJson(
      '/change-email',
      { newEmail: 'carol-new@example.com', callbackURL: 'https://app.vemetric.com/?changeEmail=true' },
      cookie,
    );
    expect(okChange.status).toBe(200);

    // 3rd immediate attempt must return 429 (not 200)
    const rateLimitedChange = await postJson(
      '/change-email',
      { newEmail: 'carol-new@example.com', callbackURL: 'https://app.vemetric.com/?changeEmail=true' },
      cookie,
    );
    expect(rateLimitedChange.status).toBe(429);
    expect(await rateLimitedChange.json()).toMatchObject({ code: 'EMAIL_VERIFICATION_RATE_LIMITED' });
  });

  it('returns HTTP 500 EMAIL_SEND_FAILED on /request-password-reset when Postmark fails', async () => {
    const sendResetEmail = vi.fn().mockRejectedValueOnce(new Error('Postmark failure'));
    const { postJson } = createTestAuth({
      sendOtpEmail: vi.fn().mockResolvedValue(undefined),
      sendEmailChangeLink: vi.fn(),
      sendResetEmail,
    });

    await postJson('/sign-up/email', {
      email: 'dave@example.com',
      password: 'password123',
      name: 'Dave',
    });

    const resetRes = await postJson('/request-password-reset', {
      email: 'dave@example.com',
      redirectTo: 'https://app.vemetric.com/reset-password',
    });
    expect(resetRes.status).toBe(500);
    expect(await resetRes.json()).toMatchObject({ code: 'EMAIL_SEND_FAILED' });
  });
});
