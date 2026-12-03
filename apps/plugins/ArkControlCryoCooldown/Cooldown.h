#pragma once

#include <algorithm>
#include <cmath>
#include <optional>

namespace CryoCooldown {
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
