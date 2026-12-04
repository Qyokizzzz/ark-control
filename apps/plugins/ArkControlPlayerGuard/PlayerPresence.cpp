#include "Guard.h"

namespace Guard::PlayerPresence {
namespace {
constexpr auto hook = "AShooterGameMode.HandleNewPlayer_Implementation";
DECLARE_HOOK(GuardNewPlayer, bool, AShooterGameMode*, AShooterPlayerController*,
             UPrimalPlayerData*, AShooterCharacter*, bool);
bool installed{};

bool Hook_GuardNewPlayer(AShooterGameMode* mode, AShooterPlayerController* player, UPrimalPlayerData* data,
                         AShooterCharacter* character, bool fromLogin) {
  const auto result = GuardNewPlayer_original(mode, player, data, character, fromLogin);
  if (result && player) {
    try {
      Spool::Publish(Entry("presence", player));
    } catch (...) {
      Status("presence-record", false);
    }
  }
  return result;
}
}

bool Start() {
  installed = ArkApi::GetHooks().SetHook(hook, &Hook_GuardNewPlayer, &GuardNewPlayer_original);
  return installed;
}

void Stop() {
  if (installed) ArkApi::GetHooks().DisableHook(hook, &Hook_GuardNewPlayer);
  installed = false;
}
}
