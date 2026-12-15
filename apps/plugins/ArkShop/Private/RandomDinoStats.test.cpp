#include "RandomDinoStats.h"

#include <algorithm>
#include <iostream>
#include <numeric>
#include <stdexcept>

namespace
{
	void Require(bool condition, const char* message)
	{
		if (!condition)
			throw std::runtime_error(message);
	}

	void CheckRolls(int level, const ArkShop::DinoEnabledStats& enabled_stats)
	{
		std::mt19937 generator{69000};
		std::array<bool, 6> observed{};
		for (int draw = 0; draw < 512; ++draw)
		{
			const auto points = ArkShop::RollDinoWildPoints(level, 69, enabled_stats, generator);
			Require(points.has_value(), "Expected a feasible roll");
			Require(std::accumulate(points->begin(), points->end(), 0) == level - 1, "Wrong point budget");
			Require(std::count(points->begin(), points->end(), 69) == 1, "Expected exactly one stat with 69 points");
			for (std::size_t i = 0; i < points->size(); ++i)
			{
				Require((*points)[i] >= 0 && (*points)[i] <= 69, "Stat points out of bounds");
				if (!enabled_stats[i])
					Require((*points)[i] == 0, "Points were placed in a disabled stat");
				if ((*points)[i] == 69)
					observed[i] = true;
			}
		}
		Require(observed == enabled_stats, "The featured stat should vary across valid slots");
	}
}

int main()
{
	try
	{
		constexpr ArkShop::DinoEnabledStats standard{true, true, true, true, true, true};
		CheckRolls(225, standard);
		CheckRolls(270, standard);
		CheckRolls(225, {true, true, false, true, true, true});
		CheckRolls(270, {true, true, false, true, true, false});
		CheckRolls(70, {true, false, false, false, false, false});
		std::mt19937 generator{69001};
		Require(!ArkShop::RollDinoWildPoints(1, 69, standard, generator), "Level one cannot allocate 69 points");
		Require(!ArkShop::RollDinoWildPoints(225, 255, standard, generator), "Maximum per-stat value exceeded");
		Require(!ArkShop::RollDinoWildPoints(225, 69, {}, generator), "No usable stats");
		Require(ArkShop::RollDinoWildPoints(270, 69, {true, false, false, true, true, false}, generator).has_value(),
			"High levels may require other stats above the highlighted stat");
		std::cout << "Dino randomization passed at levels 70, 225 and 270.\n";
		return 0;
	}
	catch (const std::exception& error)
	{
		std::cerr << error.what() << '\n';
		return 1;
	}
}
