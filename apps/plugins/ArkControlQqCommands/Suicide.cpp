#include "Suicide.h"
#include "../shared/PlayerState.h"

#include <cstdio>
#include <limits>
#include <stdexcept>
#include "../shared/Orders.h"

namespace QqCommands::Suicide {
namespace {
constexpr auto sender = L"[方舟控制台]";
constexpr auto permission = L"ImprovedCommands.Suicide";
constexpr auto timer = L"ArkControlQqCommands.Payments";
Shop::Orders* payments{};
struct Pending {
  decltype(GetWeakReference(static_cast<AShooterCharacter*>(nullptr))) character;
  Settings settings;
};
std::unordered_map<std::string, Pending> pending;

template <typename Function>
Function Export(HMODULE module, const char* symbol) {
  return module ? reinterpret_cast<Function>(GetProcAddress(module, symbol)) : nullptr;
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

void Complete(Shop::Order& order) {
  auto node = pending.extract(order.id);
  auto* player = ArkApi::GetApiUtils().FindPlayerFromSteamId(order.steam);
  if (order.rejected || !order.reply.is_object() || !order.reply.value("ok",false)) {
    order.Finish(Shop::Outcome{"failed","未收到扣费确认"});
    if (player) {
      const auto message = order.reply.is_object() ? order.reply.value("message", "扣费失败，请重试。") : std::string("未收到扣费确认，请稍后重试。");
      ArkApi::GetApiUtils().SendChatMessage(player,sender,L"{}",*FString(message.c_str()));
    }
    return;
  }
  auto* character = node.empty() ? nullptr : node.mapped().character.Get();
  const auto price = order.request.at("amount").get<int>();
  if (!player || !character || player->GetPlayerCharacter()!=character || character->IsDead() ||
      !ArkControl::ReadyPlayerState(player) || Clock::now()>=order.deadline ||
      CurrentPrice(player,character,node.mapped().settings)!=price) {
    order.Finish(Shop::Outcome{"failed","角色或状态已变化"});
    if(player) ArkApi::GetApiUtils().SendChatMessage(player,sender,L"角色状态已变化，已申请退款。");
    return;
  }
  order.attempted=true;
  character->Suicide();
  character=node.mapped().character.Get();
  const bool died=!character||character->IsDead();
  order.Finish(died?Shop::Outcome{"delivered","自杀成功"}:Shop::Outcome{"failed","角色未死亡"});
}
void Tick() {
  if (!payments) return;
  for (auto& order:payments->Claim()) {
    if(!order) break;
    try { Complete(*order); }
    catch (...) {
      pending.erase(order->id);
      order->Finish(Shop::Outcome{"uncertain","自杀执行异常，请核实"});
      Status("payment",false);
    }
  }
}
}

Settings ReadSettings(const json& config) {
  if (!config.at("enabled").get<bool>()) return {};
  const auto& prices=config.at("prices");
  return {true,config.at("requirePermission").get<bool>(),
    Price(prices,"normal"),Price(prices,"handcuffed"),Price(prices,"noglin")};
}

void Start() {
  payments=new Shop::Orders(ArkControl::SavedDirectory(L"ArkControlPayments"));
  ArkApi::GetCommands().AddOnTimerCallback(timer,&Tick);
}
void Stop() {
  if(!payments)return;
  ArkApi::GetCommands().RemoveOnTimerCallback(timer);
  delete payments;
  payments=nullptr;
  pending.clear();
}

void Execute(AShooterPlayerController* player,const Settings& settings) {
  if(!settings.enabled || !ArkControl::ReadyPlayerState(player))return;
  auto* character=player->GetPlayerCharacter();
  const auto steam=ArkApi::GetApiUtils().GetSteamIdFromController(player);
  if(!steam||!character||character->IsPendingKillPending()||character->IsDead())return;
  if(settings.requirePermission&&!MayUse(player,steam))return;
  const int price=CurrentPrice(player,character,settings);
  if(!price){character->Suicide();return;}
  const auto id=ArkControl::Id();
  const auto expires=std::chrono::system_clock::now().time_since_epoch()+std::chrono::seconds(20);
  json request={{"id",id},{"steamId",std::to_string(steam)},{"kind","suicide"},{"amount",price},
    {"expiresAt",std::chrono::duration_cast<std::chrono::milliseconds>(expires).count()}};
  pending.emplace(id,Pending{GetWeakReference(character),settings});
  if(!payments||!payments->Submit(id,steam,true,Clock::now()+std::chrono::seconds(25),std::move(request))){
    pending.erase(id);
    ArkApi::GetApiUtils().SendChatMessage(player,sender,L"正在处理扣费，请稍候。");
  }
}
}
