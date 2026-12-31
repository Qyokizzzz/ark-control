

#include "ArkShop.h"
#include "ShopUIBridge.h"
#include "RandomDinoStats.h"
#include "CustomStatPoints.h"
#include <cmath>
#include "SharedCatalog.h"

#include <fstream>
#include <shellapi.h>

#include <DBHelper.h>
#include <Kits.h>
#include <Points.h>
#include <Store.h>

#include "StoreSell.h"
#include "TimedRewards.h"
#include <ArkShopUIHelper.h>

#pragma comment(lib, "ArkApi.lib")

DECLARE_HOOK(AShooterGameMode_HandleNewPlayer, bool, AShooterGameMode*, AShooterPlayerController*, UPrimalPlayerData*, AShooterCharacter*, bool);
DECLARE_HOOK(AShooterGameMode_Logout, void, AShooterGameMode*, AController*);
DECLARE_HOOK(URCONServer_Init, bool, URCONServer*, FString, int, UShooterCheatManager*);
DECLARE_HOOK(AShooterPlayerController_GridTravelToLocalPos, void, AShooterPlayerController*, unsigned __int16, unsigned __int16, FVector*);

FString closed_store_reason;
bool store_enabled = true;

FString ArkShop::SetMapName()
{
	if (!ArkShop::MapName.IsEmpty())
		return ArkShop::MapName;

	auto* gameMode = ArkApi::GetApiUtils().GetShooterGameMode();
	if (!gameMode)
		return {};

	LPWSTR* argv;
	int argc;
	int i;
	FString param(L"-serverkey=");
	FString LocalMapName;

	gameMode->GetMapName(&LocalMapName);

	argv = CommandLineToArgvW(GetCommandLineW(), &argc);
	if (NULL != argv)
	{
		for (i = 0; i < argc; i++)
		{
			FString arg(argv[i]);
			if (arg.Contains(param))
			{
				if (arg.RemoveFromStart(param))
				{
					LocalMapName = arg;
					break;
				}
			}
		}

		LocalFree(argv);
	}

	Log::GetLog()->info("MapName: {}", LocalMapName.ToString());
	ArkShop::MapName = LocalMapName;

	return ArkShop::MapName;
}

void ArkShop::PostToDiscord(const std::wstring log)
{
	if (!ArkShop::discord_enabled || ArkShop::discord_webhook_url.IsEmpty())
		return;

	FString msg = L"{{\"content\":\"```stylus\\n{}```\",\"username\":\"{}\",\"avatar_url\":null}}";
	FString output = FString::Format(*msg, log, ArkShop::discord_sender_name);
	static_cast<AShooterGameState*>(ArkApi::GetApiUtils().GetWorld()->GameStateField())->HTTPPostRequest(ArkShop::discord_webhook_url, output);
}

float ArkShop::getStatValue(float StatModifier, float InitialValueConstant, float RandomizerRangeMultiplier, float StateModifierScale, bool bDisplayAsPercent)
{
	float ItemStatValue;

	if (bDisplayAsPercent)
		InitialValueConstant += 100;

	if (InitialValueConstant > StatModifier)
		StatModifier = InitialValueConstant;

	ItemStatValue = (StatModifier - InitialValueConstant) / (InitialValueConstant * RandomizerRangeMultiplier * StateModifierScale);

	return ItemStatValue;
}

void ArkShop::ApplyItemStats(TArray<UPrimalItem*> items, int armor, int durability, int damage)
{
	if (armor > 0 || durability > 0 || damage > 0)
	{
		for (UPrimalItem* item : items)
		{
			bool updated = false;

			static int statInfoStructSize = GetStructSize<FItemStatInfo>();

			if (armor > 0)
			{
				FItemStatInfo* itemstat = static_cast<FItemStatInfo*>(FMemory::Malloc(0x0024));
				RtlSecureZeroMemory(itemstat, 0x0024);
				item->GetItemStatInfo(itemstat, EPrimalItemStat::Armor);

				if (itemstat->bUsed()())
				{
					float newStat = 0.f;
					bool percent = itemstat->bDisplayAsPercent()();

					newStat = getStatValue(armor, itemstat->InitialValueConstantField(), itemstat->RandomizerRangeMultiplierField(), itemstat->StateModifierScaleField(), percent);

					if (newStat >= 65536.f)
						newStat = 65535;

					item->ItemStatValuesField()()[EPrimalItemStat::Armor] = newStat;
					updated = true;
				}

				FMemory::Free(itemstat);
			}

			if (durability > 0)
			{
				FItemStatInfo* itemstat = static_cast<FItemStatInfo*>(FMemory::Malloc(0x0024));
				RtlSecureZeroMemory(itemstat, 0x0024);
				item->GetItemStatInfo(itemstat, EPrimalItemStat::MaxDurability);

				if (itemstat->bUsed()())
				{
					float newStat = 0.f;
					bool percent = itemstat->bDisplayAsPercent()();

					newStat = getStatValue(durability, itemstat->InitialValueConstantField(), itemstat->RandomizerRangeMultiplierField(), itemstat->StateModifierScaleField(), percent) + 1;

					if (newStat >= 65536.f)
						newStat = 65535;

					item->ItemStatValuesField()()[EPrimalItemStat::MaxDurability] = newStat;
					item->ItemDurabilityField() = item->GetItemStatModifier(EPrimalItemStat::MaxDurability);
					updated = true;
				}

				FMemory::Free(itemstat);
			}

			if (damage > 0)
			{
				FItemStatInfo* itemstat = static_cast<FItemStatInfo*>(FMemory::Malloc(0x0024));
				RtlSecureZeroMemory(itemstat, 0x0024);
				item->GetItemStatInfo(itemstat, EPrimalItemStat::WeaponDamagePercent);

				if (itemstat->bUsed()())
				{
					float newStat = 0.f;
					bool percent = itemstat->bDisplayAsPercent()();

					newStat = getStatValue(damage, itemstat->InitialValueConstantField(), itemstat->RandomizerRangeMultiplierField(), itemstat->StateModifierScaleField(), percent);

					if (newStat >= 65536.f)
						newStat = 65535;

					item->SetItemStatValues(EPrimalItemStat::WeaponDamagePercent, newStat);
					updated = true;
				}

				FMemory::Free(itemstat);
			}

			if (updated)
				item->UpdatedItem(false);
		}
	}
}

