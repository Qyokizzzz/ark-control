#include "ArkShop.h"
#include "Courier.h"
#include "ShopUIBridge.h"
#include <Tools.h>
#include <ArkShopUIHelper.h>
#include <Kits.h>
#include <Orders.h>
#include "Catalog.h"
#include <objbase.h>
#include <sstream>
#include <fstream>
#include <deque>
#include <set>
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
  bool localSales{};
  bool localServices{};
  bool restricted{};
  bool debt{};
  std::string restrictionId;
  bool ready{};
  std::vector<std::string> groups{"Default"};
  bool spawn{};
  int points{};
  uint64 version{},kitVersion{};
  std::string kits="{}";
  Clock::time_point retry{};
};
std::unordered_map<uint64,Player> online;
std::filesystem::path spool;
struct LocalSale {
  std::string id;
  uint64 steam;
  int amount;
  std::string kit;
};
// Positive values debit the cache. Recovery and corrections must also replay credits.
int LocalDebit(const json& order) {
  const auto kind = order.at("kind").get<std::string>();
  if (kind == "delivered-kit" || kind == "kit") return -order.value("kitPoints",0);
  const int amount = order.at("amount");
  return kind == "delivered-sell" || kind == "sell" ? -amount : amount;
}
std::deque<LocalSale> sales;
// Only the game process may retire an intent. The agent never reads live intents.
void QueueReview(const std::filesystem::path& intent,const char* reason){
  auto target=intent;
  target.replace_extension(std::string(reason)+".review.json");
  if(!MoveFileExW(intent.c_str(),target.c_str(),MOVEFILE_WRITE_THROUGH))
    Log::GetLog()->error("Review pending restart: {}",intent.filename().string());
}

bool Pending(uint64 steam) {
  return std::ranges::any_of(sales, [steam](const auto& sale) { return sale.steam == steam; });
}

void CollectSales() {
  while (!sales.empty()) {
    const auto& sale = sales.front();
    auto path = spool / (sale.id + ".settled.json");
    std::ifstream input(path);
    if (!input) return;
    auto ack = json::parse(input, nullptr, false);
    input.close();
    if (!ack.is_object() || !ack.value("ok", false)) return;
    if (auto it = online.find(sale.steam); it != online.end()) {
      auto& row = it->second;
      const auto version = ack.at("version").get<uint64>();
      if (version >= row.version) {
        row.version = version;
        if (ack.contains("debt")){
          const bool wasDue=row.debt;
          row.debt=ack.value("debt",false);
          if(wasDue&&!row.debt){row.ready=false;row.retry=Clock::now();}
        }
        if (ack.value("restricted", false)||ack.value("corrected",false)) {
          row.restricted = ack.value("restricted",false);
          row.restrictionId = ack.value("restrictionId", std::string{});
          long long corrected = ack.at("balance").get<int>();
          auto kits = ack.value("kits",json::object());
          for (const auto& other : sales) {
            if (other.steam != sale.steam || other.id == sale.id) continue;
            corrected -= other.amount;
            if (!other.kit.empty() && kits.contains(other.kit))
              kits[other.kit]["Amount"] = std::max(0,kits[other.kit].value("Amount",0)-1);
          }
          if (ack.contains("kits")) { row.kits=kits.dump(); row.kitVersion=version; }
          row.points = static_cast<int>(std::clamp(corrected, -2147483648LL, 2147483647LL));
          ArkShopUI::UpdatePoints(sale.steam, row.points);
          ShopUI::CorrectBalance(sale.steam, row.points);
        }
      }
    }
    std::error_code ec;
    std::filesystem::remove(path, ec);
    sales.pop_front();
  }
}
struct PurchaseCallbacks {
  Delivery deliver;
  PurchaseCompletion complete;
};
std::unordered_map<std::string,PurchaseCallbacks> callbacks;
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
  if(it==online.end()||it->second.version>version||Pending(steam))return;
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
  if(!(stream>>cmd>>steam>>points>>version)||stream>>extra)return;
  const bool found=online.contains(steam);
  if(found&&Pending(steam)&&version>online.at(steam).version){
    FString retry("ARKSHOP_PLATFORM_PENDING");
    conn->SendMessageW(packet->Id,0,&retry);
    return;
  }
  if(found){
    auto& row = online.at(steam);
    const int before = row.points;
    const bool refresh=version>row.version&&!Pending(steam);
    Apply(steam,points,version);
    if(refresh){row.ready=false;row.retry=Clock::now();}
    if (before != row.points) ShopUI::CorrectBalance(steam, row.points);
  }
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

