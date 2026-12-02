import type { ClickhouseEvent } from 'clickhouse';

export const getUserFirstPageViewData = (firstPageView: ClickhouseEvent | null) => {
  if (!firstPageView) {
    return {};
  }

  const countryCode = firstPageView.countryCode?.replace(/\0/g, '') || '';

  return {
    firstSeenAt: firstPageView.createdAt,
    ...(countryCode ? { countryCode, city: firstPageView.city } : {}),
    initialDeviceId: firstPageView.deviceId,
    userAgent: firstPageView.userAgent,
    referrer: firstPageView.referrer,
    referrerUrl: firstPageView.referrerUrl,
    referrerType: firstPageView.referrerType,

    origin: firstPageView.origin,
    pathname: firstPageView.pathname,
    urlHash: firstPageView.urlHash,
    queryParams: firstPageView.queryParams,

    utmSource: firstPageView.utmSource,
    utmMedium: firstPageView.utmMedium,
    utmCampaign: firstPageView.utmCampaign,
    utmContent: firstPageView.utmContent,
    utmTerm: firstPageView.utmTerm,
  };
};
