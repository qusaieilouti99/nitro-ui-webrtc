#pragma once

#include <exception>
#include <future>
#include <utility>

namespace margelo::nitro {

template <typename T>
class Promise {
public:
  static Promise<T> resolved(T value) {
    std::promise<T> p;
    p.set_value(std::move(value));
    return Promise<T>(p.get_future().share());
  }

  static Promise<T> rejected(std::exception_ptr err) {
    std::promise<T> p;
    p.set_exception(std::move(err));
    return Promise<T>(p.get_future().share());
  }

  template <typename Fn>
  static Promise<T> async(Fn&& fn) {
    auto fut = std::async(std::launch::async, [f = std::forward<Fn>(fn)]() mutable -> T {
      return f();
    });
    return Promise<T>(fut.share());
  }

  T awaitValue() {
    return _future.get();
  }

  void wait() const {
    if (_future.valid()) {
      _future.wait();
    }
  }

  bool isRejected() const {
    if (!_future.valid()) return false;
    _future.wait();
    try {
      (void)_future.get();
      return false;
    } catch (...) {
      return true;
    }
  }

private:
  explicit Promise(std::shared_future<T> future) : _future(std::move(future)) {}

  std::shared_future<T> _future;
};

} // namespace margelo::nitro
