#include "Guard.h"
#include "../shared/ConfigWatcher.h"

#include <array>
#include <cmath>
#include <stdexcept>
#include <vector>

namespace Guard::BuildingZones {
namespace {
struct Zone {
  std::string name;
  std::array<double, 3> min;
  std::array<double, 3> max;
};
std::vector<Zone> zones;
ArkControl::ConfigWatcher<std::vector<Zone>> watcher;

std::vector<Zone> Parse(const std::optional<std::string>& text) {
  if (!text) return {};
  const auto data = json::parse(*text);
  if (!data.is_array() || data.size() > 100) throw std::runtime_error("Invalid zone list");
  std::vector<Zone> next;
  for (const auto& entry : data) {
    if (!entry.at("min").is_array() || entry.at("min").size() != 3 ||
        !entry.at("max").is_array() || entry.at("max").size() != 3) throw std::runtime_error("Invalid bounds");
    Zone zone{entry.at("name").get<std::string>(),
              entry.at("min").get<std::array<double, 3>>(),
              entry.at("max").get<std::array<double, 3>>()};
    if (zone.name.empty() || zone.name.size() > 320) throw std::runtime_error("Invalid name");
    for (size_t axis = 0; axis < zone.min.size(); ++axis)
      if (!std::isfinite(zone.min[axis]) || !std::isfinite(zone.max[axis]) ||
          zone.min[axis] > zone.max[axis]) throw std::runtime_error("Invalid range");
    next.push_back(std::move(zone));
  }
  return next;
}
}

void Start() {
  watcher.Start(ArkControl::SavedDirectory(L"ArkControlPlayerGuard") / L"building-zones.json",
      65536, &Parse, [] { Status("building-zones-config", false); });
}

bool Refresh() noexcept {
  if (auto next = watcher.Take()) zones.swap(*next);
  return !zones.empty();
}

void Clear() noexcept {
  watcher.Stop();
  zones.clear();
}

void Inspect(APrimalStructure* structure, AShooterPlayerController* player,
             const FVector& location) noexcept {
  if (zones.empty() || !structure || structure->IsPendingKillPending() || !player) return;
  try {
    if (!IsAuthority(structure)) return;
    const auto position = Vector(location);
    if (position.is_null()) return;
    for (const auto& zone : zones) {
      if (location.X < zone.min[0] || location.X > zone.max[0] ||
          location.Y < zone.min[1] || location.Y > zone.max[1] ||
          location.Z < zone.min[2] || location.Z > zone.max[2]) continue;
      json building{{"zone", zone.name}, {"position", position}, {"structure", ClassName(structure).substr(0, 120)}};
      auto* state = player->GetShooterPlayerState();
      if (state && !state->IsPendingKillPending() && state->IsInTribe()) {
        if (auto* tribe = state->MyTribeDataField(); tribe && tribe->TribeIDField() > 0)
          building["tribe"] = {{"id", tribe->TribeIDField()}, {"name", tribe->TribeNameField().Left(118).ToString()}};
      }
      Anomaly(player, "building-zone", {}, std::move(building));
      return;
    }
  } catch (...) {
    Status("building-zones-record", false);
  }
}
}
