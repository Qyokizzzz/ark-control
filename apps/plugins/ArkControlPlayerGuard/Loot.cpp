#include "Guard.h"

#include <cmath>

namespace Guard::Loot {
namespace {
constexpr auto removalHook = "UPrimalInventoryComponent.RemoteInventoryAllowRemoveItems";
constexpr auto transferHook = "AShooterPlayerController.ServerTransferFromRemoteInventory_Implementation";
constexpr auto transferAllHook = "AShooterPlayerController.ServerTransferAllFromRemoteInventory_Implementation";
DECLARE_HOOK(GuardLoot, bool, UPrimalInventoryComponent*, AShooterPlayerController*, UPrimalItem*, int*, bool, bool);
DECLARE_HOOK(GuardTransfer, void, AShooterPlayerController*, UPrimalInventoryComponent*, FItemNetID, int, int, bool);
DECLARE_HOOK(GuardTransferAll, void, AShooterPlayerController*, UPrimalInventoryComponent*, FString*, FString*, FString*, bool);
bool removalInstalled{};
bool transferInstalled{};
bool transferAllInstalled{};

struct Transfer {
  static thread_local const Transfer* current;
  UPrimalInventoryComponent* inventory;
  AShooterPlayerController* player;
  const Transfer* previous = current;

  Transfer(UPrimalInventoryComponent* inventory, AShooterPlayerController* player) : inventory(inventory), player(player) {
    current = this;
  }
  ~Transfer() { current = previous; }
};
thread_local const Transfer* Transfer::current{};

bool IsBag(AActor* actor) {
  const auto name = ClassName(actor);
  return name.starts_with("DeathItemCache") || name.starts_with("DroppedItemGeneric") ||
      name.starts_with("DroppedItemBag");
}

bool Allowed(UPrimalInventoryComponent* inventory, AShooterPlayerController* player) {
  if (!CanInspect() || !player || !inventory) return true;
  auto* actor = inventory->GetOwner();
  auto* character = player->GetPlayerCharacter();
  if (character && !character->IsPendingKillPending() && IsAuthority(character) && actor &&
      !actor->IsPendingKillPending() && actor->RootComponentField() && IsBag(actor)) {
    const auto from = Position(character);
    const auto to = Position(actor);
    const auto distance = std::hypot(from.X - to.X, from.Y - to.Y, from.Z - to.Z);
    if (std::isfinite(distance) && distance > Config().lootDistanceCm) {
      Anomaly(player, "loot-distance", ClassName(actor));
      return false;
    }
    if (Config().lootLineOfSight) {
      FVector eye{};
      FRotator aim{};
      character->GetActorEyesViewPoint(&eye, &aim);
      if (!player->LineOfSightTo(actor, eye, false)) {
        Anomaly(player, "loot-obstructed", ClassName(actor));
        return false;
      }
    }
  }
  return true;
}

bool Hook_GuardLoot(UPrimalInventoryComponent* inventory, AShooterPlayerController* player,
                   UPrimalItem* item, int* quantity, bool requestedByPlayer, bool dropping) {
  const auto* transfer = Transfer::current;
  const bool validated = transfer && transfer->inventory == inventory && transfer->player == player;
  if (!validated && requestedByPlayer && !dropping && !Allowed(inventory, player)) return false;
  return GuardLoot_original(inventory, player, item, quantity, requestedByPlayer, dropping);
}

void Hook_GuardTransfer(AShooterPlayerController* player, UPrimalInventoryComponent* inventory,
                        FItemNetID item, int quantity, int toSlot, bool equip) {
  if (!Allowed(inventory, player)) return;
  const Transfer transfer(inventory, player);
  GuardTransfer_original(player, inventory, item, quantity, toSlot, equip);
}

void Hook_GuardTransferAll(AShooterPlayerController* player, UPrimalInventoryComponent* inventory,
                           FString* folder, FString* name, FString* destination, bool noFolder) {
  if (!Allowed(inventory, player)) return;
  const Transfer transfer(inventory, player);
  GuardTransferAll_original(player, inventory, folder, name, destination, noFolder);
}
}

bool Start() {
  if (!Config().lootProtection) return true;
  auto& hooks = ArkApi::GetHooks();
  removalInstalled = hooks.SetHook(removalHook, &Hook_GuardLoot, &GuardLoot_original);
  transferInstalled = hooks.SetHook(transferHook, &Hook_GuardTransfer, &GuardTransfer_original);
  transferAllInstalled = hooks.SetHook(transferAllHook, &Hook_GuardTransferAll, &GuardTransferAll_original);
  if (!removalInstalled) Status("loot-item", false);
  if (!transferInstalled) Status("loot-single-transfer", false);
  if (!transferAllInstalled) Status("loot-bulk-transfer", false);
  return removalInstalled || transferInstalled || transferAllInstalled;
}
void Stop() {
  auto& hooks = ArkApi::GetHooks();
  if (transferAllInstalled) hooks.DisableHook(transferAllHook, &Hook_GuardTransferAll);
  if (transferInstalled) hooks.DisableHook(transferHook, &Hook_GuardTransfer);
  if (removalInstalled) hooks.DisableHook(removalHook, &Hook_GuardLoot);
  removalInstalled = transferInstalled = transferAllInstalled = false;
}
}
