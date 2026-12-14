#pragma once
#include "Telemetry.h"
#include <cmath>

namespace Performance {
// Fixed storage, no actor references. Each scan advances a generation instead of clearing
// thousands of cells on a single game frame. X and Y use 5,000 Unreal unit squares.
class Density {
 public:
  Census values;

  void Reset() noexcept {
    if (++generation == 0) {
      generation = 1;
      for (auto& slot : buckets) slot.generation = 0;
    }
    values = {};
  }

  void Record(bool dino, bool turret, double x, double y) noexcept {
    if (dino) ++values.dinos;
    else ++values.structures;
    if (turret) ++values.turrets;
    if (!std::isfinite(x) || !std::isfinite(y) || std::abs(x) > 1e8 || std::abs(y) > 1e8) {
      ++values.unlocated;
      return;
    }
    const auto a = static_cast<int>(std::floor(x / 5000.0));
    const auto b = static_cast<int>(std::floor(y / 5000.0));
    auto hash = static_cast<unsigned>(a) * 2654435761u ^ static_cast<unsigned>(b) * 2246822519u;
    for (unsigned probe = 0; probe < 16; ++probe) {
      auto& item = buckets[(hash + probe) % buckets.size()];
      if (item.generation != generation) item = {generation, {a, b}};
      auto& cell = item.cell;
      if (cell.x != a || cell.y != b) continue;
      if (dino) ++cell.dinos;
      else ++cell.structures;
      if (turret) ++cell.turrets;
      Promote(cell);
      return;
    }
    values.truncated = true;
  }

 private:
  struct Bucket { unsigned generation{}; Cell cell; };
  std::array<Bucket, 32768> buckets{};
  unsigned generation{1};

  // Reserve half the ranking for dense dino areas even near very large buildings.
  void Promote(const Cell& cell) noexcept {
    auto& cells = values.cells;
    for (size_t i = 0; i < values.count; ++i) {
      if (cells[i].x == cell.x && cells[i].y == cell.y) {
        cells[i] = cell;
        return;
      }
    }
    if (values.count < cells.size()) {
      cells[values.count++] = cell;
      return;
    }
    const auto last = cells.end();
    auto least = std::min_element(cells.begin(), last,
        [](const Cell& a, const Cell& b) { return a.dinos < b.dinos; });
    if (cell.dinos > least->dinos) { *least = cell; return; }
    if (!cell.structures) return;
    // Protect the six highest dino counts. Only compare structures in the other slots.
    size_t best = cells.size();
    for (size_t i = 0; i < cells.size(); ++i) {
      if (cells[i].structures >= cell.structures ||
          (best < cells.size() && cells[i].structures >= cells[best].structures)) continue;
      if (cells[i].dinos && std::count_if(cells.begin(), last,
          [&](const Cell& v) { return v.dinos >= cells[i].dinos; }) <= 6) continue;
      best = i;
    }
    if (best < cells.size()) cells[best] = cell;
  }
};
}
