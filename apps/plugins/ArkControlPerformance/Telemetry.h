#pragma once

#include <algorithm>
#include <array>
#include <chrono>
#include <cstdint>
#include <optional>

namespace Performance {
using Clock = std::chrono::steady_clock;
using Milliseconds = std::chrono::duration<double, std::milli>;

struct CpuReading {
  std::uint32_t threadId{};
  std::optional<std::uint64_t> thread100ns, process100ns;
};

inline std::optional<double> Utilization(std::optional<std::uint64_t> first,
    std::optional<std::uint64_t> last, double elapsedMs) {
  if (!first || !last || *last < *first || elapsedMs <= 0) return {};
  return static_cast<double>(*last - *first) / (100.0 * elapsedMs);
}

struct Scope {
  std::uint64_t calls{};
  double totalMs{}, maxMs{}, selfMs{};

  void Add(double ms, double children = 0) noexcept {
    ++calls;
    totalMs += ms;
    selfMs += std::max(0.0, ms - children);
    maxMs = std::max(maxMs, ms);
  }
};

struct Timings {
  std::optional<Scope> gameMode, gameState, saveWorld;
  std::optional<Scope> dino, ai, dinoTarget, turret, door, crop, structureWake;
  std::optional<Scope> structureNet, movementNet, dinoWake;
  std::optional<Scope> search, fire, trace;
};

struct TurretWindow {
  double peakMs{};
  std::uint64_t peakCalls{}, busyFrames{}, pausedScans{};
};

// Use exclusive times from the existing timer stack. DoFire can invoke a trace
// inside Tick. Summing their wall times would count that trace three times.
inline double TurretTime(const Timings& t) noexcept {
  const auto self = [](const std::optional<Scope>& v) { return v ? v->selfMs : 0.0; };
  return self(t.turret) + self(t.search) + self(t.fire) + self(t.trace);
}

class SurveyBudget {
  Clock::time_point resume{};
  double previousMs{};
  std::uint64_t previousCalls{};
  TurretWindow window;
 public:
  bool Pause(const Timings& t, Clock::time_point now) noexcept {
    const auto sum = TurretTime(t);
    const auto calls = t.fire ? t.fire->calls : 0;
    const auto elapsed = sum - previousMs;
    const auto fired = calls - previousCalls;
    previousMs = sum;
    previousCalls = calls;
    window.peakMs = std::max(window.peakMs, elapsed);
    window.peakCalls = std::max(window.peakCalls, fired);
    if (elapsed >= 4.0 || (fired >= 16 && elapsed >= 2.0)) {
      ++window.busyFrames;
      resume = now + std::chrono::milliseconds(250);
    }
    return now < resume;
  }
  void Deferred() noexcept { ++window.pausedScans; }
  TurretWindow Drain() noexcept {
    auto value = window;
    window = {};
    previousMs = 0;
    previousCalls = 0;
    return value;
  }
};

struct Cell {
  int x{}, y{};
  unsigned dinos{}, structures{}, turrets{};
};

struct Census {
  unsigned dinos{}, structures{}, turrets{}, scanned{}, unlocated{};
  std::array<Cell, 12> cells{};
  std::size_t count{};
  std::int64_t finishedAtMs{}, durationMs{};
  bool truncated{};
};

struct Sample {
  std::int64_t sampledAtMs{}, windowMs{};
  std::size_t frames{}, slowFrames{};
  double fps{}, avgMs{}, p95Ms{}, p99Ms{}, maxMs{};
  std::optional<double> threadCpuPercent, processCpuPercent;
  Timings scopes;
  TurretWindow turretWindow;
  std::optional<Census> census;
};

using Intervals = std::array<double, 8192>;

// A value-only copy crosses the thread boundary. Sorting may mutate this buffer.
struct FrameBatch {
  Sample sample;
  Intervals intervals{};
  void Capture(const Sample& source, const Intervals& data) noexcept {
    sample = source;
    std::copy_n(data.begin(), source.frames, intervals.begin());
  }
  void Analyze() noexcept {
    const auto frames = sample.frames;
    if (!frames) return;
    std::sort(intervals.begin(), intervals.begin() + frames);
    sample.p95Ms = intervals[(95 * frames - 1) / 100];
    sample.p99Ms = intervals[(99 * frames - 1) / 100];
    sample.maxMs = intervals[frames - 1];
    sample.slowFrames = std::count_if(intervals.begin(), intervals.begin() + frames,
        [](double duration) { return duration >= 100.0; });
  }
};

class Window {
 public:
  void Reset() noexcept { active = false; }
  const Intervals& Data() const noexcept { return intervals; }

  // Capture CPU only at boundaries. One monotonic clock read per tick, no heap allocation.
  template <typename CpuSource>
  std::optional<Sample> Tick(Clock::time_point now, CpuSource readCpu) {
    if (!active || now < previous || frames == intervals.size()) {
      Begin(now, readCpu());
      return {};
    }
    intervals[frames++] = Milliseconds(now - previous).count();
    previous = now;
    if (now - start < std::chrono::seconds(5)) return {};
    const auto cpu = readCpu();
    const double elapsed = Milliseconds(now - start).count();
    Sample sample{};
    sample.windowMs = std::chrono::round<std::chrono::milliseconds>(now - start).count();
    sample.frames = frames;
    sample.avgMs = elapsed / frames;
    sample.fps = 1000.0 * frames / elapsed;
    if (first.threadId == cpu.threadId) {
      sample.threadCpuPercent = Utilization(first.thread100ns, cpu.thread100ns, elapsed);
      if (sample.threadCpuPercent && *sample.threadCpuPercent > 100.0)
        sample.threadCpuPercent = 100.0; // Windows charges CPU time in discrete increments.
    }
    sample.processCpuPercent = Utilization(first.process100ns, cpu.process100ns, elapsed);
    Begin(now, cpu);
    return sample;
  }

 private:
  void Begin(Clock::time_point now, CpuReading cpu) {
    active = true;
    start = previous = now;
    frames = 0;
    first = cpu;
  }

  bool active{};
  Clock::time_point start{}, previous{};
  CpuReading first;
  Intervals intervals{};
  std::size_t frames{};
};

struct History {
  std::array<Sample, 6> windows{};
  std::size_t count{};

  void Append(const Sample& sample) noexcept {
    if (count == windows.size()) {
      std::move(windows.begin() + 1, windows.end(), windows.begin());
      --count;
    }
    windows[count++] = sample;
  }
};
}
