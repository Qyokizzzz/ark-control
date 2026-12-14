#include "Snapshot.h"

#include <json.hpp>
#include <cstdio>
#include <stdexcept>

namespace Performance {
namespace {
using Json = nlohmann::json;

std::uint64_t Ticks(FILETIME t) {
  return (static_cast<std::uint64_t>(t.dwHighDateTime) << 32) | t.dwLowDateTime;
}

Json Encode(const Sample& sample) {
  Json row = {
      {"version", 1}, {"pid", GetCurrentProcessId()}, {"sampledAtMs", sample.sampledAtMs},
      {"windowMs", sample.windowMs}, {"frames", sample.frames}, {"fps", sample.fps},
      {"avgMs", sample.avgMs}, {"p95Ms", sample.p95Ms}, {"p99Ms", sample.p99Ms},
      {"maxMs", sample.maxMs}, {"slowFrames", sample.slowFrames},
      {"threadCpuPercent", nullptr}, {"processCpuPercent", nullptr}};
  if (sample.threadCpuPercent) row["threadCpuPercent"] = *sample.threadCpuPercent;
  if (sample.processCpuPercent) row["processCpuPercent"] = *sample.processCpuPercent;
  const auto add = [&](const char* key, const std::optional<Scope>& timing) {
    if (timing)
      row["scopes"][key] = {{"calls", timing->calls}, {"totalMs", timing->totalMs},
                            {"maxMs", timing->maxMs}, {"selfMs", timing->selfMs}};
  };
  add("gameMode", sample.scopes.gameMode);
  add("gameState", sample.scopes.gameState);
  add("saveWorld", sample.scopes.saveWorld);
  add("dino", sample.scopes.dino);
  add("ai", sample.scopes.ai);
  add("dinoTarget", sample.scopes.dinoTarget);
  add("turret", sample.scopes.turret);
  const auto& t = sample.scopes;
  if (t.turret || t.search || t.fire || t.trace) {
    const auto& w = sample.turretWindow;
    auto& work = row["turretWork"];
    work = {{"totalMs", TurretTime(t)}, {"peakMs", w.peakMs},
            {"busyFrames", w.busyFrames}, {"pausedScans", w.pausedScans}};
    if (t.fire) work["peakCalls"] = w.peakCalls;
    const auto part = [&](const char* name, const std::optional<Scope>& s) {
      if (s) work[name] = {{"calls", s->calls}, {"ms", s->selfMs}};
    };
    part("search", t.search);
    part("fire", t.fire);
    part("trace", t.trace);
  }
  add("door", sample.scopes.door);
  add("crop", sample.scopes.crop);
  add("structureWake", sample.scopes.structureWake);
  add("structureNet", sample.scopes.structureNet);
  add("movementNet", sample.scopes.movementNet);
  add("dinoWake", sample.scopes.dinoWake);
  if (sample.census) {
    const auto& c = *sample.census;
    Json cells = Json::array();
    for (std::size_t i = 0; i < c.count; ++i) {
      const auto& v = c.cells[i];
      cells.push_back({v.x, v.y, v.dinos, v.structures, v.turrets});
    }
    row["census"] = {{"dinos", c.dinos}, {"structures", c.structures},
        {"turrets", c.turrets}, {"scanned", c.scanned}, {"truncated", c.truncated},
        {"unlocated", c.unlocated}, {"finishedAtMs", c.finishedAtMs},
        {"durationMs", c.durationMs}, {"cells", cells}};
  }
  return row;
}
}

CpuReading ReadCpu() noexcept {
  CpuReading reading{GetCurrentThreadId()};
  FILETIME created{}, exited{}, kernel{}, user{};
  if (GetThreadTimes(GetCurrentThread(), &created, &exited, &kernel, &user))
    reading.thread100ns = Ticks(kernel) + Ticks(user);
  if (GetProcessTimes(GetCurrentProcess(), &created, &exited, &kernel, &user))
    reading.process100ns = Ticks(kernel) + Ticks(user);
  return reading;
}

SnapshotWriter::SnapshotWriter(const std::filesystem::path& directory)
    : pending(directory / L"metrics.json.tmp"), destination(directory / L"metrics.json") {
  work = CreateThreadpoolWork(Write, this, nullptr);
  if (!work) throw std::runtime_error("Windows thread pool unavailable");
}

SnapshotWriter::~SnapshotWriter() {
  WaitForThreadpoolWorkCallbacks(work, FALSE);
  CloseThreadpoolWork(work);
}

bool SnapshotWriter::Submit(const Sample& sample, const Intervals& intervals) noexcept {
  if (!sample.frames || sample.frames > intervals.size() || busy.test_and_set(std::memory_order_acquire)) return false;
  batch.Capture(sample, intervals);
  resetBatch = resetNext;
  resetNext = false;
  SubmitThreadpoolWork(work);
  return true;
}

void CALLBACK SnapshotWriter::Write(PTP_CALLBACK_INSTANCE, void* context, PTP_WORK) noexcept {
  auto& writer = *static_cast<SnapshotWriter*>(context);
  bool ok = false;
  try {
    writer.batch.Analyze();
    if (writer.resetBatch) writer.copy.count = 0;
    writer.copy.Append(writer.batch.sample);
    ok = writer.Save();
  } catch (...) {
    // Failed snapshots must not interrupt the game loop. Try again at the next boundary.
  }
  if (!ok && !writer.failed)
    std::fputs("[ArkControlPerformance] Failed to publish metrics.json. Will retry.\n", stderr);
  writer.failed = !ok;
  writer.busy.clear(std::memory_order_release);
}

bool SnapshotWriter::Save() const {
  auto result = Encode(copy.windows[copy.count - 1]);
  auto& previous = result["previous"] = Json::array();
  for (std::size_t i = 0; i + 1 < copy.count; ++i)
    previous.push_back(Encode(copy.windows[i]));
  auto bytes = result.dump();
  // A dense diagnostic window may weigh more than a standard one. Prefer newest data.
  while (bytes.size() > 16384 && !previous.empty()) {
    previous.erase(previous.begin());
    bytes = result.dump();
  }
  if (bytes.size() > 16384) return false;
  // Never truncate the visible snapshot or follow an existing temporary-file link.
  DeleteFileW(pending.c_str());
  const HANDLE file = CreateFileW(pending.c_str(), GENERIC_WRITE, 0, nullptr, CREATE_NEW,
      FILE_ATTRIBUTE_NORMAL, nullptr);
  if (file == INVALID_HANDLE_VALUE) return false;
  DWORD written{};
  const bool ok = WriteFile(file, bytes.data(), static_cast<DWORD>(bytes.size()), &written, nullptr)
      && written == bytes.size();
  if (CloseHandle(file) && ok &&
      MoveFileExW(pending.c_str(), destination.c_str(), MOVEFILE_REPLACE_EXISTING)) return true;
  DeleteFileW(pending.c_str());
  return false;
}
}
