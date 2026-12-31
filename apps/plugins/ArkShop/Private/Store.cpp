#include <Store.h>
#include "Catalog.h"
#include <cwctype>

#include <Points.h>

#include "ArkShop.h"
#include "DBHelper.h"
#include "ShopLog.h"
#include "ArkShopUIHelper.h"
#include "Kits.h"

namespace ArkShop::Store
{
	/**
	 * \brief Buy an item from shop
	 */
	bool BuyItem(AShooterPlayerController* player_controller, const nlohmann::basic_json<>& item_entry, uint64 steam_id,
		int amount)
	{
		bool success = false;

		if (amount <= 0)
		{
			amount = 1;
		}

		const unsigned price = item_entry["Price"];
		const int final_price = price * amount;
		if (final_price <= 0)
		{
			return false;
		}

        if (Platform::Delivering(steam_id))
		{
			const auto& items_map = item_entry.at("Items");
            if (!items_map.is_array()||items_map.empty())return false;
            auto* inv=player_controller->GetPlayerInventoryComponent();
            if (!inv||inv->IsAtMaxInventoryItems())return false;
            for (const auto& spec : items_map) {
                FString path(spec.value("Blueprint","").c_str());
                auto* type=UVictoryCore::BPLoadClass(&path);
                const auto qty=spec.value("Amount",1LL);
                if (!type||qty<=0||qty>INT_MAX/amount)return false;
                auto* base=static_cast<UPrimalItem*>(type->GetDefaultObject(true));
                if (!base || (base->GetMaxItemQuantity(ArkApi::GetApiUtils().GetWorld())<=1 && qty*amount>299))return false;
            }
			for (const auto& item : items_map)
			{
				const float quality = item.value("Quality", 0);
				const bool force_blueprint = item.value("ForceBlueprint", false);
				const int default_amount = item.value("Amount", 1);
				std::string blueprint = item.value("Blueprint", "");
				int armor = item.value("Armor", 0);
				int durability = item.value("Durability", 0);
				int damage = item.value("Damage", 0);

				FString fblueprint(blueprint.c_str());

				UClass* itemClass = UVictoryCore::BPLoadClass(&fblueprint);
				if (!itemClass) throw std::runtime_error("Item class unavailable");
                bool stacksInOne = false;
				if (itemClass)
				{
					UPrimalItem* itemCDO = static_cast<UPrimalItem*>(itemClass->GetDefaultObject(true));
					if (itemCDO)
					{
						stacksInOne = itemCDO->GetMaxItemQuantity(ArkApi::GetApiUtils().GetWorld()) <= 1;
					}
				}

				UPrimalInventoryComponent* playerInventory = player_controller->GetPlayerInventoryComponent();
				if (playerInventory)
				{
					if (stacksInOne)
					{
						int loops = amount * default_amount;
						TArray<UPrimalItem*> out_items{};
						for (int i = 0; i < loops; ++i)
						{
							out_items.Add(
								UPrimalItem::AddNewItem(
									itemClass,
									playerInventory,
									false,
									false,
									quality,
									!force_blueprint,
									1,
									force_blueprint,
									0,
									false,
									nullptr,
									0,
									false,
									false
								)
							);
                            if (!out_items[i]) throw std::runtime_error("Incomplete item delivery");
                        }
                        ApplyItemStats(out_items, armor, durability, damage);
					}
					else
					{
						int totalAmount = amount * default_amount;
						const auto count=[&](){
                            long long n=0;
                            for(auto* entry:playerInventory->InventoryItemsField())
                                if(entry && entry->ClassField()==itemClass)n+=entry->GetItemQuantity();
                            return n;
                        };
                        const auto before=count();
                        playerInventory->IncrementItemTemplateQuantity(itemClass, totalAmount, true, force_blueprint, nullptr, nullptr, false, false, false, false, true, false, true);
                        if(count()-before!=totalAmount)throw std::runtime_error("Incomplete stack delivery");
					}
				}
			}

			ArkApi::GetApiUtils().SendChatMessage(player_controller, GetText("Sender"),
				*GetText("BoughtItem"));

			success = true;
		}
		else
		{
			ArkApi::GetApiUtils().SendChatMessage(player_controller, GetText("Sender"),
				*GetText("NoPoints"));
		}

		return success;
	}

