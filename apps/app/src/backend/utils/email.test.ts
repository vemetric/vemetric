import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  sendEmailChangeVerificationLink,
  sendEmailVerificationOtp,
  sendPasswordResetLink,
  sendProjectDeletionConfirmation,
} from './email';

const { mockSendTransactionalMail, mockLoggerInfo, mockLoggerError } = vi.hoisted(() => ({
  mockSendTransactionalMail: vi.fn(),
  mockLoggerInfo: vi.fn(),
  mockLoggerError: vi.fn(),
}));

vi.mock('@vemetric/email/transactional', () => ({
  sendTransactionalMail: mockSendTransactionalMail,
}));

vi.mock('./backend-logger', () => ({
  logger: {
    info: mockLoggerInfo,
    error: mockLoggerError,
  },
}));

vi.mock('@vemetric/common/email-token', () => ({
  createProjectDeletionToken: vi.fn(() => 'signed-deletion-token'),
}));

vi.mock('@vemetric/common/env', () => ({
  getVemetricUrl: vi.fn(() => 'https://app.vemetric.com'),
}));

describe('backend email helpers', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  describe('sendEmailVerificationOtp', () => {
    it('sends an OTP-only emailVerification template and logs messageId on success', async () => {
      mockSendTransactionalMail.mockResolvedValue({
        success: true,
        response: { ErrorCode: 0, Message: 'OK', MessageID: 'pm-123', SubmittedAt: '2026-12-23T16:00:00Z' },
      });

      await sendEmailVerificationOtp('user@example.com', '654321');

      expect(mockSendTransactionalMail).toHaveBeenCalledWith('user@example.com', {
        template: 'emailVerification',
        props: {
          verificationCode: '654321',
        },
      });
      expect(mockLoggerInfo).toHaveBeenCalledWith(
        { template: 'emailVerification', messageId: 'pm-123' },
        'Transactional email sent',
      );
      expect(mockLoggerError).not.toHaveBeenCalled();
    });

    it('logs Postmark error details and throws when sending fails', async () => {
      mockSendTransactionalMail.mockResolvedValue({
        success: false,
        response: {
          ErrorCode: 406,
          Message: 'You tried to send to a recipient that has been marked as inactive.',
          MessageID: 'pm-failed',
          SubmittedAt: '2026-12-23T16:00:00Z',
        },
      });

      await expect(sendEmailVerificationOtp('bounced@example.com', '654321')).rejects.toThrow(
        'Failed to send emailVerification email: You tried to send to a recipient that has been marked as inactive.',
      );

      expect(mockLoggerError).toHaveBeenCalledWith(
        {
          template: 'emailVerification',
          errorCode: 406,
          message: 'You tried to send to a recipient that has been marked as inactive.',
          messageId: 'pm-failed',
        },
        'Failed to send transactional email',
      );
    });
  });

  describe('sendEmailChangeVerificationLink', () => {
    it('sends the emailChange template with resolved callbackURL', async () => {
      mockSendTransactionalMail.mockResolvedValue({
        success: true,
        response: { ErrorCode: 0, Message: 'OK', MessageID: 'pm-change', SubmittedAt: '2026-12-23T16:00:00Z' },
      });

      await sendEmailChangeVerificationLink(
        'new@example.com',
        'https://app.vemetric.com/_api/auth/verify-email?token=abc&callbackURL=/',
      );

      expect(mockSendTransactionalMail).toHaveBeenCalledWith('new@example.com', {
        template: 'emailChange',
        props: {
          verificationLink:
            'https://app.vemetric.com/_api/auth/verify-email?token=abc&callbackURL=https://app.vemetric.com/',
        },
      });
    });

    it('throws and logs when emailChange sending fails', async () => {
      mockSendTransactionalMail.mockResolvedValue({
        success: false,
        response: { ErrorCode: -1, Message: 'Network timeout', MessageID: '', SubmittedAt: '2026-12-23T16:00:00Z' },
      });

      await expect(
        sendEmailChangeVerificationLink('new@example.com', 'https://app.vemetric.com/_api/auth/verify-email?token=abc'),
      ).rejects.toThrow('Failed to send emailChange email: Network timeout');
      expect(mockLoggerError).toHaveBeenCalledOnce();
    });
  });

  describe('sendPasswordResetLink and sendProjectDeletionConfirmation', () => {
    it('throws and logs when password reset email fails', async () => {
      mockSendTransactionalMail.mockResolvedValue({
        success: false,
        response: { ErrorCode: 300, Message: 'Invalid email', MessageID: '', SubmittedAt: '2026-12-23T16:00:00Z' },
      });

      await expect(sendPasswordResetLink('bad@example.com', 'Ada', 'https://app.vemetric.com/reset')).rejects.toThrow(
        'Failed to send passwordReset email: Invalid email',
      );
      expect(mockLoggerError).toHaveBeenCalledOnce();
    });

    it('throws and logs when project deletion confirmation email fails', async () => {
      mockSendTransactionalMail.mockResolvedValue({
        success: false,
        response: { ErrorCode: 500, Message: 'Postmark outage', MessageID: '', SubmittedAt: '2026-12-23T16:00:00Z' },
      });

      await expect(
        sendProjectDeletionConfirmation('owner@example.com', 'Ada', 'proj-1', 'My Site', 'example.com', 'user-1'),
      ).rejects.toThrow('Failed to send projectDeletion email: Postmark outage');
      expect(mockLoggerError).toHaveBeenCalledOnce();
    });
  });
});
