#include "Cooldown.h"

#include <limits>

int main() {
  using CryoCooldown::Shorten;

  const auto first = Shorten(300.f, 300.f, 60);
  if (first.visible != 60.f || first.saved != 60.f) return 1;

  const auto inProgress = Shorten(31.f, 31.f, 60);
  if (inProgress.visible || inProgress.saved) return 2;

  const auto staleSavedTime = Shorten(31.f, 300.f, 60);
  if (staleSavedTime.visible || staleSavedTime.saved != 31.f) return 3;

  const auto noSaveData = Shorten(299.f, std::nullopt, 60);
  if (noSaveData.visible != 60.f || noSaveData.saved) return 4;

  if (Shorten(0.f, 300.f, 60).saved ||
      Shorten(std::numeric_limits<float>::quiet_NaN(), 300.f, 60).saved ||
      Shorten(300.f, 300.f, 0).visible ||
      Shorten(300.f, 300.f, 301).visible)
    return 5;

  if (Shorten(300.f, 300.f, 300).visible) return 6;
  if (Shorten(27.f, 60.f, 60).saved != 27.f) return 7;
  using namespace CryoCooldown;
  static_assert(Supported(vanillaClassName, vanillaPackage));
  static_assert(Supported("Buff_CryoCooldown_Child_Fusion_C",
                          "/Game/Mods/Fusion_Kav/Buffs/Buff_CryoCooldown_Child_Fusion"));
  static_assert(!Supported(fusionClassName, vanillaPackage));
  static_assert(!Supported(fusionClassName, "/Game/Mods/Other/Buffs/Buff_CryoCooldown_Child_Fusion"));
  static_assert(!Supported("Buff_SetHealthUncryo_Fusion_C", fusionPackage));
  const auto fusion = Shorten(280.f, 280.f, 60);
  if (fusion.visible != 60.f || fusion.saved != 60.f) return 8;
  if (Shorten(45.f, 45.f, 60).visible) return 9;
  return 0;
}
