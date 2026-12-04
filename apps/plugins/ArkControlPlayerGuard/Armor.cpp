#include "Guard.h"

namespace Guard::Armor {
namespace {
constexpr auto equipHook = "UPrimalInventoryComponent.ServerEquipItem";
DECLARE_HOOK(GuardEquip, bool, UPrimalInventoryComponent*, FItemNetID*);
bool equipInstalled{};
std::unordered_map<uint64, Clock::time_point> lastSwap;

std::string Restrained(AShooterCharacter* character, UPrimalInventoryComponent* inventory) {
  if (character->bIsSleeping()()) return "unconscious-or-sleeping";
  for (auto* item : inventory->EquippedItemsField())
    if (ClassName(item) == "PrimalItem_WeaponHandcuffs_C") return "handcuffed";
  TArray<APrimalBuff*> buffs;
  character->GetBuffs(&buffs);
  for (auto* buff : buffs)
    if (ClassName(buff) == "Buff_BrainSlug_C") return "noglin-controlled";
  return {};
}

bool IsArmor(UPrimalItem* item) {
  return item && item->MyItemTypeField().GetValue() == EPrimalItemType::Equipment;
}

bool Hook_GuardEquip(UPrimalInventoryComponent* inventory, FItemNetID* id) {
  if (!CanInspect() || !inventory || !id) return GuardEquip_original(inventory, id);
  auto* actor = inventory->GetOwner();
  if (!actor || actor->IsPendingKillPending() || !IsAuthority(actor)) return GuardEquip_original(inventory, id);
  auto* player = OwnerPlayer(actor);
  if (!player || player->GetPlayerInventoryComponent() != inventory) return GuardEquip_original(inventory, id);
  int index = 0;
  auto* item = inventory->FindItem(id, false, true, &index);
  if (!IsArmor(item))
    return GuardEquip_original(inventory, id);
  const auto reason = Restrained(static_cast<AShooterCharacter*>(actor), inventory);
  if (!reason.empty()) {
    Anomaly(player, "armor-restrained", reason);
    return false;
  }
  const auto now = Clock::now();
  const auto steam = ArkApi::GetApiUtils().GetSteamIdFromController(player);
  if (!steam) return GuardEquip_original(inventory, id);
  const auto recent = lastSwap.find(steam);
  if (recent != lastSwap.end() && now - recent->second <
      std::chrono::milliseconds(Config().armorSwapCooldownMs)) {
    Anomaly(player, "armor-rate", ClassName(item));
    return false;
  }
  const bool changed = GuardEquip_original(inventory, id);
  if (changed) {
    if (lastSwap.size() >= 4096)
      std::erase_if(lastSwap, [now](const auto& entry) { return now - entry.second > std::chrono::minutes(2); });
    if (lastSwap.size() < 4096) lastSwap[steam] = now;
  }
  return changed;
}
}

bool Start() {
  if (!Config().armorProtection) return true;
  auto& hooks = ArkApi::GetHooks();
  equipInstalled = hooks.SetHook(equipHook, &Hook_GuardEquip, &GuardEquip_original);
  return equipInstalled;
}
void Stop() {
  auto& hooks = ArkApi::GetHooks();
  if (equipInstalled) hooks.DisableHook(equipHook, &Hook_GuardEquip);
  equipInstalled = false;
  lastSwap.clear();
}
}
