#include "CustomStatPoints.h"
#include <fstream>
#include <iostream>

int main(int argc, char** argv)
{
	using namespace ArkShop;
	using nlohmann::json;
	const json hp = {{"Health", 254}, {"Weight", 157}};
	const json attack = {{"Melee", 254}, {"Weight", 157}};
	if (ParseCustomPoints(hp, 412, 0) != CustomPoints{254,0,0,0,157,0,0,0} ||
		ParseCustomPoints(attack, 412, 0) != CustomPoints{0,0,0,0,157,254,0,0}) return 1;
	if (ParseCustomPoints(hp, 411, 0) || ParseCustomPoints(hp, 412, 69) ||
		ParseCustomPoints({{"Health",255}}, 256, 0) || ParseCustomPoints({{"Health",-1}}, 0, 0) ||
		ParseCustomPoints({{"Health",1.5}}, 2, 0) || ParseCustomPoints({{"Unknown",1}}, 2, 0) ||
		ParseCustomPoints(nullptr, 1, 0) || ParseCustomPoints(json::object(), 1, 0)) return 2;
	if (argc == 1) return 0;
	std::ifstream file(argv[1]);
	const auto config = json::parse(file);
	if (!config.at("General").at("GiveDinosInCryopods").get<bool>() ||
		config.at("General").value("UseSoulTraps", false)) return 3;
	int health = 0, melee = 0;
	for (const auto& entry : config.at("ShopItems"))
	{
		if (!entry.contains("CustomStatPoints")) continue;
		const auto& points = entry.at("CustomStatPoints");
		if (entry.at("Type") != "dino" || entry.at("Gender") != "male" || entry.at("Neutered") != false ||
			entry.at("PreventCryo") != false || entry.contains("Items") || entry.at("Blueprint").empty() ||
			!ParseCustomPoints(points, entry.at("Level").get<int>(), entry.value("RandomBaseStatPoints", 0))) return 4;
		if (points == hp) ++health;
		else if (points == attack) ++melee;
		else return 5;
	}
	std::cout << "Health: " << health << ", Melee: " << melee << '\n';
	return health == 8 && melee == 2 ? 0 : 6;
}
