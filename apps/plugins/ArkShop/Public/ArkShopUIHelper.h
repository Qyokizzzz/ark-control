#pragma once

#include <API/ARK/Ark.h>

#ifdef ARKSHOPUI_EXPORTS
#define ARKSHOPUI_API __declspec(dllexport)
#else
#define ARKSHOPUI_API
#endif

namespace ArkShopUI
{
	inline ARKSHOPUI_API bool RequestUI(AShooterPlayerController* player_controller)
	{
		using T = bool (*) (AShooterPlayerController*);

		HMODULE hmodule = GetModuleHandleA("ArkShopUI.dll");
		if (!hmodule)
			return false;

		T addr = (T)GetProcAddress(hmodule, "RequestUI");

		return addr && addr(player_controller);
	}

	inline ARKSHOPUI_API bool Reload()
	{
		using T = bool (*) ();

		HMODULE hmodule = GetModuleHandleA("ArkShopUI.dll");
		if (!hmodule)
			return false;

		T addr = (T)GetProcAddress(hmodule, "Reload");

		return addr && addr();
	}

	inline ARKSHOPUI_API bool UpdatePoints(uint64 steam_id, int points)
	{
		using T = bool (*) (uint64, int);

		HMODULE hmodule = GetModuleHandleA("ArkShopUI.dll");
		if (!hmodule)
			return false;

		T addr = (T)GetProcAddress(hmodule, "UpdatePoints");

		return addr && addr(steam_id, points);
	}

	inline ARKSHOPUI_API bool PlayerKits(uint64 steam_id, FString kitdata)
	{
		using T = bool (*) (uint64, FString);

		HMODULE hmodule = GetModuleHandleA("ArkShopUI.dll");
		if (!hmodule)
			return false;

		T addr = (T)GetProcAddress(hmodule, "PlayerKits");

		return addr && addr(steam_id, kitdata);
	}
}
