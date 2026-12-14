#include <API/ARK/Ark.h>
#include <Windows.h>

#include "Writer.h"

#include <array>
#include <atomic>
#include <cstdio>
#include <utility>

namespace {
constexpr auto timerName = L"ArkTribeBridge.Players";
constexpr auto hookName = "AShooterGameMode.AddToTribeLog";
// Lifetime is explicitly managed by ArkApi. A global thread destructor could join
// under the loader lock at process exit if ArkApi did not call Plugin_Unload.
Bridge::Writer* writer{};
std::atomic<DWORD> gameThread{};
unsigned playerTicks{};
bool timerRegistered{};
bool hookInstalled{};
DECLARE_HOOK(AShooterGameMode_AddToTribeLog, void, AShooterGameMode*, int, FString*);

void SnapshotPlayers() {
  if (gameThread.load() != GetCurrentThreadId() || ++playerTicks % 10 != 0) return;
  try {
    auto& api = ArkApi::GetApiUtils();
    if (api.GetStatus() != ArkApi::ServerStatus::Ready) return;
    auto* world = api.GetWorld();
    if (!world) return;
    auto* type = AShooterPlayerController::GetPrivateStaticClass(L"/Script/ShooterGame");
    if (!type) return;
    Bridge::Snapshot snapshot{Bridge::Clock::now()};
    for (auto weak : world->PlayerControllerListField()) {
      auto* controller = weak.Get();
      if (!controller || controller->IsPendingKillPending() || !controller->IsA(type)) continue;
      auto* player = static_cast<AShooterPlayerController*>(controller);
      auto* state = player->PlayerStateField();
      if (!state || state->IsPendingKillPending()) continue;
      const auto steam = api.GetSteamIdFromController(player);
      if (!steam) continue;
      FString remote;
      player->GetPlayerNetworkAddress(&remote);
      snapshot.players.push_back({steam, state->PlayerNameField().ToString(), remote.ToString()});
    }
    writer->Publish(std::move(snapshot));
  } catch (...) { /* A failed observation must not interrupt the game. */ }
}

std::string TribeName(AShooterGameMode* mode, int tribeId) {
  // ASE exposes a TArray of reflected structs, not a map. The SDK's C++ wrapper
  // has no data members, so sizeof(FTribeData) cannot be used as the stride.
  auto& tribes = mode->TribesDataField();
  auto* base = reinterpret_cast<unsigned char*>(tribes.GetData());
  static const int stride = GetStructSize<FTribeData>();
  if (!base || stride <= 0 || stride % alignof(void*) != 0 || stride > 65536) return {};
  // A raid can emit many messages for the same tribe. Cache only an index hint,
  // never an engine pointer or an old name. Validate against the live array.
  static std::array<int, 1024> hints{};
  auto& hint = hints[static_cast<unsigned>(tribeId) % hints.size()];
  const auto at = [base](int index) {
    return reinterpret_cast<FTribeData*>(base + static_cast<size_t>(index) * stride);
  };
  if (hint < tribes.Num()) {
    auto* tribe = at(hint);
    if (tribe->TribeIDField() == tribeId) return tribe->TribeNameField().ToString();
  }
  for (int i = 0; i < tribes.Num(); ++i) {
    auto* tribe = at(i);
    if (tribe->TribeIDField() != tribeId) continue;
    hint = i;
    return tribe->TribeNameField().ToString();
  }
  return {};
}

void Hook_AShooterGameMode_AddToTribeLog(AShooterGameMode* mode, int tribeId, FString* text) {
  AShooterGameMode_AddToTribeLog_original(mode, tribeId, text);
  if (!text || !mode || gameThread.load() != GetCurrentThreadId()) return;
  try {
    Bridge::Event event{tribeId, {}, text->ToString(), Bridge::Clock::now()};
    try { event.tribeName = TribeName(mode, tribeId); }
    catch (...) { /* The writer falls back to the tribe ID. */ }
    writer->Publish(std::move(event));
  } catch (...) { /* Never propagate a logging error into the game loop. */ }
}
}

extern "C" __declspec(dllexport) void Plugin_Unload() {
  gameThread.store(0);
  if (timerRegistered) {
    try { ArkApi::GetCommands().RemoveOnTimerCallback(timerName); } catch (...) {}
    timerRegistered = false;
  }
  if (hookInstalled) {
    try { ArkApi::GetHooks().DisableHook(hookName, &Hook_AShooterGameMode_AddToTribeLog); } catch (...) {}
    hookInstalled = false;
  }
  delete std::exchange(writer, nullptr);
}

extern "C" __declspec(dllexport) void Plugin_Init() {
  if (writer) return;
  try {
    std::wstring executable(32768, L'\0');
    const auto length = GetModuleFileNameW(nullptr, executable.data(), static_cast<DWORD>(executable.size()));
    if (!length || length >= executable.size()) throw std::runtime_error("missing executable path");
    executable.resize(length);
    const auto bin = std::filesystem::path(executable).parent_path();
    writer = new Bridge::Writer(bin / L"ArkApi/Plugins/ArkTribeBridge/events.jsonl",
        bin.parent_path().parent_path() / L"Saved/Logs/ArkControlPlayers.json");
    playerTicks = 0;
    ArkApi::GetCommands().AddOnTimerCallback(timerName, &SnapshotPlayers);
    timerRegistered = true;
    hookInstalled = ArkApi::GetHooks().SetHook(hookName, &Hook_AShooterGameMode_AddToTribeLog,
        &AShooterGameMode_AddToTribeLog_original);
    if (!hookInstalled) std::fprintf(stderr, "[ArkTribeBridge] tribe log hook unavailable\n");
    gameThread.store(GetCurrentThreadId());
  } catch (...) {
    Plugin_Unload();
    std::fprintf(stderr, "[ArkTribeBridge] startup failed\n");
  }
}