FString ArkShop::GetBlueprintShort(UObjectBase* object)
{
	if (object != nullptr && object->ClassField() != nullptr)
	{
		FString path_name;
		object->ClassField()->GetDefaultObject(true)->GetFullName(&path_name, nullptr);

		if (int find_index = 0; path_name.FindChar(' ', find_index))
		{
			path_name = path_name.Mid(find_index + 1,
				path_name.Len() - (find_index + (path_name.EndsWith(
					"_C", ESearchCase::
					CaseSensitive)
					? 3
					: 1)));
			path_name = path_name.Replace(L"Default__", L"", ESearchCase::CaseSensitive);
			return path_name;
		}
	}

	return FString("");
}

//Builds custom data for cryopod
FCustomItemData ArkShop::GetDinoCustomItemData(APrimalDinoCharacter* dino, UPrimalItem* saddle, bool Modded)
{
	FCustomItemData customItemData;

	if (!Modded)
	{
		FARKDinoData dinoData;
		dino->GetDinoData(&dinoData);

		//
		// Custom Data Name
		//
		customItemData.CustomDataName = FName("Dino", EFindName::FNAME_Add);

		// one time use settings
		customItemData.CustomDataNames.Add(FName("MissionTemporary", EFindName::FNAME_Add));
		customItemData.CustomDataNames.Add(FName("None", EFindName::FNAME_Find));

		//
		// Custom Data Floats
		//
		customItemData.CustomDataFloats.Add(dino->MyCharacterStatusComponentField()->CurrentStatusValuesField()()[EPrimalCharacterStatusValue::Health]);
		customItemData.CustomDataFloats.Add(dino->MyCharacterStatusComponentField()->CurrentStatusValuesField()()[EPrimalCharacterStatusValue::Stamina]);
		customItemData.CustomDataFloats.Add(dino->MyCharacterStatusComponentField()->CurrentStatusValuesField()()[EPrimalCharacterStatusValue::Torpidity]);
		customItemData.CustomDataFloats.Add(dino->MyCharacterStatusComponentField()->CurrentStatusValuesField()()[EPrimalCharacterStatusValue::Oxygen]);
		customItemData.CustomDataFloats.Add(dino->MyCharacterStatusComponentField()->CurrentStatusValuesField()()[EPrimalCharacterStatusValue::Food]);
		customItemData.CustomDataFloats.Add(dino->MyCharacterStatusComponentField()->CurrentStatusValuesField()()[EPrimalCharacterStatusValue::Water]);
		customItemData.CustomDataFloats.Add(dino->MyCharacterStatusComponentField()->CurrentStatusValuesField()()[EPrimalCharacterStatusValue::Temperature]);
		customItemData.CustomDataFloats.Add(dino->MyCharacterStatusComponentField()->CurrentStatusValuesField()()[EPrimalCharacterStatusValue::Weight]);
		customItemData.CustomDataFloats.Add(dino->MyCharacterStatusComponentField()->CurrentStatusValuesField()()[EPrimalCharacterStatusValue::MeleeDamageMultiplier]);
		customItemData.CustomDataFloats.Add(dino->MyCharacterStatusComponentField()->CurrentStatusValuesField()()[EPrimalCharacterStatusValue::SpeedMultiplier]);
		customItemData.CustomDataFloats.Add(dino->MyCharacterStatusComponentField()->CurrentStatusValuesField()()[EPrimalCharacterStatusValue::TemperatureFortitude]);
		customItemData.CustomDataFloats.Add(dino->MyCharacterStatusComponentField()->CurrentStatusValuesField()()[EPrimalCharacterStatusValue::CraftingSpeedMultiplier]);
		customItemData.CustomDataFloats.Add(dino->MyCharacterStatusComponentField()->MaxStatusValuesField()()[EPrimalCharacterStatusValue::Health]);
		customItemData.CustomDataFloats.Add(dino->MyCharacterStatusComponentField()->MaxStatusValuesField()()[EPrimalCharacterStatusValue::Stamina]);
		customItemData.CustomDataFloats.Add(dino->MyCharacterStatusComponentField()->MaxStatusValuesField()()[EPrimalCharacterStatusValue::Torpidity]);
		customItemData.CustomDataFloats.Add(dino->MyCharacterStatusComponentField()->MaxStatusValuesField()()[EPrimalCharacterStatusValue::Oxygen]);
		customItemData.CustomDataFloats.Add(dino->MyCharacterStatusComponentField()->MaxStatusValuesField()()[EPrimalCharacterStatusValue::Food]);
		customItemData.CustomDataFloats.Add(dino->MyCharacterStatusComponentField()->MaxStatusValuesField()()[EPrimalCharacterStatusValue::Water]);
		customItemData.CustomDataFloats.Add(dino->MyCharacterStatusComponentField()->MaxStatusValuesField()()[EPrimalCharacterStatusValue::Temperature]);
		customItemData.CustomDataFloats.Add(dino->MyCharacterStatusComponentField()->MaxStatusValuesField()()[EPrimalCharacterStatusValue::Weight]);
		customItemData.CustomDataFloats.Add(dino->MyCharacterStatusComponentField()->MaxStatusValuesField()()[EPrimalCharacterStatusValue::MeleeDamageMultiplier]);
		customItemData.CustomDataFloats.Add(dino->MyCharacterStatusComponentField()->MaxStatusValuesField()()[EPrimalCharacterStatusValue::SpeedMultiplier]);
		customItemData.CustomDataFloats.Add(dino->MyCharacterStatusComponentField()->MaxStatusValuesField()()[EPrimalCharacterStatusValue::TemperatureFortitude]);
		customItemData.CustomDataFloats.Add(dino->MyCharacterStatusComponentField()->MaxStatusValuesField()()[EPrimalCharacterStatusValue::CraftingSpeedMultiplier]);
		customItemData.CustomDataFloats.Add(dino->bIsFemale()());

		//
		// Custom Data Doubles
		//
		auto t1 = ArkApi::GetApiUtils().GetShooterGameMode()->GetWorld()->TimeSecondsField();
		customItemData.CustomDataDoubles.Doubles.Add(t1);
		customItemData.CustomDataDoubles.Doubles.Add(dino->BabyNextCuddleTimeField() - t1);
		customItemData.CustomDataDoubles.Doubles.Add(dino->NextAllowedMatingTimeField());

		const float d1 = static_cast<float>(dino->RandomMutationsMaleField());
		const double d2 = static_cast<double>(d1);
		customItemData.CustomDataDoubles.Doubles.Add(d2);

		const float d3 = static_cast<float>(dino->RandomMutationsFemaleField());
		const double d4 = static_cast<double>(d3);
		customItemData.CustomDataDoubles.Doubles.Add(d4);

		auto stat = dino->MyCharacterStatusComponentField();
		if (stat)
		{
			const double d5 = static_cast<double>(stat->DinoImprintingQualityField());
			customItemData.CustomDataDoubles.Doubles.Add(d5);
		}

		//
		// Custom Data Strings
		//
		FString sNeutered{ "" };
		FString sGender{ "Male" };

		if (dino->bIsFemale()())
			sGender = "FEMALE";

		if (dino->bNeutered()())
			sNeutered = "NEUTERED";

		FString color_indices{};
		dino->GetColorSetInidcesAsString(&color_indices);
		customItemData.CustomDataStrings.Add(dinoData.DinoNameInMap);
		customItemData.CustomDataStrings.Add(dinoData.DinoName);
		customItemData.CustomDataStrings.Add(color_indices);
		customItemData.CustomDataStrings.Add(sNeutered);
		customItemData.CustomDataStrings.Add(sGender);

		//
		// Custom Data Classes
		//
		customItemData.CustomDataClasses.Add(dinoData.DinoClass);

		//
		// Custom Data Bytes
		//
		FCustomItemByteArray dinoBytes, saddlebytes;
		dinoBytes.Bytes = dinoData.DinoData;
		customItemData.CustomDataBytes.ByteArrays.Add(dinoBytes);

		if (saddle)
		{
			saddle->GetItemBytes(&saddlebytes.Bytes);
			customItemData.CustomDataBytes.ByteArrays.Add(saddlebytes);
		}
	}
	else
	{
		FARKDinoData dinoData;
		dino->GetDinoData(&dinoData);

		customItemData.CustomDataName = FName("Dino", EFindName::FNAME_Add);

		customItemData.CustomDataFloats.Add(1800.0f);
		customItemData.CustomDataFloats.Add(1.0f);

		customItemData.CustomDataStrings.Add(dinoData.DinoNameInMap); //0
		customItemData.CustomDataStrings.Add(dinoData.DinoName); //1
		customItemData.CustomDataStrings.Add(L"0"); //2
		customItemData.CustomDataStrings.Add(FString(std::to_string(dino->bNeutered()()))); //3
		customItemData.CustomDataStrings.Add(FString(std::to_string(dino->bIsFemale()()))); //4
		customItemData.CustomDataStrings.Add(L""); //5
		customItemData.CustomDataStrings.Add(L""); //6
		customItemData.CustomDataStrings.Add(L"SDOTU"); //7
		customItemData.CustomDataStrings.Add(FString(std::to_string(dino->bUsesGender()()))); //8
		customItemData.CustomDataStrings.Add(L"0"); //9
		customItemData.CustomDataStrings.Add(GetBlueprintShort(dino)); //10
		customItemData.CustomDataStrings.Add(L""); //11
		customItemData.CustomDataStrings.Add(FString(std::to_string(dino->bPreventMating()()))); //12
		customItemData.CustomDataStrings.Add(FString(std::to_string(dino->bUseBabyGestation()()))); //13
		customItemData.CustomDataStrings.Add(FString(std::to_string(dino->bDebugBaby()()))); //14
		customItemData.CustomDataStrings.Add("0"); //15
		customItemData.CustomDataStrings.Add(dino->DescriptiveNameField()); //16

		customItemData.CustomDataDoubles.Doubles.Add(ArkApi::GetApiUtils().GetWorld()->TimeSecondsField() * -1);
		customItemData.CustomDataDoubles.Doubles.Add(0);

		FCustomItemByteArray dinoBytes;
		dinoBytes.Bytes = dinoData.DinoData;
		customItemData.CustomDataBytes.ByteArrays.Add(dinoBytes); //0

		if (saddle)
		{
			FCustomItemByteArray saddlebytes, emptyBytes;
			saddle->GetItemBytes(&saddlebytes.Bytes);
			customItemData.CustomDataBytes.ByteArrays.Add(emptyBytes); //1
			customItemData.CustomDataBytes.ByteArrays.Add(saddlebytes); //2
		}
	}

	return customItemData;
}

