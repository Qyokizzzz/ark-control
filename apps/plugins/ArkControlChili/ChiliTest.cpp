#include "Chili.h"
static_assert(CraftValue(1, 1, 1) == 1);
static_assert(CraftValue(100, 1, 1) > 10.899f && CraftValue(100, 1, 1) < 10.901f);
static_assert(CraftValue(51, 1, 2) == 11);
static_assert(CraftValue(100, 1, 0) == 1);
static_assert(ChiliName("Buff_FocalChili_C") && ChiliName("Buff_Soup_FocalChili_C"));
static_assert(!ChiliName("Buff_Soup_LazarusChowder_C"));
static_assert(CraftValue(100, 0, 1) == CraftValue(100, 1, 1));
int main() {
  float current = 2.5f, maximum = 3.f;
  const float full = CraftValue(100, 1, 1);
  {
    CraftOverride request;
    request.Apply(current, maximum, full);
    if (current != full || maximum != full) return 1;
    {
      CraftOverride queue;
      queue.Apply(current, maximum, full);
    }
    if (current != full || maximum != full) return 2;
  }
  return (current == 2.5f && maximum == 3.f) ? 0 : 3;
}
