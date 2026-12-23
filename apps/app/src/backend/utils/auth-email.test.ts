import { APIError } from 'better-auth/api';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  acquireEmailVerificationRateLimit,
  enforceEmailVerificationRequestGuard,
  handleSendVerificationEmail,
  handleSendVerificationOtp,
  isChangeEmailVerificationToken,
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
      ).rejects.toThrow('Postmark error');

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
