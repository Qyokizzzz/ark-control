#include <API/ARK/Ark.h>
#include <json.hpp>
#include "GrantIO.h"
#include "DinoGender.h"
#include "DinoDelivery.h"

#include <algorithm>
#include <array>
#include <cctype>
#include <charconv>
#include <chrono>
#include <cstdio>
#include <filesystem>
#include <fstream>
#include <memory>
#include <numeric>
#include <sstream>
#include <string>
#include <string_view>
#include <unordered_map>
#include <vector>

namespace {
namespace fs = std::filesystem;
using nlohmann::json;
constexpr char command[] = "ArkControl.GrantDino";
constexpr char responseTag[] = "ARK_CONTROL_PLAYER_GRANTS_V2";
constexpr char mapRulesTag[] = "ARK_CONTROL_DINO_MAP_RULES_V1";
constexpr char stryderRigsTag[] = "ARK_CONTROL_STRYDER_RIGS_V1";
constexpr char stryderBlueprint[] =
    "Blueprint'/Game/Genesis2/Dinos/TekStrider/TekStrider_Character_BP.TekStrider_Character_BP'";
constexpr std::array<std::string_view, 4> stryderHeadRigs{
    "Harvester", "SilenceCannon", "Machinegun", "Radar"};
constexpr std::array<std::string_view, 4> stryderBodyRigs{
    "Shield", "OnesidedShield", "LargeCannon", "Saddlebags"};
constexpr char soulTrapBlueprint[] =
    "Blueprint'/Game/Mods/DinoStorage2/SoulTrap_DS.SoulTrap_DS'";
constexpr char cryopodBlueprint[] =
    "Blueprint'/Game/Extinction/CoreBlueprints/Weapons/PrimalItem_WeaponEmptyCryopod.PrimalItem_WeaponEmptyCryopod'";
constexpr char reaperKingBlueprint[] =
    "Blueprint'/Game/Aberration/Dinos/Nameless/Xenomorph_Character_BP_Male_Tamed.Xenomorph_Character_BP_Male_Tamed'";
constexpr char rReaperKingBlueprint[] =
    "Blueprint'/Game/Genesis2/Dinos/BiomeVariants/Xenomorph_Character_BP_Male_Tamed_Gen2.Xenomorph_Character_BP_Male_Tamed_Gen2'";

using namespace EPrimalCharacterStatusValue;
constexpr std::array grantStats{Health, Stamina, Oxygen, Food, Weight, MeleeDamageMultiplier,
                                SpeedMultiplier, CraftingSpeedMultiplier};
constexpr std::array<std::string_view, grantStats.size()> statNames{
    "health", "stamina", "oxygen", "food", "weight", "melee", "speed", "crafting"};
using Points = std::array<int, grantStats.size()>;

bool IsUuid(std::string_view text) {
  if (text.size() != 36) return false;
  for (size_t index = 0; index < text.size(); ++index) {
    const char ch = text[index];
    if (index == 8 || index == 13 || index == 18 || index == 23) {
      if (ch != '-') return false;
    } else if (!(ch >= '0' && ch <= '9') && !(ch >= 'a' && ch <= 'f') &&
               !(ch >= 'A' && ch <= 'F')) {
      return false;
    }
  }
  return true;
}

bool IsBlueprint(std::string_view path) {
  return path.starts_with("Blueprint'/Game/") && path.ends_with("'") &&
         path.find("..") == std::string_view::npos &&
         path.find_first_not_of("abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789_/.-",
                                11) == path.size() - 1;
}

constexpr bool IsTamedReaper(std::string_view blueprint) {
  return blueprint == reaperKingBlueprint || blueprint == rReaperKingBlueprint;
}

UClass* LoadClass(const std::string& blueprint, UClass* parent) {
  if (!IsBlueprint(blueprint)) return nullptr;
  FString path(blueprint.c_str());
  auto* type = UVictoryCore::BPLoadClass(&path);
  return type && type->IsChildOf(parent) ? type : nullptr;
}

// Stryder blueprints store each rig in an equipment slot and mirror the index
// in reflected properties for the mesh and rig behavior.
bool EquipStryderRig(APrimalDinoCharacter& dino, EPrimalEquipmentType::Type slot,
                   const char* enabledName, const char* indexName,
                   std::string_view suffix, int index) {
  auto* inventory = dino.MyInventoryComponentField();
  auto* enabled = dino.FindProperty(FName(enabledName, EFindName::FNAME_Add));
  auto* attachmentIndex = dino.FindProperty(FName(indexName, EFindName::FNAME_Add));
  const auto asset = "PrimalItemArmor_TekStrider" + std::string(suffix);
  auto* type = LoadClass("Blueprint'/Game/Genesis2/CoreBlueprints/Items/Saddle/" +
                            asset + "." + asset + "'", UPrimalItem::GetPrivateStaticClass());
  if (!inventory || !enabled || !attachmentIndex || !type) return false;

  auto* existing = inventory->GetEquippedItemOfType(slot);
  if (!existing || existing->ClassField() != type) {
    if (existing) {
      existing->bForceDropDestruction().Set(true);
      existing->RemoveItemFromInventory(true, false);
    }
    auto* added = UPrimalItem::AddNewItem(type, inventory, true, true, 1, true, 1,
                                         false, 0, false, nullptr, 0, false, false);
    if (!added || inventory->GetEquippedItemOfType(slot) != added) return false;
  }

  enabled->Set(&dino, true);
  attachmentIndex->Set(&dino, index);
  return true;
}

int RigIndex(const json& rigs, const char* key) {
  const auto setting = rigs.find(key);
  if (setting == rigs.end() || !setting->is_number_integer() ||
      *setting < 0 || *setting >= 4) return -1;
  return setting->get<int>();
}

void TameForDelivery(APrimalDinoCharacter& dino, AShooterPlayerController& player) {
  auto* state = static_cast<AShooterPlayerState*>(player.PlayerStateField());
  FString name;
  state->GetPlayerName(&name);
  dino.TamingTeamIDField() = player.TargetingTeamField();
  dino.TamerStringField() = std::move(name);
  state->SetTribeTamingDinoSettings(&dino);
  dino.TameDino(&player, true, 0, true, true, true);
}

bool SetStats(APrimalDinoCharacter& dino, UPrimalCharacterStatusComponent& status,
              const Points& points, int level) {
  for (size_t index = 0; index < grantStats.size(); ++index) {
    if (points[index] && status.DontUseValueField()()[grantStats[index]]) return false;
  }

  status.ClearAllLevelUpPoints(false);
  status.ClearAllLevelUpPoints(true);
  dino.AbsoluteBaseLevelField() = level;
  status.SetBaseLevelNoStatChange(level);
  for (size_t index = 0; index < grantStats.size(); ++index)
    status.SetLevelUpPoints(grantStats[index], false, points[index]);
  status.RescaleAllStats();
  status.SetAllStatsToMaximumExcluding(Torpidity);

  if (status.GetCharacterLevel() != level) return false;
  for (size_t index = 0; index < grantStats.size(); ++index) {
    if (status.GetLevelUpPoints(grantStats[index], false) != points[index]) return false;
  }
  return true;
}

// Layout consumed by ASE's vanilla Cryopod. The dino bytes come from the engine serializer.
bool MakePodData(FCustomItemData& pod, APrimalDinoCharacter& dino,
                 UPrimalCharacterStatusComponent& status, double worldTime) {
  FARKDinoData data{};
  dino.GetDinoData(&data);
  if (!data.DinoClass || data.DinoData.Num() == 0) return false;

  pod.CustomDataName = FName("Dino", EFindName::FNAME_Add);
  pod.CustomDataNames.Add(FName("MissionTemporary", EFindName::FNAME_Add));
  pod.CustomDataNames.Add(FName("None", EFindName::FNAME_Find));

  const auto* current = status.CurrentStatusValuesField()();
  const auto* maximum = status.MaxStatusValuesField()();
  for (int index = 0; index < MAX; ++index) pod.CustomDataFloats.Add(current[index]);
  for (int index = 0; index < MAX; ++index) pod.CustomDataFloats.Add(maximum[index]);
  const bool female = dino.bIsFemale()();
  pod.CustomDataFloats.Add(female ? 1.f : 0.f);

  const std::array<double, 6> timesAndBreeding{
      worldTime,
      static_cast<double>(dino.BabyNextCuddleTimeField()) - worldTime,
      static_cast<double>(dino.NextAllowedMatingTimeField()),
      static_cast<double>(dino.RandomMutationsMaleField()),
      static_cast<double>(dino.RandomMutationsFemaleField()),
      status.DinoImprintingQualityField(),
  };
  for (double value : timesAndBreeding) pod.CustomDataDoubles.Doubles.Add(value);

  FString colors;
  dino.GetColorSetInidcesAsString(&colors);
  pod.CustomDataStrings.Add(data.DinoNameInMap);
  pod.CustomDataStrings.Add(data.DinoName);
  pod.CustomDataStrings.Add(colors);
  pod.CustomDataStrings.Add(FString(dino.bNeutered()() ? "NEUTERED" : ""));
  pod.CustomDataStrings.Add(FString(female ? "FEMALE" : "Male"));
  pod.CustomDataClasses.Add(data.DinoClass);
  FCustomItemByteArray bytes;
  bytes.Bytes = std::move(data.DinoData);
  pod.CustomDataBytes.ByteArrays.Add(std::move(bytes));

  return true;
}

bool HasPodData(UPrimalItem& item, const FCustomItemData& expected) {
  const auto& bytes = expected.CustomDataBytes.ByteArrays[0].Bytes;
  for (const auto& stored : item.CustomItemDatasField()) {
    if (stored.CustomDataName != expected.CustomDataName || stored.CustomDataClasses.Num() != 1 ||
        stored.CustomDataClasses[0] != expected.CustomDataClasses[0] ||
        stored.CustomDataBytes.ByteArrays.Num() == 0) continue;
    const auto& actual = stored.CustomDataBytes.ByteArrays[0].Bytes;
    if (actual.Num() == bytes.Num() &&
        std::equal(bytes.GetData(), bytes.GetData() + bytes.Num(), actual.GetData())) return true;
  }
  return false;
}

bool SameItemId(const FItemNetID& before, const FItemNetID& after) {
  return (before.ItemID1 || before.ItemID2) &&
      before.ItemID1 == after.ItemID1 && before.ItemID2 == after.ItemID2;
}

void SetPodData(UPrimalItem& item, const FCustomItemData& data) {
  auto copy = data;
  item.SetCustomItemData(&copy);
}

bool InsertPod(UPrimalInventoryComponent& inventory, UPrimalItem& item, const FCustomItemData& data) {
  auto* type = item.ClassField();
  auto* source = &item;
  SetPodData(item, data);
  item.UpdatedItem(true);
  const auto id = item.ItemIDField();
  std::vector<UPrimalItem*> existing;
  for (auto* current : inventory.InventoryItemsField()) existing.push_back(current);
  auto* added = inventory.AddItemObject(&item);

  const auto findInserted = [&]() -> UPrimalItem* {
    for (auto* current : inventory.InventoryItemsField()) {
      if (!current || current->ClassField() != type || current->bIsBlueprint()() ||
          current->GetItemQuantity() != 1) continue;
      if (current != added && current != source && !SameItemId(id, current->ItemIDField())) continue;
      if (std::find(existing.begin(), existing.end(), current) == existing.end()) return current;
    }
    return nullptr;
  };
  auto* received = findInserted();
  if (!received) return false;
  if (!HasPodData(*received, data)) SetPodData(*received, data);
  received->UpdatedItem(true);
  received = findInserted();
  return received && HasPodData(*received, data);
}

json PodFailure(const std::string& blueprint, const char* stage, const char* outcome = "pod-failed") {
  std::fprintf(stderr, "[ArkControlDinoGrant] Cryopod %s: %s\n", stage, blueprint.c_str());
  return {{"outcome", outcome}, {"mode", "pod"}};
}

long long ItemCount(UPrimalInventoryComponent& inventory, UClass* type) {
  long long count = 0;
  for (auto* item : inventory.InventoryItemsField()) {
    if (item && item->ClassField() == type && !item->bIsBlueprint()())
      count += item->GetItemQuantity();
  }
  return count;
}

struct DinoProfile {
  int mapCap{};
  int offset{};
  int cap{};
  int speciesMax{};
  int reserved{};
  int budget{};
  int fixed{};
  bool mapCapExempt{};
  std::string mode;
  std::vector<std::string> stats;
};

constexpr bool IsExtinctionTitan(std::string_view blueprint) {
  constexpr std::array<std::string_view, 3> titanClasses{
      ".DesertKaiju_Character_BP'", ".ForestKaiju_Character_BP'", ".IceKaiju_Character_BP'"};
  return blueprint.starts_with("Blueprint'/Game/Extinction/Dinos/") &&
      std::any_of(titanClasses.begin(), titanClasses.end(),
                  [blueprint](std::string_view name) { return blueprint.ends_with(name); });
}

constexpr int EffectiveCap(int mapCap, int offset, int speciesMax, bool mapCapExempt) {
  if (mapCapExempt || mapCap <= 0) return speciesMax;
  const auto cap = std::clamp(static_cast<long long>(mapCap) + offset, 1LL,
                              static_cast<long long>(INT_MAX));
  return static_cast<int>(speciesMax > 0 ? std::min<long long>(cap, speciesMax) : cap);
}

static_assert(IsExtinctionTitan(
    "Blueprint'/Game/Extinction/Dinos/ForestKaiju/ForestKaiju_Character_BP.ForestKaiju_Character_BP'"));
static_assert(!IsExtinctionTitan(
    "Blueprint'/Game/Extinction/Dinos/KingKaiju/KingKaiju_Character_BP.KingKaiju_Character_BP'"));
static_assert(EffectiveCap(450, 0, 2250, true) == 2250);
static_assert(EffectiveCap(450, 50, 0, false) == 500);
static_assert(EffectiveCap(450, 0, 471, false) == 450);
static_assert(IsTamedReaper(reaperKingBlueprint));
static_assert(IsTamedReaper(rReaperKingBlueprint));
static_assert(!IsTamedReaper(
    "Blueprint'/Game/Aberration/Dinos/Nameless/Xenomorph_Character_BP_Male.Xenomorph_Character_BP_Male'"));
static_assert(!IsTamedReaper(
    "Blueprint'/Game/Extinction/Dinos/Corrupt/Nameless/Xenomorph_Character_BP_Male_Tamed_Corrupt.Xenomorph_Character_BP_Male_Tamed_Corrupt'"));

DinoProfile Profile(const json& request, AShooterGameMode& mode,
                    APrimalDinoCharacter& prototype, bool mapCapExempt) {
  DinoProfile profile;
  profile.mapCapExempt = mapCapExempt;
  profile.mapCap = std::max(0, mode.DestroyTamesOverLevelClampField());
  profile.offset = mapCapExempt ? 0 : prototype.DestroyTamesOverLevelClampOffsetField();
  profile.speciesMax = request.at("speciesMax").get<int>();
  profile.cap = EffectiveCap(profile.mapCap, profile.offset, profile.speciesMax, mapCapExempt);
  profile.fixed = request.at("fixedLevel").get<int>();
  profile.reserved = request.at("reservedLevels").get<int>();
  profile.mode = request.at("mode").get<std::string>();
  if (profile.fixed == 0) {
    auto* status = prototype.MyCharacterStatusComponentField();
    for (const auto& allowed : request.at("stats")) {
      const auto name = allowed.get<std::string>();
      const auto found = std::find(statNames.begin(), statNames.end(), name);
      if (found == statNames.end()) continue;
      const auto index = std::distance(statNames.begin(), found);
      if (!status || !status->DontUseValueField()()[grantStats[index]]) profile.stats.push_back(name);
    }
    // A map with the engine cap disabled still defaults to 411 distributable points.
    profile.budget = std::min(static_cast<int>(profile.stats.size()) * 254,
        profile.cap ? std::max(0, profile.cap - profile.reserved - 1) : 411);
  }
  return profile;
}

json Dino(const json& request, bool inspection, AShooterPlayerController* player,
          UWorld& world, AShooterGameMode& mode, RCONClientConnection& connection,
          uint64 steamId, bool& attempted) {
  const auto blueprint = request.at("blueprint").get<std::string>();
  auto* type = LoadClass(blueprint, APrimalDinoCharacter::GetPrivateStaticClass());
  auto* prototype = type ? static_cast<APrimalDinoCharacter*>(type->GetDefaultObject(true)) : nullptr;
  if (!prototype) return {{"outcome", "species-unavailable"}};

  auto profile = Profile(request, mode, *prototype, IsExtinctionTitan(blueprint));
  auto expectedMode = request.value("expectedMode", std::string("pod"));
  // Try DS first even for legacy ground-delivery requests.
  if (profile.mode == "spawn") profile.mode = "soul";
  if (expectedMode == "spawn") expectedMode = "soul";
  if (profile.mapCapExempt && (inspection || expectedMode == "soul")) profile.mode = "soul";
  if (!inspection && expectedMode != profile.mode) return {{"outcome", "species-unavailable"}};
  const bool soul = profile.mode == "soul";
  if (profile.cap && (profile.fixed ? profile.fixed > profile.cap : profile.cap <= profile.reserved))
    return {{"outcome", "level-limit"}};
  if (inspection) {
    const int maxLevel = profile.fixed > 0 ? profile.fixed : profile.cap;
    return {{"outcome", "delivered"}, {"profile", {
      {"mapCap", profile.mapCap}, {"speciesOffset", profile.offset},
      {"effectiveCap", maxLevel ? json(maxLevel) : json(nullptr)},
      {"fixedLevel", profile.fixed ? json(profile.fixed) : json(nullptr)},
      {"reservedLevels", profile.reserved}, {"pointBudget", profile.budget},
      {"mode", profile.mode}, {"stats", profile.stats},
    }}};
  }

  const auto rigs = request.find("stryderRigs");
  int headRig = -1;
  int bodyRig = -1;
  if (rigs != request.end()) {
    if (blueprint != stryderBlueprint || !rigs->is_object()) return {{"outcome", "rigs-rejected"}};
    headRig = RigIndex(*rigs, "head");
    bodyRig = RigIndex(*rigs, "body");
    if (headRig < 0 || bodyRig < 0) return {{"outcome", "rigs-rejected"}};
  }

  const auto& inputPoints = request.at("points");
  if (!inputPoints.is_array() || inputPoints.size() != grantStats.size()) return {{"outcome", "stats-rejected"}};
  Points points{};
  for (size_t i = 0; i < points.size(); ++i) {
    if (!inputPoints[i].is_number_integer()) return {{"outcome", "stats-rejected"}};
    points[i] = inputPoints[i].get<int>();
    if (points[i] < 0 || points[i] > 254 ||
        (points[i] && std::find(profile.stats.begin(), profile.stats.end(), statNames[i]) == profile.stats.end()))
      return {{"outcome", "stats-rejected"}};
  }
  const int used = std::accumulate(points.begin(), points.end(), 0);
  if (used > profile.budget) return {{"outcome", "level-limit"}};
  const int level = profile.fixed ? profile.fixed : used + 1;
  if (request.value("expectedLevel", level) != level) return {{"outcome", "level-limit"}};
  auto* inventory = player->GetPlayerInventoryComponent();
  if (!inventory) return {{"outcome", "not-ready"}};
  const bool full = inventory->AbsoluteMaxInventoryItemsField() > 0 &&
      inventory->InventoryItemsField().Num() >= inventory->AbsoluteMaxInventoryItemsField();

  auto& api = ArkApi::GetApiUtils();
  const bool reaperPod = profile.mode == "pod" && IsTamedReaper(blueprint);
  // The actor stays temporary until its level, ownership and delivery mode are verified.
  const auto destroy = [](APrimalDinoCharacter* actor) {
    if (!actor->IsPendingKillPending()) actor->Destroy(true, false);
  };
  std::unique_ptr<APrimalDinoCharacter, decltype(destroy)> dino(
      api.SpawnDino(player, FString(blueprint.c_str()), nullptr, profile.fixed ? level : 1, !reaperPod, false),
      destroy);
  if (!dino || dino->IsPendingKillPending() || dino->IsDead())
    return {{"outcome", "species-unavailable"}};
  if (reaperPod) {
    TameForDelivery(*dino, *player);
    if (dino->ClassField() == type && dino->bIsBaby()()) dino->SetBabyAge(1.f);
  }
  if (dino->IsPendingKillPending() || dino->IsDead() ||
      dino->TargetingTeamField() != player->TargetingTeamField())
    return {{"outcome", "species-unavailable"}};
  auto* status = dino->MyCharacterStatusComponentField();
  if (!status) return {{"outcome", "stats-rejected"}};
  if (!ApplyDinoGender(*dino, request)) return {{"outcome", "stats-rejected"}};
  const int actualCap = profile.mapCapExempt ? profile.cap :
      EffectiveCap(profile.mapCap, dino->DestroyTamesOverLevelClampOffsetField(),
                   profile.speciesMax, false);
  if (actualCap && static_cast<long long>(level) + profile.reserved > actualCap)
    return {{"outcome", "level-limit"}};
  if (profile.fixed) {
    // Let the engine keep its generated stat template, including its fixed-level tame bonuses.
    if (status->GetCharacterLevel() != level) {
      status->SetBaseLevelNoStatChange(level);
      status->RescaleAllStats();
      status->SetAllStatsToMaximumExcluding(Torpidity);
    }
    if (status->GetCharacterLevel() != level) return {{"outcome", "stats-rejected"}};
  } else if (!SetStats(*dino, *status, points, level)) {
    return {{"outcome", "stats-rejected"}};
  }
  if (rigs != request.end() &&
      (!EquipStryderRig(*dino, EPrimalEquipmentType::Hat, "set head attachment",
                      "head attachment index", stryderHeadRigs[headRig], headRig) ||
       !EquipStryderRig(*dino, EPrimalEquipmentType::Shirt, "set chest attachment",
                      "chest attachment index", stryderBodyRigs[bodyRig], bodyRig)))
    return {{"outcome", "rigs-rejected"}};

  // SpawnDino created this exact tame at the player. Keep it instead of spawning another.
  const auto keepNearby = [&]() -> json {
    if (!dino || dino->IsPendingKillPending() || dino->IsDead() ||
        api.FindPlayerFromSteamId(steamId) != player ||
        dino->TargetingTeamField() != player->TargetingTeamField())
      return {{"outcome", "uncertain"}, {"mode", "spawn"}};
    attempted = true;
    dino.release();
    return {{"outcome", "delivered"}, {"mode", "spawn"}};
  };
  if (full) return keepNearby();
  const auto trap = [&]() -> json {
    auto* soulClass = LoadClass(soulTrapBlueprint, UPrimalItem::GetPrivateStaticClass());
    if (!soulClass) return keepNearby();
    auto* cheatManager = connection.CheatManagerField();
    if (!cheatManager) cheatManager = mode.GlobalCommandsCheatManagerField();
    if (!cheatManager) return keepNearby();
    const auto id1 = dino->DinoID1Field();
    const auto id2 = dino->DinoID2Field();
    if (!id1 && !id2) return keepNearby();
    const auto before = ItemCount(*inventory, soulClass);
    const auto text = "TrapDino_DS " + std::to_string(id1) + ',' + std::to_string(id2) +
        ',' + std::to_string(steamId);
    FString trapCommand(text.c_str());
    attempted = true;
    cheatManager->ScriptCommand(&trapCommand);

    const bool trapped = dino->IsPendingKillPending();
    if (trapped) dino.release();
    auto* recipient = api.FindPlayerFromSteamId(steamId);
    const bool sameInventory = recipient == player &&
        recipient->GetPlayerInventoryComponent() == inventory;
    const auto result = VerifyTrap(trapped, sameInventory, before,
        sameInventory ? ItemCount(*inventory, soulClass) : 0);
    if (result == TrapOutcome::KeepNearby) return keepNearby();
    return {{"outcome", result == TrapOutcome::Delivered ? "delivered" : "uncertain"}, {"mode", "soul"}};
  };

  FCustomItemData data{};
  UPrimalItem* item = nullptr;
  const auto prepare = [&]() {
    const auto fallback = [&](const char* stage) {
      std::fprintf(stderr, "[ArkControlDinoGrant] Cryopod %s, trying DS: %s\n", stage, blueprint.c_str());
      return false;
    };
    if (!dino->CanCryo(player)) return fallback("creature declined");
    auto* cryopodClass = LoadClass(cryopodBlueprint, UPrimalItem::GetPrivateStaticClass());
    if (!cryopodClass) return fallback("item class unavailable");
    if (!MakePodData(data, *dino, *status, world.TimeSecondsField()))
      return fallback("creature serialization failed");
    item = UPrimalItem::AddNewItem(cryopodClass, nullptr, false, true, 0, true, 1, false, 0,
                                  false, nullptr, 0, false, false);
    return item != nullptr || fallback("item creation failed");
  };
  const auto insert = [&]() -> json {
    attempted = true;
    if (!InsertPod(*inventory, *item, data))
      return PodFailure(blueprint, "inventory verification failed", "uncertain");
    if (reaperPod) {
      try {
        api.SendChatMessage(player, L"[方舟控制台]", L"死神之王的低温舱已发送到你的背包。");
      } catch (...) {
        std::fprintf(stderr, "[ArkControlDinoGrant] Could not display the delivery confirmation.\n");
      }
    }
    return {{"outcome", "delivered"}, {"mode", "pod"}};
  };
  return DeliverCreature(soul, prepare, insert, trap);
}

struct Material {
  std::string id;
  UClass* type{};
  int stack{};
};

using AquaticaItems = std::unordered_map<std::string, UClass*>;

std::string ItemNameKey(std::string_view name) {
  std::string key;
  for (unsigned char ch : name) {
    if (std::isalnum(ch)) key.push_back(static_cast<char>(std::tolower(ch)));
  }
  return key;
}

AquaticaItems IndexAquaticaItems(UPrimalGameData& data) {
  AquaticaItems index;
  const auto add = [&index](UClass* type) {
    if (!type) return;
    FString path;
    type->GetPathName(&path, nullptr);
    if (!path.ToString().starts_with("/Game/Abyss/")) return;
    auto* item = static_cast<UPrimalItem*>(type->GetDefaultObject(true));
    if (!item) return;
    auto key = ItemNameKey(item->DescriptiveNameBaseField().ToString());
    if (key.empty()) return;
    const auto [entry, added] = index.emplace(std::move(key), type);
    if (!added && entry->second != type) entry->second = nullptr;
  };
  for (const auto& type : data.MasterItemListField()) add(type.uClass);
  for (auto* engram : data.EngramBlueprintEntriesField()) {
    if (engram) add(engram->BluePrintEntryField().uClass);
  }
  return index;
}

Material ResolveMaterial(const json& entry, UWorld& world, UPrimalGameData* data,
                         const AquaticaItems& aquatica) {
  Material material;
  material.id = entry.at("id").get<std::string>();
  auto* base = UPrimalItem::GetPrivateStaticClass();
  UClass* type = nullptr;
  if (entry.at("blueprint").is_string()) type = LoadClass(entry.at("blueprint").get<std::string>(), base);
  if (!type && entry.contains("assetName")) {
    const auto name = ItemNameKey(entry.at("assetName").get<std::string>());
    if (const auto existing = aquatica.find(name); existing != aquatica.end()) type = existing->second;
  }
  if (!type || !type->IsChildOf(base)) return material;
  if (data) {
    TSubclassOf<UObject> resolved{};
    UPrimalGameData::GetRemappedClass(&resolved, &data->Remap_ItemsField(), type);
    UClass* remap = resolved.uClass;
    if (remap && remap->IsChildOf(base)) type = remap;
  }
  auto* item = static_cast<UPrimalItem*>(type->GetDefaultObject(true));
  if (!item) return material;
  material.type = type;
  material.stack = std::max(1, item->GetMaxItemQuantity(&world));
  return material;
}

json Materials(const json& request, bool inspection, AShooterPlayerController* player,
               UWorld& world, bool& attempted) {
  const auto& entries = request.at("items");
  if (!entries.is_array() || entries.empty() || entries.size() > 1000)
    return {{"outcome", "material-unavailable"}};
  auto* data = ArkApi::GetApiUtils().GetGameData();
  const bool needsAquaticaIndex = std::any_of(entries.begin(), entries.end(), [](const json& entry) {
    return entry.contains("assetName");
  });
  const auto aquatica = data && needsAquaticaIndex ? IndexAquaticaItems(*data) : AquaticaItems{};
  std::vector<Material> materials;
  materials.reserve(entries.size());
  for (const auto& entry : entries) materials.push_back(ResolveMaterial(entry, world, data, aquatica));
  if (inspection) {
    auto stacks = json::array();
    for (const auto& material : materials)
      stacks.push_back({{"id", material.id}, {"stack", material.type ? json(material.stack) : json(nullptr)}});
    return {{"outcome", "delivered"}, {"stacks", std::move(stacks)}};
  }
  const auto quantity = request.at("quantity").get<long long>();
  if (quantity < 1 || quantity > INT_MAX) return {{"outcome", "material-unavailable"}};
  auto* inventory = player->GetPlayerInventoryComponent();
  if (!inventory) return {{"outcome", "not-ready"}};
  int complete = 0;
  int received = 0;
  auto amounts = json::array();
  for (const auto& material : materials) {
    int delivered = 0;
    if (material.type) {
      const auto before = ItemCount(*inventory, material.type);
      attempted = true;
      // Native insertion applies the actual stack rules and stops at the engine inventory limit.
      // Counting units before and after provides a receipt without testing backpack capacity.
      inventory->IncrementItemTemplateQuantity(material.type, static_cast<int>(quantity),
          true, false, nullptr, nullptr, true, false, false, false, true, false, true);
      delivered = static_cast<int>(
          std::clamp(ItemCount(*inventory, material.type) - before, 0LL, quantity));
    }
    if (delivered == quantity) ++complete;
    if (delivered > 0) ++received;
    amounts.push_back({{"id", material.id}, {"delivered", delivered}});
  }
  const char* outcome = complete == materials.size() ? "delivered" :
      received > 0 ? "partial" : attempted ? "no-items-delivered" : "material-unavailable";
  return {{"outcome", outcome}, {"amounts", std::move(amounts)}};
}

json Process(const json& request, UWorld* world, RCONClientConnection& connection, bool& attempted) {
  auto& api = ArkApi::GetApiUtils();
  auto* mode = api.GetShooterGameMode();
  if (!world || !mode || api.GetStatus() != ArkApi::ServerStatus::Ready) return {{"outcome", "not-ready"}};

  const auto steam = request.at("steamId").get<std::string>();
  uint64 steamId{};
  const auto [end, error] = std::from_chars(steam.data(), steam.data() + steam.size(), steamId);
  if (steam.size() != 17 || !steam.starts_with("765") || error != std::errc{} ||
      end != steam.data() + steam.size()) return {{"outcome", "stats-rejected"}};
  const auto now = std::chrono::duration_cast<std::chrono::milliseconds>(
      std::chrono::system_clock::now().time_since_epoch()).count();
  if (request.at("expiresAt").get<long long>() <= now) return {{"outcome", "not-ready"}};
  const auto kind = request.at("kind").get<std::string>();
  if (kind == "dino-map-info") {
    return {{"outcome", "delivered"}, {"mapRules", {
      {"mapCap", std::max(0, mode->DestroyTamesOverLevelClampField())},
      {"soulStorageAvailable", LoadClass(soulTrapBlueprint, UPrimalItem::GetPrivateStaticClass()) != nullptr},
    }}};
  }
  const bool inspection = kind == "dino-info" || kind == "materials-info";
  AShooterPlayerController* player = nullptr;
  if (!inspection) {
    player = api.FindPlayerFromSteamId(steamId);
    if (!player) return {{"outcome", "offline"}};
    auto* character = player->GetPlayerCharacter();
    if (!character || character->IsDead() || !player->PlayerStateField()) return {{"outcome", "not-ready"}};
  }
  if (kind == "dino" || kind == "dino-info")
    return Dino(request, inspection, player, *world, *mode, connection, steamId, attempted);
  if (kind == "materials" || kind == "materials-info")
    return Materials(request, inspection, player, *world, attempted);
  return {{"outcome", "stats-rejected"}};
}

fs::path RequestDirectory() {
  std::wstring exe(32768, L'\0');
  const auto copied = GetModuleFileNameW(nullptr, exe.data(), static_cast<DWORD>(exe.size()));
  if (!copied || copied >= exe.size()) throw std::runtime_error("Cannot resolve ARK executable path");
  exe.resize(copied);
  return fs::path(exe).parent_path().parent_path().parent_path() / L"Saved" / L"ArkControlGrants";
}

// Drain callbacks on explicit plugin unload, never in a CRT destructor under the loader lock.
GrantIO* io{};

void RconGrant(RCONClientConnection* connection, RCONPacket* packet, UWorld* world) {
  if (!connection || !packet || !connection->IsAuthenticatedField()) return;
  std::istringstream input(packet->Body.ToString());
  std::string verb;
  std::string lease;
  std::string extra;
  input >> verb;
  if (!(input >> lease)) {
    FString reply(responseTag);
    connection->SendMessageW(packet->Id, 0, &reply);
    return;
  }
  if ((lease == "map-rules" || lease == "stryder-rigs") && !(input >> extra)) {
    FString reply(lease == "map-rules" ? mapRulesTag : stryderRigsTag);
    connection->SendMessageW(packet->Id, 0, &reply);
    return;
  }
  if (lease == "prepare" || lease == "commit") {
    const bool prepare = lease == "prepare";
    if (!io || !(input >> lease) || !IsUuid(lease) || input >> extra) return;
    try {
      const char* status = "busy";
      if (prepare) {
        if (io->Prepare(lease)) status = "preparing";
      } else if (const auto* request = io->Claim(lease)) {
        bool attempted = false;
        json receipt;
        try {
          receipt = Process(*request, world, *connection, attempted);
        } catch (...) {
          receipt = {{"outcome", attempted ? "uncertain" : "stats-rejected"}};
        }
        io->Complete(std::move(receipt));
        status = "submitted";
      }
      const auto text = std::string("ARK_CONTROL_GRANT_IO_V1 ") + status + ' ' + lease;
      FString reply(text.c_str());
      connection->SendMessageW(packet->Id, 0, &reply);
    } catch (...) {}
    return;
  }
  // Legacy agents require the receipt to be durable before the original response.
  if (!IsUuid(lease) || input >> extra) return;

  try {
    const auto folder = RequestDirectory();
    const auto target = folder / (lease + ".receipt.json");
    if (!fs::exists(target)) {
      const auto pending = folder / (lease + ".json");
      const auto working = folder / (lease + ".working");
      if (!MoveFileExW(pending.c_str(), working.c_str(), MOVEFILE_WRITE_THROUGH)) return;
      bool attempted = false;
      json receipt;
      try {
        std::ifstream source(working, std::ios::binary);
        if (!source || fs::file_size(working) > 512 * 1024) throw std::runtime_error("Invalid grant file");
        const auto request = json::parse(source);
        if (request.at("leaseId") != lease) throw std::runtime_error("Invalid grant lease");
        receipt = Process(request, world, *connection, attempted);
      } catch (...) {
        receipt = {{"outcome", attempted ? "uncertain" : "stats-rejected"}};
      }
      receipt["leaseId"] = lease;
      if (!GrantIO::Write(target, receipt)) return;
      std::error_code ignored;
      fs::remove(working, ignored);
    }
    const auto text = std::string(responseTag) + ' ' + lease;
    FString reply(text.c_str());
    connection->SendMessageW(packet->Id, 0, &reply);
  } catch (...) {
    // The agent records an uncertain result if the authenticated command has no receipt.
  }
}
} // namespace

extern "C" __declspec(dllexport) void Plugin_Init() {
  if (io) return;
  try {
    auto next = std::make_unique<GrantIO>(RequestDirectory());
    ArkApi::GetCommands().AddRconCommand(command, &RconGrant);
    io = next.release();
  } catch (...) {
    std::fputs("[ArkControlDinoGrant] Cannot start grant worker.\n", stderr);
  }
}

extern "C" __declspec(dllexport) void Plugin_Unload() {
  if (!io) return;
  ArkApi::GetCommands().RemoveRconCommand(command);
  auto* previous = io;
  io = nullptr;
  delete previous;
}
