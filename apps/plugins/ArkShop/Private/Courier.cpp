#include "Courier.h"
#include <charconv>
#include <Tools.h>
#include <stdexcept>

namespace ArkShop::Courier {
namespace {
using Player = AShooterPlayerController;
void Tell(Player* pc, const std::string& text) {
  ArkApi::GetApiUtils().SendChatMessage(pc, "ArkControl", L"{}", ArkApi::Tools::Utf8Decode(text));
}

const nlohmann::json& Trophies() {
  static const auto entries = nlohmann::json::parse(
#include "CourierTrophies.inc"
  );
  return entries;
}

std::string Label(const std::string& product) {
  if (product=="element") return "元素";
  if (product=="shard") return "碎片";
  for (const auto& t : Trophies())
    if (t.at("id")==product) return t.at("name").get<std::string>();
  return "未知物品";
}

UClass* Material(const std::string& product) {
  std::string blueprint;
  if (product=="element" || product=="shard") {
    const std::string name = product=="element" ? "PrimalItemResource_Element" : "PrimalItemResource_ElementShard";
    blueprint="Blueprint'/Game/PrimalEarth/CoreBlueprints/Resources/" + name + "." + name + "'";
  } else {
    for (const auto& t : Trophies())
      if (t.at("id")==product) blueprint=t.at("blueprint").get<std::string>();
    if (blueprint.empty()) return nullptr;
  }
  FString path(blueprint);
  auto* type = UVictoryCore::BPLoadClass(&path);
  auto* base = UPrimalItem::GetPrivateStaticClass();
  if (!type || !type->IsChildOf(base)) return nullptr;
  if (auto* data = ArkApi::GetApiUtils().GetGameData()) {
    TSubclassOf<UObject> remap{};
    UPrimalGameData::GetRemappedClass(&remap, &data->Remap_ItemsField(), type);
    if (remap.uClass && remap.uClass->IsChildOf(base)) type = remap.uClass;
  }
  return type;
}

bool Matches(UPrimalItem* item, UClass* type) {
  return item && item->ClassField() == type && !item->bIsBlueprint()() && !item->bIsEngram()();
}

long long Count(UPrimalInventoryComponent* inv, UClass* type, bool removable) {
  long long total = 0;
  for (auto* item : inv->InventoryItemsField())
    if (Matches(item,type) && (!removable || item->bAllowRemovalFromInventory()()))
      total += item->GetItemQuantity();
  return total;
}

bool Remove(UPrimalInventoryComponent* inv, UClass* type, int quantity) {
  if (Count(inv,type,true) < quantity) return false;
  const auto before = Count(inv,type,false);
  int left = quantity;
  // Removal invalidates the live array. Reacquire the next stack after each mutation.
  while (left > 0) {
    UPrimalItem* stack = nullptr;
    for (auto* item : inv->InventoryItemsField()) {
      if (Matches(item,type) && item->bAllowRemovalFromInventory()() && item->GetItemQuantity()>0) {
        stack = item;
        break;
      }
    }
    if (!stack) throw std::runtime_error("Courier stack disappeared");
    const int n = stack->GetItemQuantity();
    if (n > left) {
      stack->SetQuantity(n-left,true);
      inv->NotifyClientsItemStatus(stack,false,false,true,false,false,nullptr,nullptr,false,false,true);
      left = 0;
    } else {
      if (!inv->RemoveItem(&stack->ItemIDField(),false,false,true,true))
        throw std::runtime_error("Courier removal failed");
      left -= n;
    }
    if (before-Count(inv,type,false) != quantity-left)
      throw std::runtime_error("Courier removal quantity mismatch");
  }
  return true;
}

bool Receive(UPrimalInventoryComponent* inv, UClass* type, int quantity) {
  auto* base = static_cast<UPrimalItem*>(type->GetDefaultObject(true));
  if (!base || inv->IsAtMaxInventoryItems()) return false;
  const int stack = base->GetMaxItemQuantity(ArkApi::GetApiUtils().GetWorld());
  if (stack <= 0) return false;
  int limit = inv->AbsoluteMaxInventoryItemsField();
  if (limit <= 0) limit = 300;
  const int slots = inv->InventoryItemsField().Num();
  if ((quantity-1)/stack + 1 > limit-slots) return false;
  const auto before = Count(inv,type,false);
  inv->IncrementItemTemplateQuantity(type,quantity,true,false,nullptr,nullptr,true,false,false,false,true,false,true);
  const auto added = Count(inv,type,false)-before;
  if (added != quantity) throw std::runtime_error("Courier delivery quantity mismatch");
  return true;
}

void Send(Player* pc,FString* message,EChatSendMode::Type) {
  if (!pc || !message || ArkApi::IApiUtils::IsPlayerDead(pc) || !pc->GetPlayerCharacter() ||
      !IsStoreEnabled(pc) || ShouldPreventStoreUse(pc)) return;
  TArray<FString> args;
  message->ParseIntoArray(args,L" ",true);
  int quantity = 0;
  std::string product;
  const bool trophy=args.Num()==4 && args[1].ToString()=="战利品";
  if (args.Num()==3 || trophy) {
    const auto name=args[trophy?2:1].ToString();
    if (!trophy && name=="元素") product="element";
    if (!trophy && name=="碎片") product="shard";
    for (const auto& t : Trophies())
      if (t.at("name")==name || t.at("alias")==name) product=t.at("id").get<std::string>();
    const auto text=args[trophy?3:2].ToString();
    const auto end=text.data()+text.size();
    auto parsed=std::from_chars(text.data(),end,quantity);
    if(parsed.ec!=std::errc{} || parsed.ptr!=end) quantity=0;
  }
  if (product.empty() || quantity<=0 || quantity>1000000) {
    Tell(pc,"用法 /寄快递 元素 数量、/寄快递 碎片 数量 或 /寄快递 战利品 沙漠泰坦 1（1～1000000）。");
    return;
  }
  auto* inv=pc->GetPlayerInventoryComponent();
  auto* type=Material(product);
  if (!inv || !type || Count(inv,type,true)<quantity) {
    Tell(pc,"背包中可寄送的物品不足。");
    return;
  }
  if (Platform::Submit(ArkApi::IApiUtils::GetSteamIdFromController(pc),"courier-send",product,quantity))
    Tell(pc,"正在办理快递，请等待寄出提示后再传服。");
}

void Collect(Player* pc,FString* message,EChatSendMode::Type) {
  if (!pc || !message || ArkApi::IApiUtils::IsPlayerDead(pc) || !pc->GetPlayerCharacter() ||
      !IsStoreEnabled(pc) || ShouldPreventStoreUse(pc)) return;
  TArray<FString> args;
  message->ParseIntoArray(args,L" ",true);
  auto code=args.Num()==2 ? args[1].ToString() : std::string{};
  bool digit=false,letter=false;
  for(auto& ch:code){
    if(ch>='a' && ch<='z')ch-=32;
    if(ch>='A' && ch<='Z')letter=true;
    else if(ch>='0' && ch<='9')digit=true;
    else {letter=false; break;}
  }
  if(code.size()!=4 || !digit || !letter) {
    Tell(pc,"用法 /取快递 邮寄码（4 位字母和数字，不区分大小写）");
    return;
  }
  Platform::Submit(ArkApi::IApiUtils::GetSteamIdFromController(pc),"courier-claim",code);
}

void List(Player* pc,FString*,EChatSendMode::Type) {
  if (pc) Platform::Submit(ArkApi::IApiUtils::GetSteamIdFromController(pc),"courier-list");
}
}

void Show(Player* pc,const nlohmann::json& parcels) {
  if(parcels.empty())return Tell(pc,"没有已寄出且待领取的快递。");
  std::string text="本人待领取的寄件（最近 10 件）";
  for(const auto& parcel:parcels){
    text+="\n"+parcel.at("code").get<std::string>()+" "+Label(parcel.at("product").get<std::string>())+" ×"+std::to_string(parcel.at("quantity").get<int>());
  }
  Tell(pc,text);
}

void Commands(bool enable) {
  auto& commands=ArkApi::GetCommands();
  if (enable) {
    commands.AddChatCommand(L"/寄快递",&Send);
    commands.AddChatCommand(L"/取快递",&Collect);
    commands.AddChatCommand(L"/查快递",&List);
  } else {
    commands.RemoveChatCommand(L"/寄快递");
    commands.RemoveChatCommand(L"/取快递");
    commands.RemoveChatCommand(L"/查快递");
  }
}

bool Execute(Player* pc,const nlohmann::json& request,const nlohmann::json& reply) {
  const bool sending=request.at("kind")=="courier-send";
  const auto& parcel=reply.at("parcel");
  const auto product=parcel.at("product").get<std::string>();
  const int quantity=parcel.at("quantity").get<int>();
  const auto code=parcel.at("code").get<std::string>();
  if (quantity<=0 || quantity>1000000 || code.size()!=4 || (!sending && code!=request.at("product"))) return false;
  if (sending && (request.at("product")!=product || request.at("quantity")!=quantity)) return false;
  auto* type=Material(product);
  auto* inv=pc->GetPlayerInventoryComponent();
  if (!type || !inv) return false;
  const std::string label=Label(product)+" ×"+std::to_string(quantity);
  if (sending) {
    if (!Remove(inv,type,quantity)) return false;
    Tell(pc,"已寄出"+label+"，运费 "+std::to_string(reply.at("fee").get<int>())+" 金币。邮寄码 "+code+"，任何人可用 /取快递 "+code+" 领取，请勿公开。");
  } else {
    if (!Receive(inv,type,quantity)) return false;
    Tell(pc,"快递已送达，收到"+label+"。");
  }
  return true;
}
}
