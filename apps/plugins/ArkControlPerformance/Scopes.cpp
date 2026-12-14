#include <API/ARK/Ark.h>
#include "Scopes.h"
#include <atomic>
#include <cstdio>

namespace Performance::Scopes {
namespace {
std::atomic<DWORD> gameThread{};
Timings current;
constexpr auto mode = "AShooterGameMode.Tick";
constexpr auto state = "AShooterGameState.Tick";
constexpr auto save = "AShooterGameMode.SaveWorld";

// Always call the original once. Measure only work on the thread emitting UWorld ticks.
template <typename Original, typename Object, typename Arg>
void Measure(std::optional<Scope>& scope, Original original, Object* object, Arg arg) {
  if (GetCurrentThreadId() != gameThread.load(std::memory_order_relaxed) || !scope)
    return original(object, arg);
  const auto started = Clock::now();
  original(object, arg);
  if (scope) scope->Add(Milliseconds(Clock::now() - started).count());
}

DECLARE_HOOK(PerformanceMode, void, AShooterGameMode* object, float delta) {
  Measure(current.gameMode, PerformanceMode_original, object, delta);
}

DECLARE_HOOK(PerformanceState, void, AShooterGameState* object, float delta) {
  Measure(current.gameState, PerformanceState_original, object, delta);
}

DECLARE_HOOK(PerformanceSave, void, AShooterGameMode* object, bool wait) {
  Measure(current.saveWorld, PerformanceSave_original, object, wait);
}

template <typename T>
void Attach(const char* name, T* callback, T** original, std::optional<Scope>& scope) noexcept {
  try {
    // GetAddress(name) alone can point to the executable's code base on missing symbols.
    if (GetAddress(nullptr, name) != 0 && GetAddress(name) &&
        ArkApi::GetHooks().SetHook(name, reinterpret_cast<LPVOID>(callback), original)) {
      scope.emplace();
      return;
    }
  } catch (...) {}
  std::fprintf(stderr, "[ArkControlPerformance] %s timer unavailable.\n", name);
}

template <typename T>
void Detach(const char* name, T* callback, std::optional<Scope>& scope) noexcept {
  if (!scope) return;
  try {
    if (ArkApi::GetHooks().DisableHook(name, reinterpret_cast<LPVOID>(callback))) {
      scope.reset();
      return;
    }
  } catch (...) {}
  // A surviving detour must retain its executable code until process exit.
  HMODULE pinned{};
  GetModuleHandleExW(GET_MODULE_HANDLE_EX_FLAG_FROM_ADDRESS | GET_MODULE_HANDLE_EX_FLAG_PIN,
      reinterpret_cast<LPCWSTR>(&current), &pinned);
  std::fprintf(stderr, "[ArkControlPerformance] Failed to detach %s. Restart the map.\n", name);
}
}

void Start() noexcept {
  gameThread.store(GetCurrentThreadId(), std::memory_order_relaxed);
  Attach(mode, Hook_PerformanceMode, &PerformanceMode_original, current.gameMode);
  Attach(state, Hook_PerformanceState, &PerformanceState_original, current.gameState);
  Attach(save, Hook_PerformanceSave, &PerformanceSave_original, current.saveWorld);
}

Timings Drain() noexcept {
  const auto result = current;
  if (current.gameMode) current.gameMode.emplace();
  if (current.gameState) current.gameState.emplace();
  if (current.saveWorld) current.saveWorld.emplace();
  return result;
}

void Stop() noexcept {
  gameThread.store(0, std::memory_order_relaxed);
  Detach(save, Hook_PerformanceSave, current.saveWorld);
  Detach(state, Hook_PerformanceState, current.gameState);
  Detach(mode, Hook_PerformanceMode, current.gameMode);
}
}
