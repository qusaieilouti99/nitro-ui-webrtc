#pragma once

#include <cstddef>
#include <cstdint>
#include <string_view>

namespace margelo::nitro {

constexpr uint64_t hashString(std::string_view sv) noexcept {
  uint64_t h = 14695981039346656037ULL;
  for (char c : sv) {
    h ^= static_cast<uint8_t>(c);
    h *= 1099511628211ULL;
  }
  return h;
}

constexpr uint64_t hashString(const char* str, size_t len) noexcept {
  return hashString(std::string_view(str, len));
}

} // namespace margelo::nitro