bool Handle(Shop::Order& order, const Delivery& deliver){
  const auto steam=order.steam;
  auto* pc=ArkApi::GetApiUtils().FindPlayerFromSteamId(steam);
  auto it=online.find(steam);
  if(!pc||it==online.end()){
    order.Finish(Shop::Outcome{"failed","玩家已离线，未执行交付。"});
    return false;
  }
  auto& row=it->second;
  auto& result=order.reply;
  const auto kind=order.request.at("kind").get<std::string>();
  if(!result.is_object()||!result.value("ok",false)){
    if((kind=="buy" || kind=="kit" || kind=="sell") && result.is_object() && result.value("restricted",false)){
      row.restricted=true;
      row.restrictionId=result.value("restrictionId",std::string{});
      Apply(steam,result.at("balance").get<int>(),result.at("version").get<uint64>());
    } else if(kind=="buy"){row.ready=false;row.retry=Clock::now();}
    if(kind=="login")row.retry=Clock::now()+8s;
    else Whisper(pc,result.is_object()?result.value("message","结算失败"):"响应超时，请查看流水。");
    order.Finish(Shop::Outcome{"failed","未收到购买授权，未发货。"});
    return false;
  }
  const auto version=result.at("version").get<uint64>();
  if(version>=row.version&&result.contains("debt")){
    const bool wasDue=row.debt;
    row.debt=result.value("debt",false);
    if(wasDue&&!row.debt&&kind!="login"&&!row.restricted){
      row.ready=false;row.retry=Clock::now();
    }
  }
  const bool currentBuy = kind=="buy" && version>=row.version && !Pending(steam);
  const bool refreshAccount = currentBuy && result.contains("localSales");
  const bool groupsChanged = refreshAccount && result.contains("groups") &&
    result.at("groups") != json(row.groups);
  if(version>=row.kitVersion && result.contains("groups"))row.groups=result.at("groups").get<std::vector<std::string>>();
  const auto previous = row.points;
  Apply(steam,result.at("balance").get<int>(),version);
  if (kind!="login" && kind!="buy" && previous!=row.points)
    ShopUI::CorrectBalance(steam,row.points);
  if(version>=row.kitVersion && result.contains("kits") && !Pending(steam)){
    row.kitVersion=version;
    row.kits=result.at("kits").dump();
  }
  if(kind=="login"){
    row.localSales=result.value("localSales",false);
    row.localServices=result.value("localServices",false);
    row.restricted=result.value("restricted",false);
    row.restrictionId=result.value("restrictionId",std::string{});
    row.ready=true;
    ShopUI::AccountReady(steam);
  }
  if(kind=="login"||kind=="kit"||kind=="buy-kit")Kits::InitKitData(steam);
  if(!order.purchase){
    if(kind=="kit" && result.contains("kitPoints"))
      Whisper(pc,"礼包领取成功，获得 "+std::to_string(result.at("kitPoints").get<int>())+" 金币，当前余额 "+std::to_string(row.points)+" 金币。");
    if(kind=="courier-list")Courier::Show(pc,result.at("parcels"));
    if(kind=="transfer")Whisper(pc,"转账成功。");
    if(kind=="reward"||kind=="adjust"||kind=="transfer")Whisper(pc,"当前余额 "+std::to_string(row.points)+" 金币");
    const bool creditedKit = kind=="kit" && result.contains("kitPoints");
    order.Finish(std::nullopt);
    return creditedKit;
  }
  bool success=false;
  const bool courier = kind=="courier-send" || kind=="courier-claim";
  if((courier || deliver)&&!ArkApi::IApiUtils::IsPlayerDead(pc)&&pc->GetPlayerCharacter()&&
      pc->GetPlayerInventoryComponent() && IsStoreEnabled(pc)&&!ShouldPreventStoreUse(pc)){
    order.attempted=true;
    delivering=steam;
    success=courier ? Courier::Execute(pc,order.request,result) : deliver(pc);
    delivering=0;
  }
  if (refreshAccount && success) {
    const bool wasLocal = row.localSales && !row.restricted;
    row.restricted=result.value("restricted",row.restricted);
    if (!row.restricted) row.restrictionId.clear();
    row.localSales=!row.restricted && row.points>=0 && result.value("localSales",false);
    Log::GetLog()->info("ACShop verified order={} localSales={} restricted={} groupsChanged={}",
                        order.id, row.localSales, row.restricted, groupsChanged);
    if (groupsChanged || (!wasLocal && row.localSales)) ShopUI::AccountReady(steam);
  }
  order.Finish(success?Shop::Outcome{"delivered","已完成交付"}:Shop::Outcome{"failed","未发货，解除预扣"});
  if(!success){
      if(kind=="kit"){row.ready=false;row.retry=Clock::now()+5s;}
      if(kind=="courier-claim")Whisper(pc,"未领取，请检查背包空间和人物状态，稍后用原码重试。");
      else if(kind=="courier-send")Whisper(pc,"未寄出，已申请退回运费。");
      else Whisper(pc,"未发货，已提交撤销请求。");
  }
  return success;
}
void Tick(){
  if(!orders)return;
  CollectSales();
  for(auto& order:orders->Claim()){
    if(!order)break;
    auto entry=callbacks.extract(order->id);
    auto purchase=entry.empty()?PurchaseCallbacks{}:std::move(entry.mapped());
    const auto steam=order->steam;
    const int previousBalance=online.contains(steam)?online.at(steam).points:0;
    bool delivered=false;
    try{delivered=Handle(*order,purchase.deliver);}catch(...){
      delivering=0;
      order->Finish(Shop::Outcome{"uncertain","交付异常，请核对游戏日志"});
      Log::GetLog()->error("Platform delivery needs review: {}",order->id);
    }
    if(purchase.complete){
      const bool corrected = order->reply.is_object() && !order->reply.value("ok",false) &&
                             order->reply.value("restricted",false);
      const int balance=(delivered||corrected)&&online.contains(steam)?online.at(steam).points:previousBalance;
      purchase.complete(delivered,balance);
    }
  }
  for(auto& [steam,row]:online){
    if(!row.ready && !Pending(steam) && Clock::now()>=row.retry){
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
bool Ready(uint64 steam){return online.contains(steam) && online.at(steam).ready;}
bool LocalSales(uint64 steam){
  return Ready(steam) && online.at(steam).localSales && !online.at(steam).restricted &&
    !online.at(steam).debt && config.contains("ArkControlPublication") &&
    config.at("ArkControlPublication").is_string();
}
void Logout(uint64 steam){ShopUI::ForgetPlayer(steam);online.erase(steam);}
void Spawn(uint64 steam){online[steam].spawn=true;}

static json CaptureOrderPlayer(AShooterPlayerController* player) {
  json identity = json::object();
  if (!player) return identity;
  if (auto* character = player->GetPlayerCharacter())
    identity["gameName"] = character->PlayerNameField().Left(128).ToString();
  if (const auto id = ArkApi::IApiUtils::GetPlayerID(player); id > 0)
    identity["characterId"] = std::to_string(id);
  if (auto* state = player->GetShooterPlayerState(); state && state->IsInTribe()) {
    if (auto* tribe = state->MyTribeDataField(); tribe && tribe->TribeIDField() > 0) {
      identity["tribeName"] = tribe->TribeNameField().Left(128).ToString();
      identity["tribeId"] = std::to_string(tribe->TribeIDField());
    }
  }
  try {
    FString address;
    if (player->GetNetConnection()) player->GetPlayerNetworkAddress(&address);
    if (address.Len() > 0) identity["ip"] = address.ToString();
  } catch (const std::exception&) {
    // An unavailable network address does not invalidate a purchase.
  }
  return identity;
}

void ReportInvalidBuy(uint64 steam, const FString& product, int quantity) {
  if (!Ready(steam) || !online.at(steam).restricted) return;
  const auto id = RequestId();
  const auto now = std::chrono::duration_cast<std::chrono::milliseconds>(
    std::chrono::system_clock::now().time_since_epoch()).count();
  json request = {{"id",id},{"steamId",std::to_string(steam)},{"kind","restricted-attempt"},
    {"occurredAt",now},{"expiresAt",now+25000},{"before",online.at(steam).points},
    {"rejectedInput",{{"product",product.Left(128).ToString()},{"quantity",quantity}}}};
  request["player"] = CaptureOrderPlayer(ArkApi::GetApiUtils().FindPlayerFromSteamId(steam));
  const auto& row = online.at(steam);
  if (!row.restrictionId.empty()) request["restrictionId"] = row.restrictionId;
  request["accountVersion"] = row.version;
  if (config.contains("ArkControlPublication") && config.at("ArkControlPublication").is_string())
    request["publicationId"] = config.at("ArkControlPublication");
  if (!Shop::WriteRecord(spool / (id + ".request.json"),request))
    Log::GetLog()->error("Cannot persist rejected shop input {}",id);
}

static bool DeliverLocal(AShooterPlayerController* pc, uint64 steam, json& request,
                         const Delivery& deliver, const PurchaseCompletion& complete) {
  auto& row = online.at(steam);
  const auto kind = request.at("kind").get<std::string>();
  const bool kit = kind=="kit";
  const int total = LocalDebit(request);
  if (!pc || delivering || (!deliver && !(kit && total<0)) ||
      (kind=="buy" && total<=0) || (kind=="sell" && total>=0) ||
      row.restricted || row.debt ||
      !pc->GetPlayerCharacter() || !pc->GetPlayerInventoryComponent() ||
      ArkApi::IApiUtils::IsPlayerDead(pc) || !IsStoreEnabled(pc) || ShouldPreventStoreUse(pc))
    return false;
  if (row.points < 0 || row.points < total) {
    Whisper(pc, "余额不足");
    return false;
  }
  if (static_cast<long long>(row.points)-total > INT_MAX) return false;
  std::string kitId, nextKits;
  if (kit) {
    kitId = request.at("product").get<std::string>();
    auto kits = json::parse(row.kits);
    kits[kitId]["Amount"]=request.at("kitRemaining").get<int>()-1;
    nextKits=kits.dump();
  }
  const auto id = request.at("id").get<std::string>();
  request["kind"] = "delivered-" + kind;
  request["before"] = row.points;
  request["after"] = row.points - total;
  static int64 lastStamp{};
  lastStamp = std::max<int64>(lastStamp + 1, request.at("occurredAt").get<int64>());
  const auto prefix = std::to_string(lastStamp) + "." + id;
  const auto intent = spool / (prefix + ".intent.json");
  const auto ready = spool / (prefix + ".sale.json");
  if (!Shop::WriteRecord(intent, request)) return false;
  row.points -= total;
  if (kit) row.kits.swap(nextKits);
  delivering = steam;
  bool delivered = false;
  try {
    delivered = deliver ? deliver(pc) : kit && total < 0;
  } catch (...) {
    delivering = 0;
    row.points += total;
    if (kit) row.kits.swap(nextKits);
    row.localSales=false;
    const char* reason="exception";
    try { throw; } catch(const std::exception& e){
      const std::string what=e.what();
      if(what=="Incomplete item delivery")reason="item";
      else if(what=="Incomplete stack delivery")reason="stack";
      else if(what=="Item class unavailable")reason="class";
      Log::GetLog()->error("Delivery exception {}: {}",id,what);
    } catch(...) {}
    QueueReview(intent,reason);
    Whisper(pc,"交付结果待核实，请勿重复购买该商品。");
    Log::GetLog()->error("Uncertain local delivery, review intent {}", id);
    return false;
  }
  delivering = 0;
  if (!delivered) {
    row.points += total;
    if (kit) row.kits.swap(nextKits);
    std::error_code ec;
    std::filesystem::remove(intent, ec);
    return false;
  }
  if (!MoveFileExW(intent.c_str(), ready.c_str(), MOVEFILE_WRITE_THROUGH)) {
    row.localSales=false;
    QueueReview(intent,"journal");
    Log::GetLog()->error("Delivered sale pending journal recovery {}", id);
  } else sales.push_back({id, steam, total, kitId});
  if (complete) complete(true, row.points);
  return true;
}

bool Submit(uint64 steam,std::string kind,std::string product,int quantity,int amount,Delivery deliver,uint64 target,PurchaseCompletion completion){
  if(!orders||!steam)return false;
  try{
    auto* pc=ArkApi::GetApiUtils().FindPlayerFromSteamId(steam);
    if(kind!="login"&&(!online.contains(steam)||!online.at(steam).ready)){
      Whisper(pc,"正在同步平台账户，请稍后再试。");
      return false;
    }
    auto id=RequestId();
    const auto now = std::chrono::system_clock::now();
    json request={{"id",id},{"steamId",std::to_string(steam)},{"kind",kind},{"amount",amount},
{"quantity",quantity},
      {"expiresAt",std::chrono::duration_cast<std::chrono::milliseconds>(
        now.time_since_epoch()+25s).count()}};
    const bool service = completion && (kind=="kit" || kind=="sell");
    if (kind == "buy" || service) {
      try { request["player"] = CaptureOrderPlayer(pc); } catch (const std::exception&) {}
      request["occurredAt"] = std::chrono::duration_cast<std::chrono::milliseconds>(now.time_since_epoch()).count();
    }
    if(config.contains("ArkControlPublication") && config.at("ArkControlPublication").is_string())
      request["publicationId"]=config.at("ArkControlPublication");
    if(!product.empty())request["product"]=product;
    if(target)request["target"]=std::to_string(target);
    if (kind == "buy" || service) {
      auto& row = online.at(steam);
      bool eligible = true;
      if (service) {
        if (product.empty() || product.size()>80 ||
            product.find_first_not_of("abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789_-")!=std::string::npos ||
            product=="__proto__" || product=="prototype" || product=="constructor") return false;
        const auto& item = config.at(kind=="kit"?"Kits":"SellItems").at(product);
        eligible = Catalog::ServiceAllowed(config.at("General"),item,row.groups,kind=="kit");
        if (!eligible && !row.restricted) {
          Whisper(pc,"权限不足。");
          return false;
        }
        if (kind=="kit") {
          const auto points=item.value("Points",0LL);
          if (quantity!=1 || points<0 || points>100000000 || (item.contains("Points") && points==0)) return false;
          request["kitPoints"]=points;
          const int remaining=Kits::GetKitAmount(steam,FString(ArkApi::Tools::Utf8Decode(product).c_str()));
          if (remaining>0) request["kitRemaining"]=remaining;
          else {
            Whisper(pc,"礼包剩余次数不足。");
            return false;
          }
        }
      }
      if (row.debt && kind=="buy"){
        Whisper(pc,"有未结算订单，暂时无法购买。");
        if(!Pending(steam)){row.ready=false;row.retry=Clock::now();}
        return false;
      }
      if (row.debt || row.restricted || (completion && !row.localSales) ||
          (service && (!row.localServices || !eligible || row.points<0 || !LocalSales(steam)))) {
        if (Pending(steam)) return false;
        // Only UI orders have the client-side balance and permission checks.
        // A chat /buy with insufficient funds is a normal rejection.
        if (completion && row.restricted && !row.restrictionId.empty()) {
          request["restrictionId"] = row.restrictionId;
          request["accountVersion"] = row.version;
        }
        request["before"] = row.points;
        const auto after=static_cast<long long>(row.points)-LocalDebit(request);
        if (after>INT_MAX) return false;
        request["after"] = after;
      } else if (completion && request.contains("publicationId") && row.localSales) {
        Log::GetLog()->info("ACShop {} order={} route=local", kind, id);
        return DeliverLocal(pc, steam, request, deliver, completion);
      }
      Log::GetLog()->info("ACShop buy order={} route=platform restricted={} localSales={} publication={} ui={}",
                          id, row.restricted, row.localSales, request.contains("publicationId"), !!completion);
    }
    const bool receipt=!!deliver || kind=="courier-send" || kind=="courier-claim";
    if(!orders->Submit(id,steam,receipt,Clock::now()+30s,std::move(request))){
      if(kind!="login")Whisper(pc,"上一笔订单正在处理，请稍后再试。");
      return false;
    }
    if(deliver || completion)callbacks.emplace(id,PurchaseCallbacks{std::move(deliver),std::move(completion)});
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
  spool = root/L"Saved/ArkShopPlatform";
  std::filesystem::create_directories(spool);
  std::set<std::filesystem::path> unsynced;
  for (const auto& entry : std::filesystem::directory_iterator(spool)) {
    const auto name = entry.path().filename().string();
    if (name.ends_with(".sale.json") || name.ends_with(".intent.json"))
      unsynced.insert(entry.path());
  }
  for (const auto& path : unsynced) {
    std::ifstream input(path);
    if (!input) continue;
    const auto record = json::parse(input);
    const auto steam = std::stoull(record.at("steamId").get<std::string>());
    if (path.string().ends_with(".intent.json")) {
      input.close();
      QueueReview(path,"interrupted");
      Log::GetLog()->error("Unresolved delivery intent {}", path.filename().string());
    } else {
      sales.push_back({record.at("id").get<std::string>(), steam, LocalDebit(record),
        record.at("kind")=="delivered-kit" ? record.at("product").get<std::string>() : ""});
    }
  }
  orders=new Shop::Orders(spool);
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
  sales.clear();

  online.clear();
}
}
