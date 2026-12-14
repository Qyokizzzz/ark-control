#include "Snapshot.h"
#include <json.hpp>
#include <cmath>
#include <fstream>
#include <stdexcept>

using namespace Performance;
using namespace std::chrono_literals;

void Check(bool ok) {
  if (!ok) throw std::runtime_error("Performance test failed");
}

int main() {
  Window window;
  Clock::time_point time{};
  CpuReading cpu{7, 0, 0};
  int cpuReads = 0;
  auto read = [&] { ++cpuReads; return cpu; };
  Check(!window.Tick(time, read));
  // 95 * 45 ms, 4 * 100 ms, 1 * 325 ms = 5000 ms.
  for (int i = 0; i < 99; ++i) {
    time += i < 95 ? 45ms : 100ms;
    Check(!window.Tick(time, read));
  }
  cpu = {7, 25000000, 85000000};
  auto sample = window.Tick(time += 325ms, read);
  Check(sample && cpuReads == 2 && sample->windowMs == 5000 && sample->frames == 100);
  Check(sample->slowFrames == 5 && sample->avgMs == 50 && sample->fps == 20);
  Check(sample->p95Ms == 45 && sample->p99Ms == 100 && sample->maxMs == 325);
  Check(sample->threadCpuPercent == 50 && sample->processCpuPercent == 170);
  cpu = {8, 30000000, {}};
  auto stalled = window.Tick(time += 6000ms, read);
  Check(stalled && stalled->frames == 1 && stalled->maxMs == 6000 && stalled->slowFrames == 1);
  Check(!stalled->threadCpuPercent && !stalled->processCpuPercent);
  window.Reset();
  Check(!window.Tick(time += 10s, read));
  Check(!Utilization(500, 400, 1000));
  Check(ReadCpu().threadId == GetCurrentThreadId());

  History history;
  sample->scopes.saveWorld.emplace();
  sample->scopes.saveWorld->Add(12.5);
  sample->scopes.saveWorld->Add(21.5);
  for (int i = 1; i <= 8; ++i) {
    sample->sampledAtMs = 5000 * i;
    history.Append(*sample);
  }
  const auto path = std::filesystem::temp_directory_path() /
      ("ark-performance-test-" + std::to_string(GetCurrentProcessId()));
  Check(std::filesystem::create_directory(path));
  {
    SnapshotWriter writer(path);
    writer.Submit(history);
  }
  const auto file = path / "metrics.json";
  Check(std::filesystem::file_size(file) < 16384);
  auto row = nlohmann::json::parse(std::ifstream(file));
  Check(row.at("version") == 1 && row.at("pid") == GetCurrentProcessId());
  Check(row.at("sampledAtMs") == 40000 && row.at("previous").size() == 5);
  Check(row.at("previous").at(0).at("sampledAtMs") == 15000);
  Check(!row.at("previous").at(0).contains("previous"));
  auto save = row.at("scopes").at("saveWorld");
  Check(save.at("calls") == 2 && save.at("maxMs") == 21.5 && save.at("totalMs") == 34.0);
  Check(std::filesystem::remove(file) && std::filesystem::remove(path));
}
