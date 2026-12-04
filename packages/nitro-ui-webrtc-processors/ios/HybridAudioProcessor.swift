internal import Foundation
public import NitroModules

public final class HybridAudioProcessor: HybridAudioProcessorSpec {
  private static let lock = NSLock()
  private static var activeFilters: [String: AudioFilterType] = [:]

  public static func setFilter(
    trackId: String,
    filter: AudioFilterType,
    intensity: Double?
  ) throws {
    lock.lock()
    if filter == .none {
      activeFilters.removeValue(forKey: trackId)
    } else {
      activeFilters[trackId] = filter
    }
    lock.unlock()

    if filter == .none {
      registerAudioBlock(trackId: trackId, block: nil)
      return
    }

    let clamped = max(0.0, min(1.0, intensity ?? 0.75))
    var prevInput: Float = 0
    var prevOutput: Float = 0
    var phase: Double = 0

    let block: @convention(block) (UnsafeMutablePointer<Int16>, Int32, Int32, Int32) -> Void = {
      samples, frameCount, sampleRate, channels in
      let total = Int(frameCount) * max(1, Int(channels))
      guard total > 0 else { return }

      switch filter {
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
        // 1st-order RC high-pass filter cutting low-frequency rumble (120Hz - 350Hz).
        let cutoff = 120.0 + clamped * 230.0
        let dt = 1.0 / Double(max(8000, Int(sampleRate)))
        let rc = 1.0 / (2.0 * Double.pi * cutoff)
        let alpha = Float(rc / (rc + dt))
        for i in 0..<total {
          let x = Float(samples[i])
          let y = alpha * (prevOutput + x - prevInput)
          prevInput = x
          prevOutput = y
          samples[i] = Int16(max(-32768, min(32767, Int(y))))
        }

      case .gainBoost:
        let gain = Float(1.0 + clamped * 2.2)
        for i in 0..<total {
          let normalized = (Float(samples[i]) / 32768.0) * gain
          let softClipped = tanh(normalized)
          samples[i] = Int16(max(-32768, min(32767, Int(softClipped * 32767.0))))
        }

      case .voiceClarity:
        // Subtle high-pass + presence pre-emphasis + soft limiter.
        let alpha: Float = 0.88
        let boost = Float(1.0 + clamped * 0.55)
        for i in 0..<total {
          let x = Float(samples[i])
          let hp = alpha * (prevOutput + x - prevInput)
          prevInput = x
          prevOutput = hp
          let emphasized = tanh(((x * 0.65 + hp * 0.35) / 32768.0) * boost)
          samples[i] = Int16(max(-32768, min(32767, Int(emphasized * 32767.0))))
        }

      case .robot:
        // Ring modulation carrier (55Hz - 140Hz) for recognizable robotic vocal effect.
        let modFreq = 55.0 + clamped * 85.0
        let inc = (2.0 * Double.pi * modFreq) / Double(max(8000, Int(sampleRate)))
        let ch = max(1, Int(channels))
        for f in 0..<Int(frameCount) {
          let carrier = Float(sin(phase))
          phase += inc
          if phase > 2.0 * Double.pi { phase -= 2.0 * Double.pi }
          for c in 0..<ch {
            let idx = f * ch + c
            let out = Float(samples[idx]) * carrier
            samples[idx] = Int16(max(-32768, min(32767, Int(out))))
          }
        }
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
