#pragma once
#include <cstdint>

namespace ArkShop::ShopUI {
void InitBridge();
void ReloadBridgeConfig();
void AccountReady(std::uint64_t steam);
void CorrectBalance(std::uint64_t steam, int balance);
void ForgetPlayer(std::uint64_t steam);
void UnloadBridge();
}
