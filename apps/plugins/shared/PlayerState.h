#pragma once

namespace ArkControl {
template <typename Player>
auto* ReadyPlayerState(Player* player) {
  auto* state = player && !player->IsPendingKillPending() ? player->PlayerStateField() : nullptr;
  return state && !state->IsPendingKillPending() ? state : nullptr;
}
}
