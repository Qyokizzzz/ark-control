#pragma once

#include "QqCommands.h"

namespace QqCommands::Suicide {
struct Settings {
  bool enabled{};
  bool requirePermission{};
  int normal{};
  int handcuffed{};
  int noglin{};
};

void Start();
void Stop();
Settings ReadSettings(const json& config);
void Execute(AShooterPlayerController* player, const Settings& settings);
}
