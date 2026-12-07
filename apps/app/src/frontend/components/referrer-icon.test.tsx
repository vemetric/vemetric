import { ChakraProvider } from '@chakra-ui/react';
import { render } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { vemetricTheme } from '@/style/theme';
import { isXReferrer, ReferrerIcon } from './referrer-icon';

function renderReferrerIcon(props: Parameters<typeof ReferrerIcon>[0]) {
  return render(
    <ChakraProvider value={vemetricTheme}>
      <ReferrerIcon {...props} />
    </ChakraProvider>,
  );
}

describe('isXReferrer', () => {
  it('matches X and Twitter referrer names and hosts', () => {
    expect(isXReferrer({ referrer: 'X', referrerUrl: 'https://t.co/abc' })).toBe(true);
    expect(isXReferrer({ referrer: 'X', referrerUrl: '' })).toBe(true);
    expect(isXReferrer({ referrer: 'Twitter', referrerUrl: '' })).toBe(true);
    expect(isXReferrer({ source: 'referrerUrl', referrer: 'X', referrerUrl: 'https://t.co/' })).toBe(true);
    expect(isXReferrer({ source: 'referrerUrl', referrer: 'X', referrerUrl: 'https://api.x.com/' })).toBe(true);
    expect(isXReferrer({ source: 'referrerUrl', referrer: 'X', referrerUrl: 'https://mobile.twitter.com/post' })).toBe(
      true,
    );
  });

  it('does not match unrelated referrers or referrerUrls', () => {
    expect(isXReferrer({ referrer: 'Google', referrerUrl: 'https://google.com/' })).toBe(false);
    expect(isXReferrer({ referrer: 'notx.com', referrerUrl: 'https://notx.com/' })).toBe(false);
    expect(isXReferrer({ source: 'referrerUrl', referrer: 'X', referrerUrl: 'https://example.com/' })).toBe(false);
  });
});

describe('ReferrerIcon', () => {
  it('renders hardcoded X SVG icon instead of favicon image for X referrer', () => {
    const { container } = renderReferrerIcon({
      source: 'referrer',
      referrer: 'X',
      referrerUrl: 'https://t.co/',
    });

    expect(container.querySelector('svg')).not.toBeNull();
    expect(container.querySelector('img')).toBeNull();
  });

  it('renders hardcoded X SVG icon for t.co in referrerUrl mode', () => {
    const { container } = renderReferrerIcon({
      source: 'referrerUrl',
      referrer: 'X',
      referrerUrl: 'https://t.co/',
    });

    expect(container.querySelector('svg')).not.toBeNull();
    expect(container.querySelector('img')).toBeNull();
  });

  it('renders favicon image for non-X referrers', () => {
    const { container } = renderReferrerIcon({
      source: 'referrer',
      referrer: 'Google',
      referrerUrl: 'https://google.com/',
    });

    const img = container.querySelector('img');
    expect(img).not.toBeNull();
    expect(img?.getAttribute('src')).toBe('https://favicon.vemetric.com/google.com?size=64');
  });
});
