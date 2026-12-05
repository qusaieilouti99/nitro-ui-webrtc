#pragma once

#ifndef SWIFT_PRIVATE
#define SWIFT_PRIVATE
#endif

#ifndef SWIFT_NAME
#define SWIFT_NAME(x)
#endif

#ifndef CLOSED_ENUM
#define CLOSED_ENUM
#endif

namespace facebook::jsi {
class Runtime {};
class Value {
public:
  bool isString() const noexcept { return false; }
};
} // namespace facebook::jsi