bool HandleStryder(APrimalDinoCharacter* dino, int stryderhead, int stryderchest)
{
	if (!dino->MyInventoryComponentField()) return false;
	if (stryderhead >= 0 && stryderhead < 3)
	{
		FString attachmentBP("");
		switch (stryderhead)
		{
		case 0:
			attachmentBP = L"Blueprint'/Game/Genesis2/CoreBlueprints/Items/Saddle/PrimalItemArmor_TekStriderHarvester.PrimalItemArmor_TekStriderHarvester'";
			break;
		case 1:
			attachmentBP = "Blueprint'/Game/Genesis2/CoreBlueprints/Items/Saddle/PrimalItemArmor_TekStriderSilenceCannon.PrimalItemArmor_TekStriderSilenceCannon'";
			break;
		case 2:
			attachmentBP = "Blueprint'/Game/Genesis2/CoreBlueprints/Items/Saddle/PrimalItemArmor_TekStriderMachinegun.PrimalItemArmor_TekStriderMachinegun'";
			break;
		case 3:
			attachmentBP = "Blueprint'/Game/Genesis2/CoreBlueprints/Items/Saddle/PrimalItemArmor_TekStriderRadar.PrimalItemArmor_TekStriderRadar'";
			break;
		}

		UPrimalItem* head = dino->MyInventoryComponentField()->GetEquippedItemOfType(EPrimalEquipmentType::Hat);
		if (!head) return false;
		{
			head->bForceDropDestruction().Set(true);
			head->RemoveItemFromInventory(true, false);

			UClass* Class = UVictoryCore::BPLoadClass(&attachmentBP);
			if (!Class) return false;
			UPrimalItem* item = UPrimalItem::AddNewItem(Class, dino->MyInventoryComponentField(), true, true, 1, true, 1, false, 0, false, nullptr, 0, false, false);
			if (item)
			{
				UProperty* setHeadAttachment = dino->FindProperty(FName("set head attachment", EFindName::FNAME_Add));
				if (setHeadAttachment)
					setHeadAttachment->Set(dino, true);

				UProperty* headAttachmentIndex = dino->FindProperty(FName("head attachment index", EFindName::FNAME_Add));
				if (headAttachmentIndex)
					headAttachmentIndex->Set(dino, stryderhead);
			}
			else
			{
				return false;
			}
		}
	}

	if (stryderchest >= 0 && stryderchest < 4)
	{
		FString attachmentBP("");
		switch (stryderchest)
		{
		case 0:
			attachmentBP = L"Blueprint'/Game/Genesis2/CoreBlueprints/Items/Saddle/PrimalItemArmor_TekStriderShield.PrimalItemArmor_TekStriderShield'";
			break;
		case 1:
			attachmentBP = "Blueprint'/Game/Genesis2/CoreBlueprints/Items/Saddle/PrimalItemArmor_TekStriderOnesidedShield.PrimalItemArmor_TekStriderOnesidedShield'";
			break;
		case 2:
			attachmentBP = "Blueprint'/Game/Genesis2/CoreBlueprints/Items/Saddle/PrimalItemArmor_TekStriderLargeCannon.PrimalItemArmor_TekStriderLargeCannon'";
			break;
		case 3:
			attachmentBP = "Blueprint'/Game/Genesis2/CoreBlueprints/Items/Saddle/PrimalItemArmor_TekStriderSaddlebags.PrimalItemArmor_TekStriderSaddlebags'";
			break;
		}

		UPrimalItem* chest = dino->MyInventoryComponentField()->GetEquippedItemOfType(EPrimalEquipmentType::Shirt);
		if (!chest) return false;
		{
			chest->bForceDropDestruction().Set(true);
			chest->RemoveItemFromInventory(true, false);

			UClass* Class = UVictoryCore::BPLoadClass(&attachmentBP);
			if (!Class) return false;
			UPrimalItem* item = UPrimalItem::AddNewItem(Class, dino->MyInventoryComponentField(), true, true, 1, true, 1, false, 0, false, nullptr, 0, false, false);
			if (item)
			{
				UProperty* setChestAttachment = dino->FindProperty(FName("set chest attachment", EFindName::FNAME_Add));
				if (setChestAttachment)
					setChestAttachment->Set(dino, true);

				UProperty* chestAttachmentIndex = dino->FindProperty(FName("chest attachment index", EFindName::FNAME_Add));
				if (chestAttachmentIndex)
					chestAttachmentIndex->Set(dino, stryderchest);
			}
			else
			{
				return false;
			}
		}
	}
	return true;
}

