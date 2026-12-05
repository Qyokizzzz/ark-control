#pragma once

#include "QqCommands.h"

namespace QqCommands::Suicide {
struct Settings {
  bool enabled{};
  bool requirePermission{};
  bool arkShop{};
  int normal{};
  int handcuffed{};
  int noglin{};
};

Settings ReadSettings(const json& config);
void Execute(AShooterPlayerController* player, const Settings& settings);
}
