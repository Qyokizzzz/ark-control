#pragma once

#include "Telemetry.h"
#include <Windows.h>
#include <atomic>
#include <filesystem>

namespace Performance {
CpuReading ReadCpu() noexcept;

// A single work item writes plain values, never engine pointers. Destroy outside DllMain.
class SnapshotWriter {
 public:
  explicit SnapshotWriter(const std::filesystem::path& directory);
  ~SnapshotWriter();
  SnapshotWriter(const SnapshotWriter&) = delete;
  SnapshotWriter& operator=(const SnapshotWriter&) = delete;
  void Reset() noexcept { resetNext = true; }
  bool Submit(const Sample& sample, const Intervals& intervals) noexcept;

 private:
  static void CALLBACK Write(PTP_CALLBACK_INSTANCE, void* context, PTP_WORK) noexcept;
  bool Save() const;
  std::filesystem::path pending, destination;
  History copy;
  FrameBatch batch;
  bool resetNext{}, resetBatch{};
  std::atomic_flag busy{};
  bool failed{};
  PTP_WORK work{};
};
}