	/**
	* \brief Buy an unlockengram from shop
	*/
	bool UnlockEngram(AShooterPlayerController* player_controller, const nlohmann::basic_json<>& item_entry,
		uint64 steam_id)
	{
		bool success = false;
		const int price = item_entry["Price"];

        if (Platform::Delivering(steam_id))
		{
			auto items_map = item_entry["Items"];
			for (const auto& item : items_map)
			{
				const std::string blueprint = item.value("Blueprint", "");
				FString fblueprint(blueprint);

				auto* cheat_manager = static_cast<UShooterCheatManager*>(player_controller->CheatManagerField());
				cheat_manager->UnlockEngram(&fblueprint);
			}

			ArkApi::GetApiUtils().SendChatMessage(player_controller, GetText("Sender"),
				*GetText("BoughtItem"));

			success = true;
		}
		else
		{
			ArkApi::GetApiUtils().SendChatMessage(player_controller, GetText("Sender"),
				*GetText("NoPoints"));
		}

		return success;
	}

	/**
	* \brief Buy an Command from shop
	*/
	bool BuyCommand(AShooterPlayerController* player_controller, const nlohmann::basic_json<>& item_entry,
		uint64 steam_id)
	{
		bool success = false;
		const int price = item_entry["Price"];

        if (Platform::Delivering(steam_id))
		{
			auto items_map = item_entry["Items"];
			for (const auto& item : items_map)
			{
				const std::string command = item.value("Command", "");

				const bool exec_as_admin = item.value("ExecuteAsAdmin", false);

				FString fcommand = fmt::format(
					command, fmt::arg("steamid", steam_id),
					fmt::arg("playerid", ArkApi::GetApiUtils().GetPlayerID(player_controller)),
					fmt::arg("tribeid", ArkApi::GetApiUtils().GetTribeID(player_controller))
				).c_str();

				const bool was_admin = player_controller->bIsAdmin()();

				if (!was_admin && exec_as_admin)
					player_controller->bIsAdmin() = true;

				FString result;
				((APlayerController*)player_controller)->ConsoleCommand(&result, &fcommand, false);

				if (!was_admin && exec_as_admin)
					player_controller->bIsAdmin() = false;
			}

			ArkApi::GetApiUtils().SendChatMessage(player_controller, GetText("Sender"),
				*GetText("BoughtItem"));

			success = true;
		}
		else
		{
			ArkApi::GetApiUtils().SendChatMessage(player_controller, GetText("Sender"),
				*GetText("NoPoints"));
		}

		return success;
	}

	/**
	* \brief Buy a dino from shop
	*/
	bool BuyDino(AShooterPlayerController* player_controller, const nlohmann::basic_json<>& item_entry, uint64 steam_id)
	{
		bool success = false;

		const int price = item_entry.value("Price", 0);
		const int level = item_entry.value("Level", 1);
		const bool neutered = item_entry.value("Neutered", false);
		std::string gender = item_entry.value("Gender", "random");
		std::string saddleblueprint = item_entry.value("SaddleBlueprint", "");
		std::string blueprint = item_entry.value("Blueprint", "");
		bool preventCryo = item_entry.value("PreventCryo", false);
		const int stryderhead = item_entry.value("StryderHead", -1);
		const int stryderchest = item_entry.value("StryderChest", -1);
		nlohmann::json resourceoverrides = item_entry.value("GachaResources", nlohmann::json());
		const int random_base_stat_points = item_entry.value("RandomBaseStatPoints", 0);

        if (Platform::Delivering(steam_id))
		{
			success = ArkShop::GiveDino(player_controller, level, neutered, gender, blueprint, saddleblueprint,
				preventCryo, stryderhead, stryderchest, resourceoverrides, random_base_stat_points,
				item_entry.contains("CustomStatPoints") ? &item_entry.at("CustomStatPoints") : nullptr);
		}
		else
		{
			ArkApi::GetApiUtils().SendChatMessage(player_controller, GetText("Sender"), *GetText("NoPoints"));
			return success;
		}

		if (success)
			ArkApi::GetApiUtils().SendChatMessage(player_controller, GetText("Sender"), *GetText("BoughtDino"));
		else
		{
			ArkApi::GetApiUtils().SendChatMessage(player_controller, GetText("Sender"), *GetText("RefundError"));
            // A failed receipt releases the reservation.
		}

		return success;
	}

