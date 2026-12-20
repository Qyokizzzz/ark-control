#pragma once
#include <string_view>

constexpr bool ChiliName(std::string_view name) {
  return name == "Buff_Soup_FocalChili_C" || name == "Buff_FocalChili_C";
}

constexpr float CraftValue(int level, float base, float multiplier) {
  // ASE's default player crafting stat is 100% before any levels.
  return (base > 0 ? base : 1.f) + (level > 1 ? level - 1 : 0) * 0.1f * multiplier;
}

class CraftOverride {
  float* current_ = nullptr;
  float* max_ = nullptr;
  float oldCurrent_ = 0;
  float oldMax_ = 0;
public:
  CraftOverride() = default;
  CraftOverride(const CraftOverride&) = delete;
  CraftOverride& operator=(const CraftOverride&) = delete;
  void Apply(float& current, float& maximum, float full) {
    current_ = &current;
    max_ = &maximum;
    oldCurrent_ = current;
    oldMax_ = maximum;
    current = maximum = full;
  }
  ~CraftOverride() {
    if (!current_) return;
    *current_ = oldCurrent_;
    *max_ = oldMax_;
  }
};
