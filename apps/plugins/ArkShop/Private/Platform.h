#pragma once
#include <functional>
#include <vector>
#include <string>
namespace ArkShop::Platform {
using Delivery=std::function<bool(AShooterPlayerController*)>;
using PurchaseCompletion=std::function<void(bool, int)>;
std::vector<std::string> Groups(uint64 steam);
void Start();
void Stop();
void Logout(uint64 steam);
void Spawn(uint64 steam);
bool Submit(uint64 steam, std::string kind,std::string product="",int quantity=1,int amount=0,Delivery deliver={},uint64 target=0,PurchaseCompletion completion={});
bool Delivering(uint64 steam);
bool Ready(uint64 steam);
bool LocalSales(uint64 steam);
void ReportInvalidBuy(uint64 steam, const FString& product, int quantity);
bool GivePotion(AShooterPlayerController* player,int count);
void Potions(bool load);
}
