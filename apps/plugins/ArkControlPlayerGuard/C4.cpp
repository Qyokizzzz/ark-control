#include "Guard.h"

namespace Guard::C4 {
namespace {
constexpr auto attachHook = "USceneComponent.AttachTo";
constexpr auto placedHook = "APrimalStructure.BPPlacedStructure";
DECLARE_HOOK(GuardAttach, void, USceneComponent*, USceneComponent*, FName, EAttachLocation::Type, bool);
DECLARE_HOOK(GuardPlaced, void, APrimalStructure*, APlayerController*);
bool attachInstalled{};
bool placedInstalled{};

APrimalDinoCharacter* AttachedDino(AActor* actor) {
  for (int depth = 0; actor && depth < 8; ++depth, actor = actor->GetAttachParentActor()) {
    if (actor->IsA(APrimalDinoCharacter::GetPrivateStaticClass()))
      return static_cast<APrimalDinoCharacter*>(actor);
  }
  return nullptr;
}

bool IsCharge(AActor* actor) {
  return actor && actor->IsA(APrimalStructure::GetPrivateStaticClass()) &&
      ClassName(actor) == "C4Charge_C";
}

bool HasAnotherCharge(APrimalDinoCharacter& dino, AActor* incoming) {
  auto* root = dino.RootComponentField();
  if (!root) return false;
  TArray<USceneComponent*> attached;
  root->GetChildrenComponents(true, &attached);
  for (auto* component : attached) {
    auto* actor = component ? component->GetOwner() : nullptr;
    if (actor && actor != incoming && !actor->IsPendingKillPending() && IsCharge(actor))
      return true;
  }
  return false;
}

void Reject(AActor* charge, APrimalDinoCharacter* dino, AShooterPlayerController* player) {
  if (auto* pawn = charge->InstigatorField(); !player && pawn) player = Controller(pawn->ControllerField());
  Anomaly(player, "c4-limit", ClassName(dino));
  charge->Destroy(true, false);
}

void Hook_GuardAttach(USceneComponent* self, USceneComponent* parent, FName socket,
                       EAttachLocation::Type type, bool weld) {
  if (self && parent) {
    auto* actor = self->GetOwner();
    if (actor && self == actor->RootComponentField() && IsAuthority(actor) && IsCharge(actor)) {
      if (auto* dino = AttachedDino(parent->GetOwner()); dino && HasAnotherCharge(*dino, actor)) {
        Reject(actor, dino, nullptr);
        return;
      }
    }
  }
  GuardAttach_original(self, parent, socket, type, weld);
}

void Hook_GuardPlaced(APrimalStructure* structure, APlayerController* player) {
  GuardPlaced_original(structure, player);
  if (!structure || !IsAuthority(structure) || structure->IsPendingKillPending() || !IsCharge(structure)) return;
  auto* attached = structure->AttachedToField();
  auto* dino = AttachedDino(attached ? attached : structure->GetAttachParentActor());
  if (dino && HasAnotherCharge(*dino, structure)) Reject(structure, dino, Controller(player));
}
}

bool Start() {
  if (!Config().c4Limit) return true;
  auto& hooks = ArkApi::GetHooks();
  attachInstalled = hooks.SetHook(attachHook, &Hook_GuardAttach, &GuardAttach_original);
  placedInstalled = hooks.SetHook(placedHook, &Hook_GuardPlaced, &GuardPlaced_original);
  if (!attachInstalled) Status("c4-attach", false);
  if (!placedInstalled) Status("c4-placed", false);
  return attachInstalled || placedInstalled;
}
void Stop() {
  auto& hooks = ArkApi::GetHooks();
  if (placedInstalled) hooks.DisableHook(placedHook, &Hook_GuardPlaced);
  if (attachInstalled) hooks.DisableHook(attachHook, &Hook_GuardAttach);
  attachInstalled = placedInstalled = false;
}
}
