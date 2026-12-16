import devServer, { defaultOptions } from '@hono/vite-dev-server';
import { TanStackRouterVite } from '@tanstack/router-plugin/vite';
import react from '@vitejs/plugin-react';
import { defineConfig, loadEnv } from 'vite';
import { VitePWA } from 'vite-plugin-pwa';
import tsconfigPaths from 'vite-tsconfig-paths';
import { API_PREFIXES, buildDevServerExcludeRegex, toPathPrefixRegex } from './src/backend/route-config';

export default defineConfig(({ command, mode }) => {
  // Load env from parent directory for local development
  const env = loadEnv(mode, '../../', '');
  Object.assign(process.env, env);
  return {
    envDir: '../../',
    build: {
      // Distinct asset prefix so vemetric.com can proxy /public/* + /_app_assets/* without colliding with marketing assets
      assetsDir: '_app_assets',
    },
    resolve: {
      dedupe: ['react', 'react-dom'],
    },
    define: {
      'import.meta.env.VEMETRIC_TOKEN': JSON.stringify(env.VEMETRIC_TOKEN),
    },
    plugins: [
      command === 'serve' &&
        devServer({
          entry: 'src/backend/vite.ts',
          exclude: [buildDevServerExcludeRegex(), ...defaultOptions.exclude],
        }),
      tsconfigPaths(),
      TanStackRouterVite({ target: 'react', autoCodeSplitting: true }),
      react(),
      VitePWA({
        injectRegister: false, // Manual registration in main.tsx (mobile only)
        registerType: 'autoUpdate',
        includeAssets: ['favicon-196.png', 'apple-touch-icon-180x180.png', 'logo.svg', 'favicon.ico'],
        manifest: {
          name: 'Vemetric',
          short_name: 'Vemetric',
          description: 'Open-source web and product analytics platform',
          theme_color: '#ffffff',
          background_color: '#ffffff',
          display: 'standalone',
          orientation: 'portrait',
          scope: '/',
          start_url: '/',
          icons: [
            {
              src: 'pwa-64x64.png',
              sizes: '64x64',
              type: 'image/png',
            },
            {
              src: 'pwa-192x192.png',
              sizes: '192x192',
              type: 'image/png',
            },
            {
              src: 'pwa-512x512.png',
              sizes: '512x512',
              type: 'image/png',
            },
            {
              src: 'maskable-icon-512x512.png',
              sizes: '512x512',
              type: 'image/png',
              purpose: 'maskable',
            },
          ],
        },
        workbox: {
          globPatterns: ['**/*.{js,css,html,ico,png,svg}'],
          cleanupOutdatedCaches: true,
          clientsClaim: true,
          skipWaiting: true,
          navigateFallbackDenylist: API_PREFIXES.map((prefix) => toPathPrefixRegex(prefix)),
          runtimeCaching: [
            {
              urlPattern: ({ request, url }) => request.mode === 'navigate' || url.pathname === '/index.html',
              handler: 'NetworkFirst',
              options: {
                cacheName: 'html',
                networkTimeoutSeconds: 5,
              },
            },
          ],
        },
      }),
    ],
    server: {
      allowedHosts: ['app.vemetric.local', 'app.vemetric.localhost'],
      port: 4000,
      hmr:
        env.VEMETRIC_DEV_PROXY_DISABLED === 'true'
          ? undefined
          : {
              port: 4000,
            },
    },
  };
});
