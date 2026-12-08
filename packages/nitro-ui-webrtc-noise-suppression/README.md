# nitro-ui-webrtc-noise-suppression

Neural noise suppression for [`nitro-ui-webrtc`](https://www.npmjs.com/package/nitro-ui-webrtc) calls. It runs [DeepFilterNet3](https://github.com/Rikorose/DeepFilterNet) on your microphone audio inside Chromium's audio pipeline, after echo cancellation and before the encoder.

![stability: experimental](https://img.shields.io/badge/stability-experimental-f59e0b.svg)
[![license: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](https://github.com/qusaieilouti99/nitro-ui-webrtc/blob/main/LICENSE)

> **Stability: Experimental.** The API may change in any release.

Chromium's built-in suppressor is classic signal processing. It handles a steady fan well and struggles with keyboards, dogs, dishes and a busy café. A neural model handles those. Running it after echo cancellation means the model never has to tell your voice from the far end's.

## How it is linked

Everything works out of the box on iOS and Android:

| Component | How your build gets it | Runtime check |
| --- | --- | --- |
| Chromium audio bridge hooks (`NWA1`) | Included in `nitro-ui-webrtc` engine release `159.8154.2` | `AudioSession.isNativeAudioProcessingSupported()` is `true` |
| DeepFilterNet3 static library (`libdf.a`) | Downloaded and SHA-256 verified automatically on first build from release `deepfilternet-0.5.7-dfn3.1` (SwiftPM on iOS, Gradle on Android), with the default ~8 MB `DeepFilterNet3_onnx` model embedded | `suppressor.isReady` is `true` and `suppressor.backend` is `NoiseSuppressionBackend.DEEP_FILTER_NET_3` |

If you disable the neural backend at build time or build against a custom engine without `NWA1` hooks, the package still compiles cleanly, `backend` is `NoiseSuppressionBackend.UNAVAILABLE`, `isReady` is `false`, and `attachNoiseSuppressor()` throws. Nothing pretends to suppress noise.

## Installation

```bash
bun add nitro-ui-webrtc nitro-ui-webrtc-noise-suppression
bun run nitro-ui prepare
```

| Peer dependency | Version |
| --- | --- |
| `nitro-ui-webrtc` | `>=0.1.0 <1.0.0` |
| `nitro-core` | `>=1.0.0-alpha.0` |

iOS 16.0 or newer.

## Example

```ts
import { AudioSession, MediaDevices } from 'nitro-ui-webrtc'
import {
  NoiseSuppressor,
  attachNoiseSuppressor,
  isNativeNoiseSuppressionSupported,
} from 'nitro-ui-webrtc-noise-suppression'

// Keep echo cancellation. Turn Chromium's own suppressor off,
// so speech is not processed twice.
const { audioTrack } = await MediaDevices.getUserMedia({
  enableAudio: true,
  audio: { echoCancellation: true, noiseSuppression: false, autoGainControl: true },
})

const suppressor = new NoiseSuppressor({ attenuationLimitDb: 80 })

if (isNativeNoiseSuppressionSupported(AudioSession) && suppressor.isReady) {
  const attachment = attachNoiseSuppressor(AudioSession, suppressor)

  // Bypass and resume during a call. No renegotiation, no detach.
  suppressor.enabled = false
  suppressor.enabled = true

  // When the call ends. Detach first, then dispose.
  attachment.detach()
  suppressor.dispose()
}
```

The suppressor is not tied to a track. It processes whatever the microphone captures for as long as it is attached.

### Tuning

| Setting | Range | Default | What it does |
| --- | --- | --- | --- |
| `attenuationLimitDb` | `0` to `100` | `100` | The most the model may reduce noise, in dB. `12` to `24` keeps some room tone. `60` and up gives silence between words. |
| `postFilterBeta` | `0` to `0.05` | `0.02` | Strength of DeepFilterNet's post-filter. Higher values remove slightly more high-frequency noise. |

Both can be set in the constructor or changed on a live suppressor. Values outside the range are clamped.

### Checking that it works

```ts
const stats = suppressor.getStats()
// { processedFrames, bypassedFrames, errorFrames, lastLocalSnrDb, averageProcessTimeUs }
```

During a call, `processedFrames` should rise by about 100 per second. If `bypassedFrames` rises instead, the suppressor is disabled or the audio is not in a format it accepts. See [Limits](#limits). `averageProcessTimeUs` is the time spent per 10 ms frame, so it must stay well under `10000`.

## Custom models, offline builds and opting out

You do not need to install Rust or compile anything for the default setup. If you want the low-latency (`ll`) model, an offline/local artifact, or a stub build without the neural backend:

### Overrides

| Platform | Local binary override | Opt out (stub build) |
| --- | --- | --- |
| iOS (SwiftPM) | Place at `apple/DeepFilterNet.xcframework` or set `NITRO_DEEPFILTERNET_XCFRAMEWORK_PATH=/path/to/DeepFilterNet.xcframework` | `NITRO_DEEPFILTERNET_DISABLE=1` |
| Android (Gradle) | Pass `-PnitroDeepFilterNetLibDir=/path/to/android-libs` (or unpack into `android/libs/<abi>/libdf.a`) | `-PnitroDeepFilterNetDisabled=true` |

On Android, Gradle caches the downloaded archive under `<gradle user home>/caches/nitro-ui-webrtc-noise-suppression/` and reuses it in `--offline` mode after one online build.

### Building the library from source

Run the script that ships in this package:

```bash
# Needs Rust and Python 3. iOS needs a Mac. Android needs ANDROID_NDK_HOME.
./scripts/build-deepfilternet.sh --platform all --model default ./out
```

| Output | Contents |
| --- | --- |
| `DeepFilterNet.xcframework.zip` | A static library for iOS devices (arm64) and the simulator (arm64, x86_64) |
| `deepfilternet-android-libs.tar.gz` | `libdf.a` for `arm64-v8a`, `armeabi-v7a` and `x86_64` |

Each archive comes with a `.sha256` file, and `BUILD_INFO.txt` names the upstream commit it was built from. The [`Build DeepFilterNet3 Native Binaries`](https://github.com/qusaieilouti99/nitro-ui-webrtc/blob/main/.github/workflows/build-deepfilternet.yml) workflow runs the same script and publishes both archives as a GitHub release tagged `deepfilternet-<version>`.

| `--model` | Embeds | Size | Choose it when |
| --- | --- | --- | --- |
| `default` | `DeepFilterNet3_onnx.tar.gz` | about 8 MB | You want the smaller binary. Used by the prebuilt release. |
| `ll` | `DeepFilterNet3_ll_onnx.tar.gz` | about 36 MB | You want the low-latency variant and can afford the size. |

To load a different model at runtime without rebuilding, pass `modelPath` with the path of a DeepFilterNet3 `.tar.gz` archive on the device. Without it, the suppressor uses the model embedded in the library.

## API summary

| Export | What it does |
| --- | --- |
| `new NoiseSuppressor(config?)` | Loads the model and registers an audio bridge for it. `config` takes `attenuationLimitDb`, `postFilterBeta` and `modelPath`. |
| `suppressor.backend` | `NoiseSuppressionBackend.DEEP_FILTER_NET_3` (`1`), or `NoiseSuppressionBackend.UNAVAILABLE` (`0`) when the library is not linked. |
| `suppressor.isReady` | `true` when the model loaded and the suppressor has not been disposed. |
| `suppressor.enabled` | Settable. `false` passes audio through untouched while staying attached. Defaults to `true`. |
| `suppressor.attenuationLimitDb`, `suppressor.postFilterBeta` | Settable. See [Tuning](#tuning). |
| `suppressor.getStats()`, `suppressor.resetStats()` | Frame counters, the last signal-to-noise estimate and the average time per frame. |
| `suppressor.processFrame(pcmFloat32)` | Runs one frame through the model and returns the result. For tests and benchmarks. Takes exactly 480 mono `float32` samples at 48 kHz, in the range `-1` to `1`. |
| `suppressor.getNativeAudioBridgeHandle()` | The opaque handle that `AudioSession.setNativeAudioBridge()` accepts. `0n` after `dispose()`. |
| `suppressor.dispose()` | Unregisters the handle and stops processing. |
| `attachNoiseSuppressor(AudioSession, suppressor)` | Attaches the suppressor to the engine and returns `{ suppressor, detach() }`. Throws when the engine has no hooks, the model is not ready, or the suppressor was disposed. |
| `isNativeNoiseSuppressionSupported(AudioSession)` | Whether the engine has the audio bridge hooks. |

Types: `NoiseSuppressionConfig`, `NoiseSuppressionStats`, `NoiseSuppressorAttachment`, `AudioBridgeHost`.

## How it works

The suppressor is one C++20 implementation shared by iOS and Android. It fills in a `NitroAudioBridge`, the plain C struct the engine calls for every 10 ms of captured audio, and registers it with `NitroWebRTCSPI`. JavaScript only ever holds an opaque handle. Audio never crosses into JavaScript.

```
microphone → echo cancellation and Chromium's capture processing → NoiseSuppressor → Opus encoder → network
```

The engine runs audio plugins as an ordered chain of stages, and the suppressor sits at the `DENOISE` stage. A plugin at a later stage is not replaced by it and is not denoised by it. Screen audio from [`nitro-ui-webrtc-screen`](https://www.npmjs.com/package/nitro-ui-webrtc-screen) is mixed in at the `MIX` stage, after the suppressor, so shared music is not treated as noise.

The bridge is described in the [plugin guide](https://github.com/qusaieilouti99/nitro-ui-webrtc/blob/main/docs/PLUGINS.md#audio-processing-bridge), and you can use it to write a different audio processor.

## On-device benchmarks

Measured in Release builds with the default embedded `DeepFilterNet3_onnx` model (10 ms frames at 48 kHz mono; frame budget is 10,000 µs):

| Device | Offline `processFrame()` (300 frames) | Real-time factor | Live 2-phone call (with Video Studio + E2EE) |
| --- | --- | --- | --- |
| iPhone 15 (iOS 27.2.1) | 391 µs / frame (0.39 ms) | 25.6× | ~1,380 µs / frame (1.38 ms) |
| Galaxy S24 Ultra (Android) | 579 µs / frame (0.58 ms) | 17.3× | ~2,800 µs / frame (2.80 ms) |

## Limits

- **Supported sample rates: 8, 16, 24, 32 and 48 kHz (10 ms frames, mono or stereo).** 48 kHz runs directly through DeepFilterNet3 with zero resampling overhead. Bluetooth HFP and wideband rates (8, 16, 24, 32 kHz) are automatically resampled in-place to and from 48 kHz using a zero-allocation linear-phase FIR filter (~10–30 µs and ~1 ms latency) so Bluetooth headsets work out of the box. Only non-standard sample rates or non-10 ms frame sizes pass through untouched and increment `bypassedFrames`.
- **One bridge through `setNativeAudioBridge()` at a time.** The suppressor attaches with `AudioSession.setNativeAudioBridge()`, which fills a single stage of the engine's audio chain: `default`, at `DENOISE`. Attaching a suppressor replaces whatever another JavaScript caller put there, and `detach()` clears that stage even if something else has taken it since. Plugins that attach their own native stage, such as screen audio in `nitro-ui-webrtc-screen`, are not affected and keep running.
- **It runs on the audio thread.** A frame that takes longer than 10 ms to process causes audible glitches. Watch `averageProcessTimeUs` on your slowest target device.
- **It adds delay.** The model looks ahead, so the processed audio is slightly later than the input. The `ll` model reduces this.
- **`processFrame()` is synchronous on the JS thread.** It uses its own lazily allocated offline model state so it does not disturb a live call, but calling it still runs inference synchronously on the caller's thread and adds a separate model instance in memory.
- **`dispose()` while attached stops processing but keeps memory.** The engine holds the model until you call `detach()`. Detach first.
- **It makes the app bigger.** The library and the embedded model are linked into your binary on every ABI you ship.

## Learn more

- [Plugin guide](https://github.com/qusaieilouti99/nitro-ui-webrtc/blob/main/docs/PLUGINS.md)
- [Troubleshooting](https://github.com/qusaieilouti99/nitro-ui-webrtc/blob/main/docs/TROUBLESHOOTING.md#noise-suppression)
- [Architecture](https://github.com/qusaieilouti99/nitro-ui-webrtc/blob/main/ARCHITECTURE.md)
- [Engine](https://github.com/qusaieilouti99/nitro-ui-webrtc/blob/main/engine/README.md)
- [Changelog](https://github.com/qusaieilouti99/nitro-ui-webrtc/blob/main/packages/nitro-ui-webrtc-noise-suppression/CHANGELOG.md)

## License

MIT. DeepFilterNet is a separate project, dual-licensed under MIT and Apache-2.0. If you ship its library and model, include its license notice with your app.
