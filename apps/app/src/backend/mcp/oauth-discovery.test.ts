import { Hono } from 'hono';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createOauthDiscoveryApp } from './oauth-discovery';

const { authHandlerMock, authServerMetadataHandlerMock } = vi.hoisted(() => ({
  authHandlerMock: vi.fn(),
  authServerMetadataHandlerMock: vi.fn(),
}));

vi.mock('../utils/auth', () => ({
  auth: {
    handler: authHandlerMock,
  },
}));

vi.mock('@better-auth/oauth-provider', () => ({
  oauthProviderAuthServerMetadata: () => authServerMetadataHandlerMock,
}));

function createTestApp() {
  const app = new Hono();
  app.route('/.well-known', createOauthDiscoveryApp());
  return app;
}

describe('createOauthDiscoveryApp', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    authServerMetadataHandlerMock.mockResolvedValue(
      Response.json({
        issuer: 'https://app.vemetric.com/_api/auth',
        scopes_supported: ['analytics:read', 'offline_access'],
      }),
    );
  });

  it.each(['/.well-known/oauth-protected-resource', '/.well-known/oauth-protected-resource/mcp'])(
    'includes offline_access in scopes_supported for %s',
    async (path) => {
      authHandlerMock.mockResolvedValue(
        Response.json(
          {
            resource: 'https://mcp.vemetric.com/mcp',
            authorization_servers: ['https://app.vemetric.com/_api/auth'],
            bearer_methods_supported: ['header'],
            scopes_supported: ['analytics:read'],
          },
          { headers: { 'cache-control': 'public, max-age=15' } },
        ),
      );

      const app = createTestApp();
      const response = await app.request(path);

      expect(response.status).toBe(200);
      expect(response.headers.get('cache-control')).toBe('public, max-age=15');
      expect(await response.json()).toEqual({
        resource: 'https://mcp.vemetric.com/mcp',
        authorization_servers: ['https://app.vemetric.com/_api/auth'],
        bearer_methods_supported: ['header'],
        scopes_supported: ['analytics:read', 'offline_access'],
      });
    },
  );

  it('does not duplicate scopes when offline_access is already present', async () => {
    authHandlerMock.mockResolvedValue(
      Response.json({
        resource: 'https://mcp.vemetric.com/mcp',
        scopes_supported: ['analytics:read', 'offline_access'],
      }),
    );

    const app = createTestApp();
    const response = await app.request('/.well-known/oauth-protected-resource/mcp');

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      resource: 'https://mcp.vemetric.com/mcp',
      scopes_supported: ['analytics:read', 'offline_access'],
    });
  });

  it('handles HEAD requests without a body or stale content-length', async () => {
    authHandlerMock.mockResolvedValue(
      new Response(null, {
        status: 200,
        headers: {
          'content-type': 'application/json',
          'content-length': '123',
        },
      }),
    );

    const app = createTestApp();
    const response = await app.request('/.well-known/oauth-protected-resource/mcp', { method: 'HEAD' });

    expect(response.status).toBe(200);
    expect(response.headers.get('content-length')).toBeNull();
    expect(await response.text()).toBe('');
  });

  it('passes non-OK responses through unchanged', async () => {
    authHandlerMock.mockResolvedValue(new Response('Not Found', { status: 404 }));

    const app = createTestApp();
    const response = await app.request('/.well-known/oauth-protected-resource/unknown');

    expect(response.status).toBe(404);
    expect(await response.text()).toBe('Not Found');
  });
});
