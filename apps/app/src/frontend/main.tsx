import { RouterProvider, createRouter, parseSearchWith, stringifySearchWith } from '@tanstack/react-router';
import { VemetricScript } from '@vemetric/react';
import { parse, stringify } from 'jsurl2';
import { createRoot } from 'react-dom/client';
import { registerSW } from 'virtual:pwa-register';
import { ClientProviders } from './components/client-providers';
import { errorRoute } from './components/error-route';
import { notFoundRoute } from './components/not-found-route';
import { Provider } from './components/ui/provider';
import { Toaster } from './components/ui/toaster';
import { routeTree } from './routeTree.gen';
import 'simplebar-react/dist/simplebar.min.css';
import { reloadForNewBuild } from './utils/new-build-reload';
import { getHubUrl, isPublicDashboardPath } from './utils/url';

const router = createRouter({
  routeTree,
  defaultNotFoundComponent: notFoundRoute,
  defaultErrorComponent: errorRoute,
  trailingSlash: 'never',
  parseSearch: parseSearchWith(parse),
  stringifySearch: stringifySearchWith(stringify),
  scrollRestoration: true,
});

declare module '@tanstack/react-router' {
  interface Register {
    router: typeof router;
  }
}

// reloads the app if there is an error fetching an outdated chunk due to a new build deployed
window.addEventListener('vite:preloadError', () => {
  reloadForNewBuild();
});

// Public dashboards may be proxied under the main domain (vemetric.com/public/*),
// where registering a root-scoped PWA service worker would intercept marketing/docs routes.
if (!isPublicDashboardPath()) {
  const isMobile =
    (navigator as any)?.userAgentData?.mobile === true ||
    (matchMedia('(pointer: coarse)').matches && matchMedia('(max-width: 768px)').matches);
  if (isMobile) {
    const updateSW = registerSW({
      immediate: true,
      onNeedRefresh() {
        updateSW(true);
      },
    });
  } else {
    // Unregister existing service workers on desktop for faster updates
    navigator.serviceWorker
      ?.getRegistrations()
      .then((registrations) => {
        for (const registration of registrations) {
          registration.unregister();
        }
      })
      .catch((err) => {
        // eslint-disable-next-line no-console
        console.warn('Failed to unregister service workers:', err);
      });
  }
}

createRoot(document.getElementById('root')!).render(
  <Provider>
    <ClientProviders>
      <VemetricScript
        host={getHubUrl()}
        token={import.meta.env.VITE_VEMETRIC_TOKEN || import.meta.env.VEMETRIC_TOKEN}
        maskPaths={[
          '/p/*',
          '/p/*/globe',
          '/p/*/users?q=*&s=*',
          '/p/*/users/*',
          '/p/*/user/*',
          '/p/*/settings',
          '/p/*/funnels',
          '/p/*/funnels/*',
          '/p/*/events',
          '/o/*',
          '/invite/*',
          '/reset-password?token=*',
          '/verify-email?email=*',
          '/oauth/consent?*',
          '/login?sig=*&state=*&code_challenge=*&nonce=*&redirect_uri=*&client_id=*&ba_param=*&ba_pl=*&exp=*&ba_iat=*',
          '/email/confirm-project-deletion?domain=*',
          '/onboarding/pricing?orgId=*',
          '/onboarding/project?orgId=*',
          '/onboarding/waiting?orgId=*',
          '?f=*&me=*&sf=*',
        ]}
      />
      <RouterProvider router={router} />
      <Toaster />
    </ClientProviders>
  </Provider>,
);
