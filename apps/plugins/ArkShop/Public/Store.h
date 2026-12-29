#pragma once

#include "Base.h"
#include <functional>

namespace ArkShop::Store
{
	void Init();
	void Unload();

	/**
	 * \brief Buys an item from shop for specific player
	 * \param player_controller Player
	 * \param item_id Shop's item id
	 * \param amount Amount of items to buy (only for items)
	 * \return True if success, false otherwise
	 */
	SHOP_API bool Buy(AShooterPlayerController* player_controller, const FString& item_id, int amount);
	bool BuyWithCompletion(AShooterPlayerController* player_controller, const FString& item_id,
		int amount, std::function<void(bool, int)> completion);

	SHOP_API bool IsStoreEnabled(AShooterPlayerController* player_controller);
	SHOP_API void ToogleStore(bool enabled, const FString& reason = "");
} // namespace Store // namespace ArkShop
