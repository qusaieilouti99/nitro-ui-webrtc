# nitro-ui-webrtc-noise-suppression

## Unreleased

First release. Experimental.

Neural noise suppression for `nitro-ui-webrtc` calls: DeepFilterNet3 on the microphone signal, after echo cancellation and before the encoder.

### Highlights

- **`NoiseSuppressor`.** One C++20 implementation for iOS and Android, with a live `enabled` switch, `attenuationLimitDb`, `postFilterBeta`, and `getStats()` for processed, bypassed and failed frames and the time spent per frame.
- **`attachNoiseSuppressor(AudioSession, suppressor)`.** Attaches the suppressor to the engine and returns a `detach()` handle. It can be attached and detached during a call.
- **Honest when it cannot run.** Without the DeepFilterNet3 library the package still builds, `backend` is `UNAVAILABLE`, `isReady` is `false`, and attaching throws.
- **Build tooling for the model.** `scripts/build-deepfilternet.sh` builds the DeepFilterNet3 library for iOS and Android with the default or the low-latency model embedded.

### Known limits

- Needs engine release `159.8154.2` for the audio bridge hooks. `nitro-ui-webrtc` still pins `159.8154.1`, where `AudioSession.isNativeAudioProcessingSupported()` returns `false`.
- The DeepFilterNet3 library is not on npm. You build it and add it to the package.
- Processes 48 kHz audio only. Capture at any other rate passes through untouched.
- One audio bridge can be attached per app.
