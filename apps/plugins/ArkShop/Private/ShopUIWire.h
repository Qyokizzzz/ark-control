#pragma once

#include "ShopUI.h"
#include "ShopDinoIcons.h"
#include <stdexcept>
#include <string_view>

namespace ArkShop::ShopUI {

// Each chunk contains complete records. The receiver can parse it immediately
// and commit the staged catalog only after receiving every numbered chunk.
inline constexpr std::size_t CatalogChunkBytes = 1024;
inline constexpr char CatalogRecordSeparator = '~';

inline void AppendCatalogField(std::string& line, std::string_view field) {
    line += '|';
    for (const auto ch : field) {
        switch (ch) {
        case '%': line += "%25"; break;
        case '|': line += "%7C"; break;
        case CatalogRecordSeparator: line += "%7E"; break;
        case '\r':
        case '\n': line += ' '; break;
        default: line += ch;
        }
    }
}

inline std::vector<std::string> CatalogChunks(const Json& snapshot) {
    std::vector<std::string> chunks(1);
    const auto append = [&](const std::string& record) {
        if (record.size() + 1 > CatalogChunkBytes)
            throw std::length_error("ArkShop catalog record exceeds chunk limit");
        if (chunks.back().size() + record.size() + 1 > CatalogChunkBytes)
            chunks.emplace_back();
        chunks.back() += record;
        chunks.back() += CatalogRecordSeparator;
    };

    std::string header = "H";
    AppendCatalogField(header, snapshot.at("coins").dump());
    AppendCatalogField(header, snapshot.at("vipLevel").get_ref<const std::string&>());
    AppendCatalogField(header, snapshot.at("total").dump());
    append(header);
    for (const auto& category : snapshot.at("categories")) {
        std::string record = "C";
        AppendCatalogField(record, category.at("resourceType").get_ref<const std::string&>());
        AppendCatalogField(record, category.at("description").get_ref<const std::string&>());
        append(record);
    }
    for (const auto& product : snapshot.at("products")) {
        std::string record = "P";
        AppendCatalogField(record, product.at("productKey").get_ref<const std::string&>());
        AppendCatalogField(record, product.at("productId").dump());
        AppendCatalogField(record, product.at("productName").get_ref<const std::string&>());
        // Only positive prices can be sold. Reserve -1 for locked cards in the existing wire format.
        AppendCatalogField(record, product.at("canBuy").get<bool>() ? product.at("productPrice").dump() : "-1");
        AppendCatalogField(record, product.at("productDiscount").dump());
        const auto& category = product.at("resourceType").get_ref<const std::string&>();
        AppendCatalogField(record, category);
        const auto& blueprint = product.at("blueprint").get_ref<const std::string&>();
        const auto portrait = DinoPortrait(blueprint);
        if (blueprint.empty() && Fold(category) == "unlock")
            AppendCatalogField(record, "@/Game/PrimalEarth/UI/Textures/IconUnlocked.IconUnlocked");
        else
            AppendCatalogField(record, portrait.empty() ? blueprint : portrait);
        // Preserve the original blueprint column. Optional artwork must never break the catalog.
        const auto icon = product.value("productIcon", "");
        if (!icon.empty() && icon.size() < CatalogChunkBytes) {
            const auto original = record.size();
            AppendCatalogField(record, icon);
            if (record.size() + 1 > CatalogChunkBytes) record.resize(original);
        }
        append(record);
    }
    return chunks;
}

} // namespace ArkShop::ShopUI
