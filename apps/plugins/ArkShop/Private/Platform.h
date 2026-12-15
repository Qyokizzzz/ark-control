#pragma once
#include <functional>
namespace ArkShop::Platform {
using Delivery=std::function<bool(AShooterPlayerController*)>;
void Start();
void Stop();
void Logout(uint64 steam);
void Spawn(uint64 steam);
bool Submit(uint64 steam, std::string kind,std::string product="",int quantity=1,int amount=0,Delivery deliver={},uint64 target=0);
bool Delivering(uint64 steam);
bool GivePotion(AShooterPlayerController* player,int count);
void Potions(bool load);
}
