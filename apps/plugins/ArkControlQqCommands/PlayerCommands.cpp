#include "QqCommands.h"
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
constexpr std::array<std::pair<const char*, const char*>, 6> defaults{{
  {"/绑定", "bind"}, {"/新手礼包", "welcome"}, {"/打卡", "check-in"},
  {"/抽奖", "lottery"}, {"/资料", "profile"}, {"/下线", "logout"},
}};
using Aliases = std::unordered_map<std::string, std::string>;
Aliases aliases;
Clock::time_point nextReload;
std::string loadedContents;
bool chatRegistered{};
bool timerRegistered{};
bool rconRegistered{};
std::unordered_map<uint64, Clock::time_point> lastCommand;

void Tell(AShooterPlayerController* player, std::wstring_view message) {
  ArkApi::GetApiUtils().SendChatMessage(player, sender, L"{}", std::wstring(message));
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
      return;
    }
    if (std::filesystem::file_size(path) > 16384) return;
    std::ifstream file(path, std::ios::binary);
    if (!file) return;
    std::string text(std::istreambuf_iterator<char>{file}, std::istreambuf_iterator<char>{});
    file.close();
    if (text == loadedContents) return;
    const auto configured = json::parse(text, nullptr, false);
    if (!configured.is_object()) return;
    Aliases next;
    for (const auto& [original, kind] : defaults) {
      const auto names = configured.find(kind);
      if (names == configured.end() && std::string_view(kind) == "logout") {
        next.emplace(original, kind);
        continue;
      }
      if (names == configured.end() || !names->is_array() || names->empty() || names->size() > 8) return;
      for (const auto& alias : *names) {
        if (!alias.is_string()) return;
        auto name = alias.get<std::string>();
        if (!name.starts_with('/') || name.size() < 2 || name.size() > 121 ||
            name.find_first_of(" \t\r\n") != std::string::npos) return;
        for (auto& ch : name) if (ch >= 'A' && ch <= 'Z') ch += 'a' - 'A';
        if (!next.emplace(std::move(name), kind).second) return;
      }
    }
    aliases.swap(next);
    loadedContents = std::move(text);
    Status("command aliases", true);
  } catch (...) {
    Status("command-aliases", false);
  }
}

void Dispatch(AShooterPlayerController* player, std::wistringstream& input,
    const std::wstring& word, std::wstring bindingArg, const Aliases::value_type& command) {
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
  if (command.second == "bind") {
    if (bindingArg.empty()) input >> bindingArg;
    std::wstring option;
    std::wstring extra;
    input >> option;
    const auto groupOption = [](std::wstring_view value) { return value == L"群" || value == L"group"; };
    const bool number = bindingArg.size() >= 5 && bindingArg.size() <= 12 && bindingArg.front() != L'0' &&
        std::all_of(bindingArg.begin(), bindingArg.end(), [](wchar_t c) { return c >= L'0' && c <= L'9'; });
    const bool group = groupOption(bindingArg) && option.empty();
    if ((!number && !group) || (!option.empty() && !groupOption(option)) || (input >> extra)) {
      Tell(player, L"请输入 " + word + L" QQ号。开通群指令可输入 " + word + L" 群。");
      return;
    }
    if (number) event["qq"] = FString(bindingArg.c_str()).ToString();
    if (group || groupOption(option)) event["authorizeGroup"] = true;
  } else if (command.second == "logout") {
    std::wstring extra;
    if (input >> extra) {
      Tell(player, L"发送 " + word + L" 即可下线自己的角色。");
      return;
    }
  }
  event["kind"] = command.second;
  event["command"] = command.first;
  if (!Spool::Publish(std::move(event), true)) Tell(player, L"主机助手暂忙，请稍后重试。");
  else Tell(player, L"指令已收到，正在等待后台处理。");
}

bool Chat(AShooterPlayerController* player, FString* message, EChatSendMode::Type,
    bool, bool commandExecuted) {
  if (commandExecuted || !player || !message || (**message)[0] != L'/') return false;
  bool recognized = false;
  try {
    std::wistringstream input(**message);
    std::wstring word;
    input >> word;
    const auto separator = word.find(L'+');
    std::wstring bindingArg;
    if (separator != std::wstring::npos) {
      bindingArg = word.substr(separator + 1);
      word.resize(separator);
    }
    auto name = FString(word.c_str()).ToString();
    for (auto& ch : name) if (ch >= 'A' && ch <= 'Z') ch += 'a' - 'A';
    const auto command = aliases.find(name);
    if (command == aliases.end() || (separator != std::wstring::npos && command->second != "bind")) return false;
    recognized = true;
    if (Ready()) Dispatch(player, input, word, std::move(bindingArg), *command);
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
  lastCommand.clear();
}
}
