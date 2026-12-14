#pragma once

#include "../shared/GameSupport.h"

#include <chrono>
#include <filesystem>
#include <optional>
#include <string>
#include <string_view>
#include <unordered_map>

namespace Guard {
using ArkControl::json;
using ArkControl::Clock;
using ArkControl::ClassName;
using ArkControl::Controller;
using ArkControl::Entry;
using ArkControl::Identity;
namespace Spool = ArkControl::Spool;

struct Settings {
  bool c4Limit = true;
  bool lootProtection = true;
  int lootDistanceCm = 450;
  bool lootLineOfSight = true;
  bool armorProtection = true;
  int armorSwapCooldownMs = 350;
  bool fireRateControl = true;
  int minShotIntervalMs = 40;
  std::unordered_map<std::string, int> weaponMinShotIntervalMs;
  bool ballistics = true;
};

const Settings& Config();
void LoadConfig();
bool CanInspect() noexcept;
AShooterPlayerController* OwnerPlayer(AActor* actor);
bool IsAuthority(AActor* actor);
FVector Position(AActor* actor);
json Vector(const FVector& value);
void Status(std::string_view module, bool loaded) noexcept;
void Anomaly(AShooterPlayerController* player, std::string_view reason, std::string_view detail = {},
             json building = nullptr) noexcept;

namespace BuildingZones {
void Start();
bool Refresh() noexcept;
void Clear() noexcept;
void Inspect(APrimalStructure* structure, AShooterPlayerController* player, const FVector& location) noexcept;
}

namespace C4 { bool Start(); void Stop(); }
namespace Loot { bool Start(); void Stop(); }
namespace Armor { bool Start(); void Stop(); }
namespace Weapons { bool Start(); void Stop(); }
namespace Ballistics {
bool Start();
void Stop();
class ShotCapture {
public:
  ShotCapture(AShooterPlayerController* player, AShooterWeapon* weapon,
              std::string_view className, std::optional<int> switchMs) noexcept;
  ~ShotCapture();
  ShotCapture(const ShotCapture&) = delete;
  ShotCapture& operator=(const ShotCapture&) = delete;
  void Confirm() noexcept;
private:
  json event_;
  AShooterWeapon* weapon_{};
  ShotCapture* previous_{};
  static thread_local ShotCapture* current_;
public:
  static const json* Current(AShooterWeapon* weapon) noexcept;
};
void Rejected(AShooterPlayerController* player, std::string_view weapon, int minIntervalMs) noexcept;
}
}
