#include "QqCommands.h"
#include "Suicide.h"

#include <fstream>

namespace {
constexpr auto timerName = L"ArkControlQqCommands.Start";
constexpr ArkControl::Spool::Stream streams[] = {{"commands", 256}, {"presence", 512}};
bool waiting{};
bool running{};

bool LegacyPluginInstalled() {
  const auto plugin = ArkControl::PluginDirectory().parent_path() / L"ArkControlPlayerGuard";
  if (!std::filesystem::is_regular_file(plugin / L"ArkControlPlayerGuard.dll")) return false;
  std::ifstream manifest(plugin / L"PluginInfo.json");
  if (!manifest) return true;
  const auto metadata = QqCommands::json::parse(manifest, nullptr, false);
  return !metadata.is_object() || !metadata.contains("Version") ||
      !metadata["Version"].is_number() || metadata["Version"].get<double>() < 2.0;
}

void StopModules() {
  running = false;
QqCommands::Suicide::Stop();
  QqCommands::PlayerPresence::Stop();
  QqCommands::ChatCommands::Stop();
  QqCommands::Spool::Stop();
}

void StartAfterMap() {
  auto& api = ArkApi::GetApiUtils();
  if (api.GetStatus() != ArkApi::ServerStatus::Ready || !api.GetWorld() || !api.GetShooterGameMode())
    return;
  ArkApi::GetCommands().RemoveOnTimerCallback(timerName);
  waiting = false;
  try {
    QqCommands::Spool::Start(QqCommands::DataPath(), streams, QqCommands::pluginName);
    QqCommands::ChatCommands::Start();
    QqCommands::PlayerPresence::Start();
QqCommands::Suicide::Start();
    running = true;
    QqCommands::Status("commands and presence", true);
  } catch (...) {
    StopModules();
    QqCommands::Status("startup", false);
  }
}
}

bool QqCommands::Ready() noexcept {
  return running && ArkApi::GetApiUtils().GetStatus() == ArkApi::ServerStatus::Ready;
}

extern "C" __declspec(dllexport) void Plugin_Init() {
  if (waiting || running) return;
  try {
    if (LegacyPluginInstalled()) {
      QqCommands::Status("remove the combined ArkControlPlayerGuard before using QQ commands", false);
      return;
    }
    ArkApi::GetCommands().AddOnTimerCallback(timerName, &StartAfterMap);
    waiting = true;
  } catch (...) {
    QqCommands::Status("startup", false);
  }
}

extern "C" __declspec(dllexport) void Plugin_Unload() {
  if (waiting) ArkApi::GetCommands().RemoveOnTimerCallback(timerName);
  waiting = false;
  if (running) StopModules();
}
