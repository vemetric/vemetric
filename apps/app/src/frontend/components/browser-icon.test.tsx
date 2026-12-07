import { ChakraProvider } from '@chakra-ui/react';
import { render } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { vemetricTheme } from '@/style/theme';
import { BrowserIcon } from './browser-icon';

function renderBrowserIcon(browserName: string) {
  return render(
    <ChakraProvider value={vemetricTheme}>
      <BrowserIcon browserName={browserName} />
    </ChakraProvider>,
  );
}

describe('BrowserIcon', () => {
  it('renders an X icon for Twitter and X In-App browsers', () => {
    const twitter = renderBrowserIcon('Twitter');
    expect(twitter.container.querySelector('svg')).not.toBeNull();

    const xInApp = renderBrowserIcon('X In-App');
    expect(xInApp.container.querySelector('svg')).not.toBeNull();
    expect(xInApp.container.querySelector('svg')?.innerHTML).toBe(twitter.container.querySelector('svg')?.innerHTML);
  });

  it('returns null for unknown browsers', () => {
    const { container } = renderBrowserIcon('SomeUnknownBrowser');
    expect(container.querySelector('svg')).toBeNull();
  });
});
