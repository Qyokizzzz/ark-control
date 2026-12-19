#pragma once
#include <string_view>

constexpr bool CanCarry(std::string_view name, bool blueprint, bool engram) {
  return !blueprint && !engram &&
         (name == "PrimalItemResource_Element_C" || name == "PrimalItemResource_ElementShard_C");
}
