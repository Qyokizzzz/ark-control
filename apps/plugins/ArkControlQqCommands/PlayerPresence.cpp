#include "QqCommands.h"

namespace QqCommands::PlayerPresence {
namespace {
constexpr auto timerName = L"ArkControlQqCommands.Players";
constexpr auto interval = std::chrono::seconds(5);
bool registered{};
Clock::time_point nextSample;
std::unordered_map<uint64, json> seen;

json PlayerTribe(AShooterPlayerController* player) {
  auto* state = player->GetShooterPlayerState();
  if (!state || state->IsPendingKillPending() || !state->IsInTribe()) return nullptr;
  auto* tribe = state->MyTribeDataField();
  if (!tribe || tribe->TribeIDField() <= 0) return nullptr;
  const auto& name = tribe->TribeNameField();
  return {{"id", tribe->TribeIDField()}, {"name", name.Left(118).ToString()}};
}

void SampleOnlinePlayers() {
  if (!Ready()) return;
  const auto now = Clock::now();
  if (now < nextSample) return;
  nextSample = now + interval;
  try {
    std::unordered_map<uint64, json> online;
    auto* world = ArkApi::GetApiUtils().GetWorld();
    if (!world) return;
    for (auto weak : world->PlayerControllerListField()) {
      auto* player = Controller(weak.Get());
      if (!player) continue;
      auto identity = ArkControl::Identity(player);
      if (identity.is_null()) continue;
      const auto key = (static_cast<uint64>(static_cast<uint32>(weak.ObjectSerialNumber)) << 32) |
          static_cast<uint32>(weak.ObjectIndex);
      json profile{{"player", std::move(identity)}, {"tribe", PlayerTribe(player)}};
      const auto previous = seen.find(key);
      if (previous != seen.end() && previous->second == profile) {
        online.emplace(key, std::move(previous->second));
        continue;
      }
      auto event = profile;
      event["stream"] = "presence";
      event["id"] = ArkControl::Id();
      event["at"] = ArkControl::Timestamp();
      if (Spool::Publish(std::move(event))) online.emplace(key, std::move(profile));
    }
    seen.swap(online);
  } catch (...) {
    Status("presence-record", false);
  }
}
}

bool Start() {
  nextSample = Clock::now() + interval;
  ArkApi::GetCommands().AddOnTimerCallback(timerName, &SampleOnlinePlayers);
  registered = true;
  return true;
}

void Stop() {
  if (registered) ArkApi::GetCommands().RemoveOnTimerCallback(timerName);
  registered = false;
  seen.clear();
}
}
