# Contributing to `nitro-ui-webrtc`

Contributions, plugins, bug reports, and benchmarks are warmly welcome!

## Monorepo Layout

```text
packages/
├── nitro-ui-webrtc/            # Headless core engine, hooks, web-compat
├── nitro-ui-webrtc-view/       # Native <RTCVideoView />
├── nitro-ui-webrtc-e2ee/       # Shared C++20 SFrame AES-256-GCM + HKDF
├── nitro-ui-webrtc-processors/ # Pre-encode Metal & OpenGL ES 2.0 video filters + Audio DSP
└── nitro-ui-webrtc-screen/     # ReplayKit & Android 14+ MediaProjection screen capture
apps/
└── example/                    # NitroUI showcase app & LAN signaling server
engine/                         # Upstream Chromium WebRTC build scripts & E2EE patcher
```

## Development Workflow

```bash
# Install dependencies
bun install

# Regenerate Nitro v1 bindings after editing any *.nitro.ts spec
bun run specs

# Prepare native SwiftPM / Gradle autolinking for the example app
bun run prepare:example

# Verify TypeScript and unit tests across all packages
bun run typecheck
bun run test
```

## Engineering Guidelines

1. **Protect NitroUI's Main (UI) Thread:** Never run blocking WebRTC, camera, crypto, or image-processing work synchronously on the UI thread. Use dedicated native queues/executors returning Nitro `Promise<T>` and keep synchronous getters strictly O(1).
2. **Keep Chromium Upstream-Aligned:** Prefer upstream Chromium WebRTC (`engine/`) over proprietary SDKs, and keep custom patches minimal and ABI-stable.
3. **Keep Core Modular & Pluggable:** New optional features belong in companion plugins using our native extension hooks (see [`docs/PLUGINS.md`](./docs/PLUGINS.md)).
4. **Always Verify Both Platforms:** Changes to `.nitro.ts` specs must regenerate bindings (`bun run specs`) and compile cleanly for both iOS (Swift 6.4) and Android (Kotlin / NDK C++20).
