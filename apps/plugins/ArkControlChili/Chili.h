#pragma once
constexpr float CraftValue(int level, float base, float multiplier) {
  return base + (level > 1 ? level - 1 : 0) * 0.1f * multiplier;
}
