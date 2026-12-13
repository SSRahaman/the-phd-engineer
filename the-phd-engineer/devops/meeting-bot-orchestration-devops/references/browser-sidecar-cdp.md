# Browser sidecar + Chrome DevTools Protocol capture

For platforms without a media API (Meet, Zoom web, Teams web) the bot drives the
**web client** and records the tab. The production shape is **two containers in one
network namespace**: a Node **orchestrator** that runs the join/capture logic, and
a **Chrome sidecar** that runs Chromium exposing the **DevTools Protocol (CDP) on
port 9222**. This file covers the topology, the exact launch flags, Xvfb, the
capture methods, and copy-pasteable compose + K8s manifests.

Contents:
- [Why a separate Chrome sidecar](#why-a-separate-chrome-sidecar)
- [Connecting over CDP (and the M113+ gotcha)](#connecting-over-cdp-and-the-m113-gotcha)
- [Chrome launch flags that matter](#chrome-launch-flags-that-matter)
- [Xvfb: why headful, not headless](#xvfb-why-headful-not-headless)
- [Capture methods: tab-capture vs getDisplayMedia vs FFmpeg](#capture-methods)
- [Dockerfile.chrome-cdp](#dockerfilechrome-cdp)
- [docker-compose.yml](#docker-composeyml)
- [Kubernetes 2-container Pod](#kubernetes-2-container-pod)
- [The /dev/shm crash and other gotchas](#the-devshm-crash-and-other-gotchas)

## Why a separate Chrome sidecar

You *can* have Playwright launch Chromium in-process. The sidecar split earns its
place because:

- **Lifecycle isolation.** Chromium crashes/hangs are common; a sidecar lets you
  restart the browser without restarting the Node orchestrator (or vice-versa),
  and keeps browser CPU spikes from starving the event loop.
- **Clean image separation.** The browser image (Chromium + codecs + Xvfb +
  FFmpeg + fonts) is large and updates on Chromium's cadence; the orchestrator
  image is small Node. Different rebuild cadences, different CVE surfaces.
- **A stable CDP endpoint.** The orchestrator just needs
  `GOOGLE_CHROME_CDP_URL=http://127.0.0.1:9222`; the sidecar owns *how* Chromium is
  launched. screenappai/meeting-bot ships exactly this as `Dockerfile.chrome-cdp`.

Both containers **share a network namespace** (same K8s Pod, or compose
`network_mode: service:`), so `127.0.0.1:9222` reaches the browser without ever
exposing CDP off-host.

## Connecting over CDP (and the M113+ gotcha)

```ts
import { chromium } from 'playwright';
const browser = await chromium.connectOverCDP(process.env.GOOGLE_CHROME_CDP_URL ?? 'http://127.0.0.1:9222');
const ctx = browser.contexts()[0] ?? await browser.newContext();
const page = await ctx.newPage();
await page.goto(meetingUrl);
```

**The M113+ change (verified):** since Chromium ~M113 the DevTools endpoint is
locked down. Even with `--remote-debugging-address=0.0.0.0`, Chromium **forces the
bind to `127.0.0.1`**, and it rejects WebSocket upgrades whose `Host`/`Origin`
isn't allow-listed. To connect at all you must pass **`--remote-allow-origins`**
(e.g. `=*` for any origin, or a specific origin). Because the address is forced to
loopback, "remote" access from the orchestrator works precisely because the two
containers **share the network namespace** — `127.0.0.1` in the orchestrator *is*
the browser. If your topology can't share a netns, front the port with a local
proxy (`socat TCP-LISTEN:9222,fork TCP:127.0.0.1:9222`), never a public bind.

**CDP has no authentication.** Anyone who can reach 9222 has full control of the
browser, including reading local files via `file://`. `--remote-allow-origins` is
an origin allow-list, **not** an auth mechanism. Keep 9222 pod-internal /
loopback-only; never a Service, never an Ingress, never a `hostPort`.

## Chrome launch flags that matter

```bash
google-chrome \
  --remote-debugging-port=9222 \
  --remote-allow-origins=* \                         # REQUIRED on M113+ to connect
  --auto-accept-this-tab-capture \                   # silent tab capture (Meet screenshare prompt)
  --use-fake-ui-for-media-stream \                   # auto-grant getUserMedia (no cam/mic prompt)
  --autoplay-policy=no-user-gesture-required \       # let remote media play without a click
  --disable-dev-shm-usage \                          # or mount a big /dev/shm (see gotchas)
  --no-sandbox \                                     # required in most containers (or use --cap-add)
  --no-first-run --no-default-browser-check \
  --window-size=1280,800 \                           # matches the capture profile
  --user-data-dir=/data/profile                      # persistent profile / storage state
```

| Flag | What it does | When |
|---|---|---|
| `--remote-debugging-port=9222` | Enables CDP on 9222. | Always (sidecar). |
| `--remote-allow-origins=*` | Allow-lists CDP WebSocket origins; **required M113+**. | Always (sidecar). |
| `--auto-accept-this-tab-capture` | Auto-selects the *current tab* for `getDisplayMedia`, skipping the human "share this tab" picker — the key Google Meet capture flag. | Meet tab-capture. |
| `--auto-accept-camera-and-microphone-capture` | Auto-accepts cam/mic capture prompts. | Alt to fake-ui when you want real devices. |
| `--use-fake-ui-for-media-stream` | Auto-accepts the `getUserMedia` permission prompt (grants cam/mic without UI). | Bots that must "publish" a camera/mic. |
| `--use-fake-device-for-media-stream` | Feeds a synthetic test pattern/tone instead of a real device. | Testing only — not for real capture. |
| `--autoplay-policy=no-user-gesture-required` | Lets remote audio/video autoplay without a user gesture. | Always (no human to click). |
| `--no-sandbox` | Disables the setuid sandbox (which needs privileges most containers lack). | Containers; prefer `--cap-add=SYS_ADMIN` + seccomp if you can keep the sandbox. |

Flag names drift between Chromium versions; verify against the current Chromium
source (the `chrome://flags`/switches list) if a flag stops taking effect —
`--use-fake-ui-for-media-stream` in particular has had headless-mode regressions.

## Xvfb: why headful, not headless

Headless Chromium historically ships a reduced media stack; **WebRTC ingest,
`getDisplayMedia` tab capture, and reliable audio are far more dependable in a
headful browser.** So run a *real* Chromium against a **virtual framebuffer**:

```bash
Xvfb :99 -screen 0 1280x800x24 -ac -nolisten tcp &
export DISPLAY=:99
google-chrome --window-size=1280,800 ...            # renders into the Xvfb framebuffer
```

`1280x800` window / `1280x720` page viewport is a sane capture profile (720p). If
you record with an external encoder, FFmpeg grabs the framebuffer + a PulseAudio
loopback:

```bash
ffmpeg -f x11grab -video_size 1280x720 -framerate 25 -i :99.0 \
       -f pulse -i default \
       -c:v libx264 -preset veryfast -pix_fmt yuv420p -c:a aac /data/out.mkv
```

(Newer Chromium supports a true `--headless=new` with a fuller media stack; treat
"headless works for capture" as **verify-per-version**, and default to Xvfb +
headful for production reliability.)

## Capture methods

Three ways to get the pixels/audio out; pick per platform and constraints:

1. **In-page tab capture** (`getDisplayMedia({ preferCurrentTab: true })` +
   `--auto-accept-this-tab-capture`). Chromium hands the page its own tab's A/V as
   a `MediaStream`; you `MediaRecorder` it to `.webm` inside the page and stream
   chunks out. **Best for Meet** — highest fidelity, captures exactly the meeting
   UI, no framebuffer scraping. This is what the Meet flag exists for.
2. **`getDisplayMedia` with the picker** (no auto flag). Requires a human to choose
   a surface — unusable for an unattended bot. Only relevant if you're debugging.
3. **External FFmpeg screen grab** (`x11grab` on the Xvfb display + audio
   loopback). Platform-agnostic and independent of the page, but captures whatever
   is on the virtual screen (chrome, dialogs) and needs the audio loopback wired.
   Good fallback where tab-capture is blocked.

Meet → prefer (1) with `--auto-accept-this-tab-capture`. Zoom/Teams web → (1) if
the client allows tab capture, else (3) with FFmpeg.

## Dockerfile.chrome-cdp

```dockerfile
# Chrome sidecar: headful Chromium under Xvfb, CDP on 9222. (Shape of screenappai's Dockerfile.chrome-cdp)
FROM debian:bookworm-slim

RUN apt-get update && apt-get install -y --no-install-recommends \
      chromium xvfb pulseaudio ffmpeg dumb-init ca-certificates fonts-liberation \
      fonts-noto-color-emoji tini && \
    rm -rf /var/lib/apt/lists/*

ENV DISPLAY=:99 \
    CHROME_BIN=/usr/bin/chromium
COPY start-chrome.sh /usr/local/bin/start-chrome.sh
RUN chmod +x /usr/local/bin/start-chrome.sh

EXPOSE 9222
ENTRYPOINT ["tini", "--"]
CMD ["/usr/local/bin/start-chrome.sh"]
```

```bash
# start-chrome.sh
#!/usr/bin/env bash
set -euo pipefail
Xvfb :99 -screen 0 1280x800x24 -ac -nolisten tcp &
pulseaudio --start --exit-idle-time=-1 || true
exec chromium \
  --remote-debugging-port=9222 \
  --remote-allow-origins=* \
  --auto-accept-this-tab-capture \
  --use-fake-ui-for-media-stream \
  --autoplay-policy=no-user-gesture-required \
  --disable-dev-shm-usage \
  --no-sandbox --no-first-run --no-default-browser-check \
  --window-size=1280,800 \
  --user-data-dir=/data/profile
```

## docker-compose.yml

Local/dev topology: orchestrator + redis + chrome sidecar. The orchestrator shares
the sidecar's network namespace so `127.0.0.1:9222` reaches the browser.

```yaml
services:
  redis:
    image: redis:7-alpine
    command: ["redis-server", "--appendonly", "yes"]
    ports: ["6379:6379"]

  chrome-cdp:
    build: { context: ., dockerfile: Dockerfile.chrome-cdp }
    shm_size: "2gb"                        # critical: default 64MB crashes Chromium
    # do NOT publish 9222 to the host — CDP is unauthenticated
    expose: ["9222"]

  meetbot:
    image: ghcr.io/screenappai/meeting-bot:latest
    network_mode: "service:chrome-cdp"     # share netns → 127.0.0.1:9222 hits Chrome
    depends_on: [redis, chrome-cdp]
    environment:
      NODE_ENV: production
      PORT: "3000"
      GOOGLE_CHROME_CDP_URL: "http://127.0.0.1:9222"
      REDIS_HOST: redis                     # note: with shared netns, redis is reachable via the sidecar's netns
      REDIS_PORT: "6379"
      REDIS_CONSUMER_ENABLED: "true"
      REDIS_QUEUE_NAME: "jobs:meetbot:list"
      REDIS_PROCESSING_QUEUE_NAME: "jobs:meetbot:processing"
      STORAGE_PROVIDER: "s3"
      S3_ENDPOINT: "http://minio:9000"
      S3_BUCKET_NAME: "recordings"
      NOTIFY_WEBHOOK_ENABLED: "true"
      NOTIFY_WEBHOOK_URL: "https://app.example.com/webhooks/meetbot"
      NOTIFY_WEBHOOK_SECRET: "${WEBHOOK_SECRET}"
```

Note the `network_mode: service:` tradeoff — the orchestrator inherits the
sidecar's network stack, so it reaches other services (redis) through that
namespace. In K8s this is automatic (both containers in one Pod share the netns);
compose needs the explicit `network_mode`.

## Kubernetes 2-container Pod

Same idea, K8s-native: two containers in one Pod share `localhost` and an
`emptyDir` for `/dev/shm`. This is the per-worker unit KEDA scales.

```yaml
apiVersion: apps/v1
kind: Deployment
metadata: { name: meetbot-worker, namespace: meetbot }
spec:
  replicas: 0                              # KEDA drives this
  selector: { matchLabels: { app: meetbot-worker } }
  template:
    metadata: { labels: { app: meetbot-worker } }
    spec:
      terminationGracePeriodSeconds: 60
      volumes:
        - name: dshm
          emptyDir: { medium: Memory, sizeLimit: 2Gi }   # big /dev/shm for Chromium
        - name: profile
          emptyDir: {}
      containers:
        - name: chrome-cdp
          image: registry.example.com/meetbot/chrome-cdp:latest
          ports: [{ containerPort: 9222 }]  # pod-internal only; no Service exposes it
          volumeMounts:
            - { name: dshm, mountPath: /dev/shm }
            - { name: profile, mountPath: /data/profile }
          resources:
            requests: { cpu: "1", memory: "1.5Gi" }
            limits:   { cpu: "2", memory: "2.5Gi" }
        - name: orchestrator
          image: registry.example.com/meetbot/orchestrator:latest
          env:
            - { name: GOOGLE_CHROME_CDP_URL, value: "http://127.0.0.1:9222" }
            - { name: REDIS_HOST, value: "redis.meetbot.svc.cluster.local" }
            - { name: REDIS_CONSUMER_ENABLED, value: "true" }
            - { name: EXIT_AFTER_ONE_JOB, value: "false" }
            - name: NOTIFY_WEBHOOK_SECRET
              valueFrom: { secretKeyRef: { name: meetbot-secrets, key: webhook_secret } }
          readinessProbe:
            httpGet: { path: /isbusy, port: 3000 }   # 409 when busy → LB stops routing new joins
            periodSeconds: 5
          resources:
            requests: { cpu: "250m", memory: "256Mi" }
            limits:   { cpu: "1", memory: "512Mi" }
```

The two containers share the Pod netns automatically, so `127.0.0.1:9222` in the
orchestrator reaches the sidecar. 9222 is never fronted by a Service.

## The /dev/shm crash and other gotchas

- **`/dev/shm` too small → tab crashes.** Docker's default `/dev/shm` is **64 MB**;
  Chromium uses it heavily and tab-crashes ("Aw, Snap") under WebRTC. Fix with
  `--shm-size=2g` (docker run), `shm_size: "2gb"` (compose), or an in-memory
  `emptyDir` mounted at `/dev/shm` (K8s). Alternatively pass
  `--disable-dev-shm-usage` (routes shared memory to `/tmp` — slower but survives).
- **`--no-sandbox` is a real tradeoff.** It disables Chromium's setuid sandbox
  because that sandbox needs privileges containers usually drop. You are parsing
  untrusted meeting content in that browser — compensate at the container boundary
  (drop capabilities, seccomp, read-only rootfs, non-root user, `no-new-privileges`)
  rather than trusting the browser's internal sandbox.
- **Never publish 9222.** Recheck compose/K8s: no `ports:` mapping, no `Service`,
  no `hostPort`. CDP is unauthenticated remote control.
- **Fonts/emoji.** Install `fonts-liberation` + `fonts-noto-color-emoji` or shared
  screens/chat render tofu boxes in the recording.
- **Zombie processes.** Run the sidecar under `tini`/`dumb-init` so orphaned
  Chromium/FFmpeg children are reaped; otherwise PID 1 leaks zombies over a long
  pod life.
- **Profile bloat.** A persistent `--user-data-dir` grows; for one-job-per-Job pods
  use an ephemeral `emptyDir`, for long-lived workers periodically prune it.
