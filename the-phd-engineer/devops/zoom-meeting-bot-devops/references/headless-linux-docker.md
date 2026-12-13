# Headless Linux container — Dockerfile, build, and the virtual A/V stack

The bot is a real Zoom desktop client compiled for Linux with no display attached. Every
piece of this container exists to convince the SDK it has a working desktop: a fake sound
card (PulseAudio null-sink), fake input libraries (X11/XCB), and a real compiler toolchain
because **the SDK binary is a proprietary shared library you link against, not a package
you `apt install`.**

## Contents
- [Two official samples, two purposes](#two-samples)
- [Getting the SDK binary (not in git)](#sdk-binary)
- [The multi-stage Dockerfile, verified](#dockerfile)
- [Why each apt package is there](#apt-deps)
- [PulseAudio null-sink setup](#pulseaudio)
- [The `zoomus.conf` requirement](#zoomus-conf)
- [CMake build](#cmake)
- [entry.sh — the container's actual run loop](#entry-sh)
- [docker-compose.yaml](#compose)
- [CLI / config.toml reference](#cli)
- [Multi-distro alternates](#multi-distro)
- [Resource footprint and sizing](#footprint)
- [Gotchas](#gotchas)
- [Official docs](#docs)

<a id="two-samples"></a>
## Two official samples, two purposes

| Sample | Style | Base image | Use it for |
|---|---|---|---|
| `zoom/meetingsdk-headless-linux-sample` | Modern CLI (CLI11), C++20, CMake presets, `tini` PID 1 | `ubuntu:24.04` | Production skeleton — config.toml + flags, structured event listeners, both raw-record and raw-send |
| `zoom/meetingsdk-linux-raw-recording-sample` | Simpler single-binary demo, `config.txt` | `ubuntu:22.04` (also ships CentOS 8/9 and Oracle Linux 8 Dockerfiles) | Minimal reference for the raw-data callback shapes; multi-distro base if you're not on Debian-family hosts |

Both pin **SDK 6.6.10** — the raw-recording sample's own Docker tags literally encode
it (`msdk-6.6.10-on-ubuntu-compact`, `msdk-6.6.10-on-centos8-compact`, etc.), confirming
this is the version the official samples are built and tested against.

<a id="sdk-binary"></a>
## Getting the SDK binary (not in git)

Neither repo ships the actual Meeting SDK `.so`. You download it manually from the
Zoom Marketplace (`developers.zoom.us` → your Meeting SDK app → SDK download) and drop
it into `lib/zoomsdk/` before the first build — the Dockerfile's `COPY`/build step
assumes it's already there. This is a real first-run trap: `cmake --build` fails with
missing-library errors that look like a Docker problem but are actually "you forgot to
place the SDK."

<a id="dockerfile"></a>
## The multi-stage Dockerfile, verified

Pulled directly from `zoom/meetingsdk-headless-linux-sample/Dockerfile` (main branch):

```dockerfile
FROM ubuntu:24.04 AS base

SHELL ["/bin/bash", "-c"]

ENV project=meeting-sdk-linux-sample
ENV cwd=/tmp/$project

WORKDIR $cwd

ARG DEBIAN_FRONTEND=noninteractive

RUN apt-get update  \
    && apt-get install -y \
    build-essential \
    ca-certificates \
    cmake \
    curl \
    gdb \
    git \
    gfortran \
    libopencv-dev \
    libdbus-1-3 \
    libgbm1 \
    libgl1 \
    libglib2.0-0 \
    libglib2.0-dev \
    libssl-dev \
    libx11-dev \
    libx11-xcb1 \
    libxcb-image0 \
    libxcb-keysyms1 \
    libxcb-randr0 \
    libxcb-shape0 \
    libxcb-shm0 \
    libxcb-xfixes0 \
    libxcb-xtest0 \
    libgl1-mesa-dri \
    libxfixes3 \
    libssl-dev \
    linux-libc-dev \
    pciutils \
    pkgconf \
    tar \
    unzip \
    zip

RUN apt-get install -y libasound2t64 libasound2-plugins alsa alsa-utils alsa-oss
RUN apt-get install -y pulseaudio pulseaudio-utils

FROM base AS deps

ENV TINI_VERSION=v0.19.0
ADD https://github.com/krallin/tini/releases/download/${TINI_VERSION}/tini /tini
RUN chmod +x /tini

WORKDIR /opt
RUN git clone --depth 1 https://github.com/Microsoft/vcpkg.git \
    && ./vcpkg/bootstrap-vcpkg.sh -disableMetrics \
    && ln -s /opt/vcpkg/vcpkg /usr/local/bin/vcpkg \
    && vcpkg install vcpkg-cmake

FROM deps AS build

WORKDIR $cwd
ENTRYPOINT ["/tini", "--", "./bin/entry.sh"]
```

Note this Dockerfile does **not** run the build itself — it stages tooling and hands
off to `entry.sh` at container start, which builds on first run and caches the `build/`
directory via the bind-mounted volume in `compose.yaml`. That is a deliberate
dev-loop optimization (edit source on the host, `docker compose up` rebuilds
incrementally) — for a production image you'd instead run the CMake build **during**
image build and ship a compiled binary, dropping the source bind-mount.

The raw-recording sample's Ubuntu Dockerfile (`Dockerfile-Ubuntu/Dockerfile`) is the
simpler single-stage equivalent, `ubuntu:22.04`-based, that **does** build at image-build
time:

```dockerfile
FROM ubuntu:22.04

RUN apt-get update && apt-get install -y build-essential cmake
RUN apt-get install -y pkgconf

RUN apt-get update && apt-get install -y --no-install-recommends --no-install-suggests \
    libx11-xcb1 libxcb-xfixes0 libxcb-shape0 libxcb-shm0 libxcb-randr0 \
    libxcb-image0 libxcb-keysyms1 libxcb-xtest0 libdbus-1-3 libglib2.0-0 \
    libgbm1 libxfixes3 libgl1 libdrm2 libgssapi-krb5-2 openssl ca-certificates \
    pkg-config libegl-mesa0 libsdl2-dev g++-multilib

RUN apt-get install -y libcurl4-openssl-dev
RUN apt-get install -y libasound2 libasound2-plugins alsa alsa-utils alsa-oss
RUN apt-get install -y pulseaudio pulseaudio-utils

WORKDIR /app
COPY demo/ /app/demo/
RUN cd /app/demo && rm -rf bin build && cmake -B build && cd build && make

WORKDIR /app/demo/bin
RUN echo '#!/bin/bash' > /app/demo/run.sh \
    && echo '/app/demo/setup-pulseaudio.sh' >> /app/demo/run.sh \
    && echo './meetingSDKDemo' >> /app/demo/run.sh \
    && chmod +x /app/demo/run.sh

CMD ["/app/demo/run.sh"]
```

Both samples pin `platform: linux/amd64` (see [compose.yaml](#compose)) — **the SDK
ships x86_64 binaries only.** On Apple Silicon or Graviton/ARM hosts you need Rosetta
emulation or an amd64 builder; don't spend time debugging "weird" crashes on ARM before
checking this.

<a id="apt-deps"></a>
## Why each apt package is there

| Group | Packages | Why |
|---|---|---|
| Toolchain | `build-essential`, `cmake`, `pkgconf`, `git`, `gdb` | Compile against the SDK's C++ headers/`.so` — there's no prebuilt package |
| X11/XCB | `libx11-dev`, `libx11-xcb1`, `libxcb-image0`, `libxcb-keysyms1`, `libxcb-randr0`, `libxcb-shape0`, `libxcb-shm0`, `libxcb-xfixes0`, `libxcb-xtest0`, `libxfixes3` | The SDK links against X11/XCB internally for window/GL plumbing even when no X server is attached — required to even load the shared library headlessly |
| GL/GBM | `libgl1`, `libgl1-mesa-dri`, `libgbm1`, `libegl-mesa0` (raw-recording sample) | Software/offscreen rendering path used for video compositing and raw video frame delivery |
| D-Bus/Glib | `libdbus-1-3`, `libglib2.0-0`, `libglib2.0-dev` | PulseAudio's session bus and glib event loop dependency |
| Audio | `libasound2(t64)`, `libasound2-plugins`, `alsa`, `alsa-utils`, `alsa-oss`, `pulseaudio`, `pulseaudio-utils` | ALSA is the kernel-level audio API PulseAudio backs onto; the SDK talks to "a sound card" that doesn't physically exist without this stack |
| TLS/misc | `libssl-dev`/`openssl`, `ca-certificates`, `linux-libc-dev`, `pciutils` | Signaling TLS, cert validation, low-level device enumeration the SDK probes at startup |
| Media | `libopencv-dev` (headless sample only) | The headless sample's CMake links OpenCV — used by the sample's own frame-processing utilities, not a hard SDK requirement |

<a id="pulseaudio"></a>
## PulseAudio null-sink setup

Real script from the raw-recording sample (`demo/setup-pulseaudio.sh`):

```bash
#!/bin/bash
# enable dbus
mkdir -p /var/run/dbus
dbus-uuidgen > /var/lib/dbus/machine-id
dbus-daemon --config-file=/usr/share/dbus-1/system.conf --print-address

# add root to the groups pulseaudio requires
adduser root pulse-access
adduser root audio

# stateless startup — otherwise the daemon refuses to (re)start on container restart
rm -rf /var/run/pulse /var/lib/pulse /root/.config/pulse
cp /etc/pulse/* ~/.config/pulse/

pulseaudio -D --exit-idle-time=-1

# virtual speaker: the SDK renders audio "out" into this sink, and you read it
# back from the sink's monitor as if it were a microphone
pactl load-module module-null-sink sink_name=SpeakerOutput
pactl set-default-sink SpeakerOutput
pactl set-default-source SpeakerOutput.monitor

mkdir ~/.config
echo -e "[General]\nsystem.audio.type=default" > ~/.config/zoomus.conf
```

The headless sample's `entry.sh` runs an equivalent sequence in **system mode**
(`pulseaudio -D --exit-idle-time=-1 --system --disallow-exit`, plus `usermod -G
pulse-access,audio root`) — functionally the same null-sink trick, packaged
differently for a container that also rebuilds source on each start. Either variant
works; system mode is slightly more resilient to being invoked multiple times in one
container lifetime.

The core idea in one sentence: **`SpeakerOutput` is a fake speaker; `SpeakerOutput.monitor`
is what that fake speaker "hears," which PulseAudio exposes as a fake microphone** — so
whatever Zoom plays out gets captured back in, with zero physical hardware.

<a id="zoomus-conf"></a>
## The `zoomus.conf` requirement

Without a soundcard, the SDK will not pick the virtual PulseAudio device unless you
also drop a config file forcing it:

```ini
[General]
system.audio.type=default
```

...written to `~/.config/zoomus.conf`. Skip this and the SDK silently fails to find any
audio device even though PulseAudio is running correctly — a classic "the logs look
fine but no audio ever arrives" trap.

<a id="cmake"></a>
## CMake build

Real `CMakeLists.txt` from the headless sample — note the actual dependency set (this
is the ground truth for what you're linking against, useful when your own build fails
with an unresolved symbol):

```cmake
cmake_minimum_required(VERSION 3.22.1)
project(meeting_sdk_linux_sample VERSION 1.0.2)

set(CMAKE_CXX_STANDARD 20)
set(CMAKE_CXX_STANDARD_REQUIRED ON)
set(CMAKE_SYSTEM_NAME Linux)
set(CMAKE_SYSTEM_PROCESSOR x86_64)

set(ZOOM_SDK lib/zoomsdk)

find_package(CLI11 REQUIRED)
find_path(PICOJSON_INCLUDE_DIRS "picojson/picojson.h")
find_path(JWT_CPP_INCLUDE_DIRS "jwt-cpp/base.h")
find_package(X11 REQUIRED)
find_package(PkgConfig REQUIRED)
pkg_check_modules(deps REQUIRED IMPORTED_TARGET glib-2.0)
find_package(OpenCV REQUIRED)
find_package(OpenSSL REQUIRED)

include_directories(${ZOOM_SDK}/h)
link_directories(${ZOOM_SDK} ${ZOOM_SDK}/qt_libs/**)

add_executable(zoomsdk src/main.cpp src/Zoom.cpp src/Config.cpp
    src/events/AuthServiceEvent.cpp src/events/MeetingServiceEvent.cpp
    src/events/MeetingReminderEvent.cpp src/events/MeetingRecordingCtrlEvent.cpp
    src/raw_record/ZoomSDKAudioRawDataDelegate.cpp src/raw_record/ZoomSDKRendererDelegate.cpp
    src/raw_send/ZoomSDKVideoSource.cpp src/util/SocketServer.cpp)

target_link_libraries(zoomsdk PRIVATE meetingsdk OpenSSL::SSL OpenSSL::Crypto
    CLI11::CLI11 PkgConfig::deps ${OpenCV_LIBS} ${X11_LIBRARIES})
```

Dependencies come from `vcpkg.json` (`cli11`, `jwt-cpp`, `picojson`) resolved via the
`vcpkg` bootstrap staged in the Dockerfile's `deps` layer. `jwt-cpp` is what lets this
particular sample mint its own SDK Auth JWT client-side from a Client ID/Secret passed
in as CLI flags — see `auth-obf-zak-oauth.md` for why you'd want to move that
server-side in production instead of trusting the container with the secret.

<a id="entry-sh"></a>
## entry.sh — the container's actual run loop

Real `bin/entry.sh` from the headless sample — this **is** the container's PID-1 child
process (invoked by `tini`):

```bash
#!/usr/bin/env bash
BUILD=build
mkdir -p out

setup-pulseaudio() {
  if [[ ! -d /var/run/dbus ]]; then
    mkdir -p /var/run/dbus
    dbus-uuidgen > /var/lib/dbus/machine-id
    dbus-daemon --config-file=/usr/share/dbus-1/system.conf --print-address
  fi
  usermod -G pulse-access,audio root
  rm -rf /var/run/pulse /var/lib/pulse /root/.config/pulse/
  mkdir -p ~/.config/pulse/ && cp -r /etc/pulse/* "$_"
  pulseaudio -D --exit-idle-time=-1 --system --disallow-exit
  pactl load-module module-null-sink sink_name=SpeakerOutput
  pactl set-default-sink SpeakerOutput
  pactl set-default-source SpeakerOutput.monitor
  echo -e "[General]\nsystem.audio.type=default" > ~/.config/zoomus.conf
}

build() {
  [[ ! -d "$BUILD" ]] && { cmake -B "$BUILD" -S . --preset debug || exit; npm --prefix=client install; }
  LIB="lib/zoomsdk/libmeetingsdk.so"
  [[ ! -f "${LIB}.1" ]] && cp "$LIB"{,.1}   # the SDK expects a .so.1 symlink target
  setup-pulseaudio &> /dev/null || exit;
  cmake --build "$BUILD"
}

run() {
    export QT_LOGGING_RULES="*.debug=false;*.warning=false"
    exec ./"$BUILD"/zoomsdk
}

build && run
exit $?
```

Two details worth internalizing: the `libmeetingsdk.so.1` copy works around the SDK
shipping only an unversioned `.so` while the dynamic linker looks for a versioned
`SONAME`; and `QT_LOGGING_RULES` silences Qt's own debug/warning spam (the SDK links
Qt internally for its UI layer even though nothing renders visibly here).

<a id="compose"></a>
## docker-compose.yaml

```yaml
services:
  zoomsdk: &zoomsdk
    build: ./
    platform: linux/amd64
    volumes:
     - .:/tmp/meeting-sdk-linux-sample
    ports:
      - "3000:3000"
```

Port `3000` is the sample's own local control socket (`src/util/SocketServer.cpp`,
compiled into the `zoomsdk` binary) — not a Zoom-mandated port. Repurpose or drop it
per your own control-plane design; nothing about the SDK itself requires exposing a
TCP port.

<a id="cli"></a>
## CLI / config.toml reference

From `Config.cpp` (CLI11-based; every flag also settable via `config.toml`, loaded with
`--config config.toml`):

| Flag | Purpose |
|---|---|
| `-m, --meeting-id` | Meeting number |
| `-p, --password` | Meeting password |
| `-n, --display-name` | Bot's display name in the roster |
| `-z, --zak` | ZAK token |
| `-b, --on-behalf` | OBF token |
| `-t, --join-token` | App-privilege / local-recording token (recording privilege, not identity) |
| `-u, --join-url` | Join URL (alternative to `-m`/`-p`) |
| `--host` | Zoom domain override (defaults to `zoom.us`) |
| `--client-id` / `--client-secret` | **Required** — used to mint the SDK Auth JWT |
| `-s, --start` | Start a meeting instead of joining one |
| `raw-record-audio -f/-d/-s/-t` | Output PCM file/dir, `-s` split per-participant files, `-t` transcribe |
| `raw-record-video -f/-d` | Output YUV file/dir |

The raw-recording sample's older `config.txt` format is flatter (`meeting_number`,
`token`, `meeting_password`, `recording_token`, `onBehalfOf_Token`, `GetVideoRawData`,
`GetAudioRawData` as string booleans) — functionally the same fields, different
serialization; don't mix the two config styles in one deployment.

<a id="multi-distro"></a>
## Multi-distro alternates

The raw-recording sample also ships `Dockerfile-Centos8/`, `Dockerfile-Centos9/`, and
`Dockerfile-ol8/` variants alongside `Dockerfile-Ubuntu/`, each producing an
`msdk-6.6.10-on-<distro>-compact` image with the same PulseAudio/ALSA/X11 shape adapted
to `yum`/`dnf` package names. Reach for these only if your fleet's base image is
already RHEL-family for unrelated reasons — there's no functional advantage over Ubuntu
for this workload.

<a id="footprint"></a>
## Resource footprint and sizing

- **One meeting per container, full stop.** The SDK is a single-meeting stateful
  client — there is no multi-tenant mode. Each container carries a full Zoom client +
  Xvfb-equivalent GL context + PulseAudio daemon, so budget accordingly: this is much
  heavier per unit than a lightweight WebSocket consumer (compare against RTMS in
  `rtms-websocket-streaming.md` for the scale-out alternative).
- Fleet orchestration (queueing, autoscaling by concurrent-meeting count, crash
  isolation, graceful drain) is intentionally out of scope for this skill — see
  `meeting-bot-orchestration-devops`.

<a id="gotchas"></a>
## Gotchas

- **SDK binary isn't in git** — first-time clone-and-build always needs the manual
  Marketplace download step; automate it in your image-build pipeline so it isn't a
  human step in CI.
- **`platform: linux/amd64` is load-bearing**, not a leftover default — the SDK has no
  ARM build.
- **Missing `zoomus.conf` fails silently** — no error, just no audio, because the SDK
  simply doesn't discover the virtual device.
- **Stateless PulseAudio cleanup on every start** (`rm -rf /var/run/pulse
  /var/lib/pulse`) is required, not optional — a container that restarts without this
  step can leave the PulseAudio daemon refusing to (re)bind.
- **`libmeetingsdk.so.1` symlink** — if your own build script skips this, you'll see a
  dynamic-linker failure that looks unrelated to audio/video at all.

<a id="docs"></a>
## Official docs

- Headless Linux sample — https://github.com/zoom/meetingsdk-headless-linux-sample
- Linux raw-recording sample — https://github.com/zoom/meetingsdk-linux-raw-recording-sample
- Meeting SDK for Linux docs — https://developers.zoom.us/docs/meeting-sdk/linux/
- Getting Meeting SDK credentials — https://developers.zoom.us/docs/meeting-sdk/developer-accounts/
