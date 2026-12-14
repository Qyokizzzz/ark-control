#include "GameSupport.h"
#include "PlayerState.h"

#include <Windows.h>
#include <objbase.h>

#include <cstdio>
#include <stdexcept>

namespace ArkControl {
namespace {
std::filesystem::path ModulePath(HMODULE module) {
  std::wstring path(32768, L'\0');
  const auto size = GetModuleFileNameW(module, path.data(), static_cast<DWORD>(path.size()));
  if (!size || size >= path.size()) throw std::runtime_error("module path unavailable");
  path.resize(size);
  return path;
}

std::string Text(FString value) {
  if (value.Len() <= 118) return value.ToString();
  return value.Left(118).ToString();
}
}

std::string Timestamp() {
  SYSTEMTIME now{};
  GetSystemTime(&now);
  char value[30]{};
  std::snprintf(value, sizeof(value), "%04u-%02u-%02uT%02u:%02u:%02u.%03uZ",
      now.wYear, now.wMonth, now.wDay, now.wHour, now.wMinute, now.wSecond, now.wMilliseconds);
  return value;
}

std::filesystem::path PluginDirectory() {
  HMODULE module{};
  static const char anchor = 0;
  if (!GetModuleHandleExW(
      GET_MODULE_HANDLE_EX_FLAG_FROM_ADDRESS | GET_MODULE_HANDLE_EX_FLAG_UNCHANGED_REFCOUNT,
      reinterpret_cast<LPCWSTR>(&anchor), &module))
    throw std::runtime_error("plugin module path unavailable");
  return ModulePath(module).parent_path();
}

std::filesystem::path SavedDirectory(std::wstring_view folder) {
  return ModulePath(nullptr).parent_path().parent_path().parent_path() / L"Saved" / folder;
}

std::string Id() {
  GUID id{};
  if (FAILED(CoCreateGuid(&id))) throw std::runtime_error("event id generation failed");
  char value[37]{};
  std::snprintf(value, sizeof(value), "%08lx-%04x-%04x-%02x%02x-%02x%02x%02x%02x%02x%02x",
      static_cast<unsigned long>(id.Data1), id.Data2, id.Data3, id.Data4[0], id.Data4[1],
      id.Data4[2], id.Data4[3], id.Data4[4], id.Data4[5], id.Data4[6], id.Data4[7]);
  return value;
}

std::string ClassName(UObject* object) {
  return object && object->ClassField() ? Text(object->ClassField()->NameField().ToString()) : std::string{};
}

AShooterPlayerController* Controller(AController* controller) {
  if (!controller || controller->IsPendingKillPending()) return nullptr;
  auto* type = AShooterPlayerController::GetPrivateStaticClass(L"/Script/ShooterGame");
  return type && controller->IsA(type) ? static_cast<AShooterPlayerController*>(controller) : nullptr;
}

std::optional<PlayerIdentity> CaptureIdentity(AShooterPlayerController* player) {
  auto* state = ReadyPlayerState(player);
  if (!state) return {};
  auto* character = player->GetPlayerCharacter();
  if (!character || character->IsPendingKillPending()) return {};
  auto& api = ArkApi::GetApiUtils();
  const auto steamId = api.GetSteamIdFromController(player);
  if (!steamId) return {};
  auto id = std::to_string(steamId);
  if (id.size() != 17 || !id.starts_with("765")) return {};
  return PlayerIdentity{std::move(id), Text(state->PlayerNameField()), Text(api.GetCharacterName(player))};
}

json PlayerIdentity::ToJson() const {
  return {{"steamId", steamId}, {"steamName", steamName}, {"gameName", gameName}};
}

json Identity(AShooterPlayerController* player) {
  const auto identity = CaptureIdentity(player);
  return identity ? identity->ToJson() : json(nullptr);
}

json Entry(std::string_view stream, AShooterPlayerController* player) {
  auto identity = Identity(player);
  if (identity.is_null()) return nullptr;
  return {{"id", Id()}, {"at", Timestamp()}, {"stream", stream}, {"player", std::move(identity)}};
}

void LogStatus(std::string_view plugin, std::string_view module, bool loaded) noexcept {
  std::fprintf(stderr, "[%.*s] %.*s %s\n", static_cast<int>(plugin.size()), plugin.data(),
      static_cast<int>(module.size()), module.data(), loaded ? "ready" : "unavailable");
  std::fflush(stderr);
}
}
