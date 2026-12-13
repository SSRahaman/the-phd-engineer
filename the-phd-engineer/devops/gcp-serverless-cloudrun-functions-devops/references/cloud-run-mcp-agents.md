# Agent-driven Cloud Run deploys — cloud-run-mcp and run.googleapis.com/mcp

"Infrastructure as Prompt" — an AI agent deploying and inspecting Cloud Run
resources on your behalf through natural language — is not a new trust
boundary. Both options below are, underneath, ordinary callers of the Cloud
Run Admin API, authenticated the ordinary way. The security model is exactly
what it would be for a human running the same `gcloud` commands: scope the
calling identity's IAM roles correctly, and (for anything self-hosted and
network-reachable) validate the transport. This file covers both the
community-maintained open-source server and Google's own managed endpoint.

## Table of contents

- [Two options, one underlying API](#two-options-one-underlying-api)
- [OSS: `cloud-run-mcp`](#oss-cloud-run-mcp)
- [First-party: `run.googleapis.com/mcp`](#first-party-rungoogleapiscommcp)
- [DNS rebinding — why host validation exists at all](#dns-rebinding--why-host-validation-exists-at-all)
- [Scoping IAM for an agent identity](#scoping-iam-for-an-agent-identity)
- [Which one to use](#which-one-to-use)
- [Gotchas](#gotchas)
- [Sources](#sources)

## Two options, one underlying API

| | OSS `cloud-run-mcp` | First-party `run.googleapis.com/mcp` |
|---|---|---|
| Maintained by | `GoogleCloudPlatform` org, open source | Google, as a managed product surface |
| Install | `npx @google-cloud/cloud-run-mcp`, Docker, or a Gemini CLI extension | None — it's a hosted endpoint you point a client at |
| Transport | stdio (local) or HTTP/SSE (if you self-host it on Cloud Run) | HTTPS, hosted by Google |
| Auth | Whatever `gcloud`/ADC credentials the local process has, or IAM if self-hosted remotely | OAuth 2.0 + IAM only — **no API keys accepted** |
| Tool count | 7 (3 local-only: project creation, local-folder deploy, project listing) | 5 (inspect + three deploy variants) |
| Best for | Local development, offline use, broader tool surface (creating projects, deploying arbitrary local folders) | Zero-install, enterprise-IAM-native, narrower/managed attack surface |

## OSS: `cloud-run-mcp`

Repo: [`GoogleCloudPlatform/cloud-run-mcp`](https://github.com/GoogleCloudPlatform/cloud-run-mcp).
npm package: `@google-cloud/cloud-run-mcp`.

```json
{
  "mcpServers": {
    "cloud-run": {
      "command": "npx",
      "args": ["-y", "@google-cloud/cloud-run-mcp"],
      "env": {
        "GOOGLE_CLOUD_PROJECT": "my-project",
        "GOOGLE_CLOUD_REGION": "us-central1"
      }
    }
  }
}
```

Seven tools:

| Tool | Scope | Purpose |
|---|---|---|
| `deploy-file-contents` | Local or remote | Deploy by passing file contents directly (no local filesystem walk) |
| `deploy-local-folder` | Local only | Deploy an entire local folder by absolute path |
| `list-services` | Local or remote | List Cloud Run services in a project/region |
| `get-service` | Local or remote | Get one service's details (URI, deploy status) |
| `get-service-log` | Local or remote | Fetch logs/error messages for a service |
| `list-projects` | Local only | Enumerate accessible GCP projects |
| `create-project` | Local only | Create a new GCP project and attach a billing account |

Plus two natural-language prompt shortcuts: `deploy` (deploy the current
working directory) and `logs` (fetch logs for a named service). The
local-only tools (`deploy-local-folder`, `list-projects`, `create-project`)
make sense only when the server is running where your source and your `gcloud`
credentials actually live — they're deliberately absent from the remote/
first-party option below.

Environment variables:

| Variable | Default | Effect |
|---|---|---|
| `GOOGLE_CLOUD_PROJECT` | none | Default project for tool calls that don't specify one |
| `GOOGLE_CLOUD_REGION` | none | Default region |
| `DEFAULT_SERVICE_NAME` | none | Default service name for `deploy` shortcuts |
| `SKIP_IAM_CHECK` | `true` | Skips a permission pre-check, framed by the project as convenient for making the *deployed* service public — leave this default in mind when reasoning about who else can invoke a service this tool deployed |
| `ENABLE_HOST_VALIDATION` | disabled | Turns on Host-header validation against DNS rebinding for the HTTP/SSE transport |
| `ALLOWED_HOSTS` | `localhost,127.0.0.1,::1` | Comma-separated Host-header allowlist, used only when `ENABLE_HOST_VALIDATION=true` |

Running remotely (self-hosted on Cloud Run, HTTP/SSE transport):

```bash
gcloud run deploy cloud-run-mcp \
  --image=us-docker.pkg.dev/cloudrun/container/mcp \
  --no-allow-unauthenticated

# Reach it over an authenticated local tunnel rather than exposing it publicly
gcloud run services proxy cloud-run-mcp --port=3000 --region=REGION --project=PROJECT_ID
# Client connects to http://localhost:3000/sse
```

`--no-allow-unauthenticated` plus `gcloud run services proxy` (which wraps the
IAM-authenticated call for you) is the documented safe pattern — the project's
own guidance is explicit: **do not run the remote server without
authentication**. If you deploy it any other way (public, no proxy), you are
responsible for host validation, since the server's own defaults
(`ENABLE_HOST_VALIDATION` off) assume a trusted local/stdio context.

Gemini CLI extension install, if that's your client:

```bash
gemini extensions install https://github.com/GoogleCloudPlatform/cloud-run-mcp
```

## First-party: `run.googleapis.com/mcp`

```
Endpoint (global, GA):     https://run.googleapis.com/mcp
Endpoint (regional):       https://run.REGION.rep.googleapis.com/mcp   — Preview, confirm current status before relying on it
Auth:                      OAuth 2.0 + IAM only — no API keys
Scopes:                    https://www.googleapis.com/auth/run.readonly  (read)
                            https://www.googleapis.com/auth/run           (read + modify)
```

Five tools:

| Tool | Purpose |
|---|---|
| `get_service` | Info about a Cloud Run service — URI, whether the last deploy succeeded |
| `list_services` | List Cloud Run services in a project/region |
| `deploy_service_from_image` | Deploy a container image already in Artifact Registry or Docker Hub |
| `deploy_service_from_archive` | Deploy directly from a self-contained `.tar.gz` source archive — skips a separate image-build round trip |
| `deploy_service_from_file_contents` | Deploy directly from local source file contents, tuned for fast-iteration scripting-language workflows |

No project-creation or arbitrary-local-folder tools here — this is a managed,
narrower surface by design: point an MCP-capable client at the endpoint,
authenticate with real Google Cloud IAM credentials (never an API key — the
endpoint rejects that auth style outright), and grant the calling identity one
of the two scopes above depending on whether it should be able to deploy or
only inspect.

## DNS rebinding — why host validation exists at all

DNS rebinding is the specific attack `ENABLE_HOST_VALIDATION`/`ALLOWED_HOSTS`
defends against: a malicious web page's JavaScript causes the victim's browser
to resolve an attacker-controlled domain, then — after the browser has already
loaded content from it — the attacker changes that domain's DNS record to
point at `127.0.0.1` (or another internal address). Same-origin checks in the
browser don't stop this, because as far as the browser's same-origin policy is
concerned, it's still "the same domain," just now resolving somewhere new —
straight at whatever is listening locally, including a locally-bound MCP HTTP
server. Validating the `Host` header server-side (rejecting anything not in an
explicit allowlist) closes that gap regardless of what DNS currently resolves
the request's apparent origin to.

This matters specifically for the OSS server's **HTTP/SSE transport** — stdio
transport (the default local mode) isn't reachable from a browser at all, so
it isn't exposed to this attack class in the first place, which is presumably
why host validation defaults off: the maintainers optimized the default for
the common (stdio, local, single-user) case. The moment you run the HTTP/SSE
transport anywhere reachable beyond a strictly-trusted `localhost` loop, turn
`ENABLE_HOST_VALIDATION` on and set `ALLOWED_HOSTS` to the exact hostnames
that should be allowed to reach it — including the Cloud Run service's own
domain if you're proxying through one, or you'll see "Invalid Host" errors
from legitimate traffic once validation is on.

## Scoping IAM for an agent identity

Whether it's a human or an agent issuing the call, the Cloud Run Admin API
doesn't know the difference — it only knows the IAM identity attached to the
credentials presented. Practical guidance for agent-driven deploys
specifically:

- **Use a dedicated service account for the agent, not a human's own broad
  credentials.** A person's `gcloud auth login` session typically carries far
  more project-wide access than "deploy this one service" requires; a
  narrowly-scoped service account limits blast radius if a prompt gets
  manipulated into deploying something unintended.
- **Prefer `roles/run.developer`** (deploy + manage Cloud Run resources,
  without broader project-wide IAM-editing power) **over `roles/owner` or
  `roles/editor`** for an agent identity that only needs to deploy and inspect
  Cloud Run resources.
- **`SKIP_IAM_CHECK=true` on the OSS server affects the *deployed service's*
  reachability**, not just the MCP server's own access — a service deployed
  through a tool call with this default can end up more publicly invocable
  than intended if you weren't tracking that this was the tool's default
  behavior.
- **The first-party endpoint's two scopes are your coarse-grained lever** —
  grant `run.readonly` to any agent identity that only needs to inspect state
  (list/get service, read logs indirectly via `get_service`), and reserve the
  full `run` scope for identities that actually need to deploy.

## Which one to use

- **Local development, offline work, or you need the broader tool surface**
  (creating a throwaway GCP project, deploying an arbitrary local folder by
  path) → the OSS `cloud-run-mcp` server, run locally over stdio.
- **You want zero install, a Google-managed and Google-maintained surface, and
  IAM-native auth with no local secrets to manage** → the first-party
  `https://run.googleapis.com/mcp` endpoint.
- **You need the OSS server's tool surface but reachable by more than one
  local user** → self-host it on Cloud Run behind
  `--no-allow-unauthenticated` + `gcloud run services proxy`, exactly as
  documented, rather than exposing the HTTP/SSE transport directly.

## Gotchas

- **Treating "an agent deployed it" as a lesser or different kind of change
  than a human running the same command.** It isn't — audit it the same way
  (Cloud Audit Logs capture the calling identity regardless of whether a human
  or an agent issued the request), and gate it with the same IAM discipline.
- **Running the OSS server's remote/HTTP transport without
  `ENABLE_HOST_VALIDATION` because "it worked fine locally."** The default
  favors the local stdio case specifically — reachability changes the threat
  model the moment the transport is HTTP and network-accessible.
- **Assuming the first-party endpoint accepts API keys because most Google
  APIs have historically supported them.** This one explicitly doesn't — OAuth
  2.0/IAM only. A client hard-coded to send an API key will fail auth against
  `run.googleapis.com/mcp`, not silently downgrade to some weaker mode.
- **Granting an agent identity `roles/owner` "to avoid permission errors while
  testing."** A quick fix that's easy to forget to walk back — scope to
  `roles/run.developer` (or narrower still, a custom role) from the start and
  add specific roles as real gaps show up, rather than starting broad.
- **Confusing the regional `run.REGION.rep.googleapis.com/mcp` variant's
  Preview status with the global endpoint's GA status.** They are not the same
  launch stage — check current status before depending on the regional form
  for anything production-critical.

## Sources

- [GoogleCloudPlatform/cloud-run-mcp](https://github.com/GoogleCloudPlatform/cloud-run-mcp)
- [`@google-cloud/cloud-run-mcp` on npm](https://www.npmjs.com/package/@google-cloud/cloud-run-mcp)
- [Use the Cloud Run remote MCP server](https://docs.cloud.google.com/run/docs/use-cloud-run-mcp)
- [MCP Reference: run.googleapis.com](https://docs.cloud.google.com/run/docs/reference/mcp)
- [Host MCP servers on Cloud Run](https://docs.cloud.google.com/run/docs/host-mcp-servers)
- [Build and deploy a remote MCP server on Cloud Run](https://docs.cloud.google.com/run/docs/tutorials/deploy-remote-mcp-server)
