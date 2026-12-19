#pragma once
#include <filesystem>
#include <fstream>
#include <json.hpp>
#include <stdexcept>
#include <string>

namespace ArkShop
{
    inline nlohmann::json LoadCatalog(const std::filesystem::path& bin)
    {
        const auto read = [](const std::filesystem::path& path) {
            std::ifstream stream(path);
            if (!stream) throw std::runtime_error("Cannot open ArkShop catalog: " + path.string());
            auto data = nlohmann::json::parse(stream);
            if (!data.is_object()) throw std::runtime_error("Invalid ArkShop catalog");
            return data;
        };
        auto local = read(bin / "ArkApi/Plugins/ArkShop/config.json");
        if (!local.contains("ArkControlCatalog")) return local;
        const auto id = local.at("ArkControlCatalog").get<std::string>();
        if (id.size() != 36 || id.find_first_not_of("0123456789abcdef-") != std::string::npos)
            throw std::runtime_error("Invalid ArkShop catalog id");

        // game-data/instances/<id>/ShooterGame/Binaries/Win64
        auto root = bin;
        for (int i = 0; i < 5; ++i) root = root.parent_path();
        auto shared = read(root / "arkshop-catalogs" / id / "config.json");
        if (!shared.contains("ArkControlPublication") || shared.at("ArkControlPublication") != id)
            throw std::runtime_error("ArkShop publication mismatch");
        return shared;
    }
}