	/**
	* \brief Buy a beacon from shop
	*/
	bool BuyBeacon(AShooterPlayerController* player_controller, const nlohmann::basic_json<>& item_entry,
		uint64 steam_id)
	{
		bool success = false;

		const int price = item_entry.value("Price", 0);
		std::string class_name = item_entry.value("ClassName", "");

        if (Platform::Delivering(steam_id))
		{
			FString fclass_name(class_name.c_str());

			auto* cheatManager = static_cast<UShooterCheatManager*>(player_controller->CheatManagerField());
			cheatManager->Summon(&fclass_name);

			ArkApi::GetApiUtils().SendChatMessage(player_controller, GetText("Sender"),
				*GetText("BoughtBeacon"));

			success = true;
		}
		else
		{
			ArkApi::GetApiUtils().SendChatMessage(player_controller, GetText("Sender"),
				*GetText("NoPoints"));
		}

		return success;
	}

	/**
	* \brief Buy experience from shop
	*/
	bool BuyExperience(AShooterPlayerController* player_controller, const nlohmann::basic_json<>& item_entry,
		uint64 steam_id)
	{
		bool success = false;

		const int price = item_entry.value("Price", 0);
		const float amount = item_entry.value("Amount", 1);
		const bool give_to_dino = item_entry.value("GiveToDino", false);

		if (!give_to_dino && ArkApi::IApiUtils::IsRidingDino(player_controller))
		{
			ArkApi::GetApiUtils().SendChatMessage(player_controller, GetText("Sender"),
				*GetText("RidingDino"));
			return false;
		}

        if (Platform::Delivering(steam_id))
		{
			player_controller->AddExperience(amount, false, true);

			ArkApi::GetApiUtils().SendChatMessage(player_controller, GetText("Sender"),
				*GetText("BoughtExp"));

			success = true;
		}
		else
		{
			ArkApi::GetApiUtils().SendChatMessage(player_controller, GetText("Sender"),
				*GetText("NoPoints"));
		}

		return success;
	}

