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
        auto blueprint = it->value("Blueprint","");
        if (blueprint.empty() && it->contains("Items") && it->at("Items").is_array() && !it->at("Items").empty())
            blueprint = it->at("Items").at(0).value("Blueprint","");
        products.push_back({{"productKey",it.key()},{"productId",id},{"productName",name},
            {"canBuy",Catalog::Allowed(*it, groups, tier)},
            {"productPrice",price},{"productDiscount",discount},{"resourceType",it->value("ResourceType",it->value("resourceType",""))},
            {"blueprint",blueprint}});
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
