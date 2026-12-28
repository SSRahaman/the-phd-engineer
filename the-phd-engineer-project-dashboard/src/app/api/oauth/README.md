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

**Permissions** (`parseScope`) are `read` and `write`. Nothing sent asks for both, and so do the words that programs send by
themselves (`openid`, `profile`, `email`, `offline_access`, `claudeai`). An unknown word beside a known one is dropped. Anything
else is refused as `invalid_scope` (RFC 6749): the consent page says it to the person, `device/code` makes no code, and a refresh
spends no token. It counted as nothing sent before, and a program that asked for `readonly` could write (#card1797).
A body that is broken or too large is `invalid_request`, and not an empty one, which asks for both.
