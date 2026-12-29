#include "Orders.h"

#include <Windows.h>
#include <algorithm>
#include <cstdio>
#include <fstream>
#include <utility>

namespace Shop {
namespace {
namespace fs = std::filesystem;
using Stage = Order::Stage;
}

bool WriteRecord(const fs::path& path, const json& value) {
  fs::create_directories(path.parent_path());
  auto temporary = path;
  temporary += L".tmp";
  std::ofstream stream(temporary, std::ios::binary | std::ios::trunc);
  stream << value.dump();
  stream.close();
  if (stream.good() && MoveFileExW(temporary.c_str(), path.c_str(),
      MOVEFILE_REPLACE_EXISTING | MOVEFILE_WRITE_THROUGH)) return true;
  DeleteFileW(temporary.c_str());
  return false;
}

Order::Order(std::string key, std::uint64_t player, bool buy, Clock::time_point until, json payload)
    : id(std::move(key)), steam(player), purchase(buy), deadline(until), request(std::move(payload)) {}

void Order::Finish(std::optional<Outcome> result) noexcept {
  if (stage.load() != Stage::Processing) return;
  if (purchase && !rejected) receipt = result;
  stage.store(Stage::Finalizing);
}

Orders::Orders(fs::path directory)
    : directory_(std::move(directory)), worker_(&Orders::Run, this) {}

Orders::~Orders() {
  {
    std::lock_guard lock(mutex_);
    stopping_ = true;
  }
  wake_.notify_one();
  worker_.join();
}

bool Orders::Submit(std::string id, std::uint64_t steam, bool purchase, Clock::time_point deadline, json request) {
  const auto job = std::make_shared<Order>(std::move(id), steam, purchase, deadline, std::move(request));
  std::lock_guard lock(mutex_);
  if (stopping_ || pending_.size() >= capacity) return false;
  for (const auto& other : pending_) {
    if (other->id == job->id || (other->steam == steam && other->stage.load() < Stage::Finalizing))
      return false;
  }
  pending_.push_back(job);
  return true;
}

std::array<Ticket, Orders::tickLimit> Orders::Claim() {
  std::array<Ticket, tickLimit> ready{};
  size_t count{};
  std::lock_guard lock(mutex_);
  for (const auto& order : pending_) {
    auto expected = Stage::Ready;
    if (!order->stage.compare_exchange_strong(expected, Stage::Processing)) continue;
    ready[count++] = order;
    if (count == ready.size()) break;
  }
  return ready;
}

void Orders::Advance(Order& order, bool stop) {
  const auto stage = order.stage.load();
  if (stage == Stage::Done || (!stop && (stage == Stage::Ready || stage == Stage::Processing))) return;
  const auto record = [&](const char* kind) { return directory_ / (order.id + "." + kind + ".json"); };
  if (stop && stage != Stage::Finalizing) {
    // No new request may leave during shutdown. The game callbacks are already removed.
    if (order.purchase && !order.rejected)
      order.receipt = order.attempted ? Outcome{"uncertain", "插件卸载前已尝试执行。"}
                                      : Outcome{"failed", "插件已卸载，未执行。"};
  } else if (stage == Stage::New) {
    try {
      order.rejected = Clock::now() >= order.deadline || !WriteRecord(record("request"), order.request);
    } catch (...) { order.rejected = true; }
    order.stage.store(order.rejected ? Stage::Ready : Stage::Waiting);
    return;
  } else if (stage == Stage::Waiting) {
    if (Clock::now() < order.deadline) {
      const auto path = record("reply");
      std::ifstream stream(path, std::ios::binary | std::ios::ate);
      if (!stream) return;
      const auto length = stream.tellg();
      if (length > 0 && length <= 65536) {
        stream.seekg(0);
        std::string text(static_cast<size_t>(length), '\0');
        if (!stream.read(text.data(), length)) return;
        auto reply = json::parse(text, nullptr, false);
        if (reply.is_object()) order.reply = std::move(reply);
      }
    }
    order.stage.store(Stage::Ready);
    return;
  }
  // Remove an unconsumed request before publishing a timeout/cancellation receipt.
  // A delayed agent must not take the request after it has consumed the receipt.
  std::error_code error;
  fs::remove(record("request"), error);
  if (error && !order.attempted && !order.rejected)
    throw std::runtime_error("cannot retire shop request");
  if (order.receipt) {
    const auto& result = *order.receipt;
    if (!WriteRecord(record("receipt"), {{"id", order.id}, {"steamId", std::to_string(order.steam)},
        {"outcome", result.state}, {"reason", result.reason}}))
      throw std::runtime_error("cannot persist shop receipt");
  }
  fs::remove(record("reply"), error);
  order.stage.store(Stage::Done);
}

void Orders::Run() noexcept {
  bool reported = false;
  for (;;) {
    std::array<Ticket, capacity> work{};
    bool stop;
    size_t count;
    {
      std::unique_lock lock(mutex_);
      wake_.wait_for(lock, std::chrono::milliseconds(500), [this] { return stopping_; });
      stop = stopping_;
      count = pending_.size();
      std::copy(pending_.begin(), pending_.end(), work.begin());
    }
    bool failed = false;
    for (size_t i = 0; i < count; ++i) {
      try { Advance(*work[i], stop); }
      catch (...) { failed = true; }
    }
    if (failed && (!reported || stop))
      std::fprintf(stderr, "[ArkControlPayments] order I/O failed%s\n", stop ? " during unload" : ", retrying");
    reported = failed;
    if (stop) return;
    std::lock_guard lock(mutex_);
    std::erase_if(pending_, [](const auto& job) { return job->stage.load() == Stage::Done; });
  }
}
}