void HandleGacha(APrimalDinoCharacter* dino, nlohmann::json resourceOverrides)
{
	if (resourceOverrides.empty())
		return;

	struct Gacha_ResourceStruct
	{
		UClass* Class;
		float BaseQuantity;
	};

	TArray<Gacha_ResourceStruct> X;
	for (auto Iter = resourceOverrides.begin(); Iter != resourceOverrides.end(); ++Iter)
	{
		FString tempResource(Iter.key());
		UClass* tempClass = UVictoryCore::BPLoadClass(&tempResource);
		X.Emplace(Gacha_ResourceStruct{ tempClass, Iter.value() });
	}

	UProperty* resourceProduction = dino->FindProperty(FName("ResourceProduction", EFindName::FNAME_Find));
	if (resourceProduction)
	{
		if (dino->StaticClass()->HasProperty(resourceProduction))
		{
			auto* currentList = ((TArray<Gacha_ResourceStruct>*)(dino + resourceProduction->Offset_InternalField()));
			if (currentList)
			{
				int counter = 0;
				for (auto Iter = currentList->CreateIterator(); Iter; ++Iter)
				{
					if (X.IsValidIndex(counter))
					{
						Iter->Class = X[counter].Class;
						Iter->BaseQuantity = X[counter].BaseQuantity;
					}

					counter += 1;
				}
			}
		}
	}
}

