#include "GameSupport.h"

#include <algorithm>
#include <condition_variable>
#include <cstdio>
#include <deque>
#include <fstream>
#include <mutex>
#include <thread>
#include <vector>

namespace ArkControl::Spool {
namespace {
constexpr size_t batchSize = 120;
constexpr size_t diskBatchLimit = 256;
struct Queue {
  Stream stream;
  std::deque<json> pending;
  size_t dropped{};
};
std::vector<Queue> queues;
std::mutex mutex;
std::condition_variable_any wake;
std::jthread writer;
std::filesystem::path outbox;
std::string logName;

bool Save(std::string_view stream, const json& data) {
  const auto dir = outbox / stream;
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
  std::vector<json> batches(queues.size());
  bool fullReported = false;
  auto reportAt = Clock::now();
  for (;;) {
    {
      std::unique_lock lock(mutex);
      wake.wait_for(lock, stop, std::chrono::milliseconds(700), [] { return !queues.front().pending.empty(); });
      for (size_t i = 0; i < queues.size(); ++i) {
        if (!batches[i].empty()) continue;
        auto batch = json::array();
        auto& queue = queues[i].pending;
        while (!queue.empty() && batch.size() < batchSize) {
          batch.push_back(std::move(queue.front()));
          queue.pop_front();
        }
        batches[i] = std::move(batch);
      }
    }
    bool failed = false;
    for (size_t i = 0; i < queues.size(); ++i) {
      if (batches[i].empty()) continue;
      try {
        if (Save(queues[i].stream.name, batches[i])) batches[i].clear();
        else failed = true;
      } catch (...) {
        failed = true;
      }
    }
    if (failed && !fullReported) LogStatus(logName, "outbox-write", false);
    fullReported = failed;
    if (const auto now = Clock::now(); now >= reportAt || stop.stop_requested()) {
      for (auto& queue : queues) {
        size_t dropped;
        {
          std::scoped_lock lock(mutex);
          dropped = queue.dropped;
          queue.dropped = 0;
        }
        if (dropped) {
          std::fprintf(stderr, "[%s] %.*s queue full; dropped %zu events\n", logName.c_str(),
              static_cast<int>(queue.stream.name.size()), queue.stream.name.data(), dropped);
        }
      }
      reportAt = now + std::chrono::minutes(1);
    }
    if (stop.stop_requested()) {
      const std::scoped_lock lock(mutex);
      if (failed || std::all_of(queues.begin(), queues.end(), [](const auto& queue) { return queue.pending.empty(); }))
        return;
    }
    if (failed) std::this_thread::sleep_for(std::chrono::milliseconds(800));
  }
}

void Run(std::stop_token stop) noexcept {
  try { Write(stop); }
  catch (...) { LogStatus(logName, "outbox-worker", false); }
}
}

void Start(std::filesystem::path data, std::span<const Stream> streams, std::string_view plugin) {
  if (writer.joinable() || streams.empty()) return;
  outbox = data / L"outbox";
  logName = plugin;
  queues.clear();
  for (const auto& stream : streams) queues.push_back({stream});
  writer = std::jthread(Run);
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
  {
    const std::scoped_lock lock(mutex);
    const auto found = std::find_if(queues.begin(), queues.end(), [&](const auto& queue) {
      return queue.stream.name == stream;
    });
    if (found == queues.end()) return false;
    if (found->pending.size() >= found->stream.limit) {
      ++found->dropped;
      return false;
    }
    found->pending.push_back(std::move(entry));
  }
  if (urgent) wake.notify_one();
  return true;
}
}
