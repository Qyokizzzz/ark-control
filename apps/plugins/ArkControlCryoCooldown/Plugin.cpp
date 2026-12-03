#include <API/ARK/Ark.h>
#include <json.hpp>

#include <cstdio>
#include <cstring>
#include <filesystem>
#include <fstream>
#include <initializer_list>
#include <optional>
#include <stdexcept>
#include <string>
#include <string_view>

#include "Cooldown.h"

namespace {
constexpr auto hookTarget = "APrimalBuff.StaticAddBuff";
constexpr auto timerName = "ArkControlCryoCooldown.Update";
constexpr auto vanillaClassName = "Buff_CryoCooldown_C";
constexpr auto vanillaPackage = "/Game/Extinction/CoreBlueprints/Buffs/Buff_CryoCooldown";
constexpr auto timerDataClass = "PrimalBuffPersistentData_GenericTimeRemaining_C";
constexpr uint64 replicatedProperty = 0x20; // CPF_Net in this Unreal Engine version.

DECLARE_HOOK(AddBuff, APrimalBuff*, TSubclassOf<APrimalBuff>, APrimalCharacter*, UPrimalItem*,
             AActor*, bool);

struct Binding {
  TWeakObjectPtr<UClass> type{-1, 0};
  int offset = -1;
};

Binding visibleBinding;
Binding savedBinding;
FName cryoName;
int cooldownSeconds = CryoCooldown::defaultSeconds;
bool enabled = false;
bool registeredTimer = false;
bool registeredHook = false;
bool reportedAdjustment = false;
bool reportedRuntimeError = false;

void LogStatus(const char* message) noexcept {
  std::fprintf(stderr, "[ArkControlCryoCooldown] %s\n", message);
  std::fflush(stderr);
}

void LogRuntimeError(const char* message) noexcept {
  if (reportedRuntimeError) return;
  reportedRuntimeError = true;
  LogStatus(message);
}

int ReadCooldownSeconds() {
  static const char moduleAnchor = 0;
  HMODULE module{};
  if (!GetModuleHandleExW(
          GET_MODULE_HANDLE_EX_FLAG_FROM_ADDRESS | GET_MODULE_HANDLE_EX_FLAG_UNCHANGED_REFCOUNT,
          reinterpret_cast<LPCWSTR>(&moduleAnchor), &module))
    throw std::runtime_error("Could not locate the plugin DLL.");

  std::wstring filename(32768, L'\0');
  const auto length = GetModuleFileNameW(module, filename.data(), static_cast<DWORD>(filename.size()));
  if (!length || length >= filename.size())
    throw std::runtime_error("Could not read the plugin DLL path.");
  filename.resize(length);

  const auto configPath = std::filesystem::path(filename).parent_path() / L"Config.json";
  if (!std::filesystem::exists(configPath)) return CryoCooldown::defaultSeconds;
  if (std::filesystem::file_size(configPath) > 16384)
    throw std::runtime_error("Config.json exceeds 16 KiB.");
  std::ifstream file(configPath, std::ios::binary);
  if (!file) throw std::runtime_error("Could not open Config.json.");
  const auto config = nlohmann::json::parse(file);
  if (!config.is_object()) throw std::runtime_error("Config.json must contain an object.");
  const auto seconds = config.find("CooldownSeconds");
  if (seconds == config.end()) return CryoCooldown::defaultSeconds;
  if (!seconds->is_number_integer() || *seconds < 1 || *seconds > CryoCooldown::vanillaSeconds)
    throw std::runtime_error("CooldownSeconds must be an integer from 1 to 300.");
  return seconds->get<int>();
}

bool IsCooldownClass(UClass* type) {
  if (!type) return false;
  const auto& name = type->NameField();
  return name.ComparisonIndex == cryoName.ComparisonIndex && name.Number == cryoName.Number;
}

int FindFloatOffset(UClass& type, std::initializer_list<std::string_view> names, bool replicated,
                    bool allowSingleOwnFloat = false) {
  const int size = type.PropertiesSizeField();
  int ownFloat = -1;
  int ownFloatCount = 0;
  for (auto* property = type.PropertyLinkField(); property; property = property->PropertyLinkNextField()) {
    auto* propertyClass = property->ClassField();
    if (!propertyClass || property->ArrayDimField() != 1 ||
        property->ElementSizeField() != sizeof(float) ||
        (replicated && (property->PropertyFlagsField() & replicatedProperty) == 0) ||
        propertyClass->NameField().ToString().ToString() != "FloatProperty")
      continue;

    const int offset = property->Offset_InternalField();
    if (offset <= 0 || offset > size - static_cast<int>(sizeof(float))) continue;

    const auto name = property->NameField().ToString().ToString();
    if (std::find(names.begin(), names.end(), name) != names.end()) return offset;

    if (allowSingleOwnFloat && property->OuterField() == &type) {
      ownFloat = offset;
      ++ownFloatCount;
    }
  }
  return ownFloatCount == 1 ? ownFloat : -1;
}

bool BindVisibleTimer(UClass* type) {
  if (!IsCooldownClass(type)) return false;
  if (visibleBinding.type.Get() == type) return visibleBinding.offset >= 0;

  auto* package = type->OuterField();
  if (!package || package->OuterField() || package->NameField().ToString().ToString() != vanillaPackage)
    return false;

  visibleBinding = {GetWeakReference(type), FindFloatOffset(*type, {"TimeLeft"}, true)};
  savedBinding = {};
  if (visibleBinding.offset < 0)
    LogStatus("The current game build exposes no replicated float TimeLeft on the vanilla cooldown buff.");
  return visibleBinding.offset >= 0;
}

int BindSavedTimer(APrimalBuff& buff, UObject& data) {
  auto* type = data.ClassField();
  if (!type || type != buff.BuffPersistentDataClassField().uClass) return -1;
  if (savedBinding.type.Get() != type) {
    const bool genericTimerData = type->NameField().ToString().ToString() == timerDataClass;
    savedBinding = {GetWeakReference(type),
                    FindFloatOffset(*type, {"TimeRemaining", "RemainingTime", "TimeLeft"},
                                    false, genericTimerData)};
  }
  return savedBinding.offset;
}

float ReadTimer(UObject& owner, int offset) {
  float value{};
  std::memcpy(&value, reinterpret_cast<const unsigned char*>(&owner) + offset, sizeof(value));
  return value;
}

void WriteTimer(UObject& owner, int offset, float value) {
  std::memcpy(reinterpret_cast<unsigned char*>(&owner) + offset, &value, sizeof(value));
}

void ApplyCooldown(APrimalBuff* buff) {
  if (!buff || !BindVisibleTimer(buff->ClassField()) || buff->bPendingKillPending()() ||
      buff->bDeactivated()() || buff->RoleField() != ENetRole::ROLE_Authority)
    return;

  // This is the saved data owned by this particular vanilla cooldown buff.
  auto* data = reinterpret_cast<UObject*>(buff->MyBuffPersistentDataField());
  int savedOffset = -1;
  std::optional<float> savedTime;
  if (data) {
    savedOffset = BindSavedTimer(*buff, *data);
    if (savedOffset < 0) {
      LogRuntimeError("Could not identify the saved timer in the vanilla cooldown data.");
      return;
    }
    savedTime = ReadTimer(*data, savedOffset);
  }

  const auto update = CryoCooldown::Shorten(ReadTimer(*buff, visibleBinding.offset), savedTime,
                                           cooldownSeconds);
  if (update.saved) WriteTimer(*data, savedOffset, *update.saved);
  if (update.visible) {
    WriteTimer(*buff, visibleBinding.offset, *update.visible);
    buff->ForceNetUpdate(false, true, false);
  }
  if (update.visible && !reportedAdjustment) {
    reportedAdjustment = true;
    std::fprintf(stderr, "[ArkControlCryoCooldown] Applied %d seconds to the vanilla cooldown.\n",
                 cooldownSeconds);
    std::fflush(stderr);
  }
}

APrimalBuff* Hook_AddBuff(TSubclassOf<APrimalBuff> type, APrimalCharacter* character,
                         UPrimalItem* item, AActor* causer, bool forceOnClient) {
  auto* buff = AddBuff_original(type, character, item, causer, forceOnClient);
  try {
    if (enabled && buff && IsCooldownClass(type.uClass) && character &&
        character->IsA(AShooterCharacter::GetPrivateStaticClass()))
      ApplyCooldown(buff);
  } catch (const std::exception& error) {
    LogRuntimeError(error.what());
  } catch (...) {
    LogRuntimeError("Could not adjust a newly applied cooldown.");
  }
  return buff;
}

void UpdateActiveCooldowns() {
  try {
    if (!enabled) return;
    auto& api = ArkApi::GetApiUtils();
    if (api.GetStatus() != ArkApi::ServerStatus::Ready) return;
    auto* world = api.GetWorld();
    if (!world) return;

    for (const auto& weak : world->PlayerControllerListField()) {
      auto copy = weak;
      auto* controller = copy.Get();
      if (!controller || !controller->IsA(AShooterPlayerController::GetPrivateStaticClass())) continue;
      auto* character = static_cast<AShooterPlayerController*>(controller)->GetPlayerCharacter();
      if (!character) continue;

      if (auto* type = visibleBinding.type.Get()) {
        if (visibleBinding.offset >= 0) ApplyCooldown(character->GetBuff(type));
      } else {
        TArray<APrimalBuff*> buffs;
        character->GetBuffs(&buffs);
        for (auto* buff : buffs) ApplyCooldown(buff);
      }
    }
  } catch (const std::exception& error) {
    LogRuntimeError(error.what());
  } catch (...) {
    LogRuntimeError("Could not check active cooldowns.");
  }
}

void Detach() noexcept {
  enabled = false;
  if (registeredTimer) {
    try { ArkApi::GetCommands().RemoveOnTimerCallback(timerName); }
    catch (...) { LogStatus("Could not remove the timer callback."); }
    registeredTimer = false;
  }
  if (registeredHook) {
    try { ArkApi::GetHooks().DisableHook(hookTarget, &Hook_AddBuff); }
    catch (...) { LogStatus("Could not detach the buff hook."); }
    registeredHook = false;
  }
}
} // namespace

