#pragma once

#include <chrono>
#include <condition_variable>
#include <filesystem>
#include <fstream>
#include <memory>
#include <mutex>
#include <optional>
#include <stdexcept>
#include <string>
#include <thread>

namespace ArkControl {
// A single replaceable result. The game thread never waits for a read or parse.
template<class Config>
class ConfigWatcher {
  std::mutex mutex_;
  std::unique_ptr<Config> pending_;
  std::jthread worker_;

public:
  template<class Parse, class Report>
  void Start(std::filesystem::path path, size_t limit, Parse parse, Report report,
             std::chrono::milliseconds interval = std::chrono::seconds(3)) {
    if (worker_.joinable()) return;
    worker_ = std::jthread([this, path = std::move(path), limit, parse, report, interval]
                           (std::stop_token stop) mutable {
      std::condition_variable_any wake;
      std::mutex waitMutex;
      std::unique_lock waitLock(waitMutex);
      std::optional<std::string> previous;
      bool first = true;
      while (!stop.stop_requested()) {
        try {
          std::optional<std::string> contents;
          if (std::filesystem::is_regular_file(path)) {
            std::ifstream input(path, std::ios::binary);
            if (!input) throw std::runtime_error("configuration open failed");
            auto& text = contents.emplace(limit + 1, '\0');
            input.read(text.data(), static_cast<std::streamsize>(text.size()));
            if (input.bad() || !input.eof()) throw std::runtime_error("configuration read failed or oversized");
            text.resize(static_cast<size_t>(input.gcount()));
          }
          if (first || contents != previous) {
            previous = std::move(contents);
            first = false;
            auto next = std::make_unique<Config>(parse(previous));
            std::lock_guard lock(mutex_);
            pending_.swap(next);
          }
        } catch (...) { report(); }
        wake.wait_for(waitLock, stop, interval, [] { return false; });
      }
    });
  }

  std::unique_ptr<Config> Take() {
    std::unique_lock lock(mutex_, std::try_to_lock);
    return lock ? std::move(pending_) : nullptr;
  }

  void Stop() {
    if (worker_.joinable()) {
      worker_.request_stop();
      worker_.join();
    }
    pending_.reset();
  }
};
}
