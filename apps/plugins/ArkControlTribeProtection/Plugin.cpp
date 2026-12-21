#include "../shared/GameSupport.h"
#include "../shared/ConfigWatcher.h"
#include "Schedule.h"
#include <ctime>
#include <unordered_map>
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

using Time = ArkControl::Clock::time_point;
struct Attack { Time seen{}, notified{}; int team{}; bool blocked{}; };
std::unordered_map<unsigned long long, Attack> attacks;
constexpr auto statusCommand = L"/tpstatus";
bool statusRegistered{}, timerRegistered{}, received{};

bool Covered(int team) {
  return Protection::Protected(rules, team, std::time(nullptr), [](int id) {
    auto* mode = ArkApi::GetApiUtils().GetShooterGameMode();
    return mode && mode->TribesIdsField().Contains(static_cast<unsigned>(id));
  });
}

void Refresh() {
  if (auto next = watcher.Take()) {
    rules.swap(*next);
    std::fprintf(stderr, "[ArkControlTribeProtection] enabled rules: %zu\n", rules.size());
    received = true;
  }
  const auto cutoff = ArkControl::Clock::now() - std::chrono::minutes(2);
  std::erase_if(attacks, [&](const auto& entry) { return entry.second.seen < cutoff; });
}

void Status(AShooterPlayerController* pc, FString*, EChatSendMode::Type) {
  if (!pc) return;
  try {
    auto& api = ArkApi::GetApiUtils();
    const int team = pc->TargetingTeamField();
    const auto it = attacks.find(api.GetSteamIdFromController(pc));
    const auto* last = it == attacks.end() ? nullptr : &it->second;
    api.SendChatMessage(pc, L"部落保护", L"V2 拦截器={} 配置已检查={} 已启用规则={} 自身队伍={} 当前受保护={} 近两分钟最近攻击建筑队伍={} 已拦截={}",
        int(installed && timerRegistered), int(received), int(rules.size()), team,
        int(Covered(team)), last ? last->team : 0, int(last && last->blocked));
  } catch (...) { ArkControl::LogStatus("ArkControlTribeProtection", "status", false); }
}

void Feedback(AController* instigator, AActor* source, int team, bool blocked) noexcept {
  try {
    auto* pc = ArkControl::Controller(instigator);
    if (!pc && source && !source->IsPendingKillPending())
      pc = ArkControl::Controller(source->GetInstigatorController());
    if (!pc) return;
    auto& api = ArkApi::GetApiUtils();
    const auto id = api.GetSteamIdFromController(pc);
    if (!id) return;
    auto& last = attacks[id];
    const auto now = ArkControl::Clock::now();
    last.seen = now;
    last.team = team;
    last.blocked = blocked;
    if (!blocked || (last.notified != Time{} && now - last.notified < std::chrono::seconds(2))) return;
    last.notified = now;
    api.SendNotification(pc, FColorList::Yellow, 1.2f, 2.f, nullptr, L"目标部落的建筑处于保护中");
  } catch (...) { /* A notification failure must never allow damage. */ }
}

DECLARE_HOOK(Protect, float, APrimalStructure*, float, FDamageEvent*, AController*, AActor*);
float Hook_Protect(APrimalStructure* target, float damage, FDamageEvent* event,
                   AController* instigator, AActor* source) {
  if (damage > 0 && target) {
    try {
      const int team = target->TargetingTeamField();
      const bool blocked = Covered(team);
      Feedback(instigator, source, team, blocked);
      if (blocked) return 0.f;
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
  if (installed || statusRegistered) return;
  try {
    ArkApi::GetCommands().AddChatCommand(statusCommand, &Status);
    statusRegistered = true;
  } catch (...) { ArkControl::LogStatus("ArkControlTribeProtection", "command", false); }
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
    timerRegistered = true;
  } catch (...) {
    watcher.Stop();
    ArkApi::GetHooks().DisableHook(hook, &Hook_Protect);
    installed = false;
    ArkControl::LogStatus("ArkControlTribeProtection", "startup", false);
  }
}

extern "C" __declspec(dllexport) void Plugin_Unload() {
  if (statusRegistered) ArkApi::GetCommands().RemoveChatCommand(statusCommand);
  statusRegistered = false;
  if (!installed) return;
  if (timerRegistered) ArkApi::GetCommands().RemoveOnTimerCallback(timer);
  timerRegistered = received = false;
  attacks.clear();
  ArkApi::GetHooks().DisableHook(hook, &Hook_Protect);
  watcher.Stop();
  rules.clear();
  installed = false;
}
