#include "../shared/GameSupport.h"
#include "../shared/ConfigWatcher.h"
#include "Schedule.h"
#include <ctime>
#include <vector>

namespace {
using Rules = std::vector<Protection::Rule>;
ArkControl::ConfigWatcher<Rules> watcher;
Rules rules;
constexpr auto hook = "APrimalStructure.TakeDamage";
constexpr auto timer = L"ArkControlTribeProtection.Refresh";
bool installed{};

Rules Parse(const std::optional<std::string>& text) {
  if (!text) return {};
  const auto list = nlohmann::json::parse(*text);
  if (!list.is_array() || list.size() > 200) throw std::runtime_error("Invalid list");
  Rules next;
  for (const auto& item : list) {
    auto number = [&](const char* key, int64_t max) {
      const auto& field = item.at(key);
      if (!field.is_number_integer()) throw std::runtime_error(key);
      const auto value = field.get<int64_t>();
      if (value < 0 || value > max) throw std::runtime_error(key);
      return value;
    };
    const auto tribe = static_cast<int>(number("tribe", INT_MAX));
    const auto days = static_cast<int>(number("days", 127));
    const auto start = number("start", days ? 86399 : 253402300799LL);
    const auto end = number("end", days ? 86400 : 253402300799LL);
    if (start == end || (!days && start > end)) throw std::runtime_error("Invalid interval");
    if (item.at("enabled").get<bool>()) next.push_back({tribe, days, start, end});
  }
  return next;
}

void Refresh() {
  if (auto next = watcher.Take()) rules.swap(*next);
}

DECLARE_HOOK(Protect, float, APrimalStructure*, float, FDamageEvent*, AController*, AActor*);
float Hook_Protect(APrimalStructure* target, float damage, FDamageEvent* event,
                   AController* instigator, AActor* source) {
  if (damage > 0 && target && !rules.empty()) {
    try {
      if (Protection::Protected(rules, target->TargetingTeamField(), std::time(nullptr), [](int team) {
        auto* mode = ArkApi::GetApiUtils().GetShooterGameMode();
        return mode && mode->TribesIdsField().Contains(static_cast<unsigned>(team));
      })) return 0.f;
    } catch (...) {
      static bool reported = false;
      if (!reported) ArkControl::LogStatus("ArkControlTribeProtection", "tribe-lookup", false);
      reported = true;
    }
  }
  return Protect_original(target, damage, event, instigator, source);
}
}

extern "C" __declspec(dllexport) void Plugin_Init() {
  if (installed) return;
  try {
    const auto address = GetAddress(hook);
    installed = address && address != GetModuleHandleW(nullptr) &&
                ArkApi::GetHooks().SetHook(hook, &Hook_Protect, &Protect_original);
  } catch (...) { installed = false; }
  ArkControl::LogStatus("ArkControlTribeProtection", "structure-damage", installed);
  if (!installed) return;
  try {
    watcher.Start(ArkControl::SavedDirectory(L"ArkControlTribeProtection") / L"rules.json",
      65536, &Parse, [] { ArkControl::LogStatus("ArkControlTribeProtection", "rules", false); });
    ArkApi::GetCommands().AddOnTimerCallback(timer, &Refresh);
  } catch (...) {
    watcher.Stop();
    ArkApi::GetHooks().DisableHook(hook, &Hook_Protect);
    installed = false;
    ArkControl::LogStatus("ArkControlTribeProtection", "startup", false);
  }
}

extern "C" __declspec(dllexport) void Plugin_Unload() {
  if (!installed) return;
  ArkApi::GetCommands().RemoveOnTimerCallback(timer);
  ArkApi::GetHooks().DisableHook(hook, &Hook_Protect);
  watcher.Stop();
  rules.clear();
  installed = false;
}
