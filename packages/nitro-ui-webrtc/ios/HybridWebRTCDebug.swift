internal import NitroModules

final class HybridWebRTCDebug: HybridWebRTCDebugSpec {
  static func getStats() throws -> WebRTCDebugStats {
    return WebRTCEngine.shared.debugSnapshot()
  }
}
