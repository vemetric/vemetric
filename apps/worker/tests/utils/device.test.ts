import { describe, expect, it } from 'vitest';
import { getDeviceDataFromHeaders, UNKNOWN } from '../../src/utils/device';

describe('getDeviceDataFromHeaders', () => {
  const electronMacUa =
    'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Reelkit/1.2.0 Chrome/130.0.6723.118 Electron/33.2.0 Safari/537.36';

  it('uses V-App-Name and V-App-Version headers with clientType app while preserving OS and deviceType', async () => {
    const result = await getDeviceDataFromHeaders({
      'user-agent': electronMacUa,
      'V-App-Name': '  Reelkit  ',
      'V-App-Version': ' 1.2.0 ',
    });

    expect(result).toEqual({
      osName: 'macOS',
      osVersion: '10.15.7',
      clientName: 'Reelkit',
      clientVersion: '1.2.0',
      clientType: 'app',
      deviceType: 'desktop',
    });
  });

  it('does not leak browser version when only V-App-Name is provided', async () => {
    const result = await getDeviceDataFromHeaders({
      'user-agent': electronMacUa,
      'v-app-name': 'Reelkit',
    });

    expect(result).toEqual({
      osName: 'macOS',
      osVersion: '10.15.7',
      clientName: 'Reelkit',
      clientVersion: UNKNOWN,
      clientType: 'app',
      deviceType: 'desktop',
    });
  });

  it('keeps parsed clientName when only V-App-Version is provided', async () => {
    const result = await getDeviceDataFromHeaders({
      'user-agent': electronMacUa,
      'v-app-version': '1.2.0',
    });

    expect(result).toEqual({
      osName: 'macOS',
      osVersion: '10.15.7',
      clientName: 'Electron',
      clientVersion: '1.2.0',
      clientType: 'app',
      deviceType: 'desktop',
    });
  });

  it('ignores whitespace-only app headers and falls back to browser detection', async () => {
    const result = await getDeviceDataFromHeaders({
      'user-agent': electronMacUa,
      'v-app-name': '   ',
      'v-app-version': '',
    });

    expect(result).toEqual({
      osName: 'macOS',
      osVersion: '10.15.7',
      clientName: 'Electron',
      clientVersion: '33.2.0',
      clientType: 'browser',
      deviceType: 'desktop',
    });
  });

  it('truncates overly long app metadata headers', async () => {
    const result = await getDeviceDataFromHeaders({
      'user-agent': electronMacUa,
      'v-app-name': 'A'.repeat(150),
      'v-app-version': '1'.repeat(100),
    });

    expect(result.clientName).toHaveLength(100);
    expect(result.clientVersion).toHaveLength(64);
    expect(result.clientType).toBe('app');
  });

  it('keeps server classification for non-browser user agents without app headers', async () => {
    const result = await getDeviceDataFromHeaders({
      'user-agent': 'node-fetch/3.0',
    });

    expect(result.clientType).toBe('server');
  });
});
