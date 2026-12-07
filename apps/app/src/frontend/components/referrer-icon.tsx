import type { ISources } from '@vemetric/common/sources';
import {
  TbAd,
  TbAi,
  TbBrandX,
  TbDirectionSign,
  TbHome,
  TbLinkOff,
  TbMail,
  TbQuestionMark,
  TbSearch,
  TbSocial,
  TbWorld,
} from 'react-icons/tb';
import { getFaviconUrl } from '@/utils/favicon';
import { LoadingImage } from './loading-image';

const X_REFERRER_HOSTS = new Set(['x.com', 'twitter.com', 't.co', 'com.twitter.android']);

function getHostname(url?: string): string {
  if (!url) {
    return '';
  }

  let hostname = url.trim();
  try {
    hostname = new URL(hostname).hostname;
  } catch {
    hostname = hostname.split('/')[0] ?? '';
  }

  return hostname.toLowerCase().replace(/^www\./, '');
}

function isXReferrerHost(url?: string): boolean {
  const hostname = getHostname(url);
  if (!hostname) {
    return false;
  }

  return (
    X_REFERRER_HOSTS.has(hostname) ||
    hostname.endsWith('.x.com') ||
    hostname.endsWith('.twitter.com') ||
    hostname.endsWith('.t.co')
  );
}

export function isXReferrer({
  source = 'referrer',
  referrer,
  referrerUrl,
}: {
  source?: ISources;
  referrer?: string;
  referrerUrl?: string;
}): boolean {
  if (source === 'referrerUrl') {
    return isXReferrerHost(referrerUrl);
  }

  return referrer === 'X' || referrer === 'Twitter' || isXReferrerHost(referrerUrl) || isXReferrerHost(referrer);
}

export const ReferrerFavicon = ({
  source = 'referrer',
  referrer,
  referrerUrl,
  boxSize = '16px',
}: {
  source?: ISources;
  referrer?: string;
  referrerUrl?: string;
  boxSize?: string;
}) => {
  if (isXReferrer({ source, referrer, referrerUrl })) {
    return <TbBrandX />;
  }

  return (
    <LoadingImage src={getFaviconUrl(referrerUrl || referrer || '')} alt={`${referrer} Favicon`} boxSize={boxSize} />
  );
};

interface Props {
  source: ISources;
  referrer?: string;
  referrerUrl: string;
  referrerType?: string;
}

export const ReferrerIcon = ({ source = 'referrer', referrer, referrerUrl, referrerType }: Props) => {
  if (!source.startsWith('referrer')) {
    return null;
  }

  const isDirect = source === 'referrer' && referrer === '';

  if (source === 'referrer' || source === 'referrerUrl') {
    return (
      <>
        {isDirect ? (
          <TbDirectionSign />
        ) : (
          <ReferrerFavicon source={source} referrer={referrer} referrerUrl={referrerUrl} />
        )}
      </>
    );
  }

  return <ReferrerTypeIcon referrerType={referrerType} />;
};

export const ReferrerTypeIcon = ({ referrerType }: { referrerType?: string }) => {
  switch (referrerType) {
    case 'none':
      return <TbLinkOff />;
    case 'internal':
    case 'direct':
      return <TbHome />;
    case 'unknown':
      return <TbWorld />;
    case 'search':
      return <TbSearch />;
    case 'social':
      return <TbSocial />;
    case 'llm':
      return <TbAi />;
    case 'paid':
      return <TbAd />;
    case 'email':
      return <TbMail />;
    default:
      return <TbQuestionMark />;
  }
};