    static bool BuyNow(AShooterPlayerController* player_controller, const FString& item_id, int amount,
        const nlohmann::json* expected, Platform::PurchaseCompletion completion = {})
	{
		if (ArkApi::IApiUtils::IsPlayerDead(player_controller))
		{
			return false;
		}

		if (amount <= 0)
		{
			amount = 1;
		}

		bool success = false;

		const uint64 steam_id = ArkApi::IApiUtils::GetSteamIdFromController(player_controller);

		if (DBHelper::IsPlayerExists(steam_id))
		{
			const auto& items_list = config["ShopItems"];

			auto item_entry_iter = items_list.find(item_id.ToString());
			if (item_entry_iter == items_list.end())
			{
				ArkApi::GetApiUtils().SendChatMessage(player_controller, GetText("Sender"),
					*GetText("WrongId"));
				return false;
			}

			auto item_entry = item_entry_iter.value();
            const auto groups = Platform::Groups(steam_id);
            const auto tier = Catalog::PlayerTier(config, groups);
            if (!Catalog::Allowed(item_entry, groups, tier)) return false;
            item_entry["Price"] = Catalog::Price(item_entry, tier);

			const std::string type = item_entry.value("Type", "");

			const int min_level = item_entry.value("MinLevel", 1);
			const int max_level = item_entry.value("MaxLevel", 999);

			auto* primal_character = static_cast<APrimalCharacter*>(player_controller->GetPlayerCharacter());
			UPrimalCharacterStatusComponent* char_component = primal_character->MyCharacterStatusComponentField();

			const int level = char_component->BaseCharacterLevelField() + char_component->ExtraCharacterLevelField();
			if (level < min_level || level > max_level)
			{
				ArkApi::GetApiUtils().SendChatMessage(player_controller, GetText("Sender"),
					*GetText("BadLevel"), min_level, max_level);
				return false;
			}

            if (type != "item") amount = 1;
            const auto total = item_entry.value("Price", 0LL) * amount;
            if ((item_entry.value("ImprintPotion",false) && amount!=1) || amount > 10000 || total <= 0 || total > 100000000) return false;
            if (!expected)
                return Platform::Submit(steam_id,"buy",item_id.ToString(),amount,static_cast<int>(total),
                    [item_id,amount,item_entry](auto* pc) { return BuyNow(pc,item_id,amount,&item_entry); },
                    0,std::move(completion));
            if (*expected != item_entry) return false;
            if (type == "item" && item_entry.value("ImprintPotion",false))
                success = Platform::GivePotion(player_controller,amount);
            else if (type == "item")
			{
				success = BuyItem(player_controller, item_entry, steam_id, amount);
			}
			else if (type == "dino")
			{
				success = BuyDino(player_controller, item_entry, steam_id);
			}
			else if (type == "beacon")
			{
				success = BuyBeacon(player_controller, item_entry, steam_id);
			}
			else if (type == "experience")
			{
				success = BuyExperience(player_controller, item_entry, steam_id);
			}
			else if (type == "unlockengram")
			{
				success = UnlockEngram(player_controller, item_entry, steam_id);
			}
			else if (type == "command")
			{
				success = BuyCommand(player_controller, item_entry, steam_id);
			}

			if (success)
			{
				const unsigned price = item_entry["Price"];
				const int final_price = price * amount;

				const std::wstring log = fmt::format(TEXT("[{}] {}({}) Bought item: '{}' Amount: {} Total Spent Points: {}"),
					*ArkShop::SetMapName(),
					*ArkApi::IApiUtils::GetSteamName(player_controller),
					steam_id,
					*item_id, amount,
					final_price);

				if(auto logger=ShopLog::GetLog())logger->info(ArkApi::Tools::Utf8Encode(log));
				ArkShop::PostToDiscord(log);
			}
		}

		return success;
	}

    static bool BuyForEligiblePlayer(AShooterPlayerController* pc, const FString& id, int amount,
        Platform::PurchaseCompletion completion = {}) {
        const auto steam = ArkApi::IApiUtils::GetSteamIdFromController(pc);
        const auto groups = Platform::Groups(steam);
        const auto key = Catalog::Resolve(config["ShopItems"], groups, id.ToString(), Catalog::PlayerTier(config, groups));
        if (key.empty() && completion) {
            Platform::ReportInvalidBuy(steam, id, amount);
            return false;
        }
        return BuyNow(pc,FString(key),amount,nullptr,std::move(completion));
    }

    bool Buy(AShooterPlayerController* pc, const FString& id, int amount) {
        return BuyWithCompletion(pc,id,amount,{});
    }

    bool BuyWithCompletion(AShooterPlayerController* pc, const FString& id, int amount,
        Platform::PurchaseCompletion completion) {
        return pc && IsStoreEnabled(pc) && !ShouldPreventStoreUse(pc)
            && BuyForEligiblePlayer(pc,id,amount,std::move(completion));
    }

