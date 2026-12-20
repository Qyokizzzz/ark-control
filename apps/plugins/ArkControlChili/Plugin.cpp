#include <API/ARK/Ark.h>
#include "Chili.h"
#include <cstdio>
#include <string>
#include <unordered_map>

namespace {
constexpr auto skill = EPrimalCharacterStatusValue::CraftingSpeedMultiplier;
constexpr auto chiliPath = "Blueprint'/Game/PrimalEarth/CoreBlueprints/Items/Consumables/PrimalItemConsumable_Soup_FocalChili.PrimalItemConsumable_Soup_FocalChili'";
constexpr auto rpc = "AShooterPlayerController.ServerCraftItem_Implementation";
constexpr auto queue = "UPrimalInventoryComponent.AddToCraftQueue";
constexpr auto tick = "UPrimalItem.TickCraftingItem";
constexpr auto speed = "UPrimalCharacterStatusComponent.GetCraftingSpeedModifier";
constexpr auto add = "APrimalBuff.StaticAddBuff";
DECLARE_HOOK(Craft, void, AShooterPlayerController*, UPrimalInventoryComponent*, FItemNetID);
DECLARE_HOOK(Queue, void, UPrimalInventoryComponent*, UPrimalItem*, AShooterPlayerController*,
             bool, bool, float, float);
DECLARE_HOOK(Tick, void, UPrimalItem*, float, AShooterGameState*);
DECLARE_HOOK(Speed, float, UPrimalCharacterStatusComponent*);
DECLARE_HOOK(Buff, APrimalBuff*, TSubclassOf<APrimalBuff>, APrimalCharacter*, UPrimalItem*, AActor*, bool);
bool tickOk{}, rpcOk{}, queueOk{}, speedOk{}, buffOk{}, chatOk{};
TWeakObjectPtr<UClass> chiliType{-1, 0};
thread_local UPrimalCharacterStatusComponent* active = nullptr;
struct Trace {
  int requests{}, queues{}, reads{}, ticks{};
  float target{};
};
std::unordered_map<UPrimalCharacterStatusComponent*, Trace> traces;

void Remember(UClass* type) {
  if (!type || type == chiliType.Get()) return;
  chiliType = GetWeakReference(type);
  std::fprintf(stderr, "[ArkControlChili] Focal Chili buff: %s\n", type->NameField().ToString().ToString().c_str());
}

void ResolveChili() {
  if (chiliType.Get()) return;
  FString path(chiliPath);
  auto* type = UVictoryCore::BPLoadClass(&path);
  if (type && type->IsChildOf(UPrimalItem::GetPrivateStaticClass())) {
    auto* item = static_cast<UPrimalItem*>(type->GetDefaultObject(true));
    if (item) Remember(item->BuffToGiveOwnerCharacterField().uClass);
  }
}

bool HasChili(AShooterCharacter* player, std::string* names = nullptr) {
  TArray<APrimalBuff*> buffs;
  player->GetBuffs(&buffs);
  bool found = false;
  for (auto* buff : buffs) {
    if (!buff || buff->bPendingKillPending()() || buff->bDeactivated()()) continue;
    auto* type = buff->ClassField();
    if (!type) continue;
    if (!names && type == chiliType.Get()) return true;
    const auto name = type->NameField().ToString().ToString();
    if (names && names->size() < 350) *names += " " + name;
    if (type == chiliType.Get() || ChiliName(name)) found = true;
  }
  return found;
}

float Full(UPrimalCharacterStatusComponent* stats, AShooterGameMode* mode) {
  return CraftValue(stats->GetCharacterLevel(), stats->BaseLevelMaxStatusValuesField()()[skill],
                    mode->PerLevelStatsMultiplier_PlayerField()()[skill]);
}

// Keep the original level allocation intact, including when the engine calls hooks recursively.
struct Scope {
  CraftOverride values;
  UPrimalCharacterStatusComponent* previous = active;
  ~Scope() { active = previous; }
  void Apply(AShooterCharacter* player, int Trace::*counter) {
    if (!player) return;
    auto* stats = player->MyCharacterStatusComponentField();
    if (!stats) return;
    if (active != stats) {
      if (!HasChili(player)) return;
      auto* mode = ArkApi::GetApiUtils().GetShooterGameMode();
      if (!mode) return;
      active = stats;
      const float full = Full(stats, mode);
      values.Apply(stats->CurrentStatusValuesField()()[skill], stats->MaxStatusValuesField()()[skill], full);
      if (traces.size() >= 2048 && !traces.contains(stats)) traces.clear();
      traces[stats].target = full;
    }
    ++(traces[stats].*counter);
  }
};

APrimalBuff* Hook_Buff(TSubclassOf<APrimalBuff> type, APrimalCharacter* character, UPrimalItem* item,
                       AActor* causer, bool force) {
  bool chili = false;
  try {
    if (item && item->ClassField())
      chili = item->ClassField()->NameField().ToString().ToString() == "PrimalItemConsumable_Soup_FocalChili_C";
  } catch (...) {}
  auto* result = Buff_original(type, character, item, causer, force);
  try {
    if (chili && result) Remember(result->ClassField());
  } catch (...) {}
  return result;
}

void Hook_Craft(AShooterPlayerController* pc, UPrimalInventoryComponent* inv, FItemNetID id) {
  Scope scope;
  try {
    ResolveChili();
    if (pc) scope.Apply(pc->GetPlayerCharacter(), &Trace::requests);
  } catch (...) { std::fprintf(stderr, "[ArkControlChili] Cannot resolve craft request.\n"); }
  Craft_original(pc, inv, id);
}

void Hook_Queue(UPrimalInventoryComponent* inv, UPrimalItem* item, AShooterPlayerController* pc,
                bool repair, bool ignore, float percentage, float rate) {
  Scope scope;
  try {
    if (pc && item && !repair) scope.Apply(pc->GetPlayerCharacter(), &Trace::queues);
  } catch (...) { std::fprintf(stderr, "[ArkControlChili] Cannot resolve queue.\n"); }
  Queue_original(inv, item, pc, repair, ignore, percentage, rate);
}

void Hook_Tick(UPrimalItem* item, float delta, AShooterGameState* state) {
  Scope scope;
  try {
    // Only the survivor's own inventory identifies the crafter reliably here.
    // A station owner can be a different player from the one who queued the item.
    auto* inventory = item->OwnerInventoryField().Get();
    auto* owner = inventory ? inventory->GetOwner() : nullptr;
    if (owner && owner->IsA(AShooterCharacter::GetPrivateStaticClass()))
      scope.Apply(static_cast<AShooterCharacter*>(owner), &Trace::ticks);
  } catch (...) { std::fprintf(stderr, "[ArkControlChili] Cannot resolve crafting tick.\n"); }
  Tick_original(item, delta, state);
}

float Hook_Speed(UPrimalCharacterStatusComponent* stats) {
  Scope scope;
  try {
    auto* owner = stats->GetOwner();
    if (owner && owner->IsA(AShooterCharacter::GetPrivateStaticClass()))
      scope.Apply(static_cast<AShooterCharacter*>(owner), &Trace::reads);
  } catch (...) { std::fprintf(stderr, "[ArkControlChili] Cannot resolve crafting speed.\n"); }
  return Speed_original(stats);
}

void Diagnose(AShooterPlayerController* pc, FString*, EChatSendMode::Type) {
  try {
    auto* player = pc->GetPlayerCharacter();
    auto* stats = player ? player->MyCharacterStatusComponentField() : nullptr;
    auto& api = ArkApi::GetApiUtils();
    auto* mode = api.GetShooterGameMode();
    if (!stats || !mode) return;
    ResolveChili();
    std::string names;
    const bool on = HasChili(player, &names);
    const Trace trace = traces.contains(stats) ? traces.at(stats) : Trace{};
    char line[512];
    std::snprintf(line, sizeof(line), "V2 Chili=%s Level=%d Target=%.1f%% Hooks=%d/%d/%d/%d/%d Hits=%d/%d/%d/%d Last=%.1f%%",
      on ? "ON" : "OFF", stats->GetCharacterLevel(), Full(stats,mode)*100,
      rpcOk,queueOk,speedOk,tickOk,buffOk,trace.requests,trace.queues,trace.reads,trace.ticks,trace.target*100);
    api.SendChatMessage(pc, L"Chili", "{}", line);
    if (!on) api.SendChatMessage(pc, L"Chili", "Buffs:{}", names);
  } catch (...) { std::fprintf(stderr, "[ArkControlChili] Diagnostic failed.\n"); }
}

template<class T> bool Install(const char* name, T* hook, T** original) {
  try {
    auto address = GetAddress(name);
    return address && address != GetModuleHandleW(nullptr) &&
           ArkApi::GetHooks().SetHook(name, hook, original);
  } catch (...) { return false; }
}
}