extern "C" __declspec(dllexport) void Plugin_Init() noexcept {
  try {
    cooldownSeconds = ReadCooldownSeconds();
    cryoName = FName(vanillaClassName, EFindName::FNAME_Add);
    try {
      // ArkApi can return the executable base for a symbol absent from the game's PDB.
      const auto address = GetAddress(hookTarget);
      if (address && address != GetModuleHandleW(nullptr))
        registeredHook = ArkApi::GetHooks().SetHook(hookTarget, &Hook_AddBuff, &AddBuff_original);
    } catch (...) {
      LogStatus("Could not register the activation hook.");
    }
    if (!registeredHook) LogStatus("Activation hook unavailable, using the server timer.");
    ArkApi::GetCommands().AddOnTimerCallback(timerName, &UpdateActiveCooldowns);
    registeredTimer = true;
    enabled = true;
    std::fprintf(stderr, "[ArkControlCryoCooldown] Ready, limit %d seconds.\n", cooldownSeconds);
    std::fflush(stderr);
  } catch (const std::exception& error) {
    Detach();
    LogStatus(error.what());
  } catch (...) {
    Detach();
    LogStatus("Initialization failed.");
  }
}

extern "C" __declspec(dllexport) void Plugin_Unload() noexcept {
  Detach();
}
