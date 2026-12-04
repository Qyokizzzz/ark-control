#include "../shared/PlayerState.h"

namespace {
struct PlayerState {
  bool destroying{};

  bool IsPendingKillPending() const { return destroying; }
};

struct Player {
  PlayerState* state{};
  bool destroying{};
  int stateReads{};

  bool IsPendingKillPending() const { return destroying; }
  PlayerState* PlayerStateField() {
    ++stateReads;
    return state;
  }
};
}

int main() {
  using ArkControl::ReadyPlayerState;
  if (ReadyPlayerState(static_cast<Player*>(nullptr))) return 1;
  Player joining;
  if (ReadyPlayerState(&joining) || joining.stateReads != 1) return 2;
  PlayerState state;
  joining.state = &state;
  if (ReadyPlayerState(&joining) != &state || joining.stateReads != 2) return 3;
  state.destroying = true;
  if (ReadyPlayerState(&joining) || joining.stateReads != 3) return 4;
  joining.destroying = true;
  if (ReadyPlayerState(&joining) || joining.stateReads != 3) return 5;
  return 0;
}