namespace
{
	bool ApplyCustomPoints(APrimalDinoCharacter& dino, int level, const ArkShop::CustomPoints& points)
	{
		auto* status = dino.MyCharacterStatusComponentField();
		if (!status) return false;
		using namespace EPrimalCharacterStatusValue;
		constexpr std::array stats{Health, Stamina, Oxygen, Food, Weight, MeleeDamageMultiplier,
			SpeedMultiplier, CraftingSpeedMultiplier};
		static_assert(stats.size() == ArkShop::StatNames.size());
		for (size_t i = 0; i < stats.size(); ++i)
			if (points[i] && status->DontUseValueField()()[stats[i]]) return false;

		// Probe the penultimate point using the same tame and map multipliers.
		// A changed points byte alone does not prove that the actual stat was recalculated.
		status->ClearAllLevelUpPoints(false);
		status->ClearAllLevelUpPoints(true);
		int probeLevel = level;
		for (size_t i = 0; i < stats.size(); ++i)
		{
			if (!points[i]) continue;
			status->SetLevelUpPoints(stats[i], false, points[i] - 1);
			--probeLevel;
		}
		dino.AbsoluteBaseLevelField() = probeLevel;
		status->SetBaseLevelNoStatChange(probeLevel);
		status->RescaleAllStats();
		std::array<float, stats.size()> before{};
		for (size_t i = 0; i < stats.size(); ++i)
			before[i] = status->MaxStatusValuesField()()[stats[i]];

		dino.AbsoluteBaseLevelField() = level;
		status->SetBaseLevelNoStatChange(level);
		for (size_t i = 0; i < stats.size(); ++i)
			status->SetLevelUpPoints(stats[i], false, points[i]);
		status->RescaleAllStats();
		status->SetAllStatsToMaximumExcluding(Torpidity);
		if (status->GetCharacterLevel() != level) return false;
		for (size_t i = 0; i < stats.size(); ++i)
		{
			const auto stat = stats[i];
			if (status->GetLevelUpPoints(stat, false) != points[i] ||
				status->GetLevelUpPoints(stat, true) != 0) return false;
			if (!points[i]) continue;
			const float actual = status->MaxStatusValuesField()()[stat];
			Log::GetLog()->info("CustomStatPoints {}={} max {} -> {}",
				ArkShop::StatNames[i].data(), points[i], before[i], actual);
			if (!std::isfinite(actual) || !std::isfinite(before[i])) return false;
			if ((stat == Health || stat == Weight || stat == MeleeDamageMultiplier) &&
				!(actual > before[i])) return false;
		}
		return true;
	}

	bool ApplyRandomDinoWildPoints(APrimalDinoCharacter& dino, int level, int featured_stat_points)
	{
		auto* status = dino.MyCharacterStatusComponentField();
		if (!status)
			return false;

		using namespace EPrimalCharacterStatusValue;
		constexpr std::array stats{Health, Stamina, Oxygen, Food, Weight, MeleeDamageMultiplier};
		ArkShop::DinoEnabledStats enabled_stats{};
		for (std::size_t i = 0; i < stats.size(); ++i)
		{
			enabled_stats[i] = !status->DontUseValueField()()[stats[i]] && dino.GetMaxStatusValue(stats[i]) > 0;
		}

		thread_local std::mt19937 random{std::random_device{}()};
		const auto points = ArkShop::RollDinoWildPoints(level, featured_stat_points, enabled_stats, random);
		if (!points)
			return false;

		status->ClearAllLevelUpPoints(false);
		status->ClearAllLevelUpPoints(true);
		dino.AbsoluteBaseLevelField() = level;
		status->SetBaseLevelNoStatChange(level);
		for (std::size_t i = 0; i < stats.size(); ++i)
		{
			status->SetLevelUpPoints(stats[i], false, (*points)[i]);
		}
		status->RescaleAllStats();
		status->SetAllStatsToMaximumExcluding(Torpidity);

		if (status->GetCharacterLevel() != level)
			return false;
		for (std::size_t i = 0; i < stats.size(); ++i)
		{
			if (status->GetLevelUpPoints(stats[i], false) != (*points)[i])
				return false;
		}
		return true;
	}
}

