#include "Suicide.h"
#include "../shared/PlayerState.h"

#include <cstdio>
#include <limits>
#include <stdexcept>
#include <unordered_set>

namespace QqCommands::Suicide {
namespace {
constexpr auto sender = L"[方舟控制台]";
constexpr auto permission = L"ImprovedCommands.Suicide";
std::unordered_set<uint64> active;

struct Request {
  uint64 steamId;
  ~Request() { active.erase(steamId); }
};

template <typename Function>
Function Export(HMODULE module, const char* symbol) {
  return module ? reinterpret_cast<Function>(GetProcAddress(module, symbol)) : nullptr;
}

struct Points {
  int (*balance)(uint64);
  bool (*spend)(int, uint64);
  bool (*refund)(int, uint64);
};

Points ShopPoints() {
  const auto module = ArkApi::Tools::IsPluginLoaded("ArkShop") ? GetModuleHandleW(L"ArkShop.dll") : nullptr;
  // Resolve the ASE ArkShop exports at execution so an absent shop cannot block plugin loading.
  return {
    Export<decltype(Points::balance)>(module, "?GetPoints@Points@ArkShop@@YAH_K@Z"),
    Export<decltype(Points::spend)>(module, "?SpendPoints@Points@ArkShop@@YA_NH_K@Z"),
    Export<decltype(Points::refund)>(module, "?AddPoints@Points@ArkShop@@YA_NH_K@Z"),
  };
}

bool MayUse(AShooterPlayerController* player, uint64 steamId) {
  const auto module = ArkApi::Tools::IsPluginLoaded("Permissions") ? GetModuleHandleW(L"Permissions.dll") : nullptr;
  const auto hasPermission = Export<bool (*)(uint64, const FString&)>(
    module, "?IsPlayerHasPermission@Permissions@@YA_N_KAEBVFString@@@Z");
  if (!hasPermission) {
    ArkApi::GetApiUtils().SendChatMessage(player, sender, L"Permissions 未加载或版本不兼容，无法检查自杀权限。");
    return false;
  }
  if (hasPermission(steamId, FString(permission))) return true;
  ArkApi::GetApiUtils().SendChatMessage(player, sender, L"你没有使用自杀指令的权限。");
  return false;
}

int Price(const json& prices, const char* key) {
  const auto& value = prices.at(key);
  if (!value.is_number_integer() || value < 0 || value > (std::numeric_limits<int>::max)())
    throw std::runtime_error("Invalid suicide price");
  return value.get<int>();
}

int CurrentPrice(AShooterPlayerController* player, AShooterCharacter* character, const Settings& settings) {
  int price = settings.normal;
  if (settings.handcuffed > price) {
    const auto inventory = player->GetPlayerInventoryComponent();
    if (!inventory) throw std::runtime_error("Player inventory is unavailable");
    for (auto* item : inventory->EquippedItemsField()) {
      if (ArkControl::ClassName(item) == "PrimalItem_WeaponHandcuffs_C") {
        price = settings.handcuffed;
        break;
      }
    }
  }
  if (settings.noglin > price) {
    TArray<APrimalBuff*> buffs;
    character->GetBuffs(&buffs);
    for (auto* buff : buffs)
      if (ArkControl::ClassName(buff) == "Buff_BrainSlug_C") return settings.noglin;
  }
  return price;
}

void Refund(AShooterPlayerController* player, uint64 steamId, int charged) {
  bool refunded = false;
  try {
    const auto points = ShopPoints();
    refunded = points.refund && points.refund(charged, steamId);
  } catch (...) {
    Status("suicide-refund", false);
  }
  if (!refunded) {
    std::fprintf(stderr, "[%s] Suicide refund needs reconciliation. SteamID %llu, points %d\n",
      pluginName, static_cast<unsigned long long>(steamId), charged);
    std::fflush(stderr);
  }
  if (player)
    ArkApi::GetApiUtils().SendChatMessage(player, sender,
      refunded ? L"角色死亡失败，已退回 {} 金币。" : L"{} 金币退款失败，请联系服主。", charged);
}
}

Settings ReadSettings(const json& config) {
  if (!config.at("enabled").get<bool>()) return {};
  const auto& prices = config.at("prices");
  return {true, config.at("requirePermission").get<bool>(), config.at("shopMode") == "arkshop",
    Price(prices, "normal"), Price(prices, "handcuffed"), Price(prices, "noglin")};
}

void Execute(AShooterPlayerController* player, const Settings& settings) {
  if (!settings.enabled || !ArkControl::ReadyPlayerState(player)) return;
  const auto steamId = ArkApi::GetApiUtils().GetSteamIdFromController(player);
  if (!steamId || !active.insert(steamId).second) return;
  const Request request{steamId};
  auto* character = player->GetPlayerCharacter();
  if (!character || character->IsPendingKillPending() || character->IsDead()) return;

  auto originalCharacter = GetWeakReference(character);
  auto originalPlayer = GetWeakReference(player);
  int charged = 0;
  bool attempted = false;
  try {
    if (settings.requirePermission && !MayUse(player, steamId)) return;
    const int price = CurrentPrice(player, character, settings);
    if (price > 0) {
      if (!settings.arkShop) {
        ArkApi::GetApiUtils().SendChatMessage(player, sender, L"自杀收费需要 ArkShop 商店模式。");
        return;
      }
      const auto points = ShopPoints();
      if (!points.balance || !points.spend || !points.refund) {
        ArkApi::GetApiUtils().SendChatMessage(player, sender, L"ArkShop 未加载或版本不兼容，金币支付暂不可用。");
        return;
      }
      if (points.balance(steamId) < price) {
        ArkApi::GetApiUtils().SendChatMessage(player, sender, L"当前状态下自杀需要 {} 金币，余额不足。", price);
        return;
      }
      if (!points.spend(price, steamId)) {
        ArkApi::GetApiUtils().SendChatMessage(player, sender, L"金币扣款失败，请稍后再试。");
        return;
      }
      charged = price;
    }

    player = originalPlayer.Get();
    character = originalCharacter.Get();
    if (player && character && player->GetPlayerCharacter() == character && !character->IsDead()) {
      attempted = true;
      character->Suicide();
    }
  } catch (const std::exception& error) {
    std::fprintf(stderr, "[%s] Suicide failed. SteamID %llu, error %s\n",
      pluginName, static_cast<unsigned long long>(steamId), error.what());
    std::fflush(stderr);
  }

  player = originalPlayer.Get();
  character = originalCharacter.Get();
  const bool died = attempted && (!character || character->IsDead());
  if (!died && charged > 0) Refund(player, steamId, charged);
  else if (player && died)
    ArkApi::GetApiUtils().SendChatMessage(player, sender, L"角色已死亡，花费 {} 金币。", charged);
  else if (player)
    ArkApi::GetApiUtils().SendChatMessage(player, sender, L"当前角色无法自杀。");
}
}
