#pragma once

#include <algorithm>
#include <cmath>
#include <optional>
#include <string_view>

namespace CryoCooldown {
constexpr auto vanillaClassName = "Buff_CryoCooldown_C";
constexpr auto vanillaPackage = "/Game/Extinction/CoreBlueprints/Buffs/Buff_CryoCooldown";
constexpr auto fusionClassName = "Buff_CryoCooldown_Child_Fusion_C";
constexpr auto fusionPackage = "/Game/Mods/Fusion_Kav/Buffs/Buff_CryoCooldown_Child_Fusion";

constexpr bool Supported(std::string_view name, std::string_view package) {
  return (name == vanillaClassName && package == vanillaPackage) ||
         (name == fusionClassName && package == fusionPackage);
}

constexpr int defaultSeconds = 60;
constexpr int vanillaSeconds = 300;

constexpr bool ValidDuration(int seconds) {
  return seconds >= 1 && seconds <= vanillaSeconds;
}

struct Adjustment {
  std::optional<float> visible;
  std::optional<float> saved;
};

inline Adjustment Shorten(float visible, std::optional<float> saved, int limit) {
  if (!ValidDuration(limit) || !std::isfinite(visible) || visible <= 0.f) return {};

  const float cap = static_cast<float>(limit);
  const float remaining = std::min(visible, cap);
  Adjustment result;
  if (visible > cap) result.visible = remaining;
  if (saved && std::isfinite(*saved) && *saved > remaining) result.saved = remaining;
  return result;
}
} // namespace CryoCooldown
