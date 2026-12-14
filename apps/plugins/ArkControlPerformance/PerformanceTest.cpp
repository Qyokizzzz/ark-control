#include "Snapshot.h"
#include "Density.h"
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
  auto density = std::make_unique<Density>();
  density->Reset();
  for (int n = 0; n < 80; ++n) density->Record(true, false, -2, 5050);
  for (int n = 0; n < 25; ++n) density->Record(false, true, n * 5000, 5050);
  Check(density->values.cells[0].x == -1 && density->values.cells[0].y == 1);
  Check(density->values.cells[0].dinos == 80 && density->values.turrets == 25);
  Check(density->values.count == 12 && density->values.structures == 25);
  density->Reset();
  density->Record(true, false, -2, 5050);
  Check(density->values.cells[0].dinos == 1 && density->values.count == 1);
  Scope parent;
  parent.Add(32, 10);
  Check(parent.selfMs == 22 && parent.totalMs == 32);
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
  sample->census = density->values;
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
  Check(row.at("census").at("cells").at(0).at(2) == 1);
  Check(save.at("calls") == 2 && save.at("maxMs") == 21.5 && save.at("totalMs") == 34.0);
  Check(std::filesystem::remove(file) && std::filesystem::remove(path));
}
