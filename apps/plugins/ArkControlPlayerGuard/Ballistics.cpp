#include "Guard.h"

#include <cmath>

namespace Guard::Ballistics {
namespace {
constexpr auto damageHook = "APrimalCharacter.TakeDamage";
constexpr auto impactHook = "AShooterWeapon.DealDamage";
DECLARE_HOOK(GuardDamage, float, APrimalCharacter*, float, FDamageEvent*, AController*, AActor*);
DECLARE_HOOK(GuardImpact, void, AShooterWeapon*, FHitResult*, FVector*, int, TSubclassOf<UDamageType>, float);
bool damageInstalled{};
bool impactInstalled{};

struct ImpactContext {
  static thread_local const ImpactContext* current;
  AShooterWeapon* weapon;
  FHitResult* hit;
  const ImpactContext* previous = current;

  ImpactContext(AShooterWeapon* weapon, FHitResult* hit) : weapon(weapon), hit(hit) { current = this; }
  ~ImpactContext() { current = previous; }
};
thread_local const ImpactContext* ImpactContext::current{};

json Snapshot(AShooterPlayerController* player, std::string_view weapon) {
  if (!player || weapon.empty() || !player->GetPlayerCharacter()) return nullptr;
  auto event = Entry("ballistics", player);
  if (event.is_null()) return nullptr;
  FVector origin{};
  FRotator rotation{};
  player->GetActorEyesViewPoint(&origin, &rotation);
  auto position = Vector(Position(player->GetPlayerCharacter()));
  auto aim = Vector(FVector(rotation.Pitch, rotation.Yaw, rotation.Roll));
  if (position.is_null() || aim.is_null()) return nullptr;
  event["weapon"] = weapon;
  event["position"] = std::move(position);
  event["aim"] = std::move(aim);
  return event;
}

void Hook_GuardImpact(AShooterWeapon* weapon, FHitResult* hit, FVector* direction,
                      int damage, TSubclassOf<UDamageType> type, float impulse) {
  if (!CanInspect()) {
    GuardImpact_original(weapon, hit, direction, damage, type, impulse);
    return;
  }
  const ImpactContext context(weapon, hit);
  GuardImpact_original(weapon, hit, direction, damage, type, impulse);
}

json Capture(APrimalCharacter* character, AController* instigator, const ImpactContext& impact) {
  if (!character || character->IsPendingKillPending() || !IsAuthority(character)) return nullptr;
  auto* weapon = impact.weapon;
  if (!weapon || weapon->IsPendingKillPending()) return nullptr;
  auto* shooter = Controller(instigator);
  auto* target = OwnerPlayer(character);
  if (!shooter || !target || shooter == target) return nullptr;
  if (weapon->bPrimaryFireDoesMeleeAttack()() ||
      OwnerPlayer(weapon->MyPawnField()) != shooter) return nullptr;
  auto event = Snapshot(shooter, ClassName(weapon));
  auto victim = Identity(target);
  auto targetPosition = Vector(Position(character));
  if (event.is_null() || victim.is_null() || targetPosition.is_null()) return nullptr;
  event["kind"] = "hit";
  event["target"] = std::move(victim);
  event["targetPosition"] = std::move(targetPosition);
  if (const auto* shot = ShotCapture::Current(weapon)) event["shotId"] = shot->at("id");
  if (auto* hit = impact.hit; hit && hit->GetActor() == character) {
    const auto bone = hit->BoneNameField().ToString().ToString();
    if (!bone.empty() && bone != "None" && bone.size() <= 120) event["bone"] = bone;
    if (auto point = Vector(hit->ImpactPointField()); !point.is_null()) event["hitPoint"] = std::move(point);
  }
  return event;
}

float Hook_GuardDamage(APrimalCharacter* character, float damage, FDamageEvent* info,
                       AController* instigator, AActor* causer) {
  const auto* impact = ImpactContext::current;
  if (!impact || !CanInspect() || !instigator || damage <= 0)
    return GuardDamage_original(character, damage, info, instigator, causer);
  json event;
  try {
    event = Capture(character, instigator, *impact);
  } catch (...) {
    Status("ballistics-capture", false);
  }
  const auto applied = GuardDamage_original(character, damage, info, instigator, causer);
  try {
    if (!event.is_null() && applied > 0 && std::isfinite(applied)) {
      event["damage"] = applied;
      Spool::Publish(std::move(event));
    }
  } catch (...) {
    Status("ballistics-record", false);
  }
  return applied;
}
}

thread_local ShotCapture* ShotCapture::current_{};

ShotCapture::ShotCapture(AShooterPlayerController* player, AShooterWeapon* weapon,
                         std::string_view className, std::optional<int> switchMs) noexcept
    : previous_(current_) {
  current_ = this;
  if (!damageInstalled) return;
  try {
    event_ = Snapshot(player, className);
    if (event_.is_null()) return;
    event_["kind"] = "shot";
    if (switchMs) event_["switchMs"] = *switchMs;
    weapon_ = weapon;
  } catch (...) {
    Status("ballistics-shot", false);
  }
}

ShotCapture::~ShotCapture() { current_ = previous_; }

const json* ShotCapture::Current(AShooterWeapon* weapon) noexcept {
  return current_ && current_->weapon_ == weapon ? &current_->event_ : nullptr;
}

void ShotCapture::Confirm() noexcept {
  try {
    if (weapon_) Spool::Publish(std::move(event_));
  } catch (...) {
    Status("ballistics-shot", false);
  }
}

void Rejected(AShooterPlayerController* player, std::string_view weapon, int minIntervalMs) noexcept {
  try {
    auto event = Snapshot(player, weapon);
    if (event.is_null()) return;
    event["kind"] = "blocked";
    event["reason"] = "fire-rate";
    event["minIntervalMs"] = minIntervalMs;
    Spool::Publish(std::move(event), true);
  } catch (...) {
    Status("ballistics-blocked", false);
  }
}

bool Start() {
  if (!Config().ballistics) return true;
  impactInstalled = ArkApi::GetHooks().SetHook(impactHook, &Hook_GuardImpact, &GuardImpact_original);
  if (!impactInstalled) {
    Status("ballistics-impact", false);
    return false;
  }
  damageInstalled = ArkApi::GetHooks().SetHook(damageHook, &Hook_GuardDamage, &GuardDamage_original);
  return damageInstalled;
}

void Stop() {
  if (impactInstalled) ArkApi::GetHooks().DisableHook(impactHook, &Hook_GuardImpact);
  if (damageInstalled) ArkApi::GetHooks().DisableHook(damageHook, &Hook_GuardDamage);
  impactInstalled = damageInstalled = false;
}
}
