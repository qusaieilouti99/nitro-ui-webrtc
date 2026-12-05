internal import Foundation
public import NitroModules

public final class HybridAudioProcessor: HybridAudioProcessorSpec {
  private static let maxChannels = 8
  private static let lock = NSLock()
  private static var activeFilters: [String: AudioFilterType] = [:]

  /// Fixed-capacity per-channel DSP state mutated solely on the real-time audio render thread
  /// (zero heap allocations and zero locks inside the audio callback).
  private final class ChannelDspState {
    var prevInput: (Float, Float, Float, Float, Float, Float, Float, Float) = (0, 0, 0, 0, 0, 0, 0, 0)
    var prevOutput: (Float, Float, Float, Float, Float, Float, Float, Float) = (0, 0, 0, 0, 0, 0, 0, 0)
    var phase: Double = 0
  }

  /// Default Chromium builds do not route outbound microphone PCM through in-place
  /// `CustomProcessing` hooks; returns `false` until linked with a patched engine.
  public static var isInPlaceAudioProcessingSupported: Bool {
    return false
  }

  public static func setFilter(
    trackId: String,
    filter: AudioFilterType,
    intensity: Double?
  ) throws {
    if filter == .none {
      try clearFilter(trackId: trackId)
      return
    }

    lock.lock()
    activeFilters[trackId] = filter
    lock.unlock()

    // Capture immutable parameter snapshot + pre-allocated per-channel state so the
    // real-time audio callback runs completely lock-free and allocation-free.
    let activeFilter = filter
    let clamped = max(0.0, min(1.0, intensity ?? 0.75))
    let state = ChannelDspState()

    let block: @convention(block) (UnsafeMutablePointer<Int16>, Int32, Int32, Int32) -> Void = {
      samples, frameCount, sampleRate, channels in
      let frames = Int(frameCount)
      let ch = max(1, Int(channels))
      let total = frames * ch
      guard total > 0 else { return }

      let trackedCh = min(ch, maxChannels)
      let safeRate = Double(max(8000, Int(sampleRate)))

      switch activeFilter {
      case .none:
        return

      case .noiseGate:
        var sumSq: Double = 0
        for i in 0..<total {
          let s = Double(samples[i]) / 32768.0
          sumSq += s * s
        }
        let rms = sqrt(sumSq / Double(total))
        let threshold = 0.015 + clamped * 0.08
        if rms < threshold {
          let atten: Float = 0.08
          for i in 0..<total {
            samples[i] = Int16(max(-32768, min(32767, Int(Float(samples[i]) * atten))))
          }
        }

      case .highPass:
        // Per-channel 1st-order RC high-pass filter cutting low-frequency rumble (120Hz - 350Hz).
        let cutoff = 120.0 + clamped * 230.0
        let dt = 1.0 / safeRate
        let rc = 1.0 / (2.0 * Double.pi * cutoff)
        let alpha = Float(rc / (rc + dt))
        withUnsafeMutableBytes(of: &state.prevInput) { prevInRaw in
          withUnsafeMutableBytes(of: &state.prevOutput) { prevOutRaw in
            let prevIn = prevInRaw.bindMemory(to: Float.self)
            let prevOut = prevOutRaw.bindMemory(to: Float.self)
            for f in 0..<frames {
              let base = f * ch
              for c in 0..<trackedCh {
                let idx = base + c
                let x = Float(samples[idx])
                let y = alpha * (prevOut[c] + x - prevIn[c])
                prevIn[c] = x
                prevOut[c] = y
                samples[idx] = Int16(max(-32768, min(32767, Int(y))))
              }
            }
          }
        }

      case .gainBoost:
        let gain = Float(1.0 + clamped * 2.2)
        for i in 0..<total {
          let normalized = (Float(samples[i]) / 32768.0) * gain
          let softClipped = tanh(normalized)
          samples[i] = Int16(max(-32768, min(32767, Int(softClipped * 32767.0))))
        }

      case .voiceClarity:
        // Per-channel high-pass + presence pre-emphasis + soft limiter.
        let alpha: Float = 0.88
        let boost = Float(1.0 + clamped * 0.55)
        withUnsafeMutableBytes(of: &state.prevInput) { prevInRaw in
          withUnsafeMutableBytes(of: &state.prevOutput) { prevOutRaw in
            let prevIn = prevInRaw.bindMemory(to: Float.self)
            let prevOut = prevOutRaw.bindMemory(to: Float.self)
            for f in 0..<frames {
              let base = f * ch
              for c in 0..<trackedCh {
                let idx = base + c
                let x = Float(samples[idx])
                let hp = alpha * (prevOut[c] + x - prevIn[c])
                prevIn[c] = x
                prevOut[c] = hp
                let emphasized = tanh(((x * 0.65 + hp * 0.35) / 32768.0) * boost)
                samples[idx] = Int16(max(-32768, min(32767, Int(emphasized * 32767.0))))
              }
            }
          }
        }

      case .robot:
        // Ring modulation carrier (55Hz - 140Hz) synced across channels per frame.
        let modFreq = 55.0 + clamped * 85.0
        let inc = (2.0 * Double.pi * modFreq) / safeRate
        var phase = state.phase
        for f in 0..<frames {
          let carrier = Float(sin(phase))
          phase += inc
          if phase > 2.0 * Double.pi { phase -= 2.0 * Double.pi }
          let base = f * ch
          for c in 0..<ch {
            let idx = base + c
            let out = Float(samples[idx]) * carrier
            samples[idx] = Int16(max(-32768, min(32767, Int(out))))
          }
        }
        state.phase = phase
      }
    }

    registerAudioBlock(trackId: trackId, block: block)
  }

  public static func clearFilter(trackId: String) throws {
    lock.lock()
    activeFilters.removeValue(forKey: trackId)
    lock.unlock()
    registerAudioBlock(trackId: trackId, block: nil)
  }

  public static func getActiveFilter(trackId: String) throws -> AudioFilterType {
    lock.lock()
    defer { lock.unlock() }
    return activeFilters[trackId] ?? .none
  }

  private static func registerAudioBlock(
    trackId: String,
    block: (@convention(block) (UnsafeMutablePointer<Int16>, Int32, Int32, Int32) -> Void)?
  ) {
    guard let registryClass = NSClassFromString("NitroWebRTCTrackRegistry") as? NSObject.Type else {
      return
    }
    let selector = NSSelectorFromString("setAudioProcessorForTrackId:block:")
    guard registryClass.responds(to: selector) else { return }
    let blockObj: AnyObject? = block.map { unsafeBitCast($0, to: AnyObject.self) }
    _ = registryClass.perform(selector, with: trackId, with: blockObj)
  }
}
