import { formatClickhouseDate } from '@vemetric/common/date';
import type { DeviceData } from 'clickhouse';
import { clickhouseDevice } from 'clickhouse';
import { UAParser } from 'ua-parser-js';
import { stateRedis } from '../ingestion';
import { envPositiveInteger } from './env';
import { logJobStep } from './job-logger';

export const UNKNOWN = 'Unknown';

const TABLET_REGEX = /ipad|android(?!.*mobile)|tablet/i;
const deviceCacheTtl = envPositiveInteger('DEVICE_CACHE_TTL_SECONDS', 120);
const MAX_APP_NAME_LENGTH = 100;
const MAX_APP_VERSION_LENGTH = 64;

function getNormalizedHeader(headers: Record<string, string>, name: string, maxLength: number): string | undefined {
  const lowerName = name.toLowerCase();
  for (const [key, value] of Object.entries(headers)) {
    if (key.toLowerCase() === lowerName) {
      const trimmed = value.trim();
      return trimmed ? trimmed.slice(0, maxLength) : undefined;
    }
  }
  return undefined;
}

export async function getDeviceDataFromHeaders(headers: Record<string, string>): Promise<DeviceData> {
  const plainResult = UAParser(headers);
  const result = await UAParser(headers).withClientHints();
  const lowerCaseUserAgent = headers['user-agent']?.toLowerCase() || '';
  const appName = getNormalizedHeader(headers, 'v-app-name', MAX_APP_NAME_LENGTH);
  const appVersion = getNormalizedHeader(headers, 'v-app-version', MAX_APP_VERSION_LENGTH);
  const isApp = Boolean(appName || appVersion);

  const isServer = !isApp && !(result.browser.name || plainResult.browser.name);
  let deviceType = (result.device.type || plainResult.device.type || 'unknown') as DeviceData['deviceType'];
  if (deviceType === 'unknown') {
    const browserName = (result.browser.name || plainResult.browser.name || '').toLowerCase();
    if (browserName.includes('mobile') || lowerCaseUserAgent.includes('iPhone')) {
      deviceType = 'mobile';
    } else if (TABLET_REGEX.test(lowerCaseUserAgent)) {
      deviceType = 'tablet';
    } else if (lowerCaseUserAgent.includes('Android')) {
      deviceType = 'mobile';
    } else if (!isServer) {
      deviceType = 'desktop';
    }
  }

  let clientName = result.browser.name || plainResult.browser.name || UNKNOWN;

  if (
    result.browser.name === 'Chromium' ||
    result.browser.name === 'Win32' ||
    result.browser.name === '`Chrome`' ||
    result.browser.name === 'Opera Mobi' ||
    (result.browser.name === 'Chrome WebView' && plainResult.browser.version === 'Opera GX') ||
    result.browser.name === 'content_shell' ||
    result.browser.name === UNKNOWN
  ) {
    // these values work better when not working with the Sec-CH Headers, therefore we use the plainResult (only detected via UserAgent)
    clientName = plainResult.browser.name || result.browser.name || UNKNOWN;
  }

  let clientVersion = plainResult.browser.version || result.browser.version || UNKNOWN;
  if (isApp) {
    if (appName) {
      clientName = appName;
      clientVersion = appVersion || UNKNOWN;
    } else if (appVersion) {
      clientVersion = appVersion;
    }
  }

  const deviceData: DeviceData = {
    osName: result.os.name || plainResult.os.name || UNKNOWN,
    osVersion: result.os.version || plainResult.os.version || UNKNOWN,
    clientName,
    clientVersion,
    clientType: isApp ? 'app' : isServer ? 'server' : 'browser',
    deviceType,
  };

  return deviceData;
}

export const deviceWrittenKey = (projectId: bigint | string, userId: bigint | string, deviceId: bigint | string) =>
  `vm:device-written:${projectId}:${userId}:${deviceId}`;

export async function insertDeviceIfNotExists(
  projectId: bigint,
  userId: bigint,
  deviceId: bigint,
  deviceData: DeviceData,
  job?: { log: (row: string) => Promise<number> },
  createdAt?: Date,
) {
  const key = deviceWrittenKey(projectId, userId, deviceId);
  // Cache success only. Duplicate misses across replicas are safe in device_v2, where the
  // earliest creation timestamp wins by revision. The device timestamp is derived by the model.
  if (await stateRedis().exists(key)) return;

  await logJobStep(job, 'device before insert', { projectId, userId, deviceId });
  // Merge callers pass a complete event; select only device fields to preserve the target identity.
  await clickhouseDevice.insert([
    {
      projectId,
      userId,
      id: deviceId,
      osName: deviceData.osName,
      osVersion: deviceData.osVersion,
      clientName: deviceData.clientName,
      clientVersion: deviceData.clientVersion,
      clientType: deviceData.clientType,
      deviceType: deviceData.deviceType,
      createdAt: createdAt ? formatClickhouseDate(createdAt) : undefined,
    },
  ]);
  await stateRedis().set(key, '1', 'EX', deviceCacheTtl);
}
