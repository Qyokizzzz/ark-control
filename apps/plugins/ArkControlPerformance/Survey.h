#pragma once
#include "SurveyWorker.h"
#include <cstdio>
#include <limits>

namespace Performance {
// Only called on the game thread. Borrow the current array anew each frame; never
// retain engine objects or copy the entire world into a TArray.
class Survey {
 public:
  void Reset() noexcept {
    discard = true;
    cursor = 0;
    last.reset();
    next = {};
  }
  void Step(bool pause, SurveyBudget& budget) noexcept {
    if (disabled || !worker.Idle()) return;
    if (auto result = worker.Take(); result && !discard) last = result;
    const auto now = Clock::now();
    if (now < next) return;
    // Drop partial scans across a long battle. Never catch up missed work in one frame.
    if (cursor && now - lastSlice > std::chrono::seconds(30)) cursor = 0;
    if (pause) { budget.Deferred(); return; }
    lastSlice = now;
    try {
      if (!initialized) Initialize();
      if (disabled) return;
      auto* world = ArkApi::GetApiUtils().GetWorld();
      if (!world) { Reset(); return; }
      auto* list = GetNativePointerField<TArray<AActor*>*>(world, "UWorld.NetworkActors");
      if (list->Num() < 0 || list->Num() > 4000000 || (list->Num() && !list->GetData())) {
        Disable(); return;
      }
      const auto begin = Clock::now();
      if (!cursor) {
        discard = false;
        start = begin;
        end = list->Num();
      }
      end = std::min(end, static_cast<int>(list->Num()));
      worker.Begin(cursor == 0);
      const auto limit = std::min(end, cursor + SurveyWorker::capacity);
      while (cursor < limit) {
        auto* actor = (*list)[cursor++];
        if (actor) Visit(actor);
        if ((cursor & 15) == 0 && Clock::now() - begin >= std::chrono::microseconds(300)) break;
      }
      worker.Submit(cursor, cursor >= end, start);
      if (cursor < end) return;
      next = Clock::now() + std::chrono::seconds(5);
      cursor = 0;
    } catch (...) { Disable(); }
  }
  std::optional<Census> Latest(std::int64_t now) const noexcept {
    if (!last || last->finishedAtMs > now || now - last->finishedAtMs > 60000) return {};
    return last;
  }

 private:
  void Disable() noexcept {
    disabled = true;
    last.reset();
    std::fputs("[ArkControlPerformance] Actor survey unavailable on this build.\n", stderr);
  }
  void Initialize() {
    for (const auto* required : {"UWorld.NetworkActors", "AActor.RootComponent",
        "USceneComponent.ComponentToWorld", "AActor.IsPendingKillPending", "UObjectBaseUtility.IsA",
        "APrimalDinoCharacter.GetPrivateStaticClass", "APrimalStructure.GetPrivateStaticClass",
        "APrimalStructureTurret.GetPrivateStaticClass"}) {
      if (!GetAddress(nullptr, required)) { Disable(); return; }
    }
    const auto stasis = GetBitField(static_cast<const void*>(nullptr), "AActor.bStasised");
    if (!stasis.offset || stasis.num_bits != 1) { Disable(); return; }
    initialized = true;
  }
  void Visit(AActor* actor) {
    if (actor->IsPendingKillPending() || actor->bStasised()()) return;
    const bool dino = actor->IsA(APrimalDinoCharacter::GetPrivateStaticClass());
    if (!dino && !actor->IsA(APrimalStructure::GetPrivateStaticClass())) return;
    const bool turret = !dino && actor->IsA(APrimalStructureTurret::GetPrivateStaticClass());
    const auto* root = actor->RootComponentField();
    float xyz[3]{std::numeric_limits<float>::quiet_NaN()};
    if (root) {
      auto* transform = GetNativePointerField<const FTransform*>(root, "USceneComponent.ComponentToWorld");
      std::memcpy(xyz, &transform->Translation, sizeof(xyz));
    }
    worker.Add(dino, turret, xyz[0], xyz[1]);
  }

  SurveyWorker worker;
  bool discard{};
  Clock::time_point start{}, next{}, lastSlice{};
  std::optional<Census> last;
  int cursor{}, end{};
  bool initialized{}, disabled{};
};
}
