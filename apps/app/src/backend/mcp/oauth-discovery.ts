import { oauthProviderAuthServerMetadata } from '@better-auth/oauth-provider';
import { Hono } from 'hono';
import { cors } from 'hono/cors';
import { auth } from '../utils/auth';
import { MCP_SCOPES } from '../utils/oauth-consts';

/**
 * Serves the RFC 9728 Protected Resource Metadata with `offline_access` included in `scopes_supported`.
 *
 * Better Auth's MCP plugin strips `offline_access` from `scopes_supported`, leaving it out of sync with the
 * `WWW-Authenticate` challenge (`analytics:read offline_access`). Clients such as `mcp-remote` compare their stored
 * `requested_scope` against `scopes_supported` whenever the initial `GET /mcp` probe fails (e.g. during a deploy) and
 * discard stored tokens on any mismatch; other clients discover scopes solely from this document.
 */
async function serveProtectedResourceMetadata(request: Request): Promise<Response> {
  const response = await auth.handler(request);
  if (!response.ok) {
    return response;
  }

  const headers = new Headers(response.headers);
  headers.delete('content-length');
  if (request.method === 'HEAD') {
    return new Response(null, { status: response.status, headers });
  }

  const metadata = (await response.json()) as Record<string, unknown>;
  const existingScopes = Array.isArray(metadata.scopes_supported) ? metadata.scopes_supported : [];
  const scopes = Array.from(new Set([...existingScopes, ...MCP_SCOPES]));

  return Response.json({ ...metadata, scopes_supported: scopes }, { status: response.status, headers });
}

/**
 * OAuth discovery for MCP clients, at the domain root where they look for it:
 * - `/.well-known/oauth-protected-resource[/mcp]` (RFC 9728) names the authorization server of the MCP server.
 * - `/.well-known/oauth-authorization-server[/_api/auth]` (RFC 8414) describes it. The issuer has the auth base path,
 *   so clients try the path-inserted form first; some only try the root.
 *
 * The OAuth plugin answers the path-inserted forms itself before routing, so they're handed to the auth handler.
 */
export function createOauthDiscoveryApp() {
  const app = new Hono();
  app.use('*', cors({ origin: '*' }));

  const authServerMetadata = oauthProviderAuthServerMetadata(auth);
  app.on(['GET', 'HEAD'], '/oauth-authorization-server', (c) => authServerMetadata(c.req.raw));

  app.on(['GET', 'HEAD'], '/oauth-authorization-server/*', (c) => auth.handler(c.req.raw));
  app.on(['GET', 'HEAD'], '/oauth-protected-resource', (c) => serveProtectedResourceMetadata(c.req.raw));
  app.on(['GET', 'HEAD'], '/oauth-protected-resource/*', (c) => serveProtectedResourceMetadata(c.req.raw));

  return app;
}
