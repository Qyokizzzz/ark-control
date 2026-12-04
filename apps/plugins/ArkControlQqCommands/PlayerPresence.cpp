#include "QqCommands.h"

#include <unordered_set>

namespace QqCommands::PlayerPresence {
namespace {
constexpr auto timerName = L"ArkControlQqCommands.Players";
constexpr auto interval = std::chrono::seconds(5);
bool registered{};
Clock::time_point nextSample;
std::unordered_set<uint64> seen;

void SampleOnlinePlayers() {
  if (!Ready()) return;
  const auto now = Clock::now();
  if (now < nextSample) return;
  nextSample = now + interval;
  try {
    std::unordered_set<uint64> online;
    auto* world = ArkApi::GetApiUtils().GetWorld();
    if (!world) return;
    for (auto weak : world->PlayerControllerListField()) {
      auto* live = weak.Get();
      if (!live) continue;
      const auto key = (static_cast<uint64>(static_cast<uint32>(weak.ObjectSerialNumber)) << 32) |
          static_cast<uint32>(weak.ObjectIndex);
      if (seen.contains(key) || Spool::Publish(Entry("presence", Controller(live)))) online.insert(key);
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
