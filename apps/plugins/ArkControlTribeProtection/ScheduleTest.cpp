#include "Schedule.h"
using Protection::Rule;
int main() {
  constexpr auto monday = 4 * 86400 - 28800; // 1970-01-05 00:00 Beijing
  Rule weekdays{0, 31, 0, 86400};
  if (weekdays.Active(monday-1) || !weekdays.Active(monday) ||
      !weekdays.Active(monday+5*86400-1) || weekdays.Active(monday+5*86400)) return 1;
  Rule overnight{1, 64, 82800, 5};
  if (!overnight.Active(monday-3600) || !overnight.Active(monday+4) ||
      overnight.Active(monday+5) || overnight.Active(monday-3601)) return 2;
  Rule once{1, 0, monday, monday+1};
  if (once.Active(monday-1) || !once.Active(monday) || once.Active(monday+1) ||
      once.Active(monday+604800)) return 3;
  const auto registered = [](int id) { return id == 2; };
  Rule rules[]{once, weekdays};
  if (!Protection::Protected(rules, 1, monday, registered) ||
      !Protection::Protected(rules, 2, monday, registered) ||
      Protection::Protected(rules, 0, monday, registered) ||
      Protection::Protected(rules, 3, monday, registered) ||
      Protection::Protected(rules, 1, monday+1, registered) ||
      Protection::Protected(rules, 2, monday+5*86400, registered)) return 4;
  if (Protection::Protected(std::span(&once, 1), 2, monday, registered)) return 5;
}
