import { beforeEach, describe, expect, it, vi } from 'vitest';
import { queueNoProjectDrip } from './auth';

const { mockFindUnique, mockAddToQueue, mockLoggerInfo, mockLoggerError, mockEmailDripQueue } = vi.hoisted(() => ({
  mockFindUnique: vi.fn(),
  mockAddToQueue: vi.fn(),
  mockLoggerInfo: vi.fn(),
  mockLoggerError: vi.fn(),
  mockEmailDripQueue: { name: 'email-drip' },
}));

vi.mock('@vemetric/queues/email-drip-queue', () => ({
  emailDripQueue: mockEmailDripQueue,
}));

vi.mock('@vemetric/queues/queue-utils', () => ({
  addToQueue: mockAddToQueue,
}));

vi.mock('database', () => ({
  prismaClient: {
    emailDripSequence: {
      findUnique: mockFindUnique,
    },
  },
  dbOrganization: {
    getUserOrganizationsWithProjects: vi.fn(),
  },
}));

vi.mock('./backend-logger', () => ({
  logger: {
    info: mockLoggerInfo,
    error: mockLoggerError,
  },
}));

vi.mock('./email', () => ({
  sendEmailChangeOtp: vi.fn(),
  sendEmailVerificationOtp: vi.fn(),
  sendPasswordResetLink: vi.fn(),
}));

vi.mock('./vemetric-client', () => ({
  vemetric: {
    trackEvent: vi.fn(),
  },
}));

describe('queueNoProjectDrip', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('queues NO_PROJECT step 0 with a deterministic BullMQ-safe jobId when no sequence exists', async () => {
    mockFindUnique.mockResolvedValue(null);
    mockAddToQueue.mockResolvedValue(undefined);

    await queueNoProjectDrip('user_123');

    expect(mockFindUnique).toHaveBeenCalledWith({
      where: {
        userId_sequenceType: {
          userId: 'user_123',
          sequenceType: 'NO_PROJECT',
        },
      },
      select: { id: true },
    });
    expect(mockAddToQueue).toHaveBeenCalledOnce();
    expect(mockAddToQueue).toHaveBeenCalledWith(
      mockEmailDripQueue,
      {
        userId: 'user_123',
        sequenceType: 'NO_PROJECT',
        stepNumber: 0,
      },
      {
        delay: 24 * 60 * 60 * 1000,
        jobId: 'no-project-user_123-0',
      },
    );
    const jobId = mockAddToQueue.mock.calls[0][2].jobId as string;
    expect(jobId).not.toContain(':');
  });

  it('reuses the same deterministic jobId when called again before the sequence row is created', async () => {
    mockFindUnique.mockResolvedValue(null);
    mockAddToQueue.mockResolvedValue(undefined);

    await queueNoProjectDrip('user_123');
    await queueNoProjectDrip('user_123');

    expect(mockAddToQueue).toHaveBeenCalledTimes(2);
    expect(mockAddToQueue.mock.calls[0][2].jobId).toBe('no-project-user_123-0');
    expect(mockAddToQueue.mock.calls[1][2].jobId).toBe('no-project-user_123-0');
  });

  it('skips queueing when a NO_PROJECT drip sequence already exists for the user', async () => {
    mockFindUnique.mockResolvedValue({ id: 'seq_existing' });

    await queueNoProjectDrip('user_123');

    expect(mockAddToQueue).not.toHaveBeenCalled();
    expect(mockLoggerInfo).not.toHaveBeenCalled();
    expect(mockLoggerError).not.toHaveBeenCalled();
  });

  it('logs and swallows errors so auth verification hooks do not fail', async () => {
    const dbError = new Error('DB temporarily unavailable');
    mockFindUnique.mockRejectedValue(dbError);

    await expect(queueNoProjectDrip('user_123')).resolves.toBeUndefined();

    expect(mockAddToQueue).not.toHaveBeenCalled();
    expect(mockLoggerError).toHaveBeenCalledWith(
      { err: dbError, userId: 'user_123' },
      'Failed to queue user for email drip sequence',
    );
  });
});
