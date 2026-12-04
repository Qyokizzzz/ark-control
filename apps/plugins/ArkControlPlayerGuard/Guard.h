#pragma once

#include <API/ARK/Ark.h>
#include <json.hpp>

#include <chrono>
#include <filesystem>
#include <optional>
#include <string>
#include <string_view>
#include <unordered_map>

namespace Guard {
using nlohmann::json;
using Clock = std::chrono::steady_clock;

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
  bool playerCommands = true;
};

const Settings& Config();
void LoadConfig();
std::filesystem::path DataPath();
std::string Id();
std::string ClassName(UObject* object);
AShooterPlayerController* Controller(AController* controller);
AShooterPlayerController* OwnerPlayer(AActor* actor);
bool IsAuthority(AActor* actor);
FVector Position(AActor* actor);
json Vector(const FVector& value);
json Identity(AShooterPlayerController* player);
json Entry(std::string_view stream, AShooterPlayerController* player);
void Status(std::string_view module, bool loaded) noexcept;
void Anomaly(AShooterPlayerController* player, std::string_view reason, std::string_view detail = {}) noexcept;

namespace Spool {
void Start();
void Stop();
bool Publish(json entry, bool urgent = false);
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
namespace PlayerCommands { bool Start(); void Stop(); }
namespace PlayerPresence { bool Start(); void Stop(); }
}
