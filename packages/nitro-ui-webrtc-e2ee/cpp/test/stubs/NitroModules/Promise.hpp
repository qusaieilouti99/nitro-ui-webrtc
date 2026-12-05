#pragma once

#include <exception>
#include <functional>
#include <optional>
#include <utility>

namespace margelo::nitro {

template <typename T>
class Promise {
public:
  static Promise<T> resolved(T value) {
    Promise<T> p;
    p._value = std::move(value);
    return p;
  }

  static Promise<T> rejected(std::exception_ptr err) {
    Promise<T> p;
    p._error = std::move(err);
    return p;
  }

  template <typename Fn>
  static Promise<T> async(Fn&& fn) {
    try {
      return resolved(fn());
    } catch (...) {
      return rejected(std::current_exception());
    }
  }

  T awaitValue() {
    if (_error) std::rethrow_exception(_error);
    return std::move(*_value);
  }

  bool isRejected() const noexcept { return static_cast<bool>(_error); }

private:
  std::optional<T> _value;
  std::exception_ptr _error;
};

} // namespace margelo::nitro