//Spawns dino or gives in cryopod
bool ArkShop::GiveDino(AShooterPlayerController* player_controller, int level, bool neutered, std::string gender, std::string blueprint, std::string saddleblueprint, bool PreventCryo, int stryderhead, int stryderchest, nlohmann::json resourceOverrides, int random_base_stat_points, const nlohmann::json* custom_points)
{
	bool success = false;
	std::optional<CustomPoints> exact;
	if (custom_points)
	{
		exact = ParseCustomPoints(*custom_points, level, random_base_stat_points);
		if (!exact)
		{
			Log::GetLog()->error("Invalid CustomStatPoints for {} level {}", blueprint, level);
			return false;
		}
	}
	const FString fblueprint(blueprint.c_str());
	APrimalDinoCharacter* dino = ArkApi::GetApiUtils().SpawnDino(player_controller, fblueprint, nullptr, level, true, neutered);
	if (dino)
	{
		if (exact || random_base_stat_points != 0)
		{
			try
			{
				if (exact && (gender == "male" || gender == "female"))
				{
					if (!dino->bUsesGender()())
					{
						dino->Destroy(true, false);
						return false;
					}
					dino->bIsFemale() = gender == "female";
				}
				const bool applied = exact ? ApplyCustomPoints(*dino, level, *exact)
					: ApplyRandomDinoWildPoints(*dino, level, random_base_stat_points);
				if (!applied)
				{
					Log::GetLog()->error("Could not apply base stat points to shop dino {}", blueprint);
					dino->Destroy(true, false);
					return false;
				}
			}
			catch (const std::exception& error)
			{
				dino->Destroy(true, false);
				Log::GetLog()->error("Could not apply base stat points to shop dino {}: {}", blueprint, error.what());
				return false;
			}
		}

		if (fblueprint.Contains("Blueprint'/Game/Genesis2/Dinos/TekStrider/TekStrider_Character_BP.TekStrider_Character_BP'"))
		{
			if (!HandleStryder(dino, stryderhead, stryderchest))
			{
				dino->Destroy(true, false);
				return false;
			}
		}
		else if (fblueprint.Contains("Blueprint'/Game/Extinction/Dinos/Gacha/Gacha_Character_BP.Gacha_Character_BP'"))
			HandleGacha(dino, resourceOverrides);

		if (dino->bUsesGender()())
		{
			if (strcmp(gender.c_str(), "male") == 0)
				dino->bIsFemale() = false;
			else if (strcmp(gender.c_str(), "female") == 0)
				dino->bIsFemale() = true;
		}

		if (exact && ((gender == "male" && dino->bIsFemale()()) ||
			(gender == "female" && !dino->bIsFemale()()) || dino->bNeutered()() != neutered))
		{
			dino->Destroy(true, false);
			return false;
		}

		if (!PreventCryo && ArkShop::config["General"].value("GiveDinosInCryopods", false))
		{
			bool Modded = config["General"].value("UseSoulTraps", false);

			FString cryo = FString(ArkShop::config["General"].value("CryoItemPath", "Blueprint'/Game/Extinction/CoreBlueprints/Weapons/PrimalItem_WeaponEmptyCryopod.PrimalItem_WeaponEmptyCryopod'"));
			if (Modded)
				cryo = FString("Blueprint'/Game/Mods/DinoStorage2/SoulTrap_DS.SoulTrap_DS'");
			if (cryo.IsEmpty())
				cryo = FString("Blueprint'/Game/Extinction/CoreBlueprints/Weapons/PrimalItem_WeaponEmptyCryopod.PrimalItem_WeaponEmptyCryopod'");

			UClass* Class = UVictoryCore::BPLoadClass(&cryo);
			if(!Class){dino->Destroy(true,false);return false;}
            UPrimalItem* item = UPrimalItem::AddNewItem(Class, nullptr, false, false, 0, false, 0, false, 0, false, nullptr, 0, false, false);
			if (item)
			{
				if (ArkShop::config["General"].value("CryoLimitedTime", false) && !Modded)
					item->AddItemDurability((item->ItemDurabilityField() - 3600) * -1);

				if (Modded)
					item->ItemDurabilityField() = 0.001;

				UPrimalItem* saddle = nullptr;
				if (saddleblueprint.size() > 0)
				{
					FString fblueprint(saddleblueprint.c_str());
					UClass* Class = UVictoryCore::BPLoadClass(&fblueprint);
					if (Class) saddle = UPrimalItem::AddNewItem(Class, nullptr, false, false, 0, false, 0, false, 0, false, nullptr, 0, false, false);
				}

				FCustomItemData customItemData = GetDinoCustomItemData(dino, saddle, Modded);
				if (!Modded && (customItemData.CustomDataBytes.ByteArrays.Num() == 0 ||
					customItemData.CustomDataBytes.ByteArrays[0].Bytes.Num() == 0))
				{
					dino->Destroy(true, false);
					return false;
				}
				item->SetCustomItemData(&customItemData);
				item->UpdatedItem(true);

				if (player_controller->GetPlayerInventoryComponent())
				{
					UPrimalItem* item2 = player_controller->GetPlayerInventoryComponent()->AddItemObject(item);

					if (item2)
						success = true;
				}
			}

			dino->Destroy(true, false);
		}
		else
			success = true;
	}

	return success;
}

