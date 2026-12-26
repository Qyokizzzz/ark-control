#include "ShopUI.h"
#include <fstream>
#include <iostream>
using namespace ArkShop::ShopUI;
int main(int argc, char** argv) {
    auto config = Json::parse(R"({
      "General":{"resourceTypes":[{"resourceType":"weapon","description":"武器"}]},
      "ShopItems":{
       "gun":{"ItemNumber":1,"Description":"霰弹枪 Shotgun","resourceType":"weapon","Price":100},
       "gun_vip":{"ItemNumber":1,"GroupId":"gun","Description":"霰弹枪 Shotgun · vip3 20%折扣","resourceType":"weapon","Price":80,"Permissions":"vip3"},
       "rex":{"ItemNumber":2,"Description":"Rex","resourceType":"creature","Price":10}
      }})");
    if (Categories(config).size()!=2 || VipLabel({"vip10","vip2"})!="VIP 10") return 1;
    auto r=Page(config,{9,2,12,"weapon","SHOT"},{"vip3","svip"},34);
    const auto& item=r.at("products").at(0);
    if (r.at("page")!=1 || r.at("total")!=1 || r.at("vipLevel")!="SVIP" || r.at("coins")!=34 ||
        r.at("requestId")!=9 || item.at("productKey")!="gun_vip" || item.at("productPrice")!=80 ||
        item.at("productName")!="霰弹枪 Shotgun" || item.at("productDiscount")!=20) return 2;
    if (Page(config,{1,1,12,"weapon","霰弹"},{"Default"},0).at("products").at(0).at("productKey")!="gun") return 3;
    if (Page(config,{1,1,12,"weapon","rex"},{},0).at("totalPages")!=0) return 4;
    if (Page(config,{1,9,1},{},0).at("products").at(0).at("productId")!=2) return 5;
    config["General"]["Permissions"]={{"Default",{{"PriceMultiplier",1}}},{"god",{{"PriceMultiplier",0.5}}}};
    config["ShopItems"]["gun"]["Permissions"]={{"god",1}};
    config["ShopItems"]["rex"]["Price"]=11;
    auto page=Page(config,{},{"god"},0);
    if (page["vipLevel"]!="GOD" || page["products"][0]["productPrice"]!=100 ||
        page["products"][1]["productPrice"]!=6 || page["products"][1]["productDiscount"]!=50) return 6;
    if (argc==2) {
        std::ifstream(argv[1]) >> config;
        const std::vector<std::string> groups{"Default","vip2","vip3","vip4","vip5","svip"};
        auto real=Page(config,{1,1,100,"weapon","霰弹枪"},groups,128600);
        if(real.at("total")==0 || real.at("pageSize")!=12) return 6;
        for(const auto& p:real.at("products"))
            if(ArkShop::Catalog::Resolve(config.at("ShopItems"),groups,p.at("productKey").get<std::string>())!=p.at("productKey"))return 7;
        std::cout<<real.dump(2)<<std::endl;
    }
}
