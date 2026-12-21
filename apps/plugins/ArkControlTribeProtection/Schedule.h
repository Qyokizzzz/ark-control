#pragma once
#include <cstdint>
#include <span>

namespace Protection {
struct Rule {
  int tribe; // zero means all registered tribes
  int days; // Monday is bit 0. Zero indicates an absolute interval.
  std::int64_t start, end;

  bool Active(std::int64_t now) const {
    if (!days) return start <= now && now < end;
    const auto local = now + 8 * 3600;
    const auto day = (local / 86400 + 3) % 7;
    const auto time = local % 86400;
    if (start < end) return (days & (1 << day)) && start <= time && time < end;
    return ((days & (1 << day)) && time >= start) ||
           ((days & (1 << ((day + 6) % 7))) && time < end);
  }
};
template<class IsTribe>
bool Protected(std::span<const Rule> rules, int team, std::int64_t now, IsTribe registered) {
  if (team <= 0) return false;
  bool global = false;
  for (const auto& rule : rules) {
    if (rule.tribe && rule.tribe != team) continue;
    if (!rule.Active(now)) continue;
    if (rule.tribe) return true;
    global = true;
  }
  return global && registered(team);
}
}