	void ChatBuy(AShooterPlayerController* player_controller, FString* message, EChatSendMode::Type /*unused*/)
	{
		if (!IsStoreEnabled(player_controller) || ShouldPreventStoreUse(player_controller))
			return;

		TArray<FString> parsed;
		message->ParseIntoArray(parsed, L" ", true);

		if (parsed.IsValidIndex(1))
		{
			int amount = 0;

			if (parsed.IsValidIndex(2))
			{
				try
				{
					amount = std::stoi(*parsed[2]);
				}
				catch (const std::exception&)
				{
					return;
				}
			}

			BuyForEligiblePlayer(player_controller, parsed[1], amount);
		}
		else
		{
			ArkApi::GetApiUtils().SendChatMessage(player_controller, GetText("Sender"),
				*GetText("BuyUsage"));
		}
	}

	void ShowItems(AShooterPlayerController* player_controller, FString* message, EChatSendMode::Type /*unused*/)
	{
		if (ArkApi::Tools::IsPluginLoaded("ArkShopUI"))
		{
			if (ArkShopUI::RequestUI(player_controller))
			{
				uint64 steam_id = ArkApi::GetApiUtils().GetSteamIdFromController(player_controller);
				if (steam_id > 0)
				{
					int points = Points::GetPoints(steam_id);
					ArkShopUI::UpdatePoints(steam_id, points);

					ArkShop::Kits::InitKitData(steam_id);
				}
				return;
			}
		}

		TArray<FString> parsed;
		message->ParseIntoArray(parsed, L" ", true);

		int page = 0;

		if (parsed.IsValidIndex(1))
		{
			try
			{
				page = std::stoi(*parsed[1]) - 1;
			}
			catch (const std::exception&)
			{
				return;
			}
		}
		else
		{
			ArkApi::GetApiUtils().SendChatMessage(player_controller, GetText("Sender"),
				*GetText("ShopUsage"));
		}

		if (page < 0)
		{
			return;
		}

		const auto groups = Platform::Groups(ArkApi::IApiUtils::GetSteamIdFromController(player_controller));
        const auto tier = Catalog::PlayerTier(config, groups);
        const auto items_list = Catalog::Visible(config["ShopItems"], groups, tier);

		const int items_per_page = config["General"].value("ItemsPerPage", 20);
		const float display_time = config["General"].value("ShopDisplayTime", 15.0f);
		const float text_size = config["General"].value("ShopTextSize", 1.3f);

		if (items_per_page <= 0) return;
		const size_t start_index = static_cast<size_t>(page) * items_per_page;
		if (start_index >= items_list.size())
		{
			return;
		}

		FString store_str = "";

		for (size_t index = start_index; index < items_list.size() && index < start_index + items_per_page; ++index)
		{
			const auto& [number, iter] = items_list[index];
			const auto& item = iter.value();

			const int price = Catalog::Price(item, tier);
			const std::string type = item["Type"];
			const std::wstring description = ArkApi::Tools::Utf8Decode(Catalog::Description(item, tier));

			if (type == "dino")
			{
				const int level = item["Level"];

				store_str += FString::Format(*GetText("StoreListDino"), number, description, level,
					ArkApi::Tools::Utf8Decode(iter.key()), price);
			}
			else
			{
				store_str += FString::Format(*GetText("StoreListItem"), number, description,
					ArkApi::Tools::Utf8Decode(iter.key()),
					price);
			}
		}

		store_str = FString::Format(*GetText("StoreListFormat"), *store_str);

		ArkApi::GetApiUtils().SendNotification(player_controller, FColorList::Green, text_size, display_time, nullptr,
			*store_str);

		FString shopmessage = GetText("ShopMessage");
		if (shopmessage != ArkApi::Tools::Utf8Decode("No message").c_str())
		{
			shopmessage = FString::Format(*shopmessage, page + 1,
				items_list.size() % items_per_page == 0
				? items_list.size() / items_per_page
				: items_list.size() / items_per_page + 1);
			ArkApi::GetApiUtils().SendNotification(player_controller, FColorList::Green, text_size, display_time,
				nullptr,
				*shopmessage);
		}
	}

