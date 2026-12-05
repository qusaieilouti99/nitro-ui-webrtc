#pragma once

#include <NitroModules/NitroDefines.hpp>
#include <string>

namespace margelo::nitro {

namespace jsi = facebook::jsi;

template <typename T>
struct JSIConverter;

template <>
struct JSIConverter<std::string> final {
  static std::string fromJSI(jsi::Runtime&, const jsi::Value&) { return {}; }
  static jsi::Value toJSI(jsi::Runtime&, const std::string&) { return {}; }
  static bool canConvert(jsi::Runtime&, const jsi::Value&) { return false; }
};

} // namespace margelo::nitro
