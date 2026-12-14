#pragma once

#include <API/ARK/Ark.h>
#include <json.hpp>

#include <chrono>
#include <filesystem>
#include <optional>
#include <span>
#include <string>
#include <string_view>

namespace ArkControl {
using nlohmann::json;
using Clock = std::chrono::steady_clock;

std::filesystem::path PluginDirectory();
std::filesystem::path SavedDirectory(std::wstring_view folder);
std::string Id();
std::string Timestamp();
std::string ClassName(UObject* object);
AShooterPlayerController* Controller(AController* controller);
struct PlayerIdentity {
  std::string steamId;
  std::string steamName;
  std::string gameName;
  bool operator==(const PlayerIdentity&) const = default;
  json ToJson() const;
};
std::optional<PlayerIdentity> CaptureIdentity(AShooterPlayerController* player);
json Identity(AShooterPlayerController* player);
json Entry(std::string_view stream, AShooterPlayerController* player);
void LogStatus(std::string_view plugin, std::string_view module, bool loaded) noexcept;

namespace Spool {
struct Stream {
  std::string_view name;
  size_t limit;
};
void Start(std::filesystem::path data, std::span<const Stream> streams, std::string_view plugin);
void Stop();
bool Publish(json entry, bool urgent = false);
}
}
