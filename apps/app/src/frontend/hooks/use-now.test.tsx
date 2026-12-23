import { act, renderHook } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { useCountdown } from './use-now';

describe('useCountdown', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('counts down once per second and stops the shared timer once expired', () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-01-15T12:00:00.000Z'));

    const { result, rerender, unmount } = renderHook(({ target }: { target: number | null }) => useCountdown(target), {
      initialProps: { target: null as number | null },
    });

    expect(result.current).toBe(0);
    expect(vi.getTimerCount()).toBe(0);

    rerender({ target: Date.now() + 3000 });
    expect(result.current).toBe(3);
    expect(vi.getTimerCount()).toBe(1);

    act(() => vi.advanceTimersByTime(1000));
    expect(result.current).toBe(2);

    act(() => vi.advanceTimersByTime(2000));
    expect(result.current).toBe(0);
    expect(vi.getTimerCount()).toBe(0);

    unmount();
  });
});
