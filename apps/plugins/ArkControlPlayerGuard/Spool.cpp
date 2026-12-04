#include "Guard.h"

#include <algorithm>
#include <array>
#include <condition_variable>
#include <cstdio>
#include <deque>
#include <fstream>
#include <mutex>
#include <thread>

namespace Guard::Spool {
namespace {
constexpr std::array<const char*, 4> streams{"commands", "presence", "anomalies", "ballistics"};
constexpr std::array<size_t, 4> limits{256, 512, 2048, 4096};
constexpr size_t batchSize = 120;
constexpr size_t diskBatchLimit = 256;
std::array<std::deque<json>, streams.size()> queues;
std::mutex mutex;
std::condition_variable_any wake;
std::jthread writer;
std::filesystem::path outbox;
bool fullReported = false;
std::array<size_t, streams.size()> dropped{};

bool Save(size_t stream, const json& data) {
  const auto dir = outbox / streams[stream];
  std::filesystem::create_directories(dir);
  size_t queued = 0;
  for (const auto& file : std::filesystem::directory_iterator(dir)) {
    if (file.path().extension() == L".json" && ++queued >= diskBatchLimit) return false;
  }
  const auto epoch = std::chrono::duration_cast<std::chrono::milliseconds>(
      std::chrono::system_clock::now().time_since_epoch()).count();
  const auto name = std::to_string(epoch) + '-' + Id();
  const auto pending = dir / (name + ".tmp");
  const auto ready = dir / (name + ".json");
  {
    std::ofstream file(pending, std::ios::binary | std::ios::trunc);
    file << data.dump(-1, ' ', false, json::error_handler_t::replace);
    file.close();
    if (!file) {
      std::filesystem::remove(pending);
      return false;
    }
  }
  if (MoveFileExW(pending.c_str(), ready.c_str(), MOVEFILE_WRITE_THROUGH)) return true;
  std::filesystem::remove(pending);
  return false;
}

void Write(std::stop_token stop) {
  std::array<json, streams.size()> batches;
  auto reportAt = Clock::now();
  for (;;) {
    {
      std::unique_lock lock(mutex);
      wake.wait_for(lock, stop, std::chrono::milliseconds(700), [] { return !queues[0].empty(); });
      for (size_t i = 0; i < queues.size(); ++i) {
        if (!batches[i].empty() && batches[i].is_array()) continue;
        auto batch = json::array();
        auto& queue = queues[i];
        while (!queue.empty() && batch.size() < batchSize) {
          batch.push_back(std::move(queue.front()));
          queue.pop_front();
        }
        batches[i] = std::move(batch);
      }
    }
    bool failed = false;
    for (size_t i = 0; i < streams.size(); ++i) {
      if (batches[i].empty()) continue;
      try {
        if (Save(i, batches[i])) batches[i].clear();
        else failed = true;
      } catch (...) {
        failed = true;
      }
    }
    if (failed && !fullReported) Status("outbox-write", false);
    fullReported = failed;
    if (const auto now = Clock::now(); now >= reportAt || stop.stop_requested()) {
      std::array<size_t, streams.size()> totals{};
      {
        const std::scoped_lock lock(mutex);
        totals.swap(dropped);
        dropped.fill(0);
      }
      for (size_t i = 0; i < streams.size(); ++i)
        if (totals[i]) std::fprintf(stderr, "[ArkControlPlayerGuard] %s queue full; dropped %zu events\n", streams[i], totals[i]);
      reportAt = now + std::chrono::minutes(1);
    }
    if (stop.stop_requested()) {
      const std::scoped_lock lock(mutex);
      if (failed || std::all_of(queues.begin(), queues.end(), [](const auto& queue) { return queue.empty(); }))
        return;
    }
    if (failed) std::this_thread::sleep_for(std::chrono::milliseconds(800));
  }
}
}

void Start() {
  outbox = DataPath() / L"outbox";
  std::filesystem::create_directories(outbox);
  writer = std::jthread(Write);
}

void Stop() {
  if (!writer.joinable()) return;
  writer.request_stop();
  wake.notify_all();
  writer.join();
}

bool Publish(json entry, bool urgent) {
  if (!writer.joinable() || entry.is_null()) return false;
  const auto stream = entry.value("stream", "");
  const auto found = std::find(streams.begin(), streams.end(), stream);
  if (found == streams.end()) return false;
  const auto index = static_cast<size_t>(std::distance(streams.begin(), found));
  {
    const std::scoped_lock lock(mutex);
    if (queues[index].size() >= limits[index]) {
      ++dropped[index];
      return false;
    }
    queues[index].push_back(std::move(entry));
  }
  if (urgent) wake.notify_one();
  return true;
}
}
