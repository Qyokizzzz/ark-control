#include "QqCommands.h"

#include <condition_variable>
#include <fstream>
#include <mutex>
#include <thread>
#include <vector>

namespace QqCommands::PlayerPresence {
namespace {
constexpr auto timerName = L"ArkControlQqCommands.Players";
constexpr auto interval = std::chrono::seconds(5);
bool registered{};
constexpr auto uploadHook = "AShooterPlayerController.OnCurrentCharacterAndItemsUploaded";
DECLARE_HOOK(CharacterUploaded, void, AShooterPlayerController*, bool);
bool uploadRegistered{};

void Hook_CharacterUploaded(AShooterPlayerController* player, bool success) {
  // Read identity before the original callback releases the survivor.
  if (success && player && Ready()) {
    try {
      const auto identity = ArkControl::CaptureIdentity(player);
      auto* connection = player->PlayerField();
      auto id = connection ? connection->TransferringPlayerDataIdField() : 0;
      if (!id) id = ArkApi::IApiUtils::GetPlayerID(player);
      if (identity && id) {
        json event{{"player", identity->ToJson()}, {"uploadedCharacterId", std::to_string(id)},
                   {"stream", "presence"}, {"id", ArkControl::Id()}, {"at", ArkControl::Timestamp()}};
        if (!Spool::Publish(std::move(event), true)) Status("character-upload-event", false);
      }
    } catch (...) { Status("character-upload-event", false); }
  }
  CharacterUploaded_original(player, success);
}
Clock::time_point nextSample;
struct Profile {
  uint64 key;
  ArkControl::PlayerIdentity player;
  uint64 characterId{};
  int characterLevel{};
  int tribeId{};
  std::string tribeName;
  bool operator==(const Profile&) const = default;
};
struct Sample {
  std::vector<Profile> players;
  std::string at;
  bool complete{true};
};
std::mutex mutex;
std::condition_variable_any wake;
std::optional<Sample> pending;
std::jthread worker;

// Reuse the existing five-second scan when the optional tribe bridge isn't installed.
// Publish only complete snapshots. During login/respawn the agent can use ListPlayers.
void PublishSnapshot(const Sample& sample) {
  const auto target = DataPath() / L"players.json";
  if (!sample.complete) {
    std::filesystem::remove(target);
    return;
  }
  auto players = json::array();
  for (const auto& profile : sample.players) {
    json row{{"steamId", profile.player.steamId}, {"name", profile.player.gameName}};
    if (profile.tribeId) {
      row["tribeId"] = std::to_string(profile.tribeId);
      row["tribeName"] = profile.tribeName;
    }
    players.push_back(std::move(row));
  }
  const json data{{"sampledAt", sample.at}, {"players", std::move(players)}};
  std::filesystem::create_directories(target.parent_path());
  auto temp = target;
  temp += L".tmp";
  std::ofstream file(temp, std::ios::binary | std::ios::trunc);
  file << data.dump(-1, ' ', false, json::error_handler_t::replace);
  file.close();
  if (!file || !MoveFileExW(temp.c_str(), target.c_str(), MOVEFILE_REPLACE_EXISTING))
    throw std::runtime_error("Cannot publish player snapshot");
}

void Process(std::stop_token stop) {
  std::unordered_map<uint64, Profile> seen;
  for (;;) {
    Sample sample;
    {
      std::unique_lock lock(mutex);
      if (!wake.wait(lock, stop, [] { return pending.has_value(); })) return;
      sample = std::move(*pending);
      pending.reset();
    }
    try { PublishSnapshot(sample); } catch (...) { Status("presence-snapshot", false); }
    try {
      std::unordered_map<uint64, Profile> online;
      online.reserve(sample.players.size());
      for (auto& profile : sample.players) {
        const auto previous = seen.find(profile.key);
        if (previous == seen.end() || previous->second != profile) {
          json tribe = nullptr;
          if (profile.tribeId) tribe = {{"id", profile.tribeId}, {"name", profile.tribeName}};
          json event{{"player", profile.player.ToJson()}, {"tribe", std::move(tribe)},
              {"stream", "presence"}, {"id", ArkControl::Id()}, {"at", sample.at}};
          if (profile.characterId && profile.characterLevel > 0) {
            event["character"] = {{"id", std::to_string(profile.characterId)}, {"level", profile.characterLevel}};
          }
          if (!Spool::Publish(std::move(event))) continue;
        }
        online.emplace(profile.key, std::move(profile));
      }
      seen.swap(online);
    } catch (...) { Status("presence-record", false); }
  }
}

void CaptureProfile(AShooterPlayerController* player, Profile& profile) {
  auto* state = player->GetShooterPlayerState();
  if (!state || state->IsPendingKillPending()) return;
  profile.characterId = ArkApi::IApiUtils::GetPlayerID(player);
  profile.characterLevel = state->GetCharacterLevel();
  if (!state->IsInTribe()) return;
  auto* tribe = state->MyTribeDataField();
  if (!tribe || tribe->TribeIDField() <= 0) return;
  profile.tribeId = tribe->TribeIDField();
  profile.tribeName = tribe->TribeNameField().Left(118).ToString();
}

void SampleOnlinePlayers() {
  if (!Ready()) return;
  const auto now = Clock::now();
  if (now < nextSample) return;
  nextSample = now + interval;
  try {
    Sample online;
    online.at = ArkControl::Timestamp();
    auto* world = ArkApi::GetApiUtils().GetWorld();
    if (!world) return;
    online.players.reserve(world->PlayerControllerListField().Num());
    for (auto weak : world->PlayerControllerListField()) {
      auto* player = Controller(weak.Get());
      if (!player) continue;
      auto identity = ArkControl::CaptureIdentity(player);
      if (!identity || identity->gameName.empty()) {
        online.complete = false;
        if (!identity) continue;
      }
      const auto key = (static_cast<uint64>(static_cast<uint32>(weak.ObjectSerialNumber)) << 32) |
          static_cast<uint32>(weak.ObjectIndex);
      online.players.push_back(Profile{key, std::move(*identity)});
      CaptureProfile(player, online.players.back());
    }
    {
      std::unique_lock lock(mutex, std::try_to_lock);
      if (!lock) return;
      if (!pending) pending.emplace();
      std::swap(*pending, online);
    }
    wake.notify_one();
  } catch (...) {
    Status("presence-record", false);
  }
}
}

bool Start() {
  nextSample = Clock::now() + interval;
  worker = std::jthread(&Process);
  ArkApi::GetCommands().AddOnTimerCallback(timerName, &SampleOnlinePlayers);
  registered = true;
  try {
    uploadRegistered = ArkApi::GetHooks().SetHook(uploadHook, &Hook_CharacterUploaded, &CharacterUploaded_original);
  } catch (...) { uploadRegistered = false; }
  Status("character-upload-hook", uploadRegistered);
  return true;
}

void Stop() {
  if (uploadRegistered) ArkApi::GetHooks().DisableHook(uploadHook, &Hook_CharacterUploaded);
  uploadRegistered = false;
  if (registered) ArkApi::GetCommands().RemoveOnTimerCallback(timerName);
  registered = false;
  if (worker.joinable()) {
    worker.request_stop();
    worker.join();
  }
  pending.reset();
}
}
