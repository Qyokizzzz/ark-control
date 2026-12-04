#include "Guard.h"

namespace Guard::C4 {
namespace {
constexpr auto hook = "APrimalStructure.FinalStructurePlacement";
DECLARE_HOOK(GuardPlacement, bool, APrimalStructure*, APlayerController*, FVector, FRotator,
             FRotator, APawn*, FName, bool);
bool installed{};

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
  if (CanInspect() && structure && player && parent && !structure->IsPendingKillPending() &&
      IsAuthority(structure) && ClassName(structure) == "C4Charge_C") {
    auto* shooter = Controller(player);
    if (shooter) {
      if (auto* dino = AttachedDino(parent); dino && HasAnotherCharge(*dino, structure)) {
        Anomaly(shooter, "c4-limit", ClassName(dino));
        return false;
      }
    }
  }
  return GuardPlacement_original(structure, player, location, rotation, viewRotation, parent, bone, flipped);
}
}

bool Start() {
  if (!Config().c4Limit) return true;
  installed = ArkApi::GetHooks().SetHook(hook, &Hook_GuardPlacement, &GuardPlacement_original);
  return installed;
}

void Stop() {
  if (installed) ArkApi::GetHooks().DisableHook(hook, &Hook_GuardPlacement);
  installed = false;
}
}
