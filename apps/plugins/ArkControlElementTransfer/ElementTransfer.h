#pragma once
#include <string_view>

constexpr bool CanCarry(std::string_view name, bool blueprint, bool engram) {
  return !blueprint && !engram &&
         (name == "PrimalItemResource_Element_C" || name == "PrimalItemResource_ElementShard_C");
}

template<class Class, class Parent, class Name>
bool CanCarryClass(Class* type, bool blueprint, bool engram, Parent parent, Name name) {
  if (blueprint || engram) return false;
  for (; type; type = parent(type)) {
    if (CanCarry(name(type), false, false)) return true;
  }
  return false;
}
