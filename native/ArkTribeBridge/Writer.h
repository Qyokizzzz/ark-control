#pragma once

#include <chrono>
#include <condition_variable>
#include <cstdint>
#include <filesystem>
#include <list>
#include <mutex>
#include <optional>
#include <string>
#include <thread>
#include <vector>

namespace Bridge {
using Clock = std::chrono::system_clock;

struct Event {
  int tribeId;
  std::string tribeName;
  std::string text;
  Clock::time_point occurredAt;
  std::uint64_t sequence{};
};
struct Player {
  std::uint64_t steamId;
  std::string name;
  std::string address;
};
struct Snapshot {
  Clock::time_point sampledAt;
  std::vector<Player> players;
};

// Only owned values cross the thread boundary. Limits include the in-flight batch.
class Writer {
 public:
  static constexpr size_t eventLimit = 4096;
  static constexpr size_t byteLimit = 4 * 1024 * 1024;
  Writer(std::filesystem::path events, std::filesystem::path players);
  ~Writer();
  bool Publish(Event event);
  void Publish(Snapshot snapshot);

 private:
  void Run() noexcept;
  const std::filesystem::path eventsPath_;
  const std::filesystem::path playersPath_;
  const std::string bootId_;
  std::mutex mutex_;
  std::condition_variable wake_;
  bool stopping_{};
  std::list<Event> events_;
  std::optional<Snapshot> latest_;
  std::uint64_t sequence_{};
  size_t count_{}, bytes_{}, dropped_{};
  std::thread worker_;
};
}
