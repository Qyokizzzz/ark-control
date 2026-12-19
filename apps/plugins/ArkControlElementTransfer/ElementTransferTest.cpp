#include "ElementTransfer.h"
static_assert(CanCarry("PrimalItemResource_Element_C", false, false));
static_assert(CanCarry("PrimalItemResource_ElementShard_C", false, false));
static_assert(!CanCarry("PrimalItemResource_ElementDust_C", false, false));
static_assert(!CanCarry("PrimalItemResource_ElementOre_C", false, false));
static_assert(!CanCarry("PrimalItemResource_Element_C", true, false));
static_assert(!CanCarry("PrimalItemResource_ElementShard_C", false, true));
int main() {}
