#include "ArkShop.h"
#include "Platform.h"
#include "Points.h"
#include "ShopUIBridge.h"
#include "ShopUIWire.h"
#include "ShopBridgeMarker.h"
#include "Store.h"

#include <algorithm>
#include <array>
#include <chrono>
#include <cstddef>
#include <cstdint>
#include <deque>
#include <filesystem>
#include <fstream>
#include <new>
#include <optional>
#include <unordered_map>

namespace ArkShop::Kits {
bool SubmitKit(AShooterPlayerController*, const FString&, bool, Platform::PurchaseCompletion);
}
namespace ArkShop::StoreSell {
bool SubmitSell(AShooterPlayerController*, const FString&, int, Platform::PurchaseCompletion);
}
namespace ArkShop::ShopUI {
namespace {
constexpr auto ActorProcessEvent = "AActor.ProcessEvent";
constexpr auto BridgeClass = "/Game/Mods/ArkControlShopUI/Network/BP_ShopBridge.BP_ShopBridge_C";
constexpr auto BridgeBlueprint = L"Blueprint'/Game/Mods/ArkControlShopUI/Network/BP_ShopBridge.BP_ShopBridge'";
constexpr auto BridgeTimer = "ArkShopModBridge";
constexpr std::size_t MaxParameterBytes = 512;
constexpr std::size_t MaxChunks = 512;
constexpr std::size_t CatalogPacketsPerTick = 8;
constexpr int DefaultHotkey = 3;
using Clock = std::chrono::steady_clock;

void (*OriginalProcessEvent)(AActor*, UFunction*, void*) = nullptr;
UClass* bridgeType = nullptr;
UClass* badgeType = nullptr; // Held by the live bridge's ShopBadgeClass property.
Clock::time_point nextBadgeCheck;
bool hookInstalled = false;
bool actorReady = false;
bool bridgeLoadWarning = false;
int hotkey = DefaultHotkey;
Clock::time_point nextSpawnCheck;
bool refreshCatalogs = false;

struct CatalogDelivery {
    uint64 steam;
    int requestId;
    decltype(GetWeakReference(static_cast<AActor*>(nullptr))) bridge;
    decltype(GetWeakReference(static_cast<AShooterPlayerController*>(nullptr))) buyer;
    Clock::time_point started;
};

struct RequestHistory {
    int snapshotBalance = 0;
    Clock::time_point catalog;
    Clock::time_point purchase;
    int catalogId = 0;
    int purchaseId = 0;
    std::size_t nextChunk = 0;
    std::vector<std::string> chunks;
    std::optional<CatalogDelivery> subscription;
};

std::unordered_map<uint64, RequestHistory> history;

std::deque<CatalogDelivery> catalogDeliveries;

void PrepareCatalog(uint64 steam, RequestHistory& request, Clock::time_point now) {
    request.snapshotBalance = Points::GetPoints(steam);
    const auto groups = Platform::Groups(steam);
    auto snapshot = Snapshot(config, groups, request.snapshotBalance);
    AppendTabs(snapshot, config, groups);
    auto chunks = CatalogChunks(snapshot);
    if (chunks.size() > MaxChunks)
        throw std::length_error("ArkShop catalog exceeds the maximum chunk count");
    request.catalog = now;
    request.chunks = std::move(chunks);
}

void PushReloadedCatalogs() {
    refreshCatalogs = false;
    catalogDeliveries.clear();
    for (auto& [steam, request] : history) {
        request.chunks.clear();
        request.nextChunk = 0;
        if (!request.subscription || !Platform::Ready(steam))
            continue;
        auto& delivery = *request.subscription;
        auto* actor = delivery.bridge.Get();
        auto* player = delivery.buyer.Get();
        if (!actor || actor->ClassField() != bridgeType || !player ||
            ArkApi::GetApiUtils().FindPlayerFromSteamId(steam) != player) {
            request.subscription.reset();
            continue;
        }
        try {
            delivery.started = Clock::now();
            PrepareCatalog(steam, request, delivery.started);
            catalogDeliveries.push_back(delivery);
        } catch (const std::exception& error) {
            Log::GetLog()->error("ACShop catalog reload stream failed: {}", error.what());
        }
    }
}

std::size_t ParameterSize(UFunction* function) {
    const auto size = *GetNativePointerField<std::uint16_t*>(function, "UFunction.ParmsSize");
    if (size == 0 || size > MaxParameterBytes)
        throw std::runtime_error("Unexpected NetExec parameter size: " + std::to_string(size));
    return size;
}

UProperty* Property(UStruct* owner, std::string_view name, std::string_view type) {
    for (auto* field = owner->ChildrenField(); field; field = field->NextField()) {
        if (field->NameField().ToString().ToString() != name)
            continue;
        if (field->ClassField()->NameField().ToString().ToString() == type)
            return static_cast<UProperty*>(field);
        break;
    }
    throw std::runtime_error("NetExec property missing or type changed");
}

std::byte* PropertyData(UProperty* property, std::byte* base, std::size_t size) {
    const auto offset = property->Offset_InternalField();
    const auto bytes = property->ElementSizeField();
    if (offset < 0 || bytes <= 0 || property->ArrayDimField() != 1 ||
        static_cast<std::size_t>(offset) + bytes > size)
        throw std::runtime_error("NetExec property outside storage: " +
            property->NameField().ToString().ToString() + " offset=" + std::to_string(offset) +
            " bytes=" + std::to_string(bytes) + " storage=" + std::to_string(size));
    return base + offset;
}

template<class T>
T& Field(UStruct* owner, std::byte* base, std::size_t size, std::string_view name, std::string_view type) {
    auto* property = Property(owner, name, type);
    auto* data = PropertyData(property, base, size);
    if (property->ElementSizeField() != sizeof(T) || reinterpret_cast<std::uintptr_t>(data) % alignof(T))
        throw std::runtime_error("NetExec property layout changed");
    return *reinterpret_cast<T*>(data);
}

void SetBool(UFunction* fn, std::byte* base, std::size_t size, std::string_view name) {
    auto* prop = static_cast<UBoolProperty*>(Property(fn, name, "BoolProperty"));
    auto* data = PropertyData(prop, base, size);
    const auto byte = static_cast<unsigned char>(prop->ByteOffsetField());
    if (byte >= prop->ElementSizeField())
        throw std::runtime_error("NetExec boolean layout changed");
    data[byte] |= static_cast<std::byte>(static_cast<unsigned char>(prop->ByteMaskField()));
}

struct Payload {
    UScriptStruct* type;
    std::byte* data;
    std::size_t size;

