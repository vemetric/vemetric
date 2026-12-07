import { describe, expect, it } from 'vitest';
import { getBrowserLabel } from './browser';

describe('getBrowserLabel', () => {
  it('maps Twitter in-app browser to X In-App', () => {
    expect(getBrowserLabel('Twitter')).toBe('X In-App');
  });

  it('returns other browser names unchanged', () => {
    expect(getBrowserLabel('Chrome')).toBe('Chrome');
    expect(getBrowserLabel('Mobile Safari')).toBe('Mobile Safari');
    expect(getBrowserLabel('LinkedIn')).toBe('LinkedIn');
  });
});
