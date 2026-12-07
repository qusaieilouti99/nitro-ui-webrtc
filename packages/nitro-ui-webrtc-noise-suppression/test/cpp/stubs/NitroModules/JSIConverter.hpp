#pragma once
#include <optional>
#include <string>

namespace facebook::jsi {
class Runtime {};
class Value {
public:
  bool isNumber() const { return false; }
  double asNumber() const { return 0.0; }
  double getNumber() const { return 0.0; }
  struct Str {
    std::string utf8(Runtime&) const { return ""; }
  };
  Str toString(Runtime&) const { return {}; }
};
} // namespace facebook::jsi

namespace margelo::nitro {
namespace jsi = facebook::jsi;
template <typename T>
struct JSIConverter {
  static T fromJSI(jsi::Runtime&, const jsi::Value&) { return T{}; }
  static jsi::Value toJSI(jsi::Runtime&, const T&) { return {}; }
  static bool canConvert(jsi::Runtime&, const jsi::Value&) { return false; }
};
} // namespace margelo::nitro
