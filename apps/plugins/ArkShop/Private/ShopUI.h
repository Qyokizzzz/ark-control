#pragma once
#include "Catalog.h"
#include <charconv>

namespace ArkShop::ShopUI {
using Catalog::Json;
struct Query {
    int requestId = 0;
    int page = 1;
    int pageSize = 12;
    std::string resourceType;
    std::string keyword;
};

inline std::string Fold(std::string value) {
    for (char& c : value)
        if (c >= 'A' && c <= 'Z') c += 'a' - 'A';
    return value;
}

inline std::string IconField(const Json& source, const char* key) {
    const auto field = source.find(key);
    if (field == source.end() || !field->is_string()) return {};
    const auto& value = field->get_ref<const std::string&>();
    const auto begin = value.find_first_not_of(" \t\r\n");
    if (begin == std::string::npos) return {};
    auto path = value.substr(begin, value.find_last_not_of(" \t\r\n") - begin + 1);
    return Fold(path) == "none" ? std::string{} : path;
}

inline std::string ProductBlueprint(const Json& product) {
    const auto items = product.find("Items");
    if (items != product.end() && items->is_array() && !items->empty()) {
        auto first = IconField(items->front(), "Blueprint");
        if (!first.empty()) return first;
    }
    return IconField(product, "Blueprint");
}

inline std::string CustomIcon(const Json& product) {
    for (const auto key : {"ProductIcon", "Icon", "Image"}) {
        auto path = IconField(product, key);
        if (!path.empty()) return path;
    }
    return {};
}

inline std::string VipLabel(const std::vector<std::string>& groups) {
    int highest = 0;
    for (const auto& group : groups) {
        const auto name = Fold(group);
        if (name == "svip") return "SVIP";
        if (!name.starts_with("vip")) continue;
        int rank = 0;
        const auto end = name.data() + name.size();
        const auto parsed = std::from_chars(name.data()+3, end, rank);
        if (parsed.ec == std::errc{} && parsed.ptr == end && rank > highest) highest = rank;
    }
    return highest ? "VIP " + std::to_string(highest) : "普通玩家";
}

// Only pass groups and balance obtained from the server for the requesting player.
inline Json BuildListings(const Json& config, const Query& q, const std::vector<std::string>& groups, int coins, bool full) {
    const auto& items = config.at("ShopItems");
    const auto tier = Catalog::PlayerTier(config,groups);
    auto rows = Catalog::Visible(items, groups, tier, true);
    const auto keyword = Fold(q.keyword);
    std::erase_if(rows, [&](const Catalog::Listing& row) {
        const auto& item = *row.item;
        if (!q.resourceType.empty() && item.value("ResourceType",item.value("resourceType","")) != q.resourceType) return true;
        return !keyword.empty() && std::to_string(row.number) != keyword &&
            Fold(row.item.key()).find(keyword) == std::string::npos &&
            Fold(item.value("Description","")).find(keyword) == std::string::npos;
    });

    const int total = static_cast<int>(rows.size());
    const int size = full ? std::max(1,total) : std::clamp(q.pageSize, 1, 12);
    const int pages = (total + size - 1) / size;
    const int page = std::clamp(q.page, 1, std::max(1, pages));
    const int start = (page - 1) * size;
    Json products = Json::array();
    for (int i = start; i < std::min(total, start + size); ++i) {
        const auto& [id, it] = rows[i];
        const int price = Catalog::Price(*it,tier);
        const auto group = Catalog::Group(it);
        const auto base = items.find(group);
        int discount = (1000000-Catalog::Rate(*it,tier)+5000)/10000;
        if (!config.at("General").contains("Permissions") && base != items.end() && Catalog::Group(base) == group && base->value("Permissions","").empty()) {
            const int regular = base->at("Price");
            if (regular > price && price >= 0)
                discount = static_cast<int>(((regular-price)*100LL + regular/2) / regular);
        }
        auto name = it->value("Description",it.key());
        const auto suffix = Fold(name).rfind(" · ");
        if (discount && suffix != std::string::npos && name.ends_with("%折扣"))
            name.resize(suffix);
        products.push_back({{"productKey",it.key()},{"productId",id},{"productName",name},
            {"canBuy",Catalog::Allowed(*it, groups, tier)},
            {"productPrice",price},{"productDiscount",discount},{"resourceType",it->value("ResourceType",it->value("resourceType",""))},
            {"blueprint",ProductBlueprint(*it)},{"productIcon",CustomIcon(*it)}});
    }
    return {{"requestId",q.requestId},{"page",page},{"pageSize",size},{"total",total},{"totalPages",pages},
            {"vipLevel",tier.name=="Default" ? VipLabel(groups) : tier.Label()},{"coins",coins},{"products",std::move(products)}};
}

inline Json Page(const Json& config, const Query& q, const std::vector<std::string>& groups, int coins) {
    return BuildListings(config,q,groups,coins,false);
}

inline Json Categories(const Json& config) {
    Json result = Json::array({{{"resourceType",""},{"description","全部商品"}}});
    for (const auto& row : config.at("General").value("ResourceTypes",config.at("General").value("resourceTypes",Json::array()))) {
        const auto type = row.value("ResourceType",row.value("resourceType",""));
        if (!type.empty()) result.push_back({{"resourceType",type},{"description",row.value("Description",row.value("description",type))}});
    }
    return result;
}

inline void AppendTabs(Json& snapshot, const Json& config, const std::vector<std::string>& groups) {
    Json categories = Json::array();
    for (const auto& [id,label] : {std::pair{"@tab:gold","金币商城"}, {"@tab:kit","礼包"}, {"@tab:sell","回收"}})
        categories.push_back({{"resourceType",id},{"description",label}});
    for (const auto& category : snapshot.at("categories")) categories.push_back(category);
    snapshot["categories"] = std::move(categories);
    for (bool kit : {true,false}) {
        const auto section = config.find(kit ? "Kits" : "SellItems");
        if (section == config.end() || !section->is_object()) continue;
        const std::string tab = kit ? "@tab:kit" : "@tab:sell";
        for (auto it = section->begin(); it != section->end(); ++it) {
            if (!it->is_object() || it.key().empty() || it.key().size()>118) continue;
            if (kit ? it->value("OnlyFromSpawn",false) : it->value("Type","")!="item") continue;
            const int price = kit ? 1 : it->value("Price",0);
            if (price<=0) continue;
            snapshot["products"].push_back({
                {"productKey",tab+":"+it.key()}, {"productId",0},
                {"productName",it->value("Description",it.key())}, {"resourceType",tab},
                {"productPrice",price},{"productDiscount",0},
                {"canBuy",Catalog::ServiceAllowed(config.at("General"),*it,groups,kit)},
                {"blueprint",ProductBlueprint(*it)},{"productIcon",CustomIcon(*it)}});
        }
    }
    snapshot["total"] = snapshot.at("products").size();
}

inline Json Snapshot(const Json& config, const std::vector<std::string>& groups, int coins) {
    auto result = BuildListings(config,{},groups,coins,true);
    result.erase("page");
    result.erase("pageSize");
    result.erase("totalPages");
    result.erase("requestId");
    result["categories"] = Categories(config);
    return result;
}
}
