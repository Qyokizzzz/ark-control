#include "Guard.h"

namespace {
struct Module {
  const char* name;
  bool (*start)();
  void (*stop)();
};
constexpr Module modules[] = {
    {"c4", Guard::C4::Start, Guard::C4::Stop},
    {"loot", Guard::Loot::Start, Guard::Loot::Stop},
    {"armor", Guard::Armor::Start, Guard::Armor::Stop},
    {"ballistics", Guard::Ballistics::Start, Guard::Ballistics::Stop},
    {"weapons", Guard::Weapons::Start, Guard::Weapons::Stop},
    {"commands", Guard::PlayerCommands::Start, Guard::PlayerCommands::Stop},
    {"presence", Guard::PlayerPresence::Start, Guard::PlayerPresence::Stop},
};
bool running{};
}

extern "C" __declspec(dllexport) void Plugin_Init() {
  try {
    Guard::LoadConfig();
    Guard::Spool::Start();
    running = true;
  } catch (...) {
    Guard::Status("startup", false);
    return;
  }
  for (const auto& module : modules) {
    try {
      const auto enabled = module.start();
      Guard::Status(module.name, enabled);
      if (!enabled) module.stop();
    } catch (...) {
      Guard::Status(module.name, false);
      try { module.stop(); } catch (...) {}
    }
  }
}

extern "C" __declspec(dllexport) void Plugin_Unload() {
  if (!running) return;
  for (auto it = std::rbegin(modules); it != std::rend(modules); ++it) {
    try { it->stop(); } catch (...) { Guard::Status(it->name, false); }
  }
  Guard::Spool::Stop();
  running = false;
}
