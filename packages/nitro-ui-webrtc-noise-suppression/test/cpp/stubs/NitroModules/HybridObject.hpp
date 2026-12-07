#pragma once
#include <cstddef>
#include <memory>

namespace margelo::nitro {

class HybridClass {};

class HybridObject {
public:
  struct Class {};
  virtual ~HybridObject() = default;
  virtual void dispose() {}
  virtual size_t getExternalMemorySize() noexcept { return 0; }

protected:
  virtual const std::shared_ptr<const HybridClass>& getHybridClass() {
    static const std::shared_ptr<const HybridClass> cls = std::make_shared<const HybridClass>();
    return cls;
  }
};

} // namespace margelo::nitro
