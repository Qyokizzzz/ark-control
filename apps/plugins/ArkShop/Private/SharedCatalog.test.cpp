#include "SharedCatalog.h"
#include <chrono>
namespace fs = std::filesystem;
int main()
{
    const auto root = fs::temp_directory_path() / ("ark-catalog-" + std::to_string(std::chrono::steady_clock::now().time_since_epoch().count()));
    const std::string id = "173e2a81-efef-4524-9ba2-46ba473177ee";
    const auto shared = root / "arkshop-catalogs" / id;
    fs::create_directories(shared);
    std::ofstream(shared / "config.json") << nlohmann::json{{"ArkControlPublication",id},{"Price",125}};
    for (const auto map : {"a","b"}) {
        const auto bin = root / "instances" / map / "ShooterGame/Binaries/Win64";
        const auto local = bin / "ArkApi/Plugins/ArkShop";
        fs::create_directories(local);
        std::ofstream(local / "config.json") << nlohmann::json{{"ArkControlCatalog",id}};
        if (ArkShop::LoadCatalog(bin).at("Price") != 125) return 1;
    }
    std::ofstream(shared / "config.json") << "{}";
    try { ArkShop::LoadCatalog(root / "instances/a/ShooterGame/Binaries/Win64"); return 2; }
    catch (const std::runtime_error&) {}
    fs::remove_all(root);
}
