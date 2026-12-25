import { betterAuth } from 'better-auth';
import { memoryAdapter } from 'better-auth/adapters/memory';
import { APIError } from 'better-auth/api';
import { emailOTP } from 'better-auth/plugins';
import { describe, expect, it, vi } from 'vitest';

function createTestAuth() {
  const db: Record<string, unknown[]> = {
    user: [],
    session: [],
    account: [],
    verification: [],
  };
  const sendVerificationOtp = vi.fn(async (_email: string, _otp: string) => {});
  const sendEmailChangeOtp = vi.fn(async (_email: string, _otp: string) => {});
  const afterEmailVerification = vi.fn(async (_user: { id: string; email: string }) => {});

  const testAuth = betterAuth({
    baseURL: 'https://app.vemetric.com',
    basePath: '/_api/auth',
    secret: 'test-secret-that-is-at-least-32-characters-long',
    database: memoryAdapter(db),
    emailAndPassword: {
      enabled: true,
      requireEmailVerification: true,
    },
    emailVerification: {
      sendOnSignUp: true,
      sendOnSignIn: false,
      autoSignInAfterVerification: true,
      afterEmailVerification,
    },
    plugins: [
      emailOTP({
        overrideDefaultEmailVerification: true,
        disableSignUp: true,
        expiresIn: 600,
        allowedAttempts: 5,
        resendStrategy: 'reuse',
        changeEmail: {
          enabled: true,
        },
        sendVerificationOTP: async ({ email, otp, type }, ctx) => {
          if (type === 'email-verification') {
            const normalizedEmail = email.toLowerCase();
            const record = await ctx?.context.internalAdapter.findUserByEmail(normalizedEmail);
            if (record?.user.emailVerified) {
              await ctx?.context.internalAdapter.deleteVerificationByIdentifier(
                `email-verification-otp-${normalizedEmail}`,
              );
              return;
            }
            await sendVerificationOtp(email, otp);
            return;
          }

          if (type === 'change-email') {
            await sendEmailChangeOtp(email, otp);
            return;
          }

          throw new APIError('BAD_REQUEST', { message: 'Unsupported verification type.' });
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

  return { postJson, sendVerificationOtp, sendEmailChangeOtp, afterEmailVerification, db };
}

describe('Better Auth emailOTP signup and change-email flow', () => {
  it('sends OTP on signup, reuses OTP on resend, verifies + auto-signs in, and skips resend once verified', async () => {
    const { postJson, sendVerificationOtp, afterEmailVerification } = createTestAuth();

    const signUpRes = await postJson('/sign-up/email', {
      email: 'alice@example.com',
      password: 'password123',
      name: 'Alice',
    });
    expect(signUpRes.status).toBe(200);
    expect(sendVerificationOtp).toHaveBeenCalledTimes(1);
    const [sentEmail, initialOtp] = sendVerificationOtp.mock.calls[0];
    expect(sentEmail).toBe('alice@example.com');
    expect(initialOtp).toMatch(/^\d{6}$/);

    // Resend reuses the same unexpired OTP
    const resendRes = await postJson('/email-otp/send-verification-otp', {
      email: 'alice@example.com',
      type: 'email-verification',
    });
    expect(resendRes.status).toBe(200);
    expect(sendVerificationOtp).toHaveBeenCalledTimes(2);
    expect(sendVerificationOtp.mock.calls[1][1]).toBe(initialOtp);

    // Verify with OTP -> marks verified, auto-signs in, runs afterEmailVerification
    const verifyRes = await postJson('/email-otp/verify-email', {
      email: 'alice@example.com',
      otp: initialOtp,
    });
    expect(verifyRes.status).toBe(200);
    expect(verifyRes.headers.get('set-cookie')).toBeTruthy();
    expect(afterEmailVerification).toHaveBeenCalledOnce();

    // Resending after already verified does not send another email
    const resendAfterVerified = await postJson('/email-otp/send-verification-otp', {
      email: 'alice@example.com',
      type: 'email-verification',
    });
    expect(resendAfterVerified.status).toBe(200);
    expect(sendVerificationOtp).toHaveBeenCalledTimes(2);
  });

  it('changes email using OTP and rejects unsupported OTP types', async () => {
    const { postJson, sendVerificationOtp, sendEmailChangeOtp, afterEmailVerification } = createTestAuth();

    await postJson('/sign-up/email', {
      email: 'bob@example.com',
      password: 'password123',
      name: 'Bob',
    });
    const signupOtp = sendVerificationOtp.mock.calls[0][1];

    const verifyRes = await postJson('/email-otp/verify-email', {
      email: 'bob@example.com',
      otp: signupOtp,
    });
    const cookie = verifyRes.headers.get('set-cookie')?.split(';')[0];
    expect(cookie).toBeTruthy();
    expect(afterEmailVerification).toHaveBeenCalledTimes(1);

    // Request email change sends change-email OTP to new address
    const requestRes = await postJson('/email-otp/request-email-change', { newEmail: 'bob-new@example.com' }, cookie);
    expect(requestRes.status).toBe(200);
    expect(sendEmailChangeOtp).toHaveBeenCalledTimes(1);
    const [newEmail, changeOtp] = sendEmailChangeOtp.mock.calls[0];
    expect(newEmail).toBe('bob-new@example.com');
    expect(changeOtp).toMatch(/^\d{6}$/);

    // Confirm email change with OTP (also fires afterEmailVerification, so drip queueing must be idempotent)
    const confirmRes = await postJson(
      '/email-otp/change-email',
      { newEmail: 'bob-new@example.com', otp: changeOtp },
      cookie,
    );
    expect(confirmRes.status).toBe(200);
    expect(afterEmailVerification).toHaveBeenCalledTimes(2);

    // Unsupported OTP type (sign-in) must not send any email
    await postJson('/email-otp/send-verification-otp', {
      email: 'bob-new@example.com',
      type: 'sign-in',
    });
    expect(sendVerificationOtp).toHaveBeenCalledTimes(1);
    expect(sendEmailChangeOtp).toHaveBeenCalledTimes(1);
  });
});
