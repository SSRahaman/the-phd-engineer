# Functions Framework — the HTTP + CloudEvent contract

The Functions Framework is what makes "just write a handler" portable. It is an
open specification (`GoogleCloudPlatform/functions-framework`, the "contract"
repo) implemented independently per language —
[functions-framework-nodejs](https://github.com/GoogleCloudPlatform/functions-framework-nodejs),
[-python](https://github.com/GoogleCloudPlatform/functions-framework-python),
[-go](https://github.com/GoogleCloudPlatform/functions-framework-go), plus
`-java`, `-dotnet`, `-ruby`, `-php`, `-cpp`, `-dart`, and community ports (R,
Deno). Every implementation wraps your handler in a real, standalone HTTP
server — there is no magic runtime shim — which is exactly why the same source
tree runs unmodified on your laptop, as a Cloud Run function, as a Cloud Run
service, on Cloud Run on GKE, or on any other Knative-conformant platform. The
framework builds on the **Knative Runtime Contract**, so "portable to Knative"
isn't marketing — it's the literal base spec.

## Table of contents

- [The contract, precisely](#the-contract-precisely)
- [Node.js](#nodejs)
- [Python](#python)
- [Go](#go)
- [CloudEvent payloads and Eventarc trigger types](#cloudevent-payloads-and-eventarc-trigger-types)
- [Portability: local → Cloud Run functions → Knative](#portability-local--cloud-run-functions--knative)
- [Gotchas](#gotchas)
- [Sources](#sources)

## The contract, precisely

Every conformant Functions Framework implementation must:

1. **Listen on `$PORT`**, defaulting to `8080` if unset. Cloud Run injects `PORT`
   itself at container start; locally, the framework's own dev server sets it.
2. **Support signature types `http`, `cloudevent`, and (legacy) `event`.** The
   signature type determines how the incoming request is unmarshalled and what
   gets passed to your handler — it is not auto-detected from the payload, you
   declare it.
3. **Return `404` for `GET /robots.txt` and `GET /favicon.ico` without invoking
   the target function.** Browsers and crawlers request these unprompted; if
   they reached your handler, you would pay for (and log) an invocation for
   traffic you never asked for. This is framework-level routing, before your
   code ever runs.
4. **Route every other path to the one registered target function**, named by
   `FUNCTION_TARGET` (Go) / `--target` (Node.js, Python) / the deploy-time
   `--entry-point` or `--function` flag.

| Signature type | Handler receives | Typical trigger |
|---|---|---|
| `http` | Framework-native request/response objects (Express-like in Node.js, Flask `Request`/response value in Python, `http.ResponseWriter`/`*http.Request` in Go) | Direct HTTP call, Cloud Scheduler, load balancer |
| `cloudevent` | A parsed CloudEvents-spec object/struct | Eventarc (Pub/Sub, Cloud Storage, Firestore, Audit Log, and 90+ other Google Cloud sources) |
| `event` (legacy) | Two params: `data` + `context` (Node.js/Python) — the pre-CloudEvents Cloud Functions background-function shape | Only for 1st-gen-style background functions; new work should use `cloudevent` |

## Node.js

```bash
npm install @google-cloud/functions-framework
```

```javascript
const functions = require('@google-cloud/functions-framework');

// HTTP signature — req/res are Express Request/Response objects.
functions.http('helloHttp', (req, res) => {
  const name = req.query.name || req.body.name || 'World';
  res.status(200).send(`Hello ${name}`);
});

// CloudEvent signature.
functions.cloudEvent('helloCloudEvent', (cloudevent) => {
  console.log(`Event ID: ${cloudevent.id}`);
  console.log(`Event Type: ${cloudevent.type}`);
  console.log(`Data: ${JSON.stringify(cloudevent.data)}`);
});
```

Local dev server:

```bash
npx @google-cloud/functions-framework --target=helloHttp --port=8080
# or, wired into package.json:
#   "scripts": { "start": "functions-framework --target=helloHttp" }
npm start
```

Key CLI flags: `--target` (function to invoke, required), `--signature-type`
(`http`|`cloudevent`|`event`, default `http`), `--port` (default `8080`),
`--source` (default `index.js`), `--host` (default `0.0.0.0` — bind to
`127.0.0.1` for local-only testing you don't want reachable from the LAN). The
npm package name and the function registration API are the same whether the
target is a Cloud Run function or a plain Cloud Run service that happens to use
the framework for its routing.

## Python

```bash
pip install functions-framework
# requirements.txt — pin the major version, don't float it in production:
echo "functions-framework==3.*" >> requirements.txt
```

```python
import functions_framework
from cloudevents.http import CloudEvent

@functions_framework.http
def hello_http(request):
    # `request` is a Flask Request object.
    name = request.args.get("name") or (request.get_json(silent=True) or {}).get("name", "World")
    return f"Hello {name}"

@functions_framework.cloud_event
def hello_cloud_event(cloud_event: CloudEvent) -> None:
    print(f"Event ID: {cloud_event['id']}")
    print(f"Event Type: {cloud_event['type']}")
    print(f"Data: {cloud_event.data}")

# Legacy background-function signature — only for compatibility with
# pre-CloudEvents 1st-gen deployments.
def hello_background(event, context):
    print(f"Event ID: {context.event_id}")
```

Local dev server:

```bash
functions-framework --target=hello_http --debug
```

Flags mirror Node.js: `--target`, `--signature-type`, `--source` (default
`main.py`), `--host` (default `0.0.0.0`), `--port` (default `8080`), `--debug`
(live reload). The return value from an `http`-signature function is passed
straight to Flask's response handling, so you can return a plain string, a
`(body, status, headers)` tuple, or a `flask.Response` — anything
`flask.typing.ResponseReturnValue` accepts.

## Go

```bash
go get github.com/GoogleCloudPlatform/functions-framework-go
```

```go
// hello.go — a package, not main. Registration happens in init().
package hello

import (
	"context"
	"log"
	"net/http"

	"github.com/GoogleCloudPlatform/functions-framework-go/functions"
	"github.com/cloudevents/sdk-go/v2/event"
)

func init() {
	functions.HTTP("HelloHTTP", helloHTTP)
	functions.CloudEvent("HelloCloudEvent", helloCloudEvent)
}

func helloHTTP(w http.ResponseWriter, r *http.Request) {
	w.Write([]byte("Hello, World"))
}

func helloCloudEvent(ctx context.Context, e event.Event) error {
	log.Printf("Event ID: %s, Type: %s", e.ID(), e.Type())
	return nil
}
```

```go
// cmd/main.go — the actual entrypoint binary. Blank import triggers init().
package main

import (
	"log"
	"os"

	_ "example.com/hello" // registers HelloHTTP / HelloCloudEvent as a side effect

	"github.com/GoogleCloudPlatform/functions-framework-go/funcframework"
)

func main() {
	if err := funcframework.StartHostPort("0.0.0.0", os.Getenv("PORT")); err != nil {
		log.Fatalf("funcframework.StartHostPort: %v", err)
	}
}
```

`FUNCTION_TARGET` (which registered name to serve) and `FUNCTION_SIGNATURE_TYPE`
(`http`|`cloudevent`) are read at startup — Cloud Run functions deploys set
these for you from `--entry-point`/`--function`; running locally, export them
yourself before `go run ./cmd`. The `http.HandlerFunc`-compatible signature
means you can unit-test `helloHTTP` with the standard library's
`net/http/httptest` exactly as you would any other Go HTTP handler — no
framework-specific test harness required.

## CloudEvent payloads and Eventarc trigger types

Every CloudEvent your function receives carries the standard envelope fields —
`specversion`, `type`, `source`, `id`, `time`, `datacontenttype` — plus a `data`
payload whose shape depends on the originating Eventarc trigger:

| Eventarc source | `type` (abbreviated) | `data` shape |
|---|---|---|
| Pub/Sub | `google.cloud.pubsub.topic.v1.messagePublished` | `{ message: { data (base64), attributes, messageId }, subscription }` |
| Cloud Storage | `google.cloud.storage.object.v1.finalized` (+ `archived`, `deleted`, `metadataUpdated`) | GCS object resource (`bucket`, `name`, `generation`, ...) |
| Firestore | `google.cloud.firestore.document.v1.written` (+ `created`/`updated`/`deleted`) | Before/after document snapshots |
| Cloud Audit Logs | `google.cloud.audit.log.v1.written` | The audit log entry, for reacting to any API call in the project |

Direct HTTP and Pub/Sub-push-to-HTTP integrations still exist for services that
aren't functions, but for a Cloud Run **function** the idiomatic wiring is
Eventarc → CloudEvent → `functions.cloudEvent`/`@functions_framework.cloud_event`/
`functions.CloudEvent`.

## Portability: local → Cloud Run functions → Knative

The framework's own documentation states its target environments as "your
local development machine, Cloud Run and Cloud Run on GKE, and Knative-based
environments." One naming correction worth making explicitly: **"Cloud Run for
Anthos" has been archived** and is no longer offered as a GKE add-on — if you
need Knative-on-GKE today, the current product is **Knative Serving on GKE
Enterprise** (built on fleets), not the retired Cloud Run for Anthos name you
may still see in older blog posts and Stack Overflow answers. The Functions
Framework contract itself is unaffected by this rename — it targets the
Knative Runtime Contract generically, not any one specific Knative
distribution.

In practice, portability means: `functions-framework --target=X` locally →
`gcloud run deploy SERVICE --source=. --function=X` (Cloud Run functions,
Cloud Run Admin API) → the identical container image running as a plain `kubectl
apply` Knative `Service` manifest on any conformant cluster, with zero source
changes required for any of the three.

## Gotchas

- **Signature-type mismatch is a runtime error, not a deploy-time one.**
  Deploying an `http`-signature function against an Eventarc CloudEvent trigger
  (or vice versa) succeeds at `gcloud run deploy` time and fails on the first
  real invocation — match `--signature-type`/`FUNCTION_SIGNATURE_TYPE` to how
  the function is actually registered.
- **Concurrency assumptions left over from 1st-gen habits.** 1st-gen Cloud
  Functions served exactly one request per instance at a time; current Cloud
  Run functions (gen2) default to considerably higher per-instance concurrency.
  Global mutable state (an in-memory cache, a module-level counter, a shared
  client with per-request mutation) that was "safely" single-threaded under
  1st-gen becomes a real race condition under gen2's concurrent request
  handling in the same instance. Treat every Cloud Run function as
  multi-request-concurrent unless you've explicitly set `--concurrency=1`.
- **`/favicon.ico`/`/robots.txt` interception is framework-level, not
  Cloud-Run-level.** If you bypass the Functions Framework (e.g., hand-roll
  your own HTTP server in a "function" that's really just a container), you
  lose this behavior and need to replicate it yourself if avoiding stray
  invocation billing matters.
- **`--source` defaults differ per language** (`index.js` for Node.js,
  `main.py` for Python) — a function file with the wrong name fails to load
  silently different ways per runtime; check the actual error rather than
  assuming which entrypoint file was scanned.
- **Testing a CloudEvent handler locally requires a real CloudEvent envelope**,
  not just the inner `data` payload — use each language's `*-testing` helper
  package (`@google-cloud/functions-framework/testing` conventions,
  `functions_framework.testing` in Python) or curl a properly-shaped CloudEvents
  HTTP binding request rather than hand-crafting JSON from memory.

## Sources

- [GoogleCloudPlatform/functions-framework](https://github.com/GoogleCloudPlatform/functions-framework) — the contract spec
- [functions-framework-nodejs](https://github.com/GoogleCloudPlatform/functions-framework-nodejs) / [npm](https://www.npmjs.com/package/@google-cloud/functions-framework)
- [functions-framework-python](https://github.com/GoogleCloudPlatform/functions-framework-python) / [PyPI](https://pypi.org/project/functions-framework/)
- [functions-framework-go](https://github.com/GoogleCloudPlatform/functions-framework-go)
- [Write Cloud Run functions](https://docs.cloud.google.com/run/docs/write-functions)
- [CloudEvents specification](https://github.com/cloudevents/spec)
- [Knative Serving on GKE Enterprise](https://cloud.google.com/kubernetes-engine/enterprise/knative-serving/docs/setup)
