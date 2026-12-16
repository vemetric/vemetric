import { describe, expect, it } from 'vitest';
import { getPublicDashboardUrl, isPublicDashboardPath } from './url';

describe('isPublicDashboardPath', () => {
  it('matches /public and /public/* paths', () => {
    expect(isPublicDashboardPath('/public')).toBe(true);
    expect(isPublicDashboardPath('/public/example.com')).toBe(true);
    expect(isPublicDashboardPath('/public/example.com/extra')).toBe(true);
  });

  it('does not match other routes', () => {
    expect(isPublicDashboardPath('/')).toBe(false);
    expect(isPublicDashboardPath('/p/123')).toBe(false);
    expect(isPublicDashboardPath('/public-docs')).toBe(false);
    expect(isPublicDashboardPath('/login')).toBe(false);
  });
});

describe('getPublicDashboardUrl', () => {
  it('uses vemetric.com when running on Vemetric Cloud hosts', () => {
    expect(
      getPublicDashboardUrl('example.com', { hostname: 'app.vemetric.com', origin: 'https://app.vemetric.com' }),
    ).toBe('https://vemetric.com/public/example.com');
    expect(getPublicDashboardUrl('example.com', { hostname: 'vemetric.com', origin: 'https://vemetric.com' })).toBe(
      'https://vemetric.com/public/example.com',
    );
  });

  it('keeps current origin on localhost, staging, and self-hosted domains', () => {
    expect(
      getPublicDashboardUrl('example.com', {
        hostname: 'app.vemetric.localhost',
        origin: 'http://app.vemetric.localhost:4000',
      }),
    ).toBe('http://app.vemetric.localhost:4000/public/example.com');
    expect(
      getPublicDashboardUrl('example.com', { hostname: 'analytics.acme.io', origin: 'https://analytics.acme.io' }),
    ).toBe('https://analytics.acme.io/public/example.com');
  });
});
