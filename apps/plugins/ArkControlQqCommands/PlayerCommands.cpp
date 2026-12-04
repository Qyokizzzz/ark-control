#include "QqCommands.h"
#include "../shared/PlayerState.h"

#include <algorithm>
#include <array>
#include <charconv>
#include <cwctype>
#include <fstream>
#include <sstream>
#include <string_view>

namespace QqCommands::ChatCommands {
namespace {
constexpr auto replyCommand = "ArkControl.QqReply";
constexpr auto replyReady = "ARK_CONTROL_QQ_COMMANDS_V1";
constexpr auto sender = L"[方舟控制台]";
constexpr std::array<std::pair<std::wstring_view, const char*>, 5> commands{{
  {L"/绑定", "bind"}, {L"/新手礼包", "welcome"}, {L"/打卡", "check-in"},
  {L"/抽奖", "lottery"}, {L"/资料", "profile"},
}};
size_t registered{};
bool rconRegistered{};
std::unordered_map<uint64, Clock::time_point> lastCommand;

void Tell(AShooterPlayerController* player, std::wstring_view message) {
  ArkApi::GetApiUtils().SendChatMessage(player, sender, L"{}", std::wstring(message));
}

void Chat(AShooterPlayerController* player, FString* message, EChatSendMode::Type) {
  if (!Ready() || !player || !message) return;
  std::wistringstream input(**message);
  std::wstring word;
  input >> word;
  const auto command = std::find_if(commands.begin(), commands.end(), [&](const auto& item) {
    return item.first == word;
  });
  if (command == commands.end()) return;
  auto event = Entry("commands", player);
  if (event.is_null()) return;
  const auto steam = ArkApi::GetApiUtils().GetSteamIdFromController(player);
  const auto at = Clock::now();
  if (const auto recent = lastCommand.find(steam);
      recent != lastCommand.end() && at - recent->second < std::chrono::seconds(3)) {
    Tell(player, L"请稍候再发送指令。");
    return;
  }
  if (lastCommand.size() >= 4096)
    std::erase_if(lastCommand, [at](const auto& item) { return at - item.second > std::chrono::minutes(2); });
  if (lastCommand.size() < 4096) lastCommand[steam] = at;
  if (command->first == L"/绑定") {
    std::wstring number;
    std::wstring extra;
    input >> number;
    if (number.size() < 5 || number.size() > 12 || number.front() == L'0' ||
        !std::all_of(number.begin(), number.end(), [](wchar_t c) { return c >= L'0' && c <= L'9'; }) ||
        input >> extra) {
      Tell(player, L"请输入 /绑定 你的QQ号。");
      return;
    }
    event["qq"] = FString(number.c_str()).ToString();
  }
  event["kind"] = command->second;
  if (!Spool::Publish(std::move(event), true)) Tell(player, L"主机助手暂忙，请稍后重试。");
  else Tell(player, L"指令已收到，正在等待后台处理。");
}

bool Uuid(std::string_view value) {
  if (value.size() != 36) return false;
  for (size_t i = 0; i < value.size(); ++i) {
    if (i == 8 || i == 13 || i == 18 || i == 23) {
      if (value[i] != '-') return false;
    } else {
      const auto ch = value[i];
      if (!(ch >= '0' && ch <= '9') && !(ch >= 'a' && ch <= 'f')) return false;
    }
  }
  return true;
}

void Reply(RCONClientConnection* connection, RCONPacket* packet, UWorld*) {
  if (!connection || !packet || !connection->IsAuthenticatedField()) return;
  std::istringstream input(packet->Body.ToString());
  std::string verb;
  std::string id;
  std::string extra;
  input >> verb;
  if (!(input >> id)) {
    FString response(replyReady);
    connection->SendMessageW(packet->Id, 0, &response);
    return;
  }
  if (!Uuid(id) || input >> extra) return;
  try {
    const auto path = DataPath() / L"inbox" / (id + ".json");
    if (std::filesystem::exists(path)) {
      if (std::filesystem::file_size(path) > 8192) return;
      std::ifstream file(path, std::ios::binary);
      auto payload = json::parse(file);
      file.close();
      const auto steam = payload.at("steamId").get<std::string>();
      const auto text = payload.at("text").get<std::string>();
      uint64 steamId{};
      const auto [end, error] = std::from_chars(steam.data(), steam.data() + steam.size(), steamId);
      if (steam.size() != 17 || !steam.starts_with("765") || error != std::errc{} ||
          end != steam.data() + steam.size() || text.empty() || text.size() > 4000) return;
      const auto length = MultiByteToWideChar(CP_UTF8, MB_ERR_INVALID_CHARS, text.data(),
          static_cast<int>(text.size()), nullptr, 0);
      if (length <= 0) return;
      std::wstring wide(length, L'\0');
      MultiByteToWideChar(CP_UTF8, MB_ERR_INVALID_CHARS, text.data(),
          static_cast<int>(text.size()), wide.data(), length);
      auto* player = ArkApi::GetApiUtils().FindPlayerFromSteamId(steamId);
      if (ArkControl::ReadyPlayerState(player)) {
        Tell(player, wide);
        std::filesystem::remove(path);
      }
    }
    const auto answer = std::string(replyReady) + ' ' + id;
    FString response(answer.c_str());
    connection->SendMessageW(packet->Id, 0, &response);
  } catch (...) {
    Status("command-reply", false);
  }
}
}

bool Start() {
  auto& router = ArkApi::GetCommands();
  for (const auto& [name, action] : commands) {
    router.AddChatCommand(name.data(), &Chat);
    ++registered;
  }
  router.AddRconCommand(replyCommand, &Reply);
  rconRegistered = true;
  return true;
}
void Stop() {
  auto& router = ArkApi::GetCommands();
  if (rconRegistered) router.RemoveRconCommand(replyCommand);
  rconRegistered = false;
  while (registered) router.RemoveChatCommand(commands[--registered].first.data());
  lastCommand.clear();
}
}
