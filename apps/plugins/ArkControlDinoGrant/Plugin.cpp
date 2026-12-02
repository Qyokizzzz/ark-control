#include <API/ARK/Ark.h>

#include <algorithm>
#include <array>
#include <charconv>
#include <memory>
#include <numeric>
#include <sstream>
#include <string>
#include <string_view>

namespace {
constexpr char command[] = "ArkControl.GrantDino";
constexpr char responseTag[] = "ARK_CONTROL_DINO_GRANT_V1";
constexpr char cryopodBlueprint[] =
    "Blueprint'/Game/Extinction/CoreBlueprints/Weapons/PrimalItem_WeaponEmptyCryopod.PrimalItem_WeaponEmptyCryopod'";

using namespace EPrimalCharacterStatusValue;
constexpr std::array grantStats{Health, Stamina, Oxygen, Food, Weight, MeleeDamageMultiplier,
                                SpeedMultiplier, CraftingSpeedMultiplier};

struct Grant {
  uint64 steamId{};
  std::string blueprint;
  int levelCap{};
  std::array<int, grantStats.size()> points{};
};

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

template <typename Number>
bool ParseNumber(std::string_view text, Number& value) {
  const auto [end, error] = std::from_chars(text.data(), text.data() + text.size(), value);
  return error == std::errc{} && end == text.data() + text.size();
}

bool ParseGrant(std::istringstream& input, Grant& grant) {
  std::string steamId;
  std::string cap;
  if (!(input >> steamId >> grant.blueprint >> cap)) return false;
  if (steamId.size() != 17 || !steamId.starts_with("765") || !ParseNumber(steamId, grant.steamId))
    return false;
  if (!ParseNumber(cap, grant.levelCap) || grant.levelCap < 1) return false;

  const std::string_view blueprint = grant.blueprint;
  if (!blueprint.starts_with("Blueprint'/Game/") || !blueprint.ends_with("'") ||
      blueprint.find("..") != std::string_view::npos ||
      blueprint.find_first_not_of("abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789_/.-",
                                  11) != blueprint.size() - 1)
    return false;

  std::string token;
  for (int& points : grant.points) {
    if (!(input >> token) || !ParseNumber(token, points) || points < 0 || points > 254) return false;
  }
  return !(input >> token);
}

bool SetStats(APrimalDinoCharacter& dino, UPrimalCharacterStatusComponent& status,
              const Grant& grant, int level) {
  for (size_t index = 0; index < grantStats.size(); ++index) {
    if (grant.points[index] && status.DontUseValueField()()[grantStats[index]]) return false;
  }

  status.ClearAllLevelUpPoints(false);
  status.ClearAllLevelUpPoints(true);
  dino.AbsoluteBaseLevelField() = level;
  status.SetBaseLevelNoStatChange(level);
  for (size_t index = 0; index < grantStats.size(); ++index)
    status.SetLevelUpPoints(grantStats[index], false, grant.points[index]);
  status.RescaleAllStats();
  status.SetAllStatsToMaximumExcluding(Torpidity);

  if (status.GetCharacterLevel() != level) return false;
  for (size_t index = 0; index < grantStats.size(); ++index) {
    if (status.GetLevelUpPoints(grantStats[index], false) != grant.points[index]) return false;
  }
  return true;
}

// Layout consumed by ASE's vanilla Cryopod. The dino bytes come from the engine serializer.
bool FillPod(UPrimalItem& item, APrimalDinoCharacter& dino, UPrimalCharacterStatusComponent& status,
             double worldTime) {
  FARKDinoData data{};
  dino.GetDinoData(&data);
  if (!data.DinoClass || data.DinoData.Num() == 0) return false;

  FCustomItemData pod{};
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

  item.SetCustomItemData(&pod);
  item.UpdatedItem(true);
  return true;
}

const char* Deliver(const Grant& grant, UWorld* world, bool& insertionAttempted) {
  auto& api = ArkApi::GetApiUtils();
  auto* gameMode = api.GetShooterGameMode();
  if (!world || !gameMode || api.GetStatus() != ArkApi::ServerStatus::Ready) return "not-ready";

  const int usedPoints = std::accumulate(grant.points.begin(), grant.points.end(), 0);
  const int budget = 411 + std::max(0, grant.levelCap - 500);
  const int level = usedPoints + 1;
  const int mapCap = gameMode->DestroyTamesOverLevelClampField();
  if (usedPoints > budget || level > grant.levelCap || (mapCap > 0 && level > mapCap))
    return "level-limit";

  auto* player = api.FindPlayerFromSteamId(grant.steamId);
  if (!player) return "offline";
  auto* character = player->GetPlayerCharacter();
  if (!character || character->IsDead() || !player->PlayerStateField()) return "not-ready";
  auto* inventory = player->GetPlayerInventoryComponent();
  if (!inventory) return "not-ready";
  const int limit = inventory->AbsoluteMaxInventoryItemsField();
  if (limit > 0 && inventory->InventoryItemsField().Num() >= limit) return "inventory-full";

  FString blueprint(grant.blueprint.c_str());
  auto* dinoClass = UVictoryCore::BPLoadClass(&blueprint);
  if (!dinoClass || !dinoClass->IsChildOf(APrimalDinoCharacter::GetPrivateStaticClass()))
    return "species-unavailable";

  FString cryopodPath(cryopodBlueprint);
  auto* cryopodClass = UVictoryCore::BPLoadClass(&cryopodPath);
  if (!cryopodClass || !cryopodClass->IsChildOf(UPrimalItem::GetPrivateStaticClass()))
    return "pod-failed";
  auto* item = UPrimalItem::AddNewItem(cryopodClass, nullptr, false, false, 0, false, 1, false, 0,
                                       false, nullptr, 0, false, false);
  if (!item) return "pod-failed";

  // Destroy the temporary actor on every exit. The inventory receives only the serialized creature.
  const auto destroy = [](APrimalDinoCharacter* actor) { actor->Destroy(true, false); };
  const std::unique_ptr<APrimalDinoCharacter, decltype(destroy)> dino(
      api.SpawnDino(player, blueprint, nullptr, 1, true, false), destroy);
  if (!dino) return "species-unavailable";

  auto* status = dino->MyCharacterStatusComponentField();
  if (!status || !SetStats(*dino, *status, grant, level)) return "stats-rejected";
  if (!FillPod(*item, *dino, *status, world->TimeSecondsField())) return "pod-failed";

  insertionAttempted = true;
  return inventory->AddItemObject(item) ? "delivered" : "uncertain";
}

void RconGrant(RCONClientConnection* connection, RCONPacket* packet, UWorld* world) {
  if (!connection || !packet || !connection->IsAuthenticatedField()) return;
  std::istringstream input(packet->Body.ToString());
  std::string verb;
  std::string lease;
  input >> verb;
  if (!(input >> lease)) {
    FString reply(responseTag);
    connection->SendMessageW(packet->Id, 0, &reply);
    return;
  }
  if (!IsUuid(lease)) return;

  Grant grant;
  bool insertionAttempted = false;
  const char* outcome;
  try {
    outcome = ParseGrant(input, grant) ? Deliver(grant, world, insertionAttempted) : "stats-rejected";
  } catch (...) {
    outcome = insertionAttempted ? "uncertain" : "pod-failed";
  }
  const std::string replyText = std::string(responseTag) + ' ' + lease + ' ' + outcome;
  FString reply(replyText.c_str());
  connection->SendMessageW(packet->Id, 0, &reply);
}
} // namespace

extern "C" __declspec(dllexport) void Plugin_Init() {
  ArkApi::GetCommands().AddRconCommand(command, &RconGrant);
}

extern "C" __declspec(dllexport) void Plugin_Unload() {
  ArkApi::GetCommands().RemoveRconCommand(command);
}
