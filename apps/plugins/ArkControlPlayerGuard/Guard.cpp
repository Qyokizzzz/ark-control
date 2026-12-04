#include "Guard.h"

#include <Windows.h>
#include <objbase.h>

#include <algorithm>
#include <cmath>
#include <cstdio>
#include <fstream>
#include <limits>
#include <stdexcept>

namespace Guard {
namespace {
Settings settings;

std::filesystem::path ModulePath(bool dll) {
  HMODULE module{};
  static const char anchor = 0;
  if (dll && !GetModuleHandleExW(
      GET_MODULE_HANDLE_EX_FLAG_FROM_ADDRESS | GET_MODULE_HANDLE_EX_FLAG_UNCHANGED_REFCOUNT,
      reinterpret_cast<LPCWSTR>(&anchor), &module))
    throw std::runtime_error("plugin module path unavailable");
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

std::string Timestamp() {
  SYSTEMTIME now{};
  GetSystemTime(&now);
  char value[30]{};
  std::snprintf(value, sizeof(value), "%04u-%02u-%02uT%02u:%02u:%02u.%03uZ",
      now.wYear, now.wMonth, now.wDay, now.wHour, now.wMinute, now.wSecond, now.wMilliseconds);
  return value;
}
}

const Settings& Config() { return settings; }

void LoadConfig() {
  const auto path = ModulePath(true).parent_path() / L"Config.json";
  if (!std::filesystem::exists(path)) return;
  if (std::filesystem::file_size(path) > 65536) throw std::runtime_error("Config.json exceeds 64 KiB");
  std::ifstream in(path, std::ios::binary);
  const auto data = json::parse(in);
  Settings next;
  next.c4Limit = data.value("C4Limit", true);
  next.lootProtection = data.value("LootProtection", true);
  next.lootDistanceCm = std::clamp(data.value("LootDistanceCm", 450), 50, 3000);
  next.lootLineOfSight = data.value("LootLineOfSight", true);
  next.armorProtection = data.value("ArmorProtection", true);
  next.armorSwapCooldownMs = std::clamp(data.value("ArmorSwapCooldownMs", 350), 0, 15000);
  next.fireRateControl = data.value("FireRateControl", true);
  next.minShotIntervalMs = std::clamp(data.value("MinShotIntervalMs", 40), 0, 15000);
  if (const auto it = data.find("WeaponMinShotIntervalMs"); it != data.end()) {
    if (!it->is_object() || it->size() > 200) throw std::runtime_error("Invalid weapon interval table");
    for (const auto& [name, ms] : it->items())
      next.weaponMinShotIntervalMs.emplace(name, std::clamp(ms.get<int>(), 0, 15000));
  }
  next.ballistics = data.value("Ballistics", true);
  next.playerCommands = data.value("PlayerCommands", true);
  settings = std::move(next);
}

std::filesystem::path DataPath() {
  return ModulePath(false).parent_path().parent_path().parent_path() / L"Saved" / L"ArkControlPlayerGuard";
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
  if (!controller || !controller->IsA(AShooterPlayerController::GetPrivateStaticClass())) return nullptr;
  return static_cast<AShooterPlayerController*>(controller);
}

AShooterPlayerController* OwnerPlayer(AActor* actor) {
  if (!actor || !actor->IsA(AShooterCharacter::GetPrivateStaticClass())) return nullptr;
  return Controller(static_cast<AShooterCharacter*>(actor)->ControllerField());
}

bool IsAuthority(AActor* actor) {
  return actor && static_cast<int>(actor->RoleField().GetValue()) == 3;
}

FVector Position(AActor* actor) {
  if (!actor || !actor->RootComponentField()) return FVector{};
  alignas(16) float translation[4]{};
  _mm_store_ps(translation, actor->RootComponentField()->ComponentToWorldField().Translation);
  return FVector(translation[0], translation[1], translation[2]);
}

json Vector(const FVector& value) {
  if (!std::isfinite(value.X) || !std::isfinite(value.Y) || !std::isfinite(value.Z)) return nullptr;
  return json::array({value.X, value.Y, value.Z});
}

json Identity(AShooterPlayerController* player) {
  if (!player) return nullptr;
  const auto steamId = ArkApi::GetApiUtils().GetSteamIdFromController(player);
  if (!steamId) return nullptr;
  const auto id = std::to_string(steamId);
  if (id.size() != 17 || !id.starts_with("765")) return nullptr;
  return {{"steamId", id},
      {"steamName", Text(ArkApi::GetApiUtils().GetSteamName(player))},
      {"gameName", Text(ArkApi::GetApiUtils().GetCharacterName(player))}};
}

json Entry(std::string_view stream, AShooterPlayerController* player) {
  auto identity = Identity(player);
  if (identity.is_null()) return nullptr;
  return {{"id", Id()}, {"at", Timestamp()}, {"stream", std::string(stream)}, {"player", std::move(identity)}};
}

void Status(std::string_view module, bool loaded) noexcept {
  std::fprintf(stderr, "[ArkControlPlayerGuard] %.*s %s\n", static_cast<int>(module.size()), module.data(),
      loaded ? "ready" : "unavailable");
  std::fflush(stderr);
}

void Anomaly(AShooterPlayerController* player, std::string_view reason, std::string_view detail) noexcept {
  try {
    auto event = Entry("anomalies", player);
    if (event.is_null()) {
      event = {{"id", Id()}, {"at", Timestamp()}, {"stream", "anomalies"},
          {"player", {{"steamId", nullptr}, {"steamName", ""}, {"gameName", ""}}}};
    }
    event["reason"] = reason;
    if (!detail.empty()) event["detail"] = detail;
    Spool::Publish(std::move(event), true);
  } catch (...) {
    Status("anomaly-record", false);
  }
}
}