bool ArkShop::ShouldPreventStoreUse(AShooterPlayerController* player_controller)
{
	bool preventBuying = false;

	if (player_controller && player_controller->GetPlayerCharacter())
	{
		AShooterCharacter* character = player_controller->GetPlayerCharacter();

		//Noglin Buff Cache Controlling Player
		if (config["General"].value("PreventUseNoglin", true) && !NoglinBuffClass)
		{
			try
			{
				FString buffClassString = "Blueprint'/Game/Genesis2/Dinos/BrainSlug/Buff_BrainSlugPostProccess.Buff_BrainSlugPostProccess'";
				NoglinBuffClass = UVictoryCore::BPLoadClass(&buffClassString);
			}
			catch (const std::exception& error)
			{
				Log::GetLog()->error(error.what());
			}
		}

		//Noglin Buff Cache Controlled Player
		if (config["General"].value("PreventUseNoglin", true) && !NoglinBuffClass2)
		{
			try
			{
				FString buffClassString = "Blueprint'/Game/Genesis2/Dinos/BrainSlug/Buff_BrainSlug_HumanControl.Buff_BrainSlug_HumanControl'";
				NoglinBuffClass2 = UVictoryCore::BPLoadClass(&buffClassString);
			}
			catch (const std::exception& error)
			{
				Log::GetLog()->error(error.what());
			}
		}

		//Noglin Buff Cache Controlled Dino
		if (config["General"].value("PreventUseNoglin", true) && !NoglinBuffClass2)
		{
			try
			{
				FString buffClassString = "Blueprint'/Game/Genesis2/Dinos/BrainSlug/Buff_BrainSlugControl.Buff_BrainSlugControl'";
				NoglinBuffClass3 = UVictoryCore::BPLoadClass(&buffClassString);
			}
			catch (const std::exception& error)
			{
				Log::GetLog()->error(error.what());
			}
		}

		if (!preventBuying && config["General"].value("PreventUseNoglin", true) && (character->HasBuff(NoglinBuffClass, true) || character->HasBuff(NoglinBuffClass2, true) || character->HasBuff(NoglinBuffClass3, true)))
			preventBuying = true;

		if (!preventBuying && config["General"].value("PreventUseUnconscious", true) && !character->IsConscious())
			preventBuying = true;

		if (!preventBuying && config["General"].value("PreventUseHandcuffed", true) && character->CurrentWeaponField() && character->CurrentWeaponField()->AssociatedPrimalItemField())
		{
			FString WeaponName;
			character->CurrentWeaponField()->AssociatedPrimalItemField()->GetItemName(&WeaponName, false, true, nullptr);
			if (WeaponName.Contains(L"Handcuffs"))
				preventBuying = true;
		}

		if (!preventBuying && config["General"].value("PreventUseCarried", true) && character->bIsCarried()())
			preventBuying = true;
	}

	return preventBuying;
}

bool Hook_AShooterGameMode_HandleNewPlayer(AShooterGameMode* _this, AShooterPlayerController* new_player,
	UPrimalPlayerData* player_data, AShooterCharacter* player_character,
	bool is_from_login)
{
	const uint64 steam_id = ArkApi::IApiUtils::GetSteamIdFromController(new_player);

	if (!ArkShop::DBHelper::IsPlayerExists(steam_id))
	{
		const bool is_added = ArkShop::database->TryAddNewPlayer(steam_id);
		if (!is_added)
		{
			return AShooterGameMode_HandleNewPlayer_original(_this, new_player, player_data, player_character,
				is_from_login);
		}
	}

	const auto rewards = ArkShop::config.value("General",nlohmann::json::object()).value("TimedPointsReward",nlohmann::json::object());
    const bool rewards_enabled = rewards.value("Enabled",false) && rewards.value("Interval",0)>0;
	if (rewards_enabled)
	{
		const int interval = rewards.at("Interval");

		ArkShop::TimedRewards::Get().AddTask(
			FString::Format("Points_{}", steam_id), steam_id, [steam_id]()
			{
                ArkShop::Platform::Submit(steam_id, "reward");
			},
			interval);
	}
	return AShooterGameMode_HandleNewPlayer_original(_this, new_player, player_data, player_character, is_from_login);
}

void Hook_AShooterGameMode_Logout(AShooterGameMode* _this, AController* exiting)
{
	// Remove player from the online list

	const uint64 steam_id = ArkApi::IApiUtils::GetSteamIdFromController(exiting);
    ArkShop::Platform::Logout(steam_id);

	ArkShop::TimedRewards::Get().RemovePlayer(steam_id);

	AShooterGameMode_Logout_original(_this, exiting);
}

FString ArkShop::GetText(const std::string& str)
{
	return FString(ArkApi::Tools::Utf8Decode(config["Messages"].value(str, "No message")));
}

bool ArkShop::IsStoreEnabled(AShooterPlayerController* player_controller)
{
	if (!store_enabled)
	{
		ArkApi::GetApiUtils().SendChatMessage(player_controller, GetText("Sender"), *closed_store_reason);
		return false;
	}
	return true;
}

