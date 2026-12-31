#pragma once
#include <array>
#include <optional>
#include <string_view>
#include <json.hpp>

namespace ArkShop
{
	inline constexpr std::array<std::string_view, 8> StatNames{
		"Health", "Stamina", "Oxygen", "Food", "Weight", "Melee", "Speed", "Crafting"};
	using CustomPoints = std::array<int, StatNames.size()>;

	inline std::optional<CustomPoints> ParseCustomPoints(const nlohmann::json& input, int level, int randomPoints)
	{
		if (!input.is_object() || input.empty() || randomPoints != 0)
			return std::nullopt;
		CustomPoints result{};
		int total = 1;
		for (auto it = input.begin(); it != input.end(); ++it)
		{
			size_t i = 0;
			while (i < StatNames.size() && StatNames[i] != it.key()) ++i;
			if (i == StatNames.size() || !it->is_number_integer() || *it < 0 || *it > 254)
				return std::nullopt;
			result[i] = it->get<int>();
			total += result[i];
		}
		if (total != level) return std::nullopt;
		return result;
	}
}
