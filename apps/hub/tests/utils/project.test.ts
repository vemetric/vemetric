import { dbProject } from 'database';
import type { Context } from 'hono';
import { HTTPException } from 'hono/http-exception';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { Mock } from 'vitest';
import { getProjectByToken } from '../../src/utils/project';

vi.mock('database', () => ({
  dbProject: {
    findByToken: vi.fn(),
  },
}));

describe('getProjectByToken', () => {
  const mockHeader = vi.fn() as Mock;
  const mockContext = {
    req: {
      header: mockHeader,
      path: '/e',
    },
  } as unknown as Context;

  beforeEach(() => {
    vi.clearAllMocks();
    mockHeader.mockReturnValue(undefined);
    (dbProject.findByToken as Mock).mockResolvedValue({ id: '123' });
  });

  it('looks up the project by the token header', async () => {
    mockHeader.mockReturnValue('abc');

    await expect(getProjectByToken(mockContext, {})).resolves.toEqual({ id: '123' });
    expect(dbProject.findByToken).toHaveBeenCalledWith('abc');
  });

  it('falls back to the token in the body', async () => {
    await expect(getProjectByToken(mockContext, { Token: 'abc' })).resolves.toEqual({ id: '123' });
    expect(dbProject.findByToken).toHaveBeenCalledWith('abc');
  });

  it.each([{ startsWith: 'a' }, { gt: '' }, ['abc'], 123])(
    'rejects a non-string body token (%j) without querying the database',
    async (token) => {
      await expect(getProjectByToken(mockContext, { Token: token })).rejects.toBeInstanceOf(HTTPException);
      expect(dbProject.findByToken).not.toHaveBeenCalled();
    },
  );

  it.each([
    ['NUL byte', 'a\u0000b'],
    ['lone high surrogate', 'a\uD800b'],
    ['lone low surrogate', 'a\uDC00b'],
  ])('rejects a malformed token (%s) without querying the database', async (_label, token) => {
    await expect(getProjectByToken(mockContext, { Token: token })).rejects.toMatchObject({ status: 401 });
    expect(dbProject.findByToken).not.toHaveBeenCalled();

    mockHeader.mockReturnValue(token);
    await expect(getProjectByToken(mockContext, {})).rejects.toMatchObject({ status: 401 });
    expect(dbProject.findByToken).not.toHaveBeenCalled();
  });
});
