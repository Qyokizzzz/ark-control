#pragma once
#include "../Utils.h"

DECLARE_COMMAND(Suicide_Chat);

void ConfigureSuicide(nlohmann::json& config);
void RegisterSuicideCommands();
void RemoveSuicideCommands();
