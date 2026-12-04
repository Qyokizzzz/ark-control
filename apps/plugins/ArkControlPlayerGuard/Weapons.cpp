#include "Guard.h"

#include <algorithm>

namespace Guard::Weapons {
namespace {
constexpr auto fireHook = "AShooterWeapon.TryFireWeapon";
constexpr auto handleFireHook = "AShooterWeapon.DoHandleFiring";
constexpr auto equipHook = "AShooterWeapon.OnEquip";
DECLARE_HOOK(GuardFire, bool, AShooterWeapon*);
DECLARE_HOOK(GuardHandleFire, void, AShooterWeapon*);
DECLARE_HOOK(GuardWeaponEquip, void, AShooterWeapon*);
bool fireInstalled{};
bool handleFireInstalled{};
bool equipInstalled{};

struct ShotRate {
  Clock::time_point ready{};
};
struct Equipped {
  AShooterWeapon* weapon{};
  std::optional<Clock::time_point> equippedAt;
  Clock::time_point seen{};
  std::unordered_map<std::string, ShotRate> byWeapon;
};
std::unordered_map<uint64, Equipped> players;
thread_local AShooterWeapon* firing{};

struct FiringScope {
  AShooterWeapon* previous = firing;
  explicit FiringScope(AShooterWeapon* weapon) { firing = weapon; }
  ~FiringScope() { firing = previous; }
};

uint64 ShooterId(AShooterWeapon* weapon) {
  auto* player = weapon && !weapon->IsPendingKillPending() && IsAuthority(weapon)
      ? OwnerPlayer(weapon->MyPawnField()) : nullptr;
  return player ? ArkApi::GetApiUtils().GetSteamIdFromController(player) : 0;
}

void Hook_GuardWeaponEquip(AShooterWeapon* weapon) {
  if (!CanInspect() || !weapon || weapon->IsPendingKillPending()) {
    GuardWeaponEquip_original(weapon);
    return;
  }
  auto weak = GetWeakReference(weapon);
  GuardWeaponEquip_original(weapon);
  weapon = weak.Get();
  if (const auto steam = ShooterId(weapon); steam) {
    if (players.size() >= 4096 && !players.contains(steam)) return;
    auto& state = players[steam];
    state.weapon = weapon;
    state.seen = Clock::now();
    state.equippedAt = state.seen;
  }
}

template <typename Fire>
bool GuardedFire(AShooterWeapon* weapon, Fire fire) {
  if (!CanInspect() || !weapon || firing == weapon) return fire();
  const auto steam = ShooterId(weapon);
  if (!steam || weapon->bPrimaryFireDoesMeleeAttack()()) return fire();
  auto* player = OwnerPlayer(weapon->MyPawnField());
  const auto now = Clock::now();
  if (players.size() >= 4096 && !players.contains(steam)) {
    std::erase_if(players, [now](const auto& row) { return now - row.second.seen > std::chrono::minutes(5); });
    if (players.size() >= 4096) return fire();
  }
  auto& state = players[steam];
  if (state.weapon != weapon) {
    state.weapon = weapon;
    state.equippedAt.reset();
  }
  state.seen = now;
  const auto name = ClassName(weapon);
  const auto custom = Config().weaponMinShotIntervalMs.find(name);
  const auto interval = std::chrono::milliseconds(custom == Config().weaponMinShotIntervalMs.end()
                                                    ? Config().minShotIntervalMs : custom->second);
  if (state.byWeapon.size() >= 64 && !state.byWeapon.contains(name))
    std::erase_if(state.byWeapon, [now](const auto& row) { return row.second.ready <= now; });
  const auto found = state.byWeapon.find(name);
  const auto ready = found == state.byWeapon.end() ? Clock::time_point{} : found->second.ready;
  // One interval of tolerance covers legitimate clustered arrivals after a slow tick.
  if (Config().fireRateControl && interval.count() && ready > now + interval) {
    Ballistics::Rejected(player, name, static_cast<int>(interval.count()));
    return false;
  }
  const auto switchMs = state.equippedAt
    ? std::optional<int>(static_cast<int>(std::min<int64>(86400000,
        std::chrono::duration_cast<std::chrono::milliseconds>(now - *state.equippedAt).count())))
    : std::nullopt;
  const FiringScope scope(weapon);
  Ballistics::ShotCapture shot(player, weapon, name, switchMs);
  const bool fired = fire();
  if (fired) {
    if (Config().fireRateControl && interval.count()) {
      auto& rates = players[steam].byWeapon;
      if (rates.size() < 64 || rates.contains(name)) {
        auto& rate = rates[name];
        rate.ready = std::max(now, rate.ready) + interval;
      }
    }
    shot.Confirm();
  }
  return fired;
}

bool Hook_GuardFire(AShooterWeapon* weapon) {
  return GuardedFire(weapon, [weapon] { return GuardFire_original(weapon); });
}

void Hook_GuardHandleFire(AShooterWeapon* weapon) {
  if (!CanInspect() || !weapon || firing == weapon || !ShooterId(weapon)) {
    GuardHandleFire_original(weapon);
    return;
  }
  GuardedFire(weapon, [weapon] {
    const auto lastFire = weapon->LastFireTimeField();
    const auto ammo = weapon->CurrentAmmoInClipField();
    auto weak = GetWeakReference(weapon);
    GuardHandleFire_original(weapon);
    auto* live = weak.Get();
    return live && (live->LastFireTimeField() > lastFire || live->CurrentAmmoInClipField() < ammo);
  });
}
}

bool Start() {
  if (!Config().fireRateControl && !Config().ballistics) return true;
  fireInstalled = ArkApi::GetHooks().SetHook(fireHook, &Hook_GuardFire, &GuardFire_original);
  handleFireInstalled = ArkApi::GetHooks().SetHook(handleFireHook, &Hook_GuardHandleFire, &GuardHandleFire_original);
  if (!fireInstalled) Status("weapon-try-fire", false);
  if (!handleFireInstalled) Status("weapon-handle-fire", false);
  if ((fireInstalled || handleFireInstalled) && Config().ballistics) {
    equipInstalled = ArkApi::GetHooks().SetHook(equipHook, &Hook_GuardWeaponEquip, &GuardWeaponEquip_original);
    if (!equipInstalled) Status("ballistics-equip", false);
  }
  return fireInstalled || handleFireInstalled;
}
void Stop() {
  if (equipInstalled) ArkApi::GetHooks().DisableHook(equipHook, &Hook_GuardWeaponEquip);
  if (handleFireInstalled) ArkApi::GetHooks().DisableHook(handleFireHook, &Hook_GuardHandleFire);
  if (fireInstalled) ArkApi::GetHooks().DisableHook(fireHook, &Hook_GuardFire);
  equipInstalled = handleFireInstalled = fireInstalled = false;
  players.clear();
}
}
