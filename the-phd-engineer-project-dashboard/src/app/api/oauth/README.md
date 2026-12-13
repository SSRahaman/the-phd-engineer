# /api/oauth — the OAuth 2.1 server's machine endpoints

What a PROGRAM calls to get a token (people never open these). The logic is in
`src/lib/auth/oauthServer.ts`; these files are the HTTP shell.

| endpoint | spec | used by |
|---|---|---|
| `POST register` | RFC 7591 dynamic client registration | an MCP client, once |
| `POST token` | authorization_code + PKCE, refresh_token (rotating), device_code | MCP clients, the `phd` CLI |
| `POST revoke` | RFC 7009 | a client signing out |
| `POST device/code` | RFC 8628 | `phd login` |

Discovery lives at `/.well-known/oauth-authorization-server` and
`/.well-known/oauth-protected-resource`. The two screens a person sees are pages:
`/oauth/authorize` (consent) and `/activate` (device code); their answers go to
`/api/access/oauth/decision` and `/api/access/device/decision`.

Rules: every endpoint here is PUBLIC in the proxy and authenticates by its own protocol; none
reads a cookie (so `Access-Control-Allow-Origin: *` is safe); errors use the OAuth shape
`{ error, error_description }`; `register` and `device/code` are throttled per address.
