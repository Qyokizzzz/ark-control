#include "ArkShop.h"
#include "Courier.h"
#include <Tools.h>
#include <ArkShopUIHelper.h>
#include <Kits.h>
#include <Orders.h>
#include <objbase.h>
#include <sstream>
#include <unordered_map>
#include <unordered_set>

namespace ArkShop::Kits {
int GetKitAmount(uint64, const FString&);
void RedeemKit(AShooterPlayerController*, const FString&, bool, bool);
}
namespace ArkShop::Platform {
namespace {
using Shop::json;
using Shop::Clock;
using namespace std::chrono_literals;
constexpr auto balanceCommand="ArkShop.PlatformBalance";
constexpr auto timer="ArkShop.Platform";
struct Player {
  bool ready{};
  std::vector<std::string> groups{"Default"};
  bool spawn{};
  int points{};
  uint64 version{},kitVersion{};
  std::string kits="{}";
  Clock::time_point retry{};
};
std::unordered_map<uint64,Player> online;
std::unordered_map<std::string,Delivery> callbacks;
Shop::Orders* orders=nullptr;
uint64 delivering{};
void Whisper(AShooterPlayerController* player, const std::string& text) {
  if (!player) return;
  const auto wide = ArkApi::Tools::Utf8Decode(text);
  ArkApi::GetApiUtils().SendChatMessage(player, "ArkControl", L"{}", wide);
}

std::string RequestId() {
  GUID guid{};
  if (FAILED(CoCreateGuid(&guid))) throw std::runtime_error("cannot generate order ID");
  char value[37]{};
  std::snprintf(value, sizeof(value), "%08lx-%04x-%04x-%02x%02x-%02x%02x%02x%02x%02x%02x",
                guid.Data1, guid.Data2, guid.Data3, guid.Data4[0], guid.Data4[1], guid.Data4[2],
                guid.Data4[3], guid.Data4[4], guid.Data4[5], guid.Data4[6], guid.Data4[7]);
  return value;
}

void Apply(uint64 steam,int value,uint64 version){
  auto it=online.find(steam);
  if(it==online.end()||it->second.version>version||value<0)return;
  it->second.points=value;
  it->second.version=version;
  ArkShopUI::UpdatePoints(steam,value);
}
void Balance(RCONClientConnection* conn,RCONPacket* packet,UWorld*){
  if(!conn||!packet||!conn->IsAuthenticatedField())return;
  std::istringstream stream(packet->Body.ToString());
  std::string cmd,extra;
  uint64 steam,version;
  int points;
  if(!(stream>>cmd>>steam>>points>>version)||stream>>extra||points<0)return;
  const bool found=online.contains(steam);
  if(found)Apply(steam,points,version);
  FString reply(found?"ARKSHOP_PLATFORM_OK":"ARKSHOP_PLATFORM_OFFLINE");
  conn->SendMessageW(packet->Id,0,&reply);
}

// ArkShopUI accesses the last pushed snapshot. No SQL or HTTP runs on this thread.
struct Snapshot final: IDatabase {
 bool TryAddNewPlayer(uint64 steam) override {
   if(!steam)return false;
   online.try_emplace(steam);
   return true;
 }
 bool IsPlayerExists(uint64 steam) override {return online.contains(steam);}
 std::string GetPlayerKits(uint64 steam) override {return online.contains(steam)?online.at(steam).kits:"{}";}
 bool UpdatePlayerKits(uint64 steam,const std::string& kits) override {
   // InitKitData fills in presentation defaults. Authoritative counters are updated by the API.
   if(!online.contains(steam)||!online.at(steam).ready)return false;
   online.at(steam).kits=kits;
   return true;
 }
 int GetPoints(uint64 steam) override {return online.contains(steam)?online.at(steam).points:0;}
 bool AddPoints(uint64 steam,int amount) override {return amount>0&&Submit(steam,"adjust","",1,amount);}
 // Never promise a synchronous debit to third-party plugins.
 bool SpendPoints(uint64,int) override {return false;}
 bool SetPoints(uint64,int) override {return false;}
 bool DeleteAllKits() override {return false;}
 bool DeleteAllPoints() override {return false;}
 bool AddTotalSpent(uint64,int) override {return false;}
 int GetTotalSpent(uint64) override {return 0;}
};

void Handle(Shop::Order& order){
  auto delivery=callbacks.extract(order.id);
  const auto steam=order.steam;
  auto* pc=ArkApi::GetApiUtils().FindPlayerFromSteamId(steam);
  auto it=online.find(steam);
  if(!pc||it==online.end()){
    order.Finish(Shop::Outcome{"failed","玩家已离线，未执行交付。"});
    return;
  }
  auto& row=it->second;
  auto& result=order.reply;
  const auto kind=order.request.at("kind").get<std::string>();
  if(!result.is_object()||!result.value("ok",false)){
    if(kind=="buy"){row.ready=false;row.retry=Clock::now();}
    if(kind=="login")row.retry=Clock::now()+8s;
    else Whisper(pc,result.is_object()?result.value("message","结算失败"):"响应超时，请查看流水。");
    order.Finish(Shop::Outcome{"failed","未收到购买授权，未发货。"});
    return;
  }
  const auto version=result.at("version").get<uint64>();
  if(version>=row.kitVersion && result.contains("groups"))row.groups=result.at("groups").get<std::vector<std::string>>();
  Apply(steam,result.at("balance").get<int>(),version);
  if(version>=row.kitVersion && result.contains("kits")){
    row.kitVersion=version;
    row.kits=result.at("kits").dump();
  }
  if(kind=="login")row.ready=true;
  if(kind=="login"||kind=="kit"||kind=="buy-kit")Kits::InitKitData(steam);
  if(!order.purchase){
    if(kind=="kit" && result.contains("kitPoints"))
      Whisper(pc,"礼包领取成功，获得 "+std::to_string(result.at("kitPoints").get<int>())+" 金币，当前余额 "+std::to_string(row.points)+" 金币。");
    if(kind=="courier-list")Courier::Show(pc,result.at("parcels"));
    if(kind=="transfer")Whisper(pc,"转账成功。");
    if(kind=="reward"||kind=="adjust"||kind=="transfer")Whisper(pc,"当前余额 "+std::to_string(row.points)+" 金币");
    order.Finish(std::nullopt);
    return;
  }
  bool success=false;
  const bool courier = kind=="courier-send" || kind=="courier-claim";
  if((courier || !delivery.empty())&&!ArkApi::IApiUtils::IsPlayerDead(pc)&&pc->GetPlayerCharacter()&&
      pc->GetPlayerInventoryComponent() && IsStoreEnabled(pc)&&!ShouldPreventStoreUse(pc)){
    order.attempted=true;
    delivering=steam;
    success=courier ? Courier::Execute(pc,order.request,result) : delivery.mapped()(pc);
    delivering=0;
  }
  order.Finish(success?Shop::Outcome{"delivered","已完成交付"}:Shop::Outcome{"failed","未发货，解除预扣"});
  if(!success){
      if(kind=="kit"){row.ready=false;row.retry=Clock::now()+5s;}
      if(kind=="courier-claim")Whisper(pc,"未领取，请检查背包空间和人物状态，稍后用原码重试。");
      else if(kind=="courier-send")Whisper(pc,"未寄出，已申请退回运费。");
      else Whisper(pc,"未发货，已提交撤销请求。");
  }
}
void Tick(){
  if(!orders)return;
  for(auto& order:orders->Claim()){
    if(!order)break;
    try{Handle(*order);}catch(...){
      delivering=0;
      order->Finish(Shop::Outcome{"uncertain","交付异常，请核对游戏日志"});
      Log::GetLog()->error("Platform delivery needs review: {}",order->id);
    }
  }
  for(auto& [steam,row]:online){
    if(!row.ready && Clock::now()>=row.retry){
      row.retry=Clock::now()+(Submit(steam,"login")?35s:5s);
    }else if(row.ready&&row.spawn){
      auto* pc=ArkApi::GetApiUtils().FindPlayerFromSteamId(steam);
      if(!pc||!pc->GetPlayerCharacter())continue;
      row.spawn=false;
      FString keys(config["General"].value("DefaultKit",""));
      TArray<FString> names;
      keys.ParseIntoArray(names,L",",true);
      for(auto& kit:names){
        if(Kits::GetKitAmount(steam,kit)>0&&Kits::CanUseKit(pc,steam,kit)){
          Kits::RedeemKit(pc,kit,false,true);
          break;
        }
      }
    }
  }
}
}

std::vector<std::string> Groups(uint64 steam){
  return online.contains(steam)?online.at(steam).groups:std::vector<std::string>{"Default"};
}
bool Delivering(uint64 steam){return steam && delivering==steam;}
void Logout(uint64 steam){online.erase(steam);}
void Spawn(uint64 steam){online[steam].spawn=true;}
bool Submit(uint64 steam,std::string kind,std::string product,int quantity,int amount,Delivery deliver,uint64 target){
  if(!orders||!steam)return false;
  try{
    auto* pc=ArkApi::GetApiUtils().FindPlayerFromSteamId(steam);
    if(kind!="login"&&(!online.contains(steam)||!online.at(steam).ready)){
      Whisper(pc,"正在同步平台账户，请稍后再试。");
      return false;
    }
    auto id=RequestId();
    json request={{"id",id},{"steamId",std::to_string(steam)},{"kind",kind},{"amount",amount},
{"quantity",quantity},
      {"expiresAt",std::chrono::duration_cast<std::chrono::milliseconds>(
        std::chrono::system_clock::now().time_since_epoch()+25s).count()}};
    if(config.contains("ArkControlPublication") && config.at("ArkControlPublication").is_string())
      request["publicationId"]=config.at("ArkControlPublication");
    if(!product.empty())request["product"]=product;
    if(target)request["target"]=std::to_string(target);
    const bool receipt=!!deliver || kind=="courier-send" || kind=="courier-claim";
    if(!orders->Submit(id,steam,receipt,Clock::now()+30s,std::move(request))){
      if(kind!="login")Whisper(pc,"上一笔订单正在处理，请稍后再试。");
      return false;
    }
    if(deliver)callbacks.emplace(id,std::move(deliver));
    return true;
  }catch(...){return false;}
}
void Start(){
  std::wstring path(32768,L'\0');
  const auto size=GetModuleFileNameW(nullptr,path.data(),static_cast<DWORD>(path.size()));
  if(!size||size>=path.size())throw std::runtime_error("ARK path unavailable");
  path.resize(size);
  const auto root=std::filesystem::path(path).parent_path().parent_path().parent_path();
  database=std::make_unique<Snapshot>();
  orders=new Shop::Orders(root/L"Saved/ArkShopPlatform");
  ArkApi::GetCommands().AddOnTimerCallback(timer,&Tick);
  ArkApi::GetCommands().AddRconCommand(balanceCommand,&Balance);
  Courier::Commands(true);
  Potions(true);
}
void Stop(){
  ArkApi::GetCommands().RemoveOnTimerCallback(timer);
  ArkApi::GetCommands().RemoveRconCommand(balanceCommand);
  Courier::Commands(false);
  Potions(false);
  delete std::exchange(orders,nullptr);
  callbacks.clear();
  online.clear();
}
}
