/** The OAuth scope of the MCP server's read-only tools. */
export const MCP_SCOPE = 'analytics:read';

/**
 * The scopes MCP clients should request. With `offline_access` they get a refresh token instead of reconnecting every
 * hour. Both the `WWW-Authenticate` challenge and the Protected Resource Metadata advertise these exact scopes in the
 * same order so clients like `mcp-remote` never see a scope mismatch and discard stored tokens.
 */
export const MCP_SCOPES = [MCP_SCOPE, 'offline_access'] as const;

/** Prefixes of OAuth tokens, so they're recognisable (e.g. by secret scanners) and never mistaken for API keys. */
export const OAUTH_ACCESS_TOKEN_PREFIX = 'vmat_';
export const OAUTH_REFRESH_TOKEN_PREFIX = 'vmrt_';

/** The app page of the OAuth flow where users choose what to share, see `pages/oauth/consent.tsx`. */
export const OAUTH_CONSENT_PAGE = '/oauth/consent';
