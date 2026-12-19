#include <API/ARK/Ark.h>
#include "Chili.h"

namespace {
constexpr auto target = "UPrimalInventoryComponent.AddToCraftQueue";
bool installed = false;
DECLARE_HOOK(Queue, void, UPrimalInventoryComponent*, UPrimalItem*, AShooterPlayerController*,
             bool, bool, float, float);

bool HasChili(AShooterCharacter* player) {
  TArray<APrimalBuff*> buffs;
  player->GetBuffs(&buffs);
  for (auto* buff : buffs) {
    if (!buff || buff->bPendingKillPending()() || buff->bDeactivated()()) continue;
    auto* type = buff->ClassField();
    if (!type) continue;
    const auto name = type->NameField().ToString().ToString();
    if (name == "Buff_Soup_FocalChili_C" || name == "Buff_FocalChili_C") return true;
  }
  return false;
}

// The queue captures the crafter's skill. Never change allocated points or saved stats.
struct Override {
  float* value = nullptr;
  float previous = 0;
  ~Override() { if (value) *value = previous; }

  void Apply(AShooterPlayerController* pc) {
    auto* player = pc->GetPlayerCharacter();
    if (!player || !HasChili(player)) return;
    auto* stats = player->MyCharacterStatusComponentField();
    auto* mode = ArkApi::GetApiUtils().GetShooterGameMode();
    if (!stats || !mode) return;
    constexpr auto skill = EPrimalCharacterStatusValue::CraftingSpeedMultiplier;
    const float full = CraftValue(stats->GetCharacterLevel(),
        stats->BaseLevelMaxStatusValuesField()()[skill],
        mode->PerLevelStatsMultiplier_PlayerField()()[skill]);
    auto& current = stats->MaxStatusValuesField()()[skill];
    previous = current;
    value = &current;
    current = full;
  }
};

void Hook_Queue(UPrimalInventoryComponent* inv, UPrimalItem* item, AShooterPlayerController* pc,
                bool repair, bool ignore, float percentage, float speed) {
  Override skill;
  if (pc && item && !repair) {
    try { skill.Apply(pc); }
    catch (...) { std::fprintf(stderr, "[ArkControlChili] Cannot resolve crafting skill.\n"); }
  }
  Queue_original(inv, item, pc, repair, ignore, percentage, speed);
}
}

extern "C" __declspec(dllexport) void Plugin_Init() {
  auto address = GetAddress(target);
  if (address && address != GetModuleHandleW(nullptr))
    installed = ArkApi::GetHooks().SetHook(target, &Hook_Queue, &Queue_original);
  if (!installed) std::fprintf(stderr, "[ArkControlChili] Craft queue hook unavailable.\n");
}

extern "C" __declspec(dllexport) void Plugin_Unload() {
  if (installed) ArkApi::GetHooks().DisableHook(target, &Hook_Queue);
  installed = false;
}
