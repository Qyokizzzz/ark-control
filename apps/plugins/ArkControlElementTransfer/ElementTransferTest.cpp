#include "ElementTransfer.h"
static_assert(CanCarry("PrimalItemResource_Element_C", false, false));
static_assert(CanCarry("PrimalItemResource_ElementShard_C", false, false));
static_assert(!CanCarry("PrimalItemResource_ElementDust_C", false, false));
static_assert(!CanCarry("PrimalItemResource_ElementOre_C", false, false));
static_assert(!CanCarry("PrimalItemResource_Element_C", true, false));
static_assert(!CanCarry("PrimalItemResource_ElementShard_C", false, true));
int main() {
  struct Type { const char* name; Type* parent; };
  Type element{"PrimalItemResource_Element_C", nullptr};
  Type stack{"StackMod_Element_C", &element};
  Type unrelated{"StackMod_Element_C", nullptr};
  auto eligible = [](Type* type, bool blueprint = false) {
    return CanCarryClass(type, blueprint, false, [](auto* t){ return t->parent; },
                         [](auto* t){ return t->name; });
  };
  return eligible(&stack) && !eligible(&unrelated) && !eligible(&stack, true) ? 0 : 1;
}
