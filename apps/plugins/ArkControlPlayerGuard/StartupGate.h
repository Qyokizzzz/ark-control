#pragma once

#include <atomic>
#include <cstdint>
#include <utility>

namespace Guard {
class StartupGate {
public:
  template <typename Install>
  bool InstallWhenReady(bool ready, std::uint32_t thread, Install&& install) {
    if (!ready || !thread || started_) return false;
    started_ = true;
    std::forward<Install>(install)();
    activeThread_.store(thread, std::memory_order_release);
    return true;
  }

  bool ActiveOn(std::uint32_t thread) const noexcept {
    return thread != 0 && activeThread_.load(std::memory_order_acquire) == thread;
  }

  bool Stop() noexcept {
    activeThread_.store(0, std::memory_order_release);
    return std::exchange(started_, false);
  }

private:
  bool started_{};
  std::atomic<std::uint32_t> activeThread_{};
};
}
