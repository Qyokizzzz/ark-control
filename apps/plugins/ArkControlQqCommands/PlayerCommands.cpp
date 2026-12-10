#include "QqCommands.h"
#include "Suicide.h"
#include "../shared/PlayerState.h"

#include <algorithm>
#include <array>
#include <charconv>
#include <fstream>
#include <iterator>
#include <sstream>
#include <string_view>

namespace QqCommands::ChatCommands {
namespace {
constexpr auto replyCommand = "ArkControl.QqReply";
constexpr auto replyReady = "ARK_CONTROL_QQ_COMMANDS_V1";
constexpr auto sender = L"[方舟控制台]";
constexpr auto chatCallback = L"ArkControlQqCommands.Chat";
constexpr auto reloadTimer = L"ArkControlQqCommands.Aliases";
constexpr std::array<std::pair<const char*, const char*>, 8> defaults{{
  {"/新手礼包", "welcome"}, {"/打卡", "check-in"},
  {"/抽奖", "lottery"}, {"/我的信息", "profile"}, {"/下线", "logout"},
  {"/抢红包", "red-packet-claim"}, {"/金币翻倍", "coin-double"},
  {"/转账", "coin-transfer"},
}};
using Aliases = std::unordered_map<std::string, std::string>;
Aliases aliases;
Suicide::Settings suicide;
Clock::time_point nextReload;
std::string loadedContents;
bool chatRegistered{};
bool timerRegistered{};
bool rconRegistered{};
struct RecentCommand {
  std::string eventId;
  Clock::time_point acceptedAt;
  bool delivered{};
};
std::unordered_map<std::string, RecentCommand> recentCommands;

void Tell(AShooterPlayerController* player, std::wstring_view message) {
  ArkApi::GetApiUtils().SendChatMessage(player, sender, L"{}", std::wstring(message));
}

bool AddAliases(Aliases& map, const json& names, const char* kind) {
  if (!names.is_array() || names.empty() || names.size() > 8) return false;
  for (const auto& alias : names) {
    if (!alias.is_string()) return false;
    auto name = alias.get<std::string>();
    if (!name.starts_with('/') || name.size() < 2 || name.size() > 121 ||
        name.find_first_of(" \t\r\n") != std::string::npos) return false;
    for (auto& ch : name) if (ch >= 'A' && ch <= 'Z') ch += 'a' - 'A';
    if (!map.emplace(std::move(name), kind).second) return false;
  }
  return true;
}

void RefreshAliases() noexcept {
  try {
    const auto now = Clock::now();
    if (now < nextReload) return;
    nextReload = now + std::chrono::seconds(3);
    const auto path = DataPath() / L"commands.json";
    if (!std::filesystem::is_regular_file(path)) {
      if (!loadedContents.empty()) aliases = Aliases(defaults.begin(), defaults.end());
      loadedContents.clear();
      suicide = {};
      return;
    }
    if (std::filesystem::file_size(path) > 16384) return;
    std::ifstream file(path, std::ios::binary);
    if (!file) return;
    std::string text(std::istreambuf_iterator<char>{file}, std::istreambuf_iterator<char>{});
    file.close();
    if (text == loadedContents) return;
    const auto configured = json::parse(text, nullptr, false);
    loadedContents = std::move(text);
    suicide = {};
    if (!configured.is_object()) return;
    Aliases next;
    for (const auto& [original, kind] : defaults) {
      const auto names = configured.find(kind);
      if (names == configured.end() && std::string_view(kind) == "coin-transfer") continue;
      if (names == configured.end() &&
          (std::string_view(kind) == "logout" || std::string_view(kind) == "red-packet-claim" ||
            std::string_view(kind) == "coin-double")) {
        next.emplace(original, kind);
        continue;
      }
      if (names == configured.end() || !AddAliases(next, *names, kind)) return;
    }
    if (const auto config = configured.find("suicide"); config != configured.end()) {
      const auto settings = Suicide::ReadSettings(*config);
      if (settings.enabled) {
        if (!AddAliases(next, config->at("aliases"), "suicide")) return;
        suicide = settings;
      }
    }
    aliases.swap(next);
    Status("command aliases", true);
  } catch (...) {
    Status("command-aliases", false);
  }
}

bool Digits(std::wstring_view text) {
  return !text.empty() && std::all_of(text.begin(), text.end(), [](wchar_t digit) {
    return digit >= L'0' && digit <= L'9';
  });
}

void Dispatch(AShooterPlayerController* player, std::wistringstream& input,
    const std::wstring& word, const Aliases::value_type& command) {
  if (command.second == "suicide") {
    std::wstring extra;
    if (input >> extra) {
      Tell(player, L"发送 " + word + L" 即可让自己的游戏角色自杀。");
      return;
    }
    Suicide::Execute(player, suicide);
    return;
  }
  std::string argument;
  const auto transfer = command.second == "coin-transfer";
  if (transfer || command.second == "coin-double") {
    std::wstring recipient;
    std::wstring token;
    std::wstring extra;
    if ((transfer && (!(input >> recipient) || recipient.size() != 17 ||
                     !recipient.starts_with(L"765") || !Digits(recipient))) ||
        !(input >> token) || input >> extra || token.size() > 9 || !Digits(token)) {
      Tell(player, L"发送 " + word + (transfer ? L" SteamID 金额。" : L" 金额。"));
      return;
    }
    if (transfer) {
      argument = FString(recipient.c_str()).ToString();
      argument.push_back(' ');
    }
    argument += std::to_string(std::stoul(token));
  } else if (command.second == "logout" || command.second == "red-packet-claim") {
    std::wstring extra;
    if (input >> extra) {
      Tell(player, L"发送 " + word + L" 即可，无需填写参数。");
      return;
    }
  }
  const auto now = Clock::now();
  const auto steam = ArkApi::GetApiUtils().GetSteamIdFromController(player);
  const auto key = std::to_string(steam) + ':' + command.second + ':' + argument;
  if (const auto recent = recentCommands.find(key); recent != recentCommands.end()) {
    const auto window = recent->second.delivered ? std::chrono::seconds(3) : std::chrono::seconds(600);
    if (now - recent->second.acceptedAt < window) {
      Tell(player, L"相同指令已收到。");
      return;
    }
  }
  if (recentCommands.size() >= 4096)
    std::erase_if(recentCommands, [now](const auto& item) {
      const auto window = item.second.delivered ? std::chrono::seconds(3) : std::chrono::seconds(600);
      return now - item.second.acceptedAt >= window;
    });
  auto event = Entry("commands", player);
  if (event.is_null()) return;
  const auto eventId = event.at("id").get<std::string>();
  event["kind"] = command.second;
  event["command"] = command.first;
  if (!argument.empty()) event["argument"] = argument;
  if (!Spool::Publish(std::move(event), true)) Tell(player, L"主机助手暂忙，请稍后重试。");
  else {
    if (recentCommands.size() < 4096) recentCommands[key] = {eventId, now};
    Tell(player, L"指令已排队，正在等待后台处理。");
  }
}

bool Chat(AShooterPlayerController* player, FString* message, EChatSendMode::Type,
    bool, bool commandExecuted) {
  if (commandExecuted || !player || !message || (**message)[0] != L'/') return false;
  bool recognized = false;
  try {
    std::wistringstream input(**message);
    std::wstring word;
    input >> word;
    auto name = FString(word.c_str()).ToString();
    for (auto& ch : name) if (ch >= 'A' && ch <= 'Z') ch += 'a' - 'A';
    const auto command = aliases.find(name);
    if (command == aliases.end()) return false;
    recognized = true;
    if (Ready()) Dispatch(player, input, word, *command);
  } catch (...) {
    Status("player-command", false);
  }
  return recognized;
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
        const auto recent = std::find_if(recentCommands.begin(), recentCommands.end(),
            [&id](const auto& item) { return item.second.eventId == id; });
        if (recent != recentCommands.end()) recent->second.delivered = true;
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
  aliases = Aliases(defaults.begin(), defaults.end());
  nextReload = {};
  RefreshAliases();
  router.AddOnChatMessageCallback(chatCallback, &Chat);
  chatRegistered = true;
  router.AddOnTimerCallback(reloadTimer, &RefreshAliases);
  timerRegistered = true;
  router.AddRconCommand(replyCommand, &Reply);
  rconRegistered = true;
  return true;
}
void Stop() {
  auto& router = ArkApi::GetCommands();
  if (rconRegistered) router.RemoveRconCommand(replyCommand);
  rconRegistered = false;
  if (chatRegistered) router.RemoveOnChatMessageCallback(chatCallback);
  if (timerRegistered) router.RemoveOnTimerCallback(reloadTimer);
  chatRegistered = timerRegistered = false;
  loadedContents.clear();
  aliases.clear();
  recentCommands.clear();
  suicide = {};
}
}
