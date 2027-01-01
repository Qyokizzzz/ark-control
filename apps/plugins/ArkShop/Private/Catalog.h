#pragma once
#include <json.hpp>
#include <algorithm>
#include <map>
#include <cmath>
#include <set>
#include <sstream>
#include <vector>

namespace ArkShop::Catalog {
using Json = nlohmann::json;
struct Listing {
    int number;
    Json::const_iterator item;
};

struct Tier {
    std::string name = "Default";
    double multiplier = 1;
    std::string Label() const {
        auto text = name;
        for (auto& c : text) if (c >= 'a' && c <= 'z') c -= 32;
        return text;
    }
};

inline Tier PlayerTier(const Json& config, const std::vector<std::string>& groups) {
    Tier tier;
    if (!config.contains("General") || !config.at("General").contains("Permissions")) return tier;
    const auto& tiers = config.at("General").at("Permissions");
    if (tiers.contains("Default")) tier.multiplier = tiers.at("Default").value("PriceMultiplier",1.0);
    for (const auto& key : groups) {
        if (key == "Default" || !tiers.contains(key)) continue;
        const double rate = tiers.at(key).value("PriceMultiplier",1.0);
        if (tier.name == "Default" || rate < tier.multiplier || (rate == tier.multiplier && key < tier.name))
            tier = {key,rate};
    }
    return tier;
}

inline int Rate(const Json& item, const Tier& tier) {
    const auto p = item.find("Permissions");
    const double rate = p != item.end() && p->is_object() ? p->value(tier.name,tier.multiplier) : tier.multiplier;
    return static_cast<int>(std::round(rate * 1000000));
}

inline int Price(const Json& item, const Tier& tier) {
    const auto base = item.at("Price").get<int>();
    return base <= 0 ? base : std::max(1,static_cast<int>((base * 1LL * Rate(item,tier) + 500000) / 1000000));
}

inline std::string Description(const Json& item, const Tier& tier) {
    auto name = item.value("Description","No description");
    const auto rate = Rate(item,tier);
    if (rate >= 1000000) return name;
    auto percent = std::to_string((1000000-rate)/10000.0);
    while (percent.back() == '0') percent.pop_back();
    if (percent.back() == '.') percent.pop_back();
    return name + " · " + tier.Label() + " " + percent + "%折扣";
}

inline bool Allowed(const Json& item, const std::vector<std::string>& groups, const Tier& tier = {}) {
    if (item.contains("Permissions") && item.at("Permissions").is_object())
        return item.at("Permissions").contains(tier.name);
    std::istringstream input(item.value("Permissions", ""));
    if (input.str().empty()) return true;
    std::string name;
    while (std::getline(input, name, ',')) {
        name.erase(0, name.find_first_not_of(" \t\r\n"));
        name.erase(name.find_last_not_of(" \t\r\n") + 1);
        if (std::find(groups.begin(), groups.end(), name) != groups.end()) return true;
    }
    return false;
}

inline bool ServiceAllowed(const Json& general, const Json& item,
                           const std::vector<std::string>& groups, bool kit) {
    if (item.contains("Permissions") && !item.at("Permissions").is_string()) return false;
    if (Allowed(item, groups)) return true;
    if (!kit || !general.value("StackKits", false) || !general.contains("Permissions")) return false;
    const auto& tiers = general.at("Permissions");
    const std::vector<std::string> ranks{"vip1","vip2","vip3","vip4","vip5","svip","ssvip","sssvip","god"};
    auto rank = [&](std::string key) {
        for (auto& c : key) if (c >= 'A' && c <= 'Z') c += 'a'-'A';
        return std::find(ranks.begin(), ranks.end(), key);
    };
    std::istringstream input(item.value("Permissions",""));
    std::string key;
    while (std::getline(input,key,',')) {
        key.erase(0,key.find_first_not_of(" \t\r\n"));
        key.erase(key.find_last_not_of(" \t\r\n")+1);
        if (!tiers.contains(key)) continue;
        for (const auto& group : groups)
            if (tiers.contains(group) && rank(group)!=ranks.end() && rank(group)>rank(key)) return true;
    }
    return false;
}

inline std::string Group(Json::const_iterator it) {
    return it->value("GroupId", it.key());
}

// Allocate legacy numbers before filtering so permissions never shift the index.
inline std::vector<Listing> Visible(const Json& items, const std::vector<std::string>& groups,
                                    const Tier& tier = {}, bool includeLocked = false) {
    std::map<std::string, Listing> rows;
    std::set<std::string> used;
    for (auto it = items.begin(); it != items.end(); ++it) {
        used.insert(it.key());
        const int number = it->value("ItemNumber", 0);
        if (number > 0) used.insert(std::to_string(number));
        auto& row = rows.try_emplace(Group(it), Listing{0, items.end()}).first->second;
        if (number > 0) row.number = number;
        const bool eligible = Allowed(*it, groups, tier);
        if (!eligible && !includeLocked) continue;
        if (row.item != items.end() && eligible != Allowed(*row.item, groups, tier)) {
            if (eligible) row.item = it;
            continue;
        }
        if (row.item == items.end() || Price(*it, tier) < Price(*row.item, tier))
            row.item = it;
    }
    std::vector<Listing> result;
    int next = 1;
    for (auto& [group, row] : rows) {
        if (!row.number) {
            while (used.contains(std::to_string(next))) ++next;
            row.number = next++;
        }
        if (row.item != items.end()) result.push_back(row);
    }
    std::sort(result.begin(), result.end(), [](auto& a, auto& b){ return a.number < b.number; });
    return result;
}

inline std::string Resolve(const Json& items, const std::vector<std::string>& groups, const std::string& id,
                           const Tier& tier = {}) {
    auto key = items.find(id);
    if (key != items.end() && !Allowed(*key, groups, tier)) return {};
    for (const auto& row : Visible(items, groups, tier)) {
        if (key != items.end() ? Group(row.item) == Group(key) : std::to_string(row.number) == id)
            return row.item.key();
    }
    return {};
}
}
