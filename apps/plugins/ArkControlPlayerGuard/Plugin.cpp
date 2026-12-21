#include "Guard.h"
#include "StartupGate.h"

#include <algorithm>
#include <cstdio>

namespace {
struct Module {
  const char* name;
  bool (*enabled)(const Guard::Settings&);
  bool (*start)();
  void (*stop)();
};
constexpr Module modules[] = {
    {"building-zones", [](const Guard::Settings&) { return true; }, Guard::BuildingZones::Start, Guard::BuildingZones::Stop},
    {"loot", [](const Guard::Settings& s) { return s.lootProtection; }, Guard::Loot::Start, Guard::Loot::Stop},
    {"armor", [](const Guard::Settings& s) { return s.armorProtection; }, Guard::Armor::Start, Guard::Armor::Stop},
    {"ballistics", [](const Guard::Settings& s) { return s.ballistics; },
        Guard::Ballistics::Start, Guard::Ballistics::Stop},
    {"weapons", [](const Guard::Settings& s) { return s.fireRateControl || s.ballistics; },
        Guard::Weapons::Start, Guard::Weapons::Stop},
};
constexpr ArkControl::Spool::Stream streams[] = {{"anomalies", 2048}, {"ballistics", 4096}};
constexpr auto startTimer = L"ArkControlPlayerGuard.StartAfterMap";
Guard::StartupGate gate;
UWorld* activeWorld{};
AShooterGameMode* activeMode{};
bool running{};
bool timerRegistered{};

void InstallModules() {
  for (const auto& module : modules) {
    if (!module.enabled(Guard::Config())) {
      std::fprintf(stderr, "[ArkControlPlayerGuard] %s disabled by configuration\n", module.name);
      continue;
    }
    std::fprintf(stderr, "[ArkControlPlayerGuard] installing %s\n", module.name);
    std::fflush(stderr);
    try {
      const auto installed = module.start();
      Guard::Status(module.name, installed);
      if (!installed) module.stop();
    } catch (...) {
      Guard::Status(module.name, false);
      try { module.stop(); } catch (...) {}
    }
  }
}

void StartAfterMap() {
  auto& api = ArkApi::GetApiUtils();
  if (api.GetStatus() != ArkApi::ServerStatus::Ready) return;
  auto* world = api.GetWorld();
  auto* mode = api.GetShooterGameMode();
  try {
    if (!gate.InstallWhenReady(world && mode, GetCurrentThreadId(), [world, mode] {
          activeWorld = world;
          activeMode = mode;
          Guard::Spool::Start(ArkControl::SavedDirectory(L"ArkControlPlayerGuard"), streams, "ArkControlPlayerGuard");
          InstallModules();
        })) return;
    Guard::Status("gameplay", true);
  } catch (...) {
    Guard::Status("gameplay-startup", false);
  }
  ArkApi::GetCommands().RemoveOnTimerCallback(startTimer);
  timerRegistered = false;
}
}

bool Guard::CanInspect() noexcept {
  if (!gate.ActiveOn(GetCurrentThreadId())) return false;
  auto& api = ArkApi::GetApiUtils();
  return api.GetStatus() == ArkApi::ServerStatus::Ready &&
      api.GetWorld() == activeWorld && api.GetShooterGameMode() == activeMode;
}

extern "C" __declspec(dllexport) void Plugin_Init() {
  if (running) return;
  try {
    Guard::LoadConfig();
    if (std::ranges::none_of(modules, [](const auto& module) { return module.enabled(Guard::Config()); })) {
      std::fprintf(stderr, "[ArkControlPlayerGuard] all rules disabled; startup idle\n");
      std::fflush(stderr);
      return;
    }
    ArkApi::GetCommands().AddOnTimerCallback(startTimer, &StartAfterMap);
    timerRegistered = true;
    running = true;
    std::fprintf(stderr, "[ArkControlPlayerGuard] waiting for map readiness before installing hooks\n");
    std::fflush(stderr);
  } catch (...) {
    Guard::Status("startup", false);
  }
}

extern "C" __declspec(dllexport) void Plugin_Unload() {
  if (!running) return;
  if (timerRegistered) {
    ArkApi::GetCommands().RemoveOnTimerCallback(startTimer);
    timerRegistered = false;
  }
  if (gate.Stop()) {
    for (auto it = std::rbegin(modules); it != std::rend(modules); ++it) {
      if (!it->enabled(Guard::Config())) continue;
      try { it->stop(); } catch (...) { Guard::Status(it->name, false); }
    }
  }
  activeWorld = nullptr;
  activeMode = nullptr;
  Guard::Spool::Stop();
  running = false;
}
