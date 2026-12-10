#include "Guard.h"

#include <algorithm>
#include <cmath>
#include <cstring>
#include <fstream>
#include <stdexcept>

namespace Guard {
namespace {
Settings settings;
}

const Settings& Config() { return settings; }

void LoadConfig() {
  const auto path = ArkControl::PluginDirectory() / L"Config.json";
  if (!std::filesystem::exists(path)) return;
  if (std::filesystem::file_size(path) > 65536) throw std::runtime_error("Config.json exceeds 64 KiB");
  std::ifstream in(path, std::ios::binary);
  const auto data = json::parse(in);
  Settings next;
  next.c4Limit = data.value("C4Limit", true);
  next.lootProtection = data.value("LootProtection", true);
  next.lootDistanceCm = std::clamp(data.value("LootDistanceCm", 450), 50, 3000);
  next.lootLineOfSight = data.value("LootLineOfSight", true);
  next.armorProtection = data.value("ArmorProtection", true);
  next.armorSwapCooldownMs = std::clamp(data.value("ArmorSwapCooldownMs", 350), 0, 15000);
  next.fireRateControl = data.value("FireRateControl", true);
  next.minShotIntervalMs = std::clamp(data.value("MinShotIntervalMs", 40), 0, 15000);
  if (const auto it = data.find("WeaponMinShotIntervalMs"); it != data.end()) {
    if (!it->is_object() || it->size() > 200) throw std::runtime_error("Invalid weapon interval table");
    for (const auto& [name, ms] : it->items())
      next.weaponMinShotIntervalMs.emplace(name, std::clamp(ms.get<int>(), 0, 15000));
  }
  next.ballistics = data.value("Ballistics", true);
  settings = std::move(next);
}

AShooterPlayerController* OwnerPlayer(AActor* actor) {
  if (!actor || actor->IsPendingKillPending()) return nullptr;
  auto* type = AShooterCharacter::GetPrivateStaticClass(L"/Script/ShooterGame");
  if (!type || !actor->IsA(type)) return nullptr;
  auto* player = Controller(static_cast<AShooterCharacter*>(actor)->ControllerField());
  return player && player->GetPlayerCharacter() == actor ? player : nullptr;
}

bool IsAuthority(AActor* actor) {
  return actor && static_cast<int>(actor->RoleField().GetValue()) == 3;
}

FVector Position(AActor* actor) {
  auto* root = actor ? actor->RootComponentField() : nullptr;
  if (!root) return FVector{};
  float translation[3]{};
  std::memcpy(translation, &root->ComponentToWorldField().Translation, sizeof(translation));
  return FVector(translation[0], translation[1], translation[2]);
}

json Vector(const FVector& value) {
  if (!std::isfinite(value.X) || !std::isfinite(value.Y) || !std::isfinite(value.Z)) return nullptr;
  return json::array({value.X, value.Y, value.Z});
}

void Status(std::string_view module, bool loaded) noexcept {
  ArkControl::LogStatus("ArkControlPlayerGuard", module, loaded);
}

void Anomaly(AShooterPlayerController* player, std::string_view reason, std::string_view detail,
             json building) noexcept {
  try {
    auto event = Entry("anomalies", player);
    if (event.is_null()) {
      event = {{"id", ArkControl::Id()}, {"at", ArkControl::Timestamp()}, {"stream", "anomalies"},
          {"player", {{"steamId", nullptr}, {"steamName", ""}, {"gameName", ""}}}};
    }
    event["reason"] = reason;
    if (!detail.empty()) event["detail"] = detail;
    if (!building.is_null()) event["building"] = std::move(building);
    Spool::Publish(std::move(event), true);
  } catch (...) {
    Status("anomaly-record", false);
  }
}
}
