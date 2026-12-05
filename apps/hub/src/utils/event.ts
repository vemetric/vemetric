import { formatClickhouseDate } from '@vemetric/common/date';
import { EventNames } from '@vemetric/common/event';
import { generateEventId } from '@vemetric/common/id';
import { getNormalizedDomain } from '@vemetric/common/url';
import { createDeviceQueue, deviceJobDeduplicationId } from '@vemetric/queues/create-device-queue';
import { eventQueue } from '@vemetric/queues/event-queue';
import { addToQueue } from '@vemetric/queues/queue-utils';
import { sessionQueue } from '@vemetric/queues/session-queue';
import { updateUserQueue } from '@vemetric/queues/update-user-queue';
import { generateUserId } from 'database';
import { HTTPException } from 'hono/http-exception';
import { z } from 'zod';
import type { HonoContext } from '../types';
import { setUserIdCookie } from './cookie';
import { getDeviceHeadersFingerprint, sanitizeHeaders } from './headers';
import { getUserIdFromRequest } from './request';
import { optionalField } from './schema';
import { getOrCreateSessionId } from './session';

// Kept short: under floods of unique identities every key lives for the full window in Redis.
const DEVICE_JOB_DEDUPLICATION_MS = 2 * 60 * 1000;

export const eventSchema = z.object({
  name: z.string().min(1),
  url: optionalField(z.url()),
  contextId: optionalField(z.string()),
  identifier: optionalField(z.string()),
  displayName: optionalField(z.string()),
  customData: optionalField(z.record(z.string(), z.any())),
  userData: optionalField(
    z.object({
      set: optionalField(z.record(z.string(), z.any())),
      setOnce: optionalField(z.record(z.string(), z.any())),
      unset: optionalField(z.array(z.string())),
    }),
  ),
});
export type EventSchema = z.infer<typeof eventSchema>;

export function validateSpecialEvents(context: HonoContext, body: EventSchema) {
  switch (body.name) {
    case EventNames.PageView:
      if (body.url === undefined) {
        throw new HTTPException(400, { message: `Missing URL for ${body.name} event` });
      }
      break;
    case EventNames.OutboundLink: {
      if (body.url === undefined) {
        throw new HTTPException(400, { message: `Missing URL for ${body.name} event` });
      }
      if (typeof body.customData?.href !== 'string') {
        throw new HTTPException(400, { message: `Missing HREF for ${body.name} event` });
      }

      const { project } = context.var;
      const href = body.customData.href;
      const externalDomain = getNormalizedDomain(href);
      if (externalDomain.endsWith(project.domain)) {
        // this is actually an internal link, just from / to a different subdomain
        throw new HTTPException(200);
      }
      break;
    }
  }
}

function ignoreEvent(url?: string) {
  if (url?.startsWith('https://gtm-msr.appspot.com')) {
    // special case for Google Tag Manager, we ignore these events
    return true;
  }

  return false;
}

export const trackEvent = async (context: HonoContext, body: EventSchema) => {
  const { req } = context;
  const contextId = body.contextId;
  const { projectId, allowCookies, geoData } = context.var;
  const { customData, name, url } = body;

  if (ignoreEvent(url)) {
    return;
  }

  let userId = await getUserIdFromRequest(context);

  if (userId === null) {
    userId = generateUserId();
    if (allowCookies) {
      setUserIdCookie(context, userId);
    }
  }

  // session handling
  const { sessionId, isNewSession } = await getOrCreateSessionId(projectId, userId);

  const headers = sanitizeHeaders(req.header());

  const eventId = generateEventId();

  const now = formatClickhouseDate(new Date());

  await addToQueue(
    createDeviceQueue,
    {
      projectId: String(projectId),
      userId: String(userId),
      headers,
    },
    {
      // Repeated events of a device only need one job; the first one sets the device's creation time.
      deduplication: {
        id: deviceJobDeduplicationId(projectId, userId, getDeviceHeadersFingerprint(headers)),
        ttl: DEVICE_JOB_DEDUPLICATION_MS,
      },
    },
  );

  await addToQueue(sessionQueue, {
    type: 'createOrExtend',
    projectId: String(projectId),
    userId: String(userId),
    sessionId,
    isNewSession,
    createdAt: now,
    projectDomain: context.var.project.domain,
    geoData,
    headers,
    url,
    reqIdentifier: body?.identifier,
    reqDisplayName: body?.displayName,
  });

  const eventQueueData = {
    projectId: String(projectId),
    userId: String(userId),
    eventId,
    projectDomain: context.var.project.domain,
    sessionId,
    contextId,
    createdAt: now,
    name,
    headers,
    customData,
    url,
    geoData,
    reqIdentifier: body?.identifier,
    reqDisplayName: body?.displayName,
  };
  await addToQueue(eventQueue, eventQueueData, {
    jobId: eventId,
  });

  if (body.userData || body?.displayName) {
    await addToQueue(
      updateUserQueue,
      {
        projectId: String(projectId),
        userId: String(userId),
        updatedAt: now,
        displayName: body?.displayName,
        data: body.userData,
      },
      {
        delay: 2000, // we delay this a bit so that identification is done first
      },
    );
  }
};
