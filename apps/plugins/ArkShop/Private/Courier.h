#pragma once
#include "ArkShop.h"

namespace ArkShop::Courier {
void Show(AShooterPlayerController* pc,const nlohmann::json& parcels);
void Commands(bool enable);
bool Execute(AShooterPlayerController* pc, const nlohmann::json& request, const nlohmann::json& reply);
}
