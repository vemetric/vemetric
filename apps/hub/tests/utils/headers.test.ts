import { describe, expect, it } from 'vitest';
import { getDeviceHeadersFingerprint, sanitizeHeaders } from '../../src/utils/headers';

describe('sanitizeHeaders', () => {
  it('retains app metadata headers alongside allowed headers and client hints', () => {
    const result = sanitizeHeaders({
      'user-agent': 'Mozilla/5.0',
      'V-App-Name': 'Reelkit',
      'V-App-Version': '1.2.0',
      'Sec-CH-UA': '"Chromium";v="130"',
      authorization: 'Bearer secret',
      cookie: 'session=secret',
    });

    expect(result).toEqual({
      'user-agent': 'Mozilla/5.0',
      'V-App-Name': 'Reelkit',
      'V-App-Version': '1.2.0',
      'Sec-CH-UA': '"Chromium";v="130"',
    });
  });
});

describe('getDeviceHeadersFingerprint', () => {
  const userAgent = 'Mozilla/5.0 (Linux; Android 10; K) Chrome/128.0.0.0 Mobile Safari/537.36';

  it('ignores headers that device detection does not read, and header order and case', () => {
    expect(
      getDeviceHeadersFingerprint({
        'user-agent': userAgent,
        'sec-ch-ua-model': '"Pixel 8"',
        'v-app-name': 'Reelkit',
        'v-app-version': '1.2.0',
        'v-referrer': 'a',
      }),
    ).toBe(
      getDeviceHeadersFingerprint({
        'Sec-CH-UA-Model': '"Pixel 8"',
        'User-Agent': userAgent,
        'V-App-Version': '1.2.0',
        'V-App-Name': 'Reelkit',
        referer: 'b',
      }),
    );
  });

  it('distinguishes user agents, client hints, and app metadata headers', () => {
    const base = getDeviceHeadersFingerprint({ 'user-agent': userAgent });
    expect(getDeviceHeadersFingerprint({ 'user-agent': `${userAgent} Other` })).not.toBe(base);
    expect(getDeviceHeadersFingerprint({ 'user-agent': userAgent, 'sec-ch-ua-model': '"Pixel 8"' })).not.toBe(base);
    expect(getDeviceHeadersFingerprint({ 'user-agent': userAgent, 'v-app-name': 'Reelkit' })).not.toBe(base);
    expect(
      getDeviceHeadersFingerprint({
        'user-agent': userAgent,
        'v-app-name': 'Reelkit',
        'v-app-version': '1.2.0',
      }),
    ).not.toBe(
      getDeviceHeadersFingerprint({
        'user-agent': userAgent,
        'v-app-name': 'Reelkit',
        'v-app-version': '1.3.0',
      }),
    );
  });
});
