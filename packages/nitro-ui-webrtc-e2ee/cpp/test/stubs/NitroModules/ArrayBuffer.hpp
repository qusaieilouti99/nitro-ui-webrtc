#pragma once

#include <cstddef>
#include <cstdint>
#include <cstring>
#include <memory>
#include <vector>

namespace margelo::nitro {

class ArrayBuffer {
public:
  ArrayBuffer() = default;
  explicit ArrayBuffer(std::vector<uint8_t> bytes)
      : _buf(std::make_shared<std::vector<uint8_t>>(std::move(bytes))) {}

  static ArrayBuffer copy(const std::vector<uint8_t>& v) { return ArrayBuffer(v); }
  static ArrayBuffer copy(const uint8_t* ptr, size_t size) {
    if (!ptr || size == 0) return ArrayBuffer(std::vector<uint8_t>{});
    return ArrayBuffer(std::vector<uint8_t>(ptr, ptr + size));
  }
  static ArrayBuffer move(std::vector<uint8_t>&& v) { return ArrayBuffer(std::move(v)); }

  const uint8_t* data() const noexcept { return _buf ? _buf->data() : nullptr; }
  uint8_t* data() noexcept { return _buf ? _buf->data() : nullptr; }
  size_t size() const noexcept { return _buf ? _buf->size() : 0; }

private:
  std::shared_ptr<std::vector<uint8_t>> _buf;
};

} // namespace margelo::nitro
