#include "QqCommands.h"
#include "InlineReply.h"
#include "../shared/PlayerState.h"

#include <charconv>
#include <sstream>

namespace QqCommands::WalletRefresh {
namespace {
constexpr auto command = "ArkControl.RefreshWallet";
bool registered{};

void Refresh(RCONClientConnection* connection, RCONPacket* packet, UWorld*) {
  if (!connection || !packet || !connection->IsAuthenticatedField()) return;
  const auto respond = [&](const char* status) {
    const std::string message = std::string("ARK_CONTROL_WALLET_REFRESH_V1 ") + status;
    FString response(message.c_str());
    connection->SendMessageW(packet->Id, 0, &response);
  };
  std::istringstream input(packet->Body.ToString());
  std::string verb, steam, amount, extra;
  if (!(input >> verb >> steam)) return;
  std::optional<int> supplied;
  if (input >> amount) {
    supplied = ParseBalance(amount);
    if (!supplied || input >> extra) return;
  }
  uint64 steamId{};
  const auto [end, error] = std::from_chars(steam.data(), steam.data() + steam.size(), steamId);
  if (steam.size() != 17 || !steam.starts_with("765") || error != std::errc{} ||
      end != steam.data() + steam.size()) return;

  try {
    if (!QqCommands::Ready() ||
        !ArkControl::ReadyPlayerState(ArkApi::GetApiUtils().FindPlayerFromSteamId(steamId))) {
      respond("offline");
      return;
    }
    const auto shop = !supplied && ArkApi::Tools::IsPluginLoaded("ArkShop") ? GetModuleHandleW(L"ArkShop.dll") : nullptr;
    const auto ui = ArkApi::Tools::IsPluginLoaded("ArkShopUI") ? GetModuleHandleW(L"ArkShopUI.dll") : nullptr;
    const auto getPoints = shop ? reinterpret_cast<int (*)(uint64)>(
        GetProcAddress(shop, "?GetPoints@Points@ArkShop@@YAH_K@Z")) : nullptr;
    // ASE ArkShop calls this export with SteamID64 followed by the live point total.
    const auto updatePoints = ui ? reinterpret_cast<void (*)(uint64, int)>(
        GetProcAddress(ui, "UpdatePoints")) : nullptr;
    if ((!supplied && !getPoints) || !updatePoints) {
      respond("unsupported");
      return;
    }
    const auto balance = supplied ? *supplied : getPoints(steamId);
    if (balance < 0) {
      respond("unavailable");
      return;
    }
    updatePoints(steamId, balance);
    respond("refreshed");
  } catch (...) {
    respond("unavailable");
  }
}
}

void Start() {
  ArkApi::GetCommands().AddRconCommand(command, &Refresh);
  registered = true;
}

void Stop() {
  if (registered) ArkApi::GetCommands().RemoveRconCommand(command);
  registered = false;
}
}
