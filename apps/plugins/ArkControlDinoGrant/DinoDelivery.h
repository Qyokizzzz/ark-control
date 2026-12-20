#pragma once

// Never invoke DS after inventory insertion: even a missing receipt can mean delivery.
template <class PreparePod, class InsertPod, class Trap>
auto DeliverCreature(bool soul, PreparePod prepare, InsertPod insert, Trap trap) {
  if (soul || !prepare()) return trap();
  return insert();
}

enum class TrapOutcome { Delivered, KeepNearby, Uncertain };

constexpr TrapOutcome VerifyTrap(bool removed, bool sameInventory, long long before, long long after) {
  if (!sameInventory) return TrapOutcome::Uncertain;
  if (removed && after > before) return TrapOutcome::Delivered;
  if (!removed && after == before) return TrapOutcome::KeepNearby;
  return TrapOutcome::Uncertain;
}