void ArkShop::ToogleStore(bool enabled, const FString& reason)
{
	store_enabled = enabled;
	closed_store_reason = reason;
}

void ReadConfig()
{
	ArkShop::config = ArkShop::LoadCatalog(ArkApi::Tools::GetCurrentDir());
}

void ReloadConfig(APlayerController* player_controller, FString* /*unused*/, bool /*unused*/)
{
	auto* shooter_controller = static_cast<AShooterPlayerController*>(player_controller);

	try
	{
		ReadConfig();

		if (ArkApi::Tools::IsPluginLoaded("ArkShopUI"))
			ArkShopUI::Reload();
		ArkShop::ShopUI::ReloadBridgeConfig();
	}
	catch (const std::exception& error)
	{
		ArkApi::GetApiUtils().SendServerMessage(shooter_controller, FColorList::Red, "Failed to reload config");

		Log::GetLog()->error(error.what());
		return;
	}

	ArkApi::GetApiUtils().SendServerMessage(shooter_controller, FColorList::Green, "Reloaded config");
}

void ReloadConfigRcon(RCONClientConnection* rcon_connection, RCONPacket* rcon_packet, UWorld* /*unused*/)
{
	FString reply;

	try
	{
		ReadConfig();

		if (ArkApi::Tools::IsPluginLoaded("ArkShopUI"))
			ArkShopUI::Reload();
		ArkShop::ShopUI::ReloadBridgeConfig();
	}
	catch (const std::exception& error)
	{
		Log::GetLog()->error(error.what());

		reply = error.what();
		rcon_connection->SendMessageW(rcon_packet->Id, 0, &reply);
		return;
	}

	reply = "Reloaded config";
	rcon_connection->SendMessageW(rcon_packet->Id, 0, &reply);
}

void ShowHelp(AShooterPlayerController* player_controller, FString* /*unused*/, EChatSendMode::Type /*unused*/)
{
	const FString help = ArkShop::GetText("HelpMessage");
	if (help != ArkApi::Tools::Utf8Decode("No message").c_str())
	{
		const float display_time = ArkShop::config["General"].value("ShopDisplayTime", 15.0f);
		const float text_size = ArkShop::config["General"].value("ShopTextSize", 1.3f);
		ArkApi::GetApiUtils().SendNotification(player_controller, FColorList::Green, text_size, display_time, nullptr,
			*help);
	}
}

void Load()
{
	Log::Get().Init("ArkShop");

	try
	{
		ReadConfig();
	}
	catch (const std::exception& error)
	{
		Log::GetLog()->error(error.what());
		throw;
	}

	try
	{
        ArkShop::Platform::Start();
		ArkShop::Points::Init();
		ArkShop::Store::Init();
		ArkShop::Kits::Init();
		ArkShop::StoreSell::Init();
		ArkShop::ShopUI::InitBridge();

		//Discord Functions
		const auto& discord_config = ArkShop::config["General"].value("Discord", nlohmann::json::object());

		ArkShop::discord_enabled = discord_config.value("Enabled", false);
		ArkShop::discord_sender_name = discord_config.value("SenderName", "");
		ArkShop::discord_webhook_url = discord_config.value("URL", "").c_str();

		const FString help = ArkShop::GetText("HelpCmd");
		if (help != ArkApi::Tools::Utf8Decode("No message").c_str())
		{
			ArkApi::GetCommands().AddChatCommand(help, &ShowHelp);
		}

		ArkApi::GetHooks().SetHook("AShooterGameMode.HandleNewPlayer_Implementation", &Hook_AShooterGameMode_HandleNewPlayer, &AShooterGameMode_HandleNewPlayer_original);
		ArkApi::GetHooks().SetHook("AShooterGameMode.Logout", &Hook_AShooterGameMode_Logout, &AShooterGameMode_Logout_original);

		ArkApi::GetCommands().AddConsoleCommand("ArkShop.Reload", &ReloadConfig);
		ArkApi::GetCommands().AddRconCommand("ArkShop.Reload", &ReloadConfigRcon);
	}
	catch (const std::exception& error)
	{
		Log::GetLog()->error(error.what());
		throw;
	}
}

void Unload()
{
	ArkShop::ShopUI::UnloadBridge();
	const FString help = ArkShop::GetText("HelpCmd");
	if (help != ArkApi::Tools::Utf8Decode("No message").c_str())
	{
		ArkApi::GetCommands().RemoveChatCommand(help);
	}

	ArkApi::GetHooks().DisableHook("AShooterGameMode.HandleNewPlayer_Implementation", &Hook_AShooterGameMode_HandleNewPlayer);
	ArkApi::GetHooks().DisableHook("AShooterGameMode.Logout", &Hook_AShooterGameMode_Logout);

	ArkApi::GetCommands().RemoveConsoleCommand("ArkShop.Reload");
	ArkApi::GetCommands().RemoveRconCommand("ArkShop.Reload");

	ArkShop::Points::Unload();
	ArkShop::Store::Unload();
	ArkShop::Kits::Unload();

	ArkShop::StoreSell::Unload();
}

extern "C" __declspec(dllexport) void Plugin_Init() { Load(); }
extern "C" __declspec(dllexport) void Plugin_Unload() {
  Unload();
  ArkApi::GetCommands().RemoveOnTimerCallback("RewardTimer");
  ArkShop::Platform::Stop();
}
