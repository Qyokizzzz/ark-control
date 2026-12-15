#include "ArkShop.h"

namespace ArkShop::Platform {
namespace {
constexpr auto name="ArkControlImprintV1";
constexpr auto useHook="UPrimalItem.Used";
constexpr auto stackHook="UPrimalItem.CanStackWithItem";
DECLARE_HOOK(PotionUsed, void, UPrimalItem*, UPrimalItem*, int);
DECLARE_HOOK(PotionStack, bool, UPrimalItem*, UPrimalItem*, int*);
bool useInstalled{},stackInstalled{};

bool Tagged(UPrimalItem* item){
  return item && item->HasCustomItemData(FName(name,EFindName::FNAME_Add));
}
bool Hook_PotionStack(UPrimalItem* item,UPrimalItem* other,int* count){
  if(Tagged(item)||Tagged(other))return false;
  return PotionStack_original(item,other,count);
}
void Hook_PotionUsed(UPrimalItem* item,UPrimalItem* target,int extra){
  if(Tagged(item)){
    auto* inv=item->OwnerInventoryField().Get();
    auto* owner=inv?inv->GetOwner():nullptr;
    auto* type=APrimalDinoCharacter::GetPrivateStaticClass(L"/Script/ShooterGame");
    if(!owner||owner->IsPendingKillPending()||!type||!owner->IsA(type))return;
    auto* dino=static_cast<APrimalDinoCharacter*>(owner);
    auto* status=dino->MyCharacterStatusComponentField();
    if(!status||dino->IsDead()||!dino->BPIsTamed()||status->DinoImprintingQualityField()>=1.f)return;
    dino->UpdateImprintingQuality(1.f);
    if(status->DinoImprintingQualityField()<1.f) return;
    status->RescaleAllStats();
  }
  PotionUsed_original(item,target,extra);
}
}
void Potions(bool load){
  auto& hooks=ArkApi::GetHooks();
  if(load){
    stackInstalled=hooks.SetHook(stackHook,&Hook_PotionStack,&PotionStack_original);
    useInstalled=stackInstalled&&hooks.SetHook(useHook,&Hook_PotionUsed,&PotionUsed_original);
    if(!useInstalled)Log::GetLog()->error("Imprint item unavailable: inventory hook missing");
  }else{
    if(useInstalled)hooks.DisableHook(useHook,&Hook_PotionUsed);
    if(stackInstalled)hooks.DisableHook(stackHook,&Hook_PotionStack);
    useInstalled=stackInstalled=false;
  }
}
bool GivePotion(AShooterPlayerController* player,int count){
  auto* inv=player->GetPlayerInventoryComponent();
  if(!useInstalled||!inv||count!=1||inv->IsAtMaxInventoryItems())return false;
  FString bp(L"Blueprint'/Game/PrimalEarth/CoreBlueprints/Items/Consumables/PrimalItemConsumable_HealSoup.PrimalItemConsumable_HealSoup'");
  auto* type=UVictoryCore::BPLoadClass(&bp);
  if(!type)return false;
  auto* item=UPrimalItem::AddNewItem(type,nullptr,false,true,0,true,1,false,0,false,nullptr,0,false,false);
  if(!item)return false;
  FCustomItemData tag{};
  tag.CustomDataName=FName(name,EFindName::FNAME_Add);
  tag.CustomDataStrings.Add(FString("imprint"));
  item->SetCustomItemData(&tag);
  item->CustomItemNameField()=FString(L"留痕药 · 在驯养生物背包中使用");
  item->MaxItemQuantityField()=1;
  if(!Tagged(item))return false;
  auto* added=inv->AddItemObject(item);
  if(!added)return false;
  if(!Tagged(added))throw std::runtime_error("Imprint marker lost during delivery");
  added->UpdatedItem(true);
  return true;
}
}
