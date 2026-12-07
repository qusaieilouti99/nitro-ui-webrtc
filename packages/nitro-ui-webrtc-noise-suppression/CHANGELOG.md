# nitro-ui-webrtc-noise-suppression

## Unreleased

First release. Experimental.

Neural noise suppression for `nitro-ui-webrtc` calls: DeepFilterNet3 on the microphone signal, after echo cancellation and before the encoder.

### Highlights

- **`NoiseSuppressor`.** One C++20 implementation for iOS and Android, with a live `enabled` switch, `attenuationLimitDb`, `postFilterBeta`, and `getStats()` for processed, bypassed and failed frames and the time spent per frame.
- **`attachNoiseSuppressor(AudioSession, suppressor)`.** Attaches the suppressor to the engine and returns a `detach()` handle. It can be attached and detached during a call.
- **Prebuilt DeepFilterNet3 binaries auto-linked.** On first build, SwiftPM (iOS) and Gradle (Android) automatically download, SHA-256 verify and link release `deepfilternet-0.5.7-dfn3.1` with the default ~8 MB `DeepFilterNet3_onnx` model embedded.
- **Honest when disabled or unsupported.** With `NITRO_DEEPFILTERNET_DISABLE=1` / `-PnitroDeepFilterNetDisabled=true` or an older engine lacking `NWA1` hooks, the package still builds, `backend` is `UNAVAILABLE`, `isReady` is `false`, and attaching throws.
- **Build tooling for custom models.** `scripts/build-deepfilternet.sh` builds the DeepFilterNet3 library from source for iOS and Android with the `default` or low-latency (`ll`) model embedded.

### Known limits

- Processes 48 kHz audio only. Capture at any other rate passes through untouched.
- One audio bridge can be attached through `AudioSession.setNativeAudioBridge()` per app. The suppressor runs at the `DENOISE` stage of the engine's audio chain, so native plugins at other stages, such as screen audio, run alongside it.
