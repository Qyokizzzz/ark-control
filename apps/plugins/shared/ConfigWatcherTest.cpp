#include "ConfigWatcher.h"

#include <atomic>
#include <process.h>

using namespace std::chrono_literals;

template<class Predicate>
bool WaitFor(Predicate done) {
  const auto end = std::chrono::steady_clock::now() + 3s;
  do {
    if (done()) return true;
    std::this_thread::sleep_for(2ms);
  } while (std::chrono::steady_clock::now() < end);
  return false;
}

int main() {
  const auto path = std::filesystem::current_path() / ("config-watch-" + std::to_string(_getpid()));
  // Match the host agent: a reader can only observe complete files.
  const auto replace = [&](const char* value) {
    auto tmp = path;
    tmp += ".tmp";
    std::ofstream(tmp) << value;
    return WaitFor([&] {
      std::error_code ec;
      std::filesystem::rename(tmp, path, ec);
      return !ec;
    });
  };
  std::atomic<int> errors{};
  std::atomic<int> reads{};
  const auto gameThread = std::this_thread::get_id();
  ArkControl::ConfigWatcher<std::string> watcher;
  const auto start = [&] {
    watcher.Start(path, 8, [&](const std::optional<std::string>& text) {
      if (std::this_thread::get_id() == gameThread) throw std::runtime_error("wrong thread");
      ++reads;
      if (text == "bad") throw std::runtime_error("invalid");
      return text.value_or("default");
    }, [&] { ++errors; }, 10ms);
  };
  const auto received = [&](std::string expected) {
    return WaitFor([&] { auto result = watcher.Take(); return result && *result == expected; });
  };
  start();
  if (!received("default")) return 1;
  if (!replace("12345678")) return 12;
  if (!received("12345678")) return 2;
  std::this_thread::sleep_for(50ms);
  if (reads != 2 || watcher.Take()) return 3;
  if (!replace("bad")) return 14;
  if (!WaitFor([&] { return errors >= 1; }) || watcher.Take()) return 4;
  if (!replace("123456789")) return 15;
  if (!WaitFor([&] { return errors >= 2; }) || watcher.Take()) return 5;
  if (!replace("ok")) return 16;
  if (!received("ok")) return 6;
  if (!WaitFor([&] {
        std::error_code ec;
        return std::filesystem::remove(path, ec);
      })) return 17;
  if (!received("default")) return 7;
  watcher.Stop();
  start();
  if (!received("default")) return 8;
  watcher.Stop();
}
