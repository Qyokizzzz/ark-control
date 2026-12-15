#pragma once

#include <array>
#include <cstddef>
#include <optional>
#include <random>

namespace ArkShop
{
	using DinoWildPoints = std::array<int, 6>;
	using DinoEnabledStats = std::array<bool, 6>;

	template <typename Generator>
	std::optional<DinoWildPoints> RollDinoWildPoints(
		int level, int featured_stat_points, const DinoEnabledStats& enabled_stats, Generator& generator)
	{
		if (level < 1 || featured_stat_points < 1 || featured_stat_points > 254)
			return std::nullopt;

		std::array<std::size_t, 6> choices{};
		int available = 0;
		for (std::size_t stat = 0; stat < enabled_stats.size(); ++stat)
		{
			if (enabled_stats[stat])
				choices[available++] = stat;
		}
		const int points_to_distribute = level - 1 - featured_stat_points;
		const int other_stat_cap = points_to_distribute <= (available - 1) * (featured_stat_points-1) ? featured_stat_points-1 : 254;
		if (!available || points_to_distribute < 0 || points_to_distribute > (available - 1) * other_stat_cap)
			return std::nullopt;

		DinoWildPoints points{};
		const auto pick = [&generator](int count)
		{
			return std::uniform_int_distribution<int>(0, count - 1)(generator);
		};

		const int featured = pick(available);
		points[choices[featured]] = featured_stat_points;
		choices[featured] = choices[--available];
		for (int point = 0; point < points_to_distribute; ++point)
		{
			const int slot = pick(available);
			if (++points[choices[slot]] == other_stat_cap)
				choices[slot] = choices[--available];
		}
		return points;
	}
}
