#include "SuicideCommand.h"

#include <Points.h>
#include <algorithm>
#include <cwctype>
#include <limits>
#include <stdexcept>
#include <string_view>
#include <unordered_set>

namespace
{
struct SuicidePrices
{
	int normal = 0;
	int handcuffed = 0;
	int noglin = 0;
};

constexpr auto handcuffs_class = "PrimalItem_WeaponHandcuffs_C";
constexpr auto noglin_buff_class = "Buff_BrainSlug_C";
constexpr auto sender = L"[ImprovedCommands]";
std::vector<std::wstring> aliases;
std::size_t registered_aliases = 0;
SuicidePrices prices;
std::unordered_set<uint64> active_requests;

struct SuicideRequest
{
	uint64 steam_id;
	~SuicideRequest() { active_requests.erase(steam_id); }
};

int ReadPrice(const nlohmann::json& settings, const char* name, int fallback)
{
	const auto value = settings.find(name);
	if (value == settings.end()) return fallback;
	if (!value->is_number_integer() || *value < 0 || *value > (std::numeric_limits<int>::max)())
		throw std::runtime_error(std::string("Suicide_Chat.Prices.") + name + " must be a nonnegative integer");
	return value->get<int>();
}

bool HasClass(UObject* object, std::string_view name)
{
	return object && ArkLibrary::GetUClassName(object->ClassField()) == name;
}

int CurrentPrice(AShooterPlayerController* player, AShooterCharacter* character)
{
	int price = prices.normal;
	if (prices.handcuffed > price)
	{
		const auto inventory = player->GetPlayerInventoryComponent();
		if (!inventory) throw std::runtime_error("Player inventory is unavailable");
		for (auto* item : inventory->EquippedItemsField())
		{
			if (HasClass(item, handcuffs_class))
			{
				price = prices.handcuffed;
				break;
			}
		}
	}
	if (prices.noglin > price)
	{
		TArray<APrimalBuff*> buffs;
		character->GetBuffs(&buffs);
		for (auto* buff : buffs)
		{
			if (HasClass(buff, noglin_buff_class)) return prices.noglin;
		}
	}
	return price;
}

void RefundSuicide(AShooterPlayerController* player, uint64 steam_id, int charged)
{
	bool refunded = false;
	try
	{
		refunded = ArkShop::Points::AddPoints(charged, steam_id);
	}
	catch (const std::exception& error)
	{
		Log::GetLog()->error("Suicide refund error for SteamID {}: {}", steam_id, error.what());
	}
	if (refunded)
	{
		ArkApi::GetApiUtils().SendChatMessage(player, sender, L"角色死亡失败，已退回 {} 金币。", charged);
		return;
	}
	Log::GetLog()->error("Suicide refund requires reconciliation: SteamID {}, amount {}", steam_id, charged);
	ArkApi::GetApiUtils().SendChatMessage(player, sender, L"{} 金币退款失败，请联系服主。", charged);
}

void SuicideChatCommand(AShooterPlayerController* player, FString*, EChatSendMode::Type)
{
	if (!player) return;
	const uint64 steam_id = ArkApi::IApiUtils::GetSteamIdFromController(player);
	if (steam_id == 0 || !active_requests.insert(steam_id).second) return;
	const SuicideRequest request{ steam_id };

	int charged = 0;
	bool died = false;
	try
	{
		const auto character = player->GetPlayerCharacter();
		if (!character || character->IsDead()) return;
		const auto command = ArkLibrary::GetCommand(CommandName_Suicide_Chat);
		if (!command || (command->Permissions && !CheckPermission(steam_id, L"ImprovedCommands.Suicide", player))) return;

		const int price = CurrentPrice(player, character);
		if (price > 0)
		{
			if (!ArkApi::Tools::IsPluginLoaded("ArkShop"))
			{
				ArkApi::GetApiUtils().SendChatMessage(player, sender, L"ArkShop 尚未加载，金币支付暂不可用。");
				return;
			}
			if (ArkShop::Points::GetPoints(steam_id) < price)
			{
				ArkApi::GetApiUtils().SendChatMessage(player, sender, L"当前状态下自杀需要 {} 金币，余额不足。", price);
				return;
			}
			if (!ArkShop::Points::SpendPoints(price, steam_id))
			{
				ArkApi::GetApiUtils().SendChatMessage(player, sender, L"金币扣款失败，请稍后再试。");
				return;
			}
			charged = price;
		}

		character->Suicide();
		died = character->IsDead();
	}
	catch (const std::exception& error)
	{
		Log::GetLog()->error("Suicide for SteamID {} failed: {}", steam_id, error.what());
	}

	if (died)
		ArkApi::GetApiUtils().SendChatMessage(player, sender, L"角色已死亡，花费 {} 金币。", charged);
	else if (charged > 0)
		RefundSuicide(player, steam_id, charged);
	else
		ArkApi::GetApiUtils().SendChatMessage(player, sender, L"当前角色无法自杀。");
}
} // namespace

void ConfigureSuicide(nlohmann::json& config)
{
	aliases.clear();
	prices = {};
	const auto commands = config.find("Commands");
	if (commands == config.end()) return;
	const auto entry = commands->find(CommandName_Suicide_Chat);
	if (entry == commands->end()) return;
	if (!entry->is_object()) throw std::runtime_error("Suicide_Chat must be an object");
	if (!entry->value("Enabled", true))
	{
		(*entry)["Command"] = "";
		return;
	}

	const auto names = entry->value("Command", nlohmann::json(""));
	const auto list = names.is_array() ? names : nlohmann::json::array({ names });
	for (const auto& name : list)
	{
		if (!name.is_string()) throw std::runtime_error("Suicide_Chat.Command must be a string or an array of strings");
		auto alias = ArkApi::Tools::Utf8Decode(name.get<std::string>());
		if (alias.empty() && !names.is_array()) continue;
		if (alias.size() < 2 || alias.front() != L'/' ||
			std::any_of(alias.begin(), alias.end(), [](wchar_t c) { return c == L'\0' || std::iswspace(c); }))
			throw std::runtime_error("Suicide_Chat.Command must contain slash commands without spaces");
		const auto duplicate = std::any_of(aliases.begin(), aliases.end(), [&](const std::wstring& registered) {
			return _wcsicmp(registered.c_str(), alias.c_str()) == 0;
		});
		if (!duplicate) aliases.push_back(std::move(alias));
	}

	const auto overrides = entry->find("Prices");
	if (overrides != entry->end())
	{
		if (!overrides->is_object()) throw std::runtime_error("Suicide_Chat.Prices must be an object");
		prices.normal = ReadPrice(*overrides, "Normal", 0);
		prices.handcuffed = ReadPrice(*overrides, "Handcuffed", prices.normal);
		prices.noglin = ReadPrice(*overrides, "NoglinControlled", prices.normal);
	}

	// ArkPluginLibrary still loads the permission settings via its single-name schema.
	(*entry)["Command"] = "";
}

void RegisterSuicideCommands()
{
	auto& commands = ArkApi::GetCommands();
	for (const auto& alias : aliases)
	{
		commands.AddChatCommand(alias.c_str(), &SuicideChatCommand);
		++registered_aliases;
	}
}

void RemoveSuicideCommands()
{
	auto& commands = ArkApi::GetCommands();
	while (registered_aliases > 0)
	{
		--registered_aliases;
		commands.RemoveChatCommand(aliases[registered_aliases].c_str());
	}
}
