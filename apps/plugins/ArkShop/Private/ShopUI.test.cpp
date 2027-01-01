#include "ShopUI.h"
#include "ShopUIWire.h"
#include "ShopBridgeMarker.h"
#include <fstream>
#include <iostream>
using namespace ArkShop::ShopUI;
int main(int argc, char** argv) {
    const auto marker = std::filesystem::path("ShopUITest-marker.tmp");
    if (std::filesystem::exists(marker) || BridgeMarkerEnabled(marker)) return 101;
    for (const auto* value : {"true", "true\r\n", "\xEF\xBB\xBFtrue"}) {
        std::ofstream(marker) << value;
        if (!BridgeMarkerEnabled(marker)) return 102;
    }
    for (const auto* value : {"false", "0", "7803", "", "unknown", "true false"}) {
        std::ofstream(marker) << value;
        if (BridgeMarkerEnabled(marker)) return 103;
    }
    std::filesystem::remove(marker);
    if (BridgeMarkerEnabled(marker)) return 104;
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
    const auto locked = Snapshot(config, {"Default"}, 100);
    if (locked["products"].size()!=2 || locked["products"][0]["canBuy"]!=false ||
        locked["products"][1]["canBuy"]!=true ||
        CatalogChunks(locked).front().find("|-1|")==std::string::npos ||
        !ArkShop::Catalog::Resolve(config["ShopItems"], {"Default"}, "gun").empty()) return 12;
    if (Snapshot(config, {"god"}, 100)["products"][0]["canBuy"]!=true) return 13;
    auto page=Page(config,{},{"god"},0);
    if (page["vipLevel"]!="GOD" || page["products"][0]["productPrice"]!=100 ||
        page["products"][1]["productPrice"]!=6 || page["products"][1]["productDiscount"]!=50) return 6;
    for(int i=3;i<=25;++i)
        config["ShopItems"][std::to_string(i)]={{"ItemNumber",i},{"Price",20},{"Description","test"}};
    auto snapshot=Snapshot(config,{"god"},34);
    if(snapshot["products"].size()!=25 || snapshot["categories"]!=Categories(config) ||
       snapshot["products"][1]["productPrice"]!=6 || snapshot.contains("page")) return 8;
    snapshot["products"][0]["productName"] = "name|with%\r\n~separator";
    const auto chunks = CatalogChunks(snapshot);
    auto tabs = snapshot;
    auto services = Json::parse(R"({"Kits":{"daily":{"DefaultAmount":1},"spawn":{"OnlyFromSpawn":true}},"SellItems":{"ore":{"Type":"item","Amount":10,"Price":25}}})");
    services["General"] = Json::parse(R"({"StackKits":true,"Permissions":{"vip1":{},"vip2":{}}})");
    services["Kits"]["daily"]["Permissions"]="vip1";
    AppendTabs(tabs, services, {"vip2"});
    if (!tabs["products"][25]["canBuy"].get<bool>() ||
        ArkShop::Catalog::ServiceAllowed(services["General"],services["Kits"]["daily"],{"Default"},true) ||
        ArkShop::Catalog::ServiceAllowed(services["General"],services["Kits"]["daily"],{"vip2"},false)) return 113;
    if (tabs["total"] != 27 || tabs["products"][25]["productKey"] != "@tab:kit:daily" ||
        tabs["products"][26]["productKey"] != "@tab:sell:ore" ||
        tabs["products"][26]["productPrice"] != 25 ||
        tabs["categories"][0]["description"] != "金币商城" ||
        tabs["categories"][1]["resourceType"] != "@tab:kit" ||
        tabs["categories"][2]["resourceType"] != "@tab:sell") return 111;
    if (CatalogChunks(tabs).front().find("C|@tab:gold|金币商城~C|@tab:kit|礼包~C|@tab:sell|回收~") == std::string::npos) return 112;
    auto unlock = snapshot;
    auto& entry = unlock["products"][0];
    entry["resourceType"] = "unlock";
    entry["blueprint"] = "";
    entry["productIcon"] = "custom";
    if (CatalogChunks(unlock).front().find("|unlock|@/Game/PrimalEarth/UI/Textures/IconUnlocked.IconUnlocked|custom~") == std::string::npos) return 110;
    auto decorated = config;
    auto& gun = decorated["ShopItems"]["gun"];
    gun["Blueprint"] = "parent";
    gun["Items"] = Json::parse(R"([{"Blueprint":"first"},{"Blueprint":"second"}])");
    gun["ProductIcon"] = " None ";
    gun["Icon"] = " custom|icon ";
    if (CatalogChunks(Snapshot(decorated,{"god"},34)).front().find("|first|custom%7Cicon~") == std::string::npos) return 105;
    gun["Icon"] = std::string(900, '%');
    if (CatalogChunks(Snapshot(decorated,{"god"},34)).front().find("|first~") == std::string::npos) return 106;
    if (ProductBlueprint(Json{{"Type","dino"},{"Blueprint","Rex"}}) != "Rex") return 107;
    if (DinoPortrait("Blueprint'/Game/PrimalEarth/Dinos/Dodo/Dodo_Character_BP.Dodo_Character_BP'") !=
        "@/Game/PrimalEarth/UI/Empty_DodoHead_Icon.Empty_DodoHead_Icon") return 108;
    if (DinoPortrait("BionicRex_Character_BP_C") != DinoPortrait("Rex_Character_BP") ||
        !DinoPortrait("PrimalItemResource_Metal").empty()) return 109;
    if (chunks.front().find("H|34|GOD|25~") != 0 ||
        chunks.front().find("name%7Cwith%25  %7Eseparator") == std::string::npos) return 9;
    std::size_t records = 0;
    for (const auto& chunk : chunks) {
        if (chunk.empty() || chunk.size() > CatalogChunkBytes || chunk.back() != CatalogRecordSeparator) return 10;
        records += std::count(chunk.begin(), chunk.end(), CatalogRecordSeparator);
    }
    if (records != snapshot["products"].size() + snapshot["categories"].size() + 1) return 11;
    if (argc==2) {
        std::ifstream(argv[1]) >> config;
        const std::vector<std::string> groups{"Default","vip2","vip3","vip4","vip5","svip"};
        auto all=Snapshot(config,groups,128600);
        AppendTabs(all, config, groups);
        std::cout<<all["products"].size()<<" products, "<<all.dump().size()<<" bytes"<<std::endl;
        const auto packets = CatalogChunks(all);
        std::cout << packets.size() << " catalog chunks" << std::endl;
        auto real=Page(config,{1,1,100,"weapon","霰弹枪"},groups,128600);
        if(real.at("total")==0 || real.at("pageSize")!=12) return 6;
        const auto tier = ArkShop::Catalog::PlayerTier(config, groups);
        for(const auto& p:real.at("products")) {
            const auto key = p.at("productKey").get<std::string>();
            const auto expected = p.at("canBuy").get<bool>() ? key : std::string{};
            if(ArkShop::Catalog::Resolve(config.at("ShopItems"),groups,key,tier)!=expected)return 7;
        }
        std::cout<<real.dump(2)<<std::endl;
    }
}
