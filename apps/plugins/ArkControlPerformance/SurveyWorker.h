#pragma once
#include "Density.h"
#include <Windows.h>
#include <atomic>
#include <stdexcept>
#include <utility>

namespace Performance {
// Single producer, one outstanding slice. The producer only touches rows when Idle.
// No pointers to UE objects, containers or strings are retained past the current tick.
class SurveyWorker {
 public:
  static constexpr int capacity = 768;
  SurveyWorker() : work(CreateThreadpoolWork(Run, this, nullptr)) {
    if (!work) throw std::runtime_error("Cannot create density worker");
  }
  SurveyWorker(const SurveyWorker&) = delete;
  SurveyWorker& operator=(const SurveyWorker&) = delete;
  ~SurveyWorker() {
    WaitForThreadpoolWorkCallbacks(work, FALSE);
    CloseThreadpoolWork(work);
  }
  bool Idle() const noexcept { return !busy.load(std::memory_order_acquire); }
  std::optional<Census> Take() noexcept { return std::exchange(result, std::nullopt); }
  void Begin(bool first) noexcept { reset = first; used = 0; }
  void Add(bool dino, bool turret, float x, float y) noexcept {
    if (used < capacity) rows[used++] = {x, y, dino, turret};
  }
  void Submit(int count, bool last, Clock::time_point start) noexcept {
    scanned = count;
    finalSlice = last;
    began = start;
    busy.store(true, std::memory_order_release);
    SubmitThreadpoolWork(work);
  }
 private:
  struct Object { float x, y; bool dino, turret; };
  std::array<Object, capacity> rows{};
  int used{}, scanned{};
  bool reset{}, finalSlice{};
  Clock::time_point began{};
  Density density;
  std::optional<Census> result;
  std::atomic<bool> busy{};
  PTP_WORK work{};
  static void CALLBACK Run(PTP_CALLBACK_INSTANCE, void* context, PTP_WORK) noexcept {
    auto& self = *static_cast<SurveyWorker*>(context);
    if (self.reset) self.density.Reset();
    for (int i = 0; i < self.used; ++i) {
      const auto& obj = self.rows[i];
      self.density.Record(obj.dino, obj.turret, obj.x, obj.y);
    }
    if (self.finalSlice) {
      auto& values = self.density.values;
      values.scanned = self.scanned;
      values.durationMs = std::chrono::duration_cast<std::chrono::milliseconds>(
          Clock::now() - self.began).count();
      values.finishedAtMs = std::chrono::duration_cast<std::chrono::milliseconds>(
          std::chrono::system_clock::now().time_since_epoch()).count();
      self.result = values;
    }
    self.busy.store(false, std::memory_order_release);
  }
};
}
