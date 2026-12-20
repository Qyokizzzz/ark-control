#pragma once
#include <json.hpp>
#include <algorithm>
#include <map>
#include <set>
#include <sstream>
#include <vector>

namespace ArkShop::Catalog {
using Json = nlohmann::json;
struct Listing {
    int number;
    Json::const_iterator item;
};

inline bool Allowed(const Json& item, const std::vector<std::string>& groups) {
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

inline std::string Group(Json::const_iterator it) {
    return it->value("GroupId", it.key());
}

// Allocate legacy numbers before filtering so permissions never shift the index.
inline std::vector<Listing> Visible(const Json& items, const std::vector<std::string>& groups) {
    std::map<std::string, Listing> rows;
    std::set<std::string> used;
    for (auto it = items.begin(); it != items.end(); ++it) {
        used.insert(it.key());
        const int number = it->value("ItemNumber", 0);
        if (number > 0) used.insert(std::to_string(number));
        auto& row = rows.try_emplace(Group(it), Listing{0, items.end()}).first->second;
        if (number > 0) row.number = number;
        if (!Allowed(*it, groups)) continue;
        if (row.item == items.end() || it->at("Price") < row.item->at("Price"))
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

inline std::string Resolve(const Json& items, const std::vector<std::string>& groups, const std::string& id) {
    auto key = items.find(id);
    if (key != items.end() && !Allowed(*key, groups)) return {};
    for (const auto& row : Visible(items, groups)) {
        if (key != items.end() ? Group(row.item) == Group(key) : std::to_string(row.number) == id)
            return row.item.key();
    }
    return {};
}
}