	bool findCaseInsensitive(std::wstring data, std::wstring toSearch, size_t pos = 0)
	{
		std::transform(data.begin(), data.end(), data.begin(), [](wchar_t ch) { return std::towlower(ch); });
		std::transform(toSearch.begin(), toSearch.end(), toSearch.begin(), [](wchar_t ch) { return std::towlower(ch); });

		if (data.find(toSearch, pos) != std::wstring::npos)
			return true;
		else
			return false;
	}

	void FindItems(AShooterPlayerController* player_controller, FString* message, EChatSendMode::Type /*unused*/)
	{
		std::wstring searchTerm;
		TArray<FString> parsed;
		message->ParseIntoArray(parsed, L" ", true);

		if (parsed.IsValidIndex(1))
		{
			searchTerm = ArkApi::Tools::Utf8Decode(parsed[1].ToString());
		}
		else
		{
			ArkApi::GetApiUtils().SendChatMessage(player_controller, GetText("Sender"), *GetText("ShopFindUsage"));
			return;
		}

		const auto groups = Platform::Groups(ArkApi::IApiUtils::GetSteamIdFromController(player_controller));
        const auto tier = Catalog::PlayerTier(config, groups);
        const auto items_list = Catalog::Visible(config["ShopItems"], groups, tier);

		const int items_per_page = config["General"].value("ShopFindLimit", config["General"].value("ItemsPerPage", 20));
		const float display_time = config["General"].value("ShopFindDisplayTime", config["General"].value("ShopDisplayTime", 15.0f));
		const float text_size = config["General"].value("ShopTextSize", 1.3f);

		FString store_str = "";

		int count = 0;
		for (const auto& [number, iter] : items_list)
		{
			bool found = std::to_wstring(number) == searchTerm;
			const auto& item = iter.value();
			std::wstring key = ArkApi::Tools::Utf8Decode(iter.key());
			if (findCaseInsensitive(key, searchTerm))
				found = true;

			const int price = Catalog::Price(item, tier);
			const std::string type = item["Type"];
			const std::wstring description = ArkApi::Tools::Utf8Decode(Catalog::Description(item, tier));

			if (!found && findCaseInsensitive(description, searchTerm))
				found = true;

			if (found)
			{
				if (count >= items_per_page)
				{
					store_str += FString::Format(*GetText("ShopFindTooManyResults"));
					break;
				}
				if (type == "dino")
				{
					const int level = item["Level"];

					store_str += FString::Format(*GetText("StoreListDino"), number, description, level,
						ArkApi::Tools::Utf8Decode(iter.key()), price);
				}
				else
				{
					store_str += FString::Format(*GetText("StoreListItem"), number, description,
						ArkApi::Tools::Utf8Decode(iter.key()),
						price);
				}

				count++;
			}
		}

		if (store_str.IsEmpty())
		{
			ArkApi::GetApiUtils().SendChatMessage(player_controller, GetText("Sender"), *GetText("ShopFindNotFound"));
		}
		else
		{
			store_str = FString::Format(*GetText("StoreListFormat"), *store_str);

			ArkApi::GetApiUtils().SendNotification(player_controller, FColorList::Green, text_size, display_time, nullptr,
				*store_str);
		}
	}

	bool IsStoreEnabled(AShooterPlayerController* player_controller)
	{
		return ArkShop::IsStoreEnabled(player_controller);
	}

	void ToogleStore(bool enabled, const FString& reason)
	{
		ArkShop::ToogleStore(enabled, reason);
	}

	void Init()
	{
		auto& commands = ArkApi::GetCommands();

		commands.AddChatCommand(GetText("BuyCmd"), &ChatBuy);
		commands.AddChatCommand(GetText("ShopCmd"), &ShowItems);
		commands.AddChatCommand(GetText("ShopFindCmd"), &FindItems);
	}

	void Unload()
	{
		auto& commands = ArkApi::GetCommands();

		commands.RemoveChatCommand(GetText("BuyCmd"));
		commands.RemoveChatCommand(GetText("ShopCmd"));
		commands.RemoveChatCommand(GetText("ShopFindCmd"));
	}
} // namespace Store // namespace ArkShop
