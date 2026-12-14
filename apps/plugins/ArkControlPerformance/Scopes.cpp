#include <API/ARK/Ark.h>
#include "Scopes.h"
#include <atomic>
#include <cstdio>

namespace Performance::Scopes {
namespace {
std::atomic<DWORD> gameThread{};
Timings current;

// Nested calls may overlap. Track both inclusive time and time outside other hooked calls.
struct Timer {
  static inline thread_local Timer* top{};
  Timer* parent{top};
  Clock::time_point start{Clock::now()};
  double children{};
  std::optional<Scope>& scope;
  explicit Timer(std::optional<Scope>& value) : scope(value) { top = this; }
  ~Timer() {
    top = parent;
    const auto ms = Milliseconds(Clock::now() - start).count();
    if (scope) scope->Add(ms, children);
    if (parent) parent->children += ms;
  }
};

template <typename Original, typename Object, typename... Args>
auto Measure(std::optional<Scope>& scope, Original original, Object* object, Args... args) {
  if (GetCurrentThreadId() != gameThread.load(std::memory_order_relaxed) || !scope)
    return original(object, args...);
  Timer timer(scope);
  return original(object, args...);
}

DECLARE_HOOK(P_gameMode, void, AShooterGameMode* object, float delta) {
  return Measure(current.gameMode, P_gameMode_original, object, delta);
}

DECLARE_HOOK(P_gameState, void, AShooterGameState* object, float delta) {
  return Measure(current.gameState, P_gameState_original, object, delta);
}

DECLARE_HOOK(P_saveWorld, void, AShooterGameMode* object, bool wait) {
  return Measure(current.saveWorld, P_saveWorld_original, object, wait);
}

DECLARE_HOOK(P_dino, void, APrimalDinoCharacter* object, float delta) {
  return Measure(current.dino, P_dino_original, object, delta);
}

DECLARE_HOOK(P_ai, void, AAIController* object, float delta) {
  return Measure(current.ai, P_ai_original, object, delta);
}

DECLARE_HOOK(P_dinoTarget, AActor*, APrimalDinoAIController* object, bool dontSet) {
  return Measure(current.dinoTarget, P_dinoTarget_original, object, dontSet);
}

DECLARE_HOOK(P_turret, void, APrimalStructureTurret* object, float delta) {
  return Measure(current.turret, P_turret_original, object, delta);
}

DECLARE_HOOK(P_search, AActor*, APrimalStructureTurret* object) {
  return Measure(current.search, P_search_original, object);
}

DECLARE_HOOK(P_fire, void, APrimalStructureTurret* object, int seed) {
  return Measure(current.fire, P_fire_original, object, seed);
}

DECLARE_HOOK(P_trace, void, APrimalStructureTurret* object, TArray<FHitResult>* hits, FVector* from, FVector* to) {
  return Measure(current.trace, P_trace_original, object, hits, from, to);
}

DECLARE_HOOK(P_door, void, APrimalStructureDoor* object, float delta) {
  return Measure(current.door, P_door_original, object, delta);
}

DECLARE_HOOK(P_crop, void, APrimalStructureItemContainer_CropPlot* object, float delta) {
  return Measure(current.crop, P_crop_original, object, delta);
}

DECLARE_HOOK(P_structureWake, void, APrimalStructure* object) {
  return Measure(current.structureWake, P_structureWake_original, object);
}

DECLARE_HOOK(P_structureNet, bool, APrimalStructure* object, APlayerController* real, AActor* viewer, FVector* location) {
  return Measure(current.structureNet, P_structureNet_original, object, real, viewer, location);
}

DECLARE_HOOK(P_movementNet, void, AActor* object) {
  return Measure(current.movementNet, P_movementNet_original, object);
}

DECLARE_HOOK(P_dinoWake, void, APrimalDinoCharacter* object) {
  return Measure(current.dinoWake, P_dinoWake_original, object);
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
  Attach("AShooterGameMode.Tick", Hook_P_gameMode, &P_gameMode_original, current.gameMode);
  Attach("AShooterGameState.Tick", Hook_P_gameState, &P_gameState_original, current.gameState);
  Attach("AShooterGameMode.SaveWorld", Hook_P_saveWorld, &P_saveWorld_original, current.saveWorld);
  Attach("APrimalDinoCharacter.Tick", Hook_P_dino, &P_dino_original, current.dino);
  Attach("AAIController.Tick", Hook_P_ai, &P_ai_original, current.ai);
  Attach("APrimalDinoAIController.FindTarget", Hook_P_dinoTarget, &P_dinoTarget_original, current.dinoTarget);
  Attach("APrimalStructureTurret.Tick", Hook_P_turret, &P_turret_original, current.turret);
  Attach("APrimalStructureTurret.FindTarget", Hook_P_search, &P_search_original, current.search);
  Attach("APrimalStructureTurret.DoFire", Hook_P_fire, &P_fire_original, current.fire);
  Attach("APrimalStructureTurret.WeaponTraceHits", Hook_P_trace, &P_trace_original, current.trace);
  Attach("APrimalStructureDoor.Tick", Hook_P_door, &P_door_original, current.door);
  Attach("APrimalStructureItemContainer_CropPlot.Tick", Hook_P_crop, &P_crop_original, current.crop);
  Attach("APrimalStructure.Unstasis", Hook_P_structureWake, &P_structureWake_original, current.structureWake);
  Attach("APrimalStructure.IsNetRelevantFor", Hook_P_structureNet, &P_structureNet_original, current.structureNet);
  Attach("AActor.GatherCurrentMovement", Hook_P_movementNet, &P_movementNet_original, current.movementNet);
  Attach("APrimalDinoCharacter.Unstasis", Hook_P_dinoWake, &P_dinoWake_original, current.dinoWake);
}

const Timings& Live() noexcept { return current; }

Timings Drain() noexcept {
  const auto result = current;
  if (current.gameMode) current.gameMode.emplace();
  if (current.gameState) current.gameState.emplace();
  if (current.saveWorld) current.saveWorld.emplace();
  if (current.dino) current.dino.emplace();
  if (current.ai) current.ai.emplace();
  if (current.dinoTarget) current.dinoTarget.emplace();
  if (current.turret) current.turret.emplace();
  if (current.search) current.search.emplace();
  if (current.fire) current.fire.emplace();
  if (current.trace) current.trace.emplace();
  if (current.door) current.door.emplace();
  if (current.crop) current.crop.emplace();
  if (current.structureWake) current.structureWake.emplace();
  if (current.structureNet) current.structureNet.emplace();
  if (current.movementNet) current.movementNet.emplace();
  if (current.dinoWake) current.dinoWake.emplace();
  return result;
}

void Stop() noexcept {
  gameThread.store(0, std::memory_order_relaxed);
  Detach("APrimalDinoCharacter.Unstasis", Hook_P_dinoWake, current.dinoWake);
  Detach("AActor.GatherCurrentMovement", Hook_P_movementNet, current.movementNet);
  Detach("APrimalStructure.IsNetRelevantFor", Hook_P_structureNet, current.structureNet);
  Detach("APrimalStructure.Unstasis", Hook_P_structureWake, current.structureWake);
  Detach("APrimalStructureItemContainer_CropPlot.Tick", Hook_P_crop, current.crop);
  Detach("APrimalStructureDoor.Tick", Hook_P_door, current.door);
  Detach("APrimalStructureTurret.WeaponTraceHits", Hook_P_trace, current.trace);
  Detach("APrimalStructureTurret.DoFire", Hook_P_fire, current.fire);
  Detach("APrimalStructureTurret.FindTarget", Hook_P_search, current.search);
  Detach("APrimalStructureTurret.Tick", Hook_P_turret, current.turret);
  Detach("APrimalDinoAIController.FindTarget", Hook_P_dinoTarget, current.dinoTarget);
  Detach("AAIController.Tick", Hook_P_ai, current.ai);
  Detach("APrimalDinoCharacter.Tick", Hook_P_dino, current.dino);
  Detach("AShooterGameMode.SaveWorld", Hook_P_saveWorld, current.saveWorld);
  Detach("AShooterGameState.Tick", Hook_P_gameState, current.gameState);
  Detach("AShooterGameMode.Tick", Hook_P_gameMode, current.gameMode);
}
}
