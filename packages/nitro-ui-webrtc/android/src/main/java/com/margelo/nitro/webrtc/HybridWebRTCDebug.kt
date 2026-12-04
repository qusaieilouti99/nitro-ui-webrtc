package com.margelo.nitro.webrtc

class HybridWebRTCDebug : HybridWebRTCDebugSpec() {
  companion object : HybridWebRTCDebugSpec.Companion {
    override fun getStats(): WebRTCDebugStats {
      return WebRTCEngine.debugSnapshot()
    }
  }
}
