# /.well-known — OAuth discovery

Two metadata documents an MCP client fetches before anything else (no sign-in, cacheable):

- `oauth-protected-resource` (RFC 9728) — the MCP endpoint and which authorization server issues
  tokens for it. The `[[...path]]` segment also answers the path-suffixed form.
- `oauth-authorization-server` (RFC 8414) — every OAuth endpoint of this server.

Both build their URLs from `publicOrigin()` (`PHD_PUBLIC_URL` when set), so every instance gives
the same answer. See `src/app/api/oauth/README.md` for the endpoints they point at.
