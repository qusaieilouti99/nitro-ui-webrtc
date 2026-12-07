#pragma once

#include <NitroWebRTCNoiseSuppression/HybridNoiseSuppressorSpec.hpp>
#include <NitroWebRTCSPI/NitroWebRTCSPI.h>

#include <cstddef>
#include <cstdint>
#include <memory>
#include <optional>

namespace margelo::nitro::webrtcns {

class HybridNoiseSuppressor final : public HybridNoiseSuppressorSpec {
public:
  struct SuppressorCore;

  explicit HybridNoiseSuppressor(const std::optional<NoiseSuppressionConfig>& config);
  ~HybridNoiseSuppressor() override;

  NoiseSuppressionBackend getBackend() override;
  bool getIsReady() override;
  bool getEnabled() override;
  void setEnabled(bool enabled) override;
  double getAttenuationLimitDb() override;
  void setAttenuationLimitDb(double attenuationLimitDb) override;
  double getPostFilterBeta() override;
  void setPostFilterBeta(double postFilterBeta) override;

  int64_t getNativeAudioBridgeHandle() override;
  ArrayBuffer processFrame(const ArrayBuffer& pcmFloat32) override;
  NoiseSuppressionStats getStats() override;
  void resetStats() override;

  void dispose() override;
  size_t getExternalMemorySize() noexcept override;

  /**
   * Direct access to the ABI-stable `NitroAudioBridge` (`NWA1`) struct for native C++ tests.
   * Returns `nullptr` after `dispose()`.
   */
  const NitroAudioBridge* getAudioBridgeForTesting() const noexcept;

private:
  std::shared_ptr<SuppressorCore> _core;
};

} // namespace margelo::nitro::webrtcns
