#pragma once
#include <filesystem>
#include <fstream>
#include <string>

namespace ArkShop::ShopUI
{
    inline bool BridgeMarkerEnabled(const std::filesystem::path& marker)
    {
        std::error_code error;
        if (!std::filesystem::is_regular_file(marker, error)) return false;
        std::ifstream file(marker, std::ios::binary);
        if (!file) return false;
        std::string value, extra;
        file.width(32);
        file >> value;
        if (value.starts_with("\xEF\xBB\xBF")) value.erase(0, 3);
        if (value != "true") return false;
        file.width(2);
        return !(file >> extra) && file.eof() && !file.bad();
    }
}
