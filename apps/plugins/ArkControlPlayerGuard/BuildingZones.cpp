#include "Guard.h"

#include <array>
#include <cmath>
#include <fstream>
#include <vector>

namespace Guard::BuildingZones {
namespace {
struct Zone {
  std::string name;
  std::array<double, 3> min;
  std::array<double, 3> max;
};
std::vector<Zone> zones;
std::optional<std::filesystem::file_time_type> loadedAt;
Clock::time_point nextRead;
}

bool Refresh() noexcept {
  const auto now = Clock::now();
  if (now < nextRead) return !zones.empty();
  nextRead = now + std::chrono::seconds(3);
  try {
    const auto path = ArkControl::SavedDirectory(L"ArkControlPlayerGuard") / L"building-zones.json";
    if (!std::filesystem::is_regular_file(path)) {
      zones.clear();
      loadedAt.reset();
      return false;
    }
    const auto modified = std::filesystem::last_write_time(path);
    if (loadedAt == modified) return !zones.empty();
    loadedAt = modified;
    if (std::filesystem::file_size(path) > 65536) return !zones.empty();
    std::ifstream file(path, std::ios::binary);
    const auto data = json::parse(file);
    if (!data.is_array() || data.size() > 100) return !zones.empty();
    std::vector<Zone> next;
    for (const auto& entry : data) {
      if (!entry.at("min").is_array() || entry.at("min").size() != 3 ||
          !entry.at("max").is_array() || entry.at("max").size() != 3) return !zones.empty();
      Zone zone{entry.at("name").get<std::string>(),
                entry.at("min").get<std::array<double, 3>>(),
                entry.at("max").get<std::array<double, 3>>()};
      if (zone.name.empty() || zone.name.size() > 320) return !zones.empty();
      for (size_t axis = 0; axis < zone.min.size(); ++axis)
        if (!std::isfinite(zone.min[axis]) || !std::isfinite(zone.max[axis]) ||
            zone.min[axis] > zone.max[axis]) return !zones.empty();
      next.push_back(std::move(zone));
    }
    zones.swap(next);
  } catch (...) {
    Status("building-zones-config", false);
  }
  return !zones.empty();
}

void Clear() noexcept {
  zones.clear();
  loadedAt.reset();
  nextRead = {};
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
