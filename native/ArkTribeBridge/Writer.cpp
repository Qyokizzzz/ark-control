#include "Writer.h"

#include <Windows.h>
#include <json.hpp>
#include <cstdio>
#include <ctime>
#include <fstream>
#include <utility>

namespace Bridge {
namespace {
using nlohmann::json;

std::string Timestamp(Clock::time_point point) {
  const auto time = Clock::to_time_t(point);
  std::tm utc{};
  gmtime_s(&utc, &time);
  char text[24]{};
  std::strftime(text, sizeof(text), "%Y-%m-%dT%H:%M:%SZ", &utc);
  return text;
}

std::string Serialize(const json& value) {
  return value.dump(-1, ' ', false, json::error_handler_t::replace);
}

std::string Lines(const std::string& boot, const std::list<Event>& events) {
  std::string lines;
  for (const auto& event : events) {
    const auto tribeId = std::to_string(event.tribeId);
    lines += Serialize({{"sourceId", boot + ':' + std::to_string(event.sequence)},
        {"tribeId", tribeId}, {"tribeName", event.tribeName.empty() ? tribeId : event.tribeName},
        {"text", event.text}, {"occurredAt", Timestamp(event.occurredAt)}});
    lines.push_back('\n');
  }
  return lines;
}

// Resume at the first unwritten byte on a short append. Never reassign source IDs.
bool Append(const std::filesystem::path& path, const std::string& data, size_t& offset) {
  std::filesystem::create_directories(path.parent_path());
  const auto file = CreateFileW(path.c_str(), FILE_APPEND_DATA, FILE_SHARE_READ | FILE_SHARE_DELETE,
      nullptr, OPEN_ALWAYS, FILE_ATTRIBUTE_NORMAL, nullptr);
  if (file == INVALID_HANDLE_VALUE) return false;
  while (offset < data.size()) {
    DWORD written{};
    if (!WriteFile(file, data.data() + offset, static_cast<DWORD>(data.size() - offset), &written, nullptr)
        || !written) break;
    offset += written;
  }
  CloseHandle(file);
  return offset == data.size();
}

bool SavePlayers(const std::filesystem::path& path, const Snapshot& snapshot) {
  auto players = json::array();
  for (const auto& player : snapshot.players) {
    json entry{{"steamId", std::to_string(player.steamId)}, {"name", player.name}};
    const auto address = player.address.substr(0, player.address.find(':'));
    if (!address.empty()) entry["ip"] = address;
    players.push_back(std::move(entry));
  }
  const auto data = Serialize({{"sampledAt", Timestamp(snapshot.sampledAt)}, {"players", std::move(players)}});
  std::filesystem::create_directories(path.parent_path());
  auto temporary = path;
  temporary += L".tmp";
  std::ofstream out(temporary, std::ios::binary | std::ios::trunc);
  out << data;
  out.close();
  if (out && MoveFileExW(temporary.c_str(), path.c_str(), MOVEFILE_REPLACE_EXISTING | MOVEFILE_WRITE_THROUGH))
    return true;
  DeleteFileW(temporary.c_str());
  return false;
}
}

Writer::Writer(std::filesystem::path events, std::filesystem::path players)
    : eventsPath_(std::move(events)), playersPath_(std::move(players)),
      bootId_(Timestamp(Clock::now()) + ':' + std::to_string(GetCurrentProcessId()) + ':' +
          std::to_string(GetTickCount64())), worker_(&Writer::Run, this) {}

Writer::~Writer() {
  {
    std::lock_guard lock(mutex_);
    stopping_ = true;
  }
  wake_.notify_one();
  worker_.join();
}

bool Writer::Publish(Event event) {
  std::lock_guard lock(mutex_);
  const auto size = event.tribeName.size() + event.text.size();
  if (stopping_ || count_ >= eventLimit || size > byteLimit - bytes_) {
    ++dropped_;
    return false;
  }
  event.sequence = ++sequence_;
  events_.push_back(std::move(event));
  ++count_;
  bytes_ += size;
  return true;
}

void Writer::Publish(Snapshot snapshot) {
  std::optional<Snapshot> next(std::move(snapshot));
  std::lock_guard lock(mutex_);
  if (!stopping_) latest_.swap(next);
}

void Writer::Run() noexcept {
  try {
    std::list<Event> batch;
    std::optional<Snapshot> players;
    std::string lines;
    size_t offset{}, batchBytes{};
    bool reported{};
    for (;;) {
      bool stop;
      size_t dropped;
      std::optional<Snapshot> incoming;
      {
        std::unique_lock lock(mutex_);
        wake_.wait_for(lock, std::chrono::seconds(1), [this] { return stopping_; });
        stop = stopping_;
        if (batch.empty()) {
          batch.splice(batch.end(), events_);
          batchBytes = bytes_;
        }
        incoming.swap(latest_);
        dropped = std::exchange(dropped_, 0);
      }
      if (incoming) players = std::move(incoming);
      if (dropped) std::fprintf(stderr, "[ArkTribeBridge] queue full, dropped %zu events\n", dropped);
      if (!batch.empty()) {
        try {
          if (lines.empty()) lines = Lines(bootId_, batch);
          if (Append(eventsPath_, lines, offset)) {
            {
              std::lock_guard lock(mutex_);
              count_ -= batch.size();
              bytes_ -= batchBytes;
            }
            batch.clear();
            lines.clear();
            offset = 0;
          }
        } catch (...) { /* Keep this batch ahead of later events for retry. */ }
      }
      if (players) {
        try {
          if (SavePlayers(playersPath_, *players)) players.reset();
        } catch (...) { /* A newer snapshot can supersede this one. */ }
      }
      const bool failed = !batch.empty() || players.has_value();
      if (failed && (!reported || stop))
        std::fprintf(stderr, "[ArkTribeBridge] output unavailable%s\n", stop ? " during unload" : ", retrying");
      reported = failed;
      if (stop) {
        std::lock_guard lock(mutex_);
        if (!batch.empty() || events_.empty()) return;
      }
    }
  } catch (...) {
    std::fprintf(stderr, "[ArkTribeBridge] writer stopped unexpectedly\n");
  }
}
}