extern "C" __declspec(dllexport) void Plugin_Init() {
  rpcOk = Install(rpc, &Hook_Craft, &Craft_original);
  queueOk = Install(queue, &Hook_Queue, &Queue_original);
  tickOk = Install(tick, &Hook_Tick, &Tick_original);
  speedOk = Install(speed, &Hook_Speed, &Speed_original);
  buffOk = Install(add, &Hook_Buff, &Buff_original);
  ArkApi::GetCommands().AddChatCommand(L"/chili", &Diagnose);
  chatOk = true;
  std::fprintf(stderr,"[ArkControlChili] V2 RPC=%d Queue=%d Speed=%d Tick=%d Buff=%d\n",rpcOk,queueOk,speedOk,tickOk,buffOk);
}

extern "C" __declspec(dllexport) void Plugin_Unload() {
  if (chatOk) ArkApi::GetCommands().RemoveChatCommand(L"/chili");
  if (buffOk) ArkApi::GetHooks().DisableHook(add, &Hook_Buff);
  if (tickOk) ArkApi::GetHooks().DisableHook(tick, &Hook_Tick);
  if (speedOk) ArkApi::GetHooks().DisableHook(speed, &Hook_Speed);
  if (queueOk) ArkApi::GetHooks().DisableHook(queue, &Hook_Queue);
  if (rpcOk) ArkApi::GetHooks().DisableHook(rpc, &Hook_Craft);
}
