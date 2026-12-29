#pragma once

#include <json.hpp>
#include <array>
#include <atomic>
#include <chrono>
#include <condition_variable>
#include <cstdint>
#include <filesystem>
#include <memory>
#include <mutex>
#include <optional>
#include <string>
#include <thread>
#include <vector>

namespace Shop {
using nlohmann::json;
bool WriteRecord(const std::filesystem::path& path, const json& value);
using Clock = std::chrono::steady_clock;

struct Outcome {
  const char* state;
  const char* reason;
};

// The worker owns the request until Ready. Only a game-thread claim can move it
// to Processing. After Finish the worker may retry the receipt, never delivery.
struct Order {
  enum class Stage { New, Waiting, Ready, Processing, Finalizing, Done };
  Order(std::string id, std::uint64_t steam, bool purchase, Clock::time_point deadline, json request);
  const std::string id;
  const std::uint64_t steam;
  const bool purchase;
  const Clock::time_point deadline;
  const json request;
  json reply;
  bool rejected{};
  bool attempted{};
  void Finish(std::optional<Outcome> result) noexcept;

 private:
  friend class Orders;
  std::optional<Outcome> receipt;
  std::atomic<Stage> stage{Stage::New};
};

using Ticket = std::shared_ptr<Order>;
class Orders {
 public:
  static constexpr size_t capacity = 300;
  static constexpr size_t tickLimit = 12;
  explicit Orders(std::filesystem::path directory);
  ~Orders();
  bool Submit(std::string id, std::uint64_t steam, bool purchase, Clock::time_point deadline, json request);
  std::array<Ticket, tickLimit> Claim();

 private:
  void Run() noexcept;
  void Advance(Order& order, bool stop);
  const std::filesystem::path directory_;
  std::mutex mutex_;
  std::condition_variable wake_;
  bool stopping_{};
  std::vector<Ticket> pending_;
  std::thread worker_;
};
}