    auto& Int(std::string_view name) const { return Field<int>(type, data, size, name, "IntProperty"); }
    auto& Text() const { return Field<FString>(type, data, size, "StringParam1", "StrProperty"); }
};

Payload GetPayload(UFunction* fn, std::byte* args, std::size_t size) {
    auto* prop = static_cast<UStructProperty*>(Property(fn, "ExecParams", "StructProperty"));
    auto* data = PropertyData(prop, args, size);
    auto* type = prop->StructField();
    if (!type || type->NameField().ToString().ToString() != "BPNetExecParams")
        throw std::runtime_error("Unexpected NetExec payload type");
    return {type, data, static_cast<std::size_t>(prop->ElementSizeField())};
}

void Reply(AActor* actor, AShooterPlayerController* player, UFunction* fn, const char* command,
           int requestId, int index, int count, const std::string& text) {
    const auto size = ParameterSize(fn);
    alignas(std::max_align_t) std::array<std::byte, MaxParameterBytes> args{};
    Field<APlayerController*>(fn, args.data(), size, "ToPC", "ObjectProperty") = player;
    Field<FName>(fn, args.data(), size, "CommandName", "NameProperty") = FName(command, EFindName::FNAME_Add);
    SetBool(fn, args.data(), size, "bIsReliable");
    const auto payload = GetPayload(fn, args.data(), size);
    payload.Int("IntParam1") = requestId;
    payload.Int("IntParam2") = index;
    payload.Int("IntParam3") = count;
    auto* value = new (&payload.Text()) FString(ArkApi::Tools::Utf8Decode(text).c_str());
    OriginalProcessEvent(actor, fn, args.data());
    value->~FString();
}

void SendCatalogChunk(AActor* actor, AShooterPlayerController* player, UFunction* reply, RequestHistory& request) {
    const auto index = request.nextChunk;
    Reply(actor, player, reply, "ACShop_CatalogChunk", request.catalogId, static_cast<int>(index),
          static_cast<int>(request.chunks.size()), request.chunks[index]);
    ++request.nextChunk;
    if (index == 0 || request.nextChunk == request.chunks.size())
        Log::GetLog()->info("ACShop catalog id={} dispatched index={} chunks={} bytes={}",
            request.catalogId, index, request.chunks.size(), request.chunks[index].size());
}

void SendPendingCatalogs(float) {
    if (!bridgeType)
        return;
    if (refreshCatalogs)
        PushReloadedCatalogs();
    for (std::size_t sent = 0; sent < CatalogPacketsPerTick && !catalogDeliveries.empty(); ++sent) {
        auto delivery = std::move(catalogDeliveries.front());
        catalogDeliveries.pop_front();
        auto request = history.find(delivery.steam);
        auto* actor = delivery.bridge.Get();
        auto* player = delivery.buyer.Get();
        if (request == history.end() || request->second.catalogId != delivery.requestId ||
            request->second.nextChunk >= request->second.chunks.size() || !actor || !player ||
            actor->ClassField() != bridgeType || ArkApi::GetApiUtils().FindPlayerFromSteamId(delivery.steam) != player)
            continue;
        try {
            auto* reply = bridgeType->FindFunctionByName(
                FName("ServerSendExecCommandToPlayer", EFindName::FNAME_Find), EIncludeSuperFlag::IncludeSuper);
            if (!reply)
                throw std::runtime_error("reply function not found");
            SendCatalogChunk(actor, player, reply, request->second);
            if (request->second.nextChunk < request->second.chunks.size()) {
                catalogDeliveries.push_back(std::move(delivery));
            } else {
                const auto balance = Points::GetPoints(delivery.steam);
                if (request->second.snapshotBalance != balance)
                    CorrectBalance(delivery.steam, balance);
                const auto elapsed = std::chrono::duration_cast<std::chrono::milliseconds>(
                    Clock::now() - delivery.started).count();
                Log::GetLog()->info("ACShop catalog id={} stream complete chunks={} elapsed_ms={}",
                    delivery.requestId, request->second.chunks.size(), elapsed);
            }
        } catch (const std::exception& error) {
            Log::GetLog()->error("ACShop catalog id={} stream failed: {}", delivery.requestId, error.what());
        }
    }
}

bool Handle(AActor* actor, UFunction* fn, std::byte* args) {
    if (!bridgeType || !actor || !fn || !args ||
        fn->NameField().ToString().ToString() != "BPServerHandleNetExecCommand" ||
        actor->ClassField() != bridgeType)
        return false;

    const auto size = ParameterSize(fn);
    const auto command = Field<FName>(fn, args, size, "CommandName", "NameProperty").ToString().ToString();
    const bool stream = command == "ACShop_CatalogStream";
    const bool catalog = stream || command == "ACShop_Catalog";
    if (!catalog && command != "ACShop_Buy")
        return false;

    if (catalog)
        Log::GetLog()->debug("ACShop catalog entered server handler");
    auto* from = Field<APlayerController*>(fn, args, size, "FromPC", "ObjectProperty");
    if (!from || !from->IsA(AShooterPlayerController::StaticClass())) {
        if (catalog)
            Log::GetLog()->warn("ACShop catalog rejected: invalid player controller");
        return false;
    }
    auto* player = static_cast<AShooterPlayerController*>(from);
    const auto steam = ArkApi::IApiUtils::GetSteamIdFromController(player);
    if (!steam || ArkApi::GetApiUtils().FindPlayerFromSteamId(steam) != player) {
        if (catalog)
            Log::GetLog()->warn("ACShop catalog rejected: controller does not match an online player");
        return false;
    }

    const auto payload = GetPayload(fn, args, size);
    const auto requestId = payload.Int("IntParam1");
    if (requestId <= 0) {
        if (catalog)
            Log::GetLog()->warn("ACShop catalog rejected: invalid request id {}", requestId);
        return false;
    }
    auto* reply = actor->ClassField()->FindFunctionByName(
        FName("ServerSendExecCommandToPlayer", EFindName::FNAME_Find), EIncludeSuperFlag::IncludeSuper);
    if (!reply) {
        if (catalog)
            Log::GetLog()->warn("ACShop catalog id={} rejected: reply function not found", requestId);
        return false;
    }

    const auto now = Clock::now();
    if (history.size() >= 256 && !history.contains(steam)) {
        std::erase_if(history, [now](const auto& entry) {
            return now - std::max(entry.second.catalog, entry.second.purchase) > std::chrono::minutes(5);
        });
        if (history.size() >= 256) {
            if (catalog)
                Log::GetLog()->warn("ACShop catalog id={} rejected: request history full", requestId);
            return false;
        }
    }
    auto& requests = history[steam];
    if (catalog) {
        const auto index = payload.Int("IntParam2");
        if (stream && index != 0)
            return true;
        if (index < 0) {
            Log::GetLog()->warn("ACShop catalog id={} rejected: negative chunk index {}", requestId, index);
            return true;
        }
        if (index == 0) {
            Log::GetLog()->info("ACShop catalog id={} received index=0 command={} subscribed={}",
                requestId, command, requests.subscription.has_value());
            requests.catalogId = requestId;
            requests.nextChunk = 0;
            std::erase_if(catalogDeliveries, [steam](const auto& delivery) { return delivery.steam == steam; });
            if (stream) {
                requests.subscription = CatalogDelivery{
                    steam, requestId, GetWeakReference(actor), GetWeakReference(player), now};
                if (!Platform::Ready(steam)) return true;
            }
            if (requests.chunks.empty() || now - requests.catalog >= std::chrono::seconds(5))
                PrepareCatalog(steam, requests, now);
            if (stream) {
                catalogDeliveries.push_back(*requests.subscription);
                return true;
            }
            requests.subscription.reset();
        }
        const auto chunk = static_cast<std::size_t>(index);
        if (requestId != requests.catalogId || now - requests.catalog > std::chrono::minutes(2) ||
            chunk != requests.nextChunk || chunk >= requests.chunks.size()) {
            Log::GetLog()->warn("ACShop catalog id={} rejected index={} active={} expected={} chunks={}",
                requestId, index, requests.catalogId, requests.nextChunk, requests.chunks.size());
            return true;
        }
        SendCatalogChunk(actor, player, reply, requests);
    } else {
        if (requestId == requests.purchaseId && now - requests.purchase < std::chrono::minutes(2))
            return true;
        if (now - requests.purchase < std::chrono::seconds(1)) {
            Reply(actor, player, reply, "ACShop_BuyAck", requestId, 0, Points::GetPoints(steam),
                  Platform::LocalSales(steam) ? "1" : "0");
            return true;
        }
        requests.purchase = now;
        requests.purchaseId = requestId;
        const auto& product = payload.Text();
        const auto quantity = payload.Int("IntParam2");
        auto complete = [bridge = GetWeakReference(actor), buyer = GetWeakReference(player),
                         steam, requestId](bool delivered, int balance) mutable {
            if (delivered) {
                if (auto saved = history.find(steam); saved != history.end())
                    saved->second.catalog = {};
            }
            auto* target = buyer.Get();
            auto* netActor = bridge.Get();
            if (!netActor || !target || ArkApi::GetApiUtils().FindPlayerFromSteamId(steam) != target)
                return;
            try {
                auto* send = netActor->ClassField()->FindFunctionByName(
                    FName("ServerSendExecCommandToPlayer", EFindName::FNAME_Find), EIncludeSuperFlag::IncludeSuper);
                if (send)
                    Reply(netActor, target, send, "ACShop_BuyAck", requestId, delivered ? 1 : 0, balance,
                          Platform::LocalSales(steam) ? "1" : "0");
            } catch (const std::exception& error) {
                Log::GetLog()->error("Shop purchase acknowledgement: {}", error.what());
            }
        };
        const bool valid = product.Len() > 0 && product.Len() <= 128 && quantity > 0 && quantity <= 10000;
        if (!valid) Platform::ReportInvalidBuy(steam, product, quantity);
        if (valid && product.ToString().starts_with("@tab:")) {
            const auto key = product.ToString();
            bool submitted = false;
            if (key.starts_with("@tab:kit:") && quantity == 1 && key.size()>9)
                submitted = Kits::SubmitKit(player, FString(ArkApi::Tools::Utf8Decode(key.substr(9)).c_str()), false, complete);
            else if (key.starts_with("@tab:sell:") && key.size()>10)
                submitted = StoreSell::SubmitSell(player, FString(ArkApi::Tools::Utf8Decode(key.substr(10)).c_str()), quantity, complete);
            else Platform::ReportInvalidBuy(steam, product, quantity);
            if (!submitted) complete(false, Points::GetPoints(steam));
            return true;
        }
        if (!valid || !Store::BuyWithCompletion(player, product, quantity, complete))
            complete(false, Points::GetPoints(steam));
    }
    return true;
}

void ProcessEvent(AActor* actor, UFunction* fn, void* params) {
    try {
        if (Handle(actor, fn, static_cast<std::byte*>(params))) {
            SetBool(fn, static_cast<std::byte*>(params), ParameterSize(fn), "ReturnValue");
            return;
        }
    } catch (const std::exception& error) {
        Log::GetLog()->error("Shop mod bridge: {}", error.what());
    }
    OriginalProcessEvent(actor, fn, params);
}

void SetBridgeHotkey(AActor* actor) {
    try {
        auto* type = actor->ClassField();
        auto* data = reinterpret_cast<std::byte*>(actor);
        Field<int>(type, data, type->PropertiesSizeField(), "ShopHotkey", "IntProperty") = hotkey;
        actor->ForceNetUpdate(false, true, false);
        Log::GetLog()->info("Shop mod bridge hotkey: F{}", hotkey);
    } catch (const std::exception& error) {
        Log::GetLog()->warn("Shop mod bridge hotkey: {}", error.what());
    }
    // Older cooked bridges have no class reference. Keep the shop usable during upgrades.
    badgeType = nullptr;
    try {
        auto* type = actor->ClassField();
        auto* badge = Field<UClass*>(type, reinterpret_cast<std::byte*>(actor),
            type->PropertiesSizeField(), "ShopBadgeClass", "ClassProperty");
        if (badge && badge->IsChildOf(APrimalBuff::StaticClass()) &&
            badge->NameField().ToString().ToString() == "Buff_ArkShop_C") {
            Property(badge, "HotkeyNumber", "IntProperty");
            badgeType = badge;
            Log::GetLog()->info("ACShop bridge cache-v2, native badge F{} ready", hotkey);
        } else {
            Log::GetLog()->warn("ACShop ShopBadgeClass is missing or invalid");
        }
    } catch (const std::exception& error) {
        Log::GetLog()->warn("ACShop native badge unavailable, check mod version: {}", error.what());
    }
}

void EnsureShopBadges(UWorld* world) {
    if (!world || !badgeType || Clock::now() < nextBadgeCheck) return;
    nextBadgeCheck = Clock::now() + std::chrono::seconds(3);
    for (auto weak : world->PlayerControllerListField()) {
        auto* pc = weak.Get();
        if (!pc || !pc->IsA(AShooterPlayerController::StaticClass())) continue;
        auto* player = static_cast<AShooterPlayerController*>(pc);
        auto* character = player->GetPlayerCharacter();
        if (!character || ArkApi::IApiUtils::IsPlayerDead(player)) continue;
        TArray<APrimalBuff*> buffs;
        character->GetBuffs(&buffs);
        APrimalBuff* badge = nullptr;
        for (auto* buff : buffs) {
            if (buff && buff->ClassField() == badgeType) {
                badge = buff;
                break;
            }
        }
        if (!badge)
            badge = APrimalBuff::StaticAddBuff(badgeType, character, nullptr, nullptr, false);
        if (!badge || badge->ClassField() != badgeType) continue;
        auto& key = Field<int>(badgeType, reinterpret_cast<std::byte*>(badge),
            badgeType->PropertiesSizeField(), "HotkeyNumber", "IntProperty");
        if (key != hotkey) {
            key = hotkey;
            badge->ForceNetUpdate(false, true, false);
        }
    }
}

void EnsureBridgeActor() {
    const auto now = Clock::now();
    auto& api = ArkApi::GetApiUtils();
    if (api.GetStatus() != ArkApi::ServerStatus::Ready)
        return;
    if (actorReady) {
        try {
            EnsureShopBadges(api.GetWorld());
        } catch (const std::exception& error) {
            badgeType = nullptr;
            Log::GetLog()->warn("ACShop badge disabled: {}", error.what());
        }
        return;
    }
    if (now < nextSpawnCheck)
        return;
    nextSpawnCheck = now + std::chrono::seconds(15);
    auto* world = api.GetWorld();
    if (!world)
        return;
    FString path(BridgeBlueprint);
    auto* type = UVictoryCore::BPLoadClass(&path);
    if (!type || !type->IsChildOf(AActor::StaticClass())) {
        if (!bridgeLoadWarning) {
            Log::GetLog()->warn("Shop mod bridge could not load {}", BridgeClass);
            bridgeLoadWarning = true;
        }
        return;
    }
    bridgeLoadWarning = false;
    bridgeType = type;
    for (auto* actor : world->NetworkActorsField()) {
        if (actor && actor->ClassField() == type) {
            SetBridgeHotkey(actor);
            actorReady = true;
            return;
        }
    }
    FVector location(0, 0, 0);
    FRotator rotation(0, 0, 0);
    FActorSpawnParameters spawn;
    spawn.bNoCollisionFail = true;
    auto* actor = world->SpawnActor(type, &location, &rotation, &spawn);
    if (!actor)
        return;
    actor->bAlwaysRelevant() = true;
    actor->SetReplicates(true);
    SetBridgeHotkey(actor);
    actorReady = true;
    Log::GetLog()->info("Shop mod bridge actor spawned");
}
} // namespace

void ForgetPlayer(std::uint64_t steam) {
    history.erase(steam);
    std::erase_if(catalogDeliveries, [steam](const auto& entry) { return entry.steam == steam; });
}

void AccountReady(std::uint64_t steam) {
    auto it = history.find(steam);
    if (it == history.end() || !it->second.subscription) return;
    auto& request = it->second;
    auto& delivery = *request.subscription;
    try {
        delivery.started = Clock::now();
        PrepareCatalog(steam, request, delivery.started);
        request.nextChunk = 0;
        std::erase_if(catalogDeliveries, [steam](const auto& entry) { return entry.steam == steam; });
        catalogDeliveries.push_back(delivery);
    } catch (const std::exception& error) {
        Log::GetLog()->error("ACShop account catalog failed: {}", error.what());
    }
}

void CorrectBalance(std::uint64_t steam, int balance) {
    auto it = history.find(steam);
    if (it == history.end() || !it->second.subscription) return;
    it->second.catalog = {};
    auto& delivery = *it->second.subscription;
    auto* actor = delivery.bridge.Get();
    auto* player = delivery.buyer.Get();
    if (!actor || !player || actor->ClassField() != bridgeType ||
        ArkApi::GetApiUtils().FindPlayerFromSteamId(steam) != player) return;
    try {
        auto* reply = bridgeType->FindFunctionByName(
            FName("ServerSendExecCommandToPlayer", EFindName::FNAME_Find), EIncludeSuperFlag::IncludeSuper);
        if (reply) Reply(actor, player, reply, "ACShop_Balance", 0, 0, balance,
                         Platform::LocalSales(steam) ? "1" : "0");
    } catch (const std::exception& error) {
        Log::GetLog()->error("ACShop balance correction failed: {}", error.what());
    }
}

void ReloadBridgeConfig() {
    if (!hookInstalled)
        return;

    hotkey = DefaultHotkey;
    const auto path = std::filesystem::path(ArkApi::Tools::GetCurrentDir()) /
        "ArkApi/Plugins/ArkShopUI/config.json";
    try {
        if (std::ifstream input(path); input) {
            const auto key = nlohmann::json::parse(input).value("UiKey", std::string{"F3"});
            constexpr std::array<std::string_view, 12> keys{
                "F1", "F2", "F3", "F4", "F5", "F6", "F7", "F8", "F9", "F10", "F11", "F12"
            };
            const auto match = std::ranges::find(keys, key);
            if (match != keys.end())
                hotkey = static_cast<int>(match - keys.begin()) + 1;
            else
                Log::GetLog()->warn("Shop mod bridge UiKey must be F1 through F12");
        }
    } catch (const std::exception& error) {
        Log::GetLog()->warn("Shop mod bridge could not read UiKey: {}", error.what());
    }
    refreshCatalogs = true;
    badgeType = nullptr;
    actorReady = false;
    bridgeType = nullptr;
    bridgeLoadWarning = false;
    nextSpawnCheck = {};
}

void InitBridge() {
    const auto marker = std::filesystem::path(ArkApi::Tools::GetCurrentDir()) /
        "ArkApi/Plugins/ArkShop/ShopModBridge.enabled";
    if (!BridgeMarkerEnabled(marker)) {
        Log::GetLog()->info("Shop mod bridge disabled: ShopModBridge.enabled missing or inactive");
        return;
    }
    if (!config["General"].value("EnableModShopBridge", true)) {
        Log::GetLog()->info("Shop mod bridge disabled by General.EnableModShopBridge");
        return;
    }
    hookInstalled = ArkApi::GetHooks().SetHook(ActorProcessEvent, &ProcessEvent, &OriginalProcessEvent);
    Log::GetLog()->info("Shop mod bridge hook installed: {}", hookInstalled);
    if (hookInstalled) {
        ReloadBridgeConfig();
        ArkApi::GetCommands().AddOnTimerCallback(BridgeTimer, &EnsureBridgeActor);
        ArkApi::GetCommands().AddOnTickCallback(BridgeTimer, &SendPendingCatalogs);
    }
}

void UnloadBridge() {
    if (hookInstalled) {
        ArkApi::GetCommands().RemoveOnTimerCallback(BridgeTimer);
        ArkApi::GetCommands().RemoveOnTickCallback(BridgeTimer);
        ArkApi::GetHooks().DisableHook(ActorProcessEvent, &ProcessEvent);
    }
    hookInstalled = false;
    badgeType = nullptr;
    actorReady = false;
    nextSpawnCheck = {};
    history.clear();
    catalogDeliveries.clear();
    refreshCatalogs = false;
}
} // namespace ArkShop::ShopUI
