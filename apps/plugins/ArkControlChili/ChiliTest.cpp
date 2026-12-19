#include "Chili.h"
static_assert(CraftValue(1, 1, 1) == 1);
static_assert(CraftValue(100, 1, 1) > 10.899f && CraftValue(100, 1, 1) < 10.901f);
static_assert(CraftValue(51, 1, 2) == 11);
static_assert(CraftValue(100, 1, 0) == 1);
int main() {}
