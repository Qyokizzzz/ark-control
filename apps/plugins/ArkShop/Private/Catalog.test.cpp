#include "Catalog.h"
#include <fstream>
using namespace ArkShop::Catalog;
int main(int argc, char** argv) {
    const Json shop = Json::parse(R"({
      "food":{"GroupId":"food","ItemNumber":42,"Price":100},
      "silver":{"GroupId":"food","ItemNumber":42,"Price":80,"Permissions":"vip2"},
      "gold":{"GroupId":"food","ItemNumber":42,"Price":50,"Permissions":"vip4, vip5"},
      "extra":{"Price":20,"Permissions":"vip2"},
      "1":{"Price":12}
    })");
    if (Resolve(shop, {}, "42")!="food" || Resolve(shop, {}, "1")!="1" ||
        Resolve(shop, {}, "gold")!="" || Resolve(shop, {"vip2"}, "food")!="silver" ||
        Resolve(shop, {"vip2","vip5"}, "42")!="gold" || Visible(shop, {}).size()!=2 ||
        Resolve(shop, {}, "2")!="1" || Resolve(shop, {}, "3")!="") return 1;
    if (argc==2) {
        Json config;
        std::ifstream(argv[1]) >> config;
        const auto& items=config.at("ShopItems");
        for (const auto& groups : std::vector<std::vector<std::string>>{{"Default"},{"vip2"},{"vip2","vip3","vip4","vip5","svip"}}) {
            auto rows=Visible(items, groups);
            if (rows.size()!=624) return 2;
            int i=0;
            for (auto& row : rows) {
                if (row.number!=++i || !Allowed(*row.item,groups)) return 3;
                for (const auto& other:items)
                    if(other.at("ItemNumber")==i && Allowed(other,groups) && other.at("Price")<row.item->at("Price")) return 4;
            }
        }
    }
}
