#include "StartupGate.h"

int main() {
  Guard::StartupGate gate;
  constexpr unsigned gameThread = 17;
  int installations = 0;
  bool activeDuringInstall = false;
  const auto install = [&] {
    ++installations;
    activeDuringInstall = gate.ActiveOn(gameThread);
  };

  if (gate.InstallWhenReady(false, gameThread, install) || installations != 0 ||
      gate.ActiveOn(gameThread) || gate.Stop()) return 1;
  if (!gate.InstallWhenReady(true, gameThread, install) || installations != 1 ||
      activeDuringInstall || !gate.ActiveOn(gameThread) || gate.ActiveOn(gameThread + 1)) return 2;
  if (gate.InstallWhenReady(true, gameThread, install) || installations != 1) return 3;
  if (!gate.Stop() || gate.ActiveOn(gameThread) || gate.Stop()) return 4;
  if (!gate.InstallWhenReady(true, gameThread + 1, install) || installations != 2 ||
      gate.ActiveOn(gameThread) || !gate.ActiveOn(gameThread + 1)) return 5;
  return 0;
}
