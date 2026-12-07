#pragma once
#include <optional>

namespace margelo::nitro {
inline int doubleToInt(double value) { return static_cast<int>(value); }
inline std::optional<int> tryDoubleToInt(double value) { return static_cast<int>(value); }
} // namespace margelo::nitro
