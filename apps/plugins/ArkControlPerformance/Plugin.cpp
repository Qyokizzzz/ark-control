#include <API/ARK/Ark.h>
#include "Snapshot.h"
#ifdef ARK_PERFORMANCE_DIAGNOSTIC
#include "Scopes.h"
#include "Survey.h"
#endif
#include <cstdio>
#include <stdexcept>

namespace {
using namespace Performance;
constexpr auto callbackId = L"ArkControlPerformance.Sample";

std::filesystem::path Directory() {
  HMODULE module{};
  static const char anchor{};
  std::wstring path(32768, L'\0');
  if (!GetModuleHandleExW(GET_MODULE_HANDLE_EX_FLAG_FROM_ADDRESS |
          GET_MODULE_HANDLE_EX_FLAG_UNCHANGED_REFCOUNT, reinterpret_cast<LPCWSTR>(&anchor), &module))
    throw std::runtime_error("Cannot locate plugin module");
  const auto length = GetModuleFileNameW(module, path.data(), static_cast<DWORD>(path.size()));
  if (!length || length >= path.size()) throw std::runtime_error("Cannot locate plugin path");
  path.resize(length);
  return std::filesystem::path(path).parent_path();
}

struct Monitor {
#ifdef ARK_PERFORMANCE_DIAGNOSTIC
  Survey survey;
#endif
  Window window;
  History history;
  SnapshotWriter writer{Directory()};
  bool ready{};
  bool faulted{};
};
Monitor* monitor{};

void OnTick(float) noexcept {
  if (!monitor || monitor->faulted) return;
  auto& active = *monitor;
  try {
    if (ArkApi::GetApiUtils().GetStatus() != ArkApi::ServerStatus::Ready) {
      active.window.Reset();
      active.history.count = 0;
#ifdef ARK_PERFORMANCE_DIAGNOSTIC
      active.survey.Reset();
#endif
      return;
    }
    if (!active.ready) {
#ifdef ARK_PERFORMANCE_DIAGNOSTIC
      Scopes::Start();
      std::fputs("[ArkControlPerformance] Diagnostic sampling ready.\n", stderr);
#else
      std::fputs("[ArkControlPerformance] Sampling ready.\n", stderr);
#endif
      active.ready = true;
    }
    auto sample = active.window.Tick(Clock::now(), ReadCpu);
#ifdef ARK_PERFORMANCE_DIAGNOSTIC
    active.survey.Step();
#endif
    if (!sample) return;
    sample->sampledAtMs = std::chrono::duration_cast<std::chrono::milliseconds>(
        std::chrono::system_clock::now().time_since_epoch()).count();
#ifdef ARK_PERFORMANCE_DIAGNOSTIC
    sample->scopes = Scopes::Drain();
    sample->census = active.survey.Latest(sample->sampledAtMs);
#endif
    active.history.Append(*sample);
    active.writer.Submit(active.history);
  } catch (...) {
    active.faulted = true;
    std::fputs("[ArkControlPerformance] Sampling stopped after an error.\n", stderr);
  }
}
}

extern "C" __declspec(dllexport) void Plugin_Init() {
  if (monitor) return;
  try {
    auto next = std::make_unique<Monitor>();
    ArkApi::GetCommands().AddOnTickCallback(callbackId, OnTick);
    monitor = next.release();
  } catch (...) {
    std::fputs("[ArkControlPerformance] Cannot start sampling.\n", stderr);
  }
}

extern "C" __declspec(dllexport) void Plugin_Unload() {
  if (!monitor) return;
  auto* previous = monitor;
  monitor = nullptr;
  if (ArkApi::GetCommands().RemoveOnTickCallback(callbackId) == false)
    std::fputs("[ArkControlPerformance] Tick callback was not registered.\n", stderr);
#ifdef ARK_PERFORMANCE_DIAGNOSTIC
  if (previous->ready) Scopes::Stop();
#endif
  delete previous;
}
