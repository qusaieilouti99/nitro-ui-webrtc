# Contributing

Thanks for helping. This guide covers how to build the repository, how to test a change, and how a release goes out.

Read [ARCHITECTURE.md](./ARCHITECTURE.md) first if your change touches native code. It explains which thread runs what, and that shapes most review feedback.

## What you need

| Tool | Version |
| --- | --- |
| [Bun](https://bun.sh) | 1.4.2 (what CI uses) |
| Xcode | A Swift 6.4 toolchain, required by NitroUI `0.3.0` |
| Android | JDK 17, platform `android-36`, build tools `36.0.0`, NDK `29.0.14206865`, CMake `3.22.1` |
| For the C++ tests | `clang++` with C++20, and OpenSSL 3 |

You only need the Android or iOS toolchain for the platform you are changing.

## Repository layout

```
packages/
  nitro-ui-webrtc/              core, and the plugin SPI in spi/
  nitro-ui-webrtc-view/         <RTCVideoView />
  nitro-ui-webrtc-web-compat/   browser-style API, TypeScript only
  nitro-ui-webrtc-processors/   camera filters
  nitro-ui-webrtc-screen/       screen sharing
  nitro-ui-webrtc-e2ee/         SFrame encryption, C++20
apps/example/                   the demo app and the on-device tests
docs/                           guides
engine/                         notes on the Chromium binary
scripts/build-release-notes.ts  builds the GitHub Release body
```

It is a Bun workspace. Shared dependency versions live in the `catalog` in the root `package.json`.

## Set up

```bash
bun install
bun run prepare:example
```

`prepare:example` runs `nitro-ui prepare` in `apps/example`, which links every package in this repository into the example's iOS and Android projects.

## Everyday commands

Run these from the repository root.

| Command | What it does |
| --- | --- |
| `bun run specs` | Regenerates Nitrogen bindings for every package |
| `bun run typecheck` | Type-checks every package, the example app, and the tests |
| `bun run test` | Runs the JavaScript unit tests with `bun test` |
| `bun run example:ios` | Builds and runs the example on iOS |
| `bun run example:android` | Builds and runs the example on Android |
| `bun run example:start` | Starts only the bundler |
| `bun run example:signaling` | Starts the two-phone signaling server on port 9090 |
| `bun run harness:ios` | Runs the on-device test suite on iOS |
| `bun run harness:android` | Runs the on-device test suite on Android |
| `bun run changeset` | Records a change for the next release |
| `bun run release:notes` | Prints the release notes that would be published |

## Changing a native API

The TypeScript spec is the source of truth for every native object.

1. Edit the spec in `packages/<package>/src/specs/*.nitro.ts`.
2. Run `bun run specs`. Nitrogen rewrites `packages/<package>/nitrogen/generated/`.
3. Implement the change in Swift (`ios/`), Kotlin (`android/`) or C++ (`cpp/`).
4. Commit the generated files together with your change.

CI regenerates the bindings and fails if the result differs from what is checked in:

```bash
bun run specs
test -z "$(git status --porcelain packages/*/nitrogen)"
```

A few rules that reviewers will check:

- **Nothing slow on the main thread.** NitroUI runs JavaScript on the UI thread. A synchronous method must return cached state or hand off. Anything that waits on the engine returns a promise and does its work on the signaling, capture, audio or render queue.
- **Getters are cached.** State such as `connectionState` is updated by native observers and read without touching the engine.
- **Clean up twice.** Release native resources in `close()` or `stop()`, and again when the object is collected, so a forgotten call does not leak.
- **Count it.** If you add a long-lived native object, make it show up in `WebRTCDebug.getStats()`.
- **Plugins use the SPI.** Only the core links Chromium. A plugin that needs something new from the engine gets it through `NitroWebRTCSPI`. See the [plugin guide](./docs/PLUGINS.md).

## Tests

There are three layers. Run the ones that match your change.

### 1. JavaScript unit tests

```bash
bun run test
```

These cover logic that does not need a device: simulcast and codec helpers, the browser-style API, the encrypted DataChannel wrapper, and the example's call logic. They live in `packages/*/test` and `apps/example/test`.

### 2. On-device tests with `nitro-ui-harness`

```bash
bun run harness:ios
bun run harness:android
```

These run inside the example app on a simulator, emulator or device, against the real engine. They live in `apps/example/__tests__`:

| File | Covers |
| --- | --- |
| `webrtc.harness.tsx` | Loopback peer connections, text and binary DataChannels, events delivered before a listener attaches, encrypted DataChannels with ratchet and tamper checks, attaching and detaching native frame cryptors, mounting and unmounting `<RTCVideoView />` without leaking, object identity, audio session and device queries |
| `web-compat.harness.tsx` | The browser-style API end to end |
| `perf.harness.tsx` | Peer connection construction time, how long `createOffer()` holds the main thread, DataChannel throughput, and SFrame encrypt and decrypt throughput |

If you change native behavior, add or extend a harness test. A loopback between two peer connections in one process is usually enough.

### 3. C++ tests for the E2EE core

The cryptography in `nitro-ui-webrtc-e2ee` is tested on the host, outside any app, under sanitizers. From the repository root on macOS:

```bash
OPENSSL_PREFIX="$(brew --prefix openssl@3)"
OPENSSL_FLAGS="-I$OPENSSL_PREFIX/include -L$OPENSSL_PREFIX/lib -lcrypto"

# Primitives and published vectors, under ASan and UBSan
clang++ -std=c++20 -O2 -Wall -Wextra -Werror \
  -DNITRO_E2EE_USE_OPENSSL=1 \
  -fsanitize=address,undefined -fno-omit-frame-pointer \
  -Ipackages/nitro-ui-webrtc-e2ee/cpp/include \
  -Ipackages/nitro-ui-webrtc/spi/c/include \
  packages/nitro-ui-webrtc-e2ee/cpp/SFrameCrypto.cpp \
  packages/nitro-ui-webrtc-e2ee/test/cpp/sframe_crypto_test.cpp \
  $OPENSSL_FLAGS -o /tmp/sframe_crypto_test
/tmp/sframe_crypto_test
```

On Linux, use `OPENSSL_FLAGS="-lcrypto"` with the OpenSSL development package installed.

| Test | Covers |
| --- | --- |
| `sframe_crypto_test.cpp` | AES-GCM against NIST SP 800-38D, SHA-256 and SHA-512 against FIPS 180-4, HMAC against RFC 4231, HKDF against RFC 5869, and SFrame against the RFC 9605 Appendix C vectors |
| `frame_cryptor_integration_test.cpp` | The full frame cryptor: replay windows, ratcheting, counters, key lifetimes and the native bridges |

CI runs both on Linux and macOS under AddressSanitizer and UndefinedBehaviorSanitizer, runs the integration test again under ThreadSanitizer, and runs the vectors once more on macOS against the Apple CryptoKit backend. The exact commands for the integration test and the other configurations are in [`.github/workflows/ci.yml`](./.github/workflows/ci.yml).

If you change anything under `packages/nitro-ui-webrtc-e2ee/cpp`, run these before you open a pull request. A change to the cryptography needs a test vector or a failing case that it fixes.

## What CI checks

Every pull request runs:

1. `bun install --frozen-lockfile`
2. Bindings are up to date (`bun run specs` leaves no diff)
3. `bun run typecheck`
4. `bun run test`
5. `bun run prepare:example`
6. The C++ E2EE tests under ASan, UBSan and TSan
7. An Android debug and release build of the example, which also exercises R8 with the shipped keep rules
8. An iOS simulator build of the example

## Documentation

Docs are part of the change. If you add, rename or remove an API:

- Update the README of the package it lives in. Package READMEs are shown on npm by themselves, so link to this repository with absolute `https://github.com/qusaieilouti99/nitro-ui-webrtc/blob/main/...` URLs.
- Update the guide in `docs/` that covers it.
- Describe the library as it is now. History belongs in the changelog, not in the README.
- State limits plainly. If something works on one platform only, say so next to the API.

## Releases

Releases use [Changesets](https://github.com/changesets/changesets). Each package has its own version and its own `CHANGELOG.md`.

### In your pull request

```bash
bun run changeset
```

Pick the packages you changed and the bump for each, and write one or two sentences for the people who use the package. Commit the file it creates in `.changeset/`.

While the packages are `0.x`, use a **minor** bump for a breaking change and a **patch** bump for everything else.

### Cutting a release

1. Apply the pending changesets. This bumps versions and writes each package's changelog:

   ```bash
   bun run version-packages
   ```

2. Preview the release body and check that it reads well:

   ```bash
   bun run release:notes
   ```

   The script reads the section for each package's current version from its `CHANGELOG.md`, so every version needs a `## <version>` heading with `###` subsections under it.

3. Add the same highlights to the root [`CHANGELOG.md`](./CHANGELOG.md).
4. Commit, merge to `main`, then tag that commit and push the tag:

   ```bash
   git tag v0.1.0
   git push origin v0.1.0
   ```

The release workflow takes it from there. It re-runs the checks, confirms the tag is on `main`, publishes each package to npm in dependency order with provenance, skips any version that is already published, and creates a GitHub Release whose body is the output of `scripts/build-release-notes.ts`.

A tag with a hyphen, such as `v0.2.0-beta.1`, is published under the `next` dist-tag instead of `latest`. The workflow can also be started by hand with a dry-run option that packs and previews without publishing.

### Updating the engine

The Chromium version is pinned in two places, which must change together:

- `packages/nitro-ui-webrtc/Package.swift`: the version range of the XCFramework package
- `packages/nitro-ui-webrtc/android/build.gradle`: `nitroWebRtcVersion` and `nitroWebRtcSha256`

After changing them, update the milestone in the docs, run the on-device suite on both platforms, and record the change with a changeset on `nitro-ui-webrtc`. See [`engine/README.md`](./engine/README.md).

## Reporting a problem

Open an issue with:

- The package versions, and the output of `WebRTCDebug.getStats()`
- The platform, OS version and device, and whether it is a simulator or emulator
- The smallest code that shows the problem

For a suspected security problem in `nitro-ui-webrtc-e2ee`, please do not post the details in a public issue. Report it privately using [GitHub's private vulnerability reporting](https://github.com/qusaieilouti99/nitro-ui-webrtc/security/advisories/new).

## License

By contributing you agree that your contribution is licensed under the [MIT License](./LICENSE).
