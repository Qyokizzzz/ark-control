#include "Guard.h"

namespace Guard::C4 {
namespace {
constexpr auto hook = "APrimalStructure.FinalStructurePlacement";
constexpr auto timer = L"ArkControlPlayerGuard.BuildingZones";
DECLARE_HOOK(GuardPlacement, bool, APrimalStructure*, APlayerController*, FVector, FRotator,
             FRotator, APawn*, FName, bool);
bool installed{};
bool timerRegistered{};
bool attemptedBuildingHook{};

APrimalDinoCharacter* AttachedDino(AActor* actor) {
  auto* type = APrimalDinoCharacter::GetPrivateStaticClass(L"/Script/ShooterGame");
  if (!type) return nullptr;
  for (int depth = 0; actor && depth < 8; ++depth, actor = actor->GetAttachParentActor()) {
    if (actor->IsPendingKillPending()) return nullptr;
    if (actor->IsA(type)) return static_cast<APrimalDinoCharacter*>(actor);
  }
  return nullptr;
}

bool HasAnotherCharge(APrimalDinoCharacter& dino, APrimalStructure* incoming) {
  auto* root = dino.RootComponentField();
  if (!root) return false;
  TArray<USceneComponent*> attached;
  root->GetChildrenComponents(true, &attached);
  for (auto* component : attached) {
    auto* actor = component ? component->GetOwner() : nullptr;
    if (actor && actor != incoming && !actor->IsPendingKillPending() &&
        ClassName(actor) == "C4Charge_C") return true;
  }
  return false;
}

bool Hook_GuardPlacement(APrimalStructure* structure, APlayerController* player, FVector location,
                         FRotator rotation, FRotator viewRotation, APawn* parent, FName bone,
                         bool flipped) {
  if (Config().c4Limit && CanInspect() && structure && player && parent && !structure->IsPendingKillPending() &&
      IsAuthority(structure) && ClassName(structure) == "C4Charge_C") {
    auto* shooter = Controller(player);
    if (shooter) {
      if (auto* dino = AttachedDino(parent); dino && HasAnotherCharge(*dino, structure)) {
        Anomaly(shooter, "c4-limit", ClassName(dino));
        return false;
      }
    }
  }
  const auto placed = GuardPlacement_original(structure, player, location, rotation, viewRotation, parent, bone, flipped);
  if (placed && CanInspect()) BuildingZones::Inspect(structure, Controller(player), location);
  return placed;
}

void RefreshBuildingZones() {
  const auto active = BuildingZones::Refresh();
  if (!active) attemptedBuildingHook = false;
  if (active && !installed && !attemptedBuildingHook) {
    attemptedBuildingHook = true;
    installed = ArkApi::GetHooks().SetHook(hook, &Hook_GuardPlacement, &GuardPlacement_original);
    Status("building-zones-hook", installed);
  }
}
}

bool Start() {
  if (Config().c4Limit) {
    installed = ArkApi::GetHooks().SetHook(hook, &Hook_GuardPlacement, &GuardPlacement_original);
    if (!installed) return false;
  }
  RefreshBuildingZones();
  ArkApi::GetCommands().AddOnTimerCallback(timer, &RefreshBuildingZones);
  timerRegistered = true;
  return true;
}

void Stop() {
  if (timerRegistered) ArkApi::GetCommands().RemoveOnTimerCallback(timer);
  timerRegistered = false;
  if (installed) ArkApi::GetHooks().DisableHook(hook, &Hook_GuardPlacement);
  installed = false;
  attemptedBuildingHook = false;
  BuildingZones::Clear();
}
}
