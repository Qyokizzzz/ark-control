#pragma once

#include "../shared/GameSupport.h"
#include <unordered_map>

namespace QqCommands {
using ArkControl::Clock;
using ArkControl::Entry;
using ArkControl::Controller;
using ArkControl::json;
namespace Spool = ArkControl::Spool;

constexpr auto pluginName = "ArkControlQqCommands";
inline std::filesystem::path DataPath() {
  return ArkControl::SavedDirectory(L"ArkControlQqCommands");
}
inline void Status(std::string_view module, bool loaded) noexcept {
  ArkControl::LogStatus(pluginName, module, loaded);
}
bool Ready() noexcept;

namespace ChatCommands { bool Start(); void Stop(); }
namespace PlayerPresence { bool Start(); void Stop(); }
namespace WalletRefresh { void Start(); void Stop(); }
}
