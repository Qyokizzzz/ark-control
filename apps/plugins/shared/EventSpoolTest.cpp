#include "GameSupport.h"

#include <cstdio>
#include <fstream>
#include <stdexcept>

namespace ArkControl {
std::string Id() {
  static unsigned batch{};
  return std::to_string(++batch);
}

void LogStatus(std::string_view, std::string_view operation, bool) noexcept {
  std::fprintf(stderr, "Event spool: %.*s\n", static_cast<int>(operation.size()), operation.data());
}
}

int main() {
  using namespace ArkControl;
  const auto path = std::filesystem::current_path() / ("spool-test-" + std::to_string(GetCurrentProcessId()));
  if (!std::filesystem::create_directory(path)) return 1;
  constexpr Spool::Stream streams[] = {{"commands", 16}, {"presence", 16}};
  Spool::Start(path, streams, "EventSpoolTest");
  const auto first = Spool::Publish({{"stream", "commands"}, {"message", "test command"}}, true);
  const auto second = Spool::Publish({{"stream", "presence"}, {"message", "test join"}});
  Spool::Stop();
  if (!first || !second) return 2;

  const auto outbox = path / "outbox";
  for (const auto& stream : streams) {
    const auto directory = outbox / stream.name;
    const std::filesystem::directory_iterator files(directory);
    if (files == std::filesystem::directory_iterator{}) return 3;
    const auto batch = files->path();
    std::ifstream input(batch, std::ios::binary);
    const auto events = json::parse(input, nullptr, false);
    if (!events.is_array() || events.size() != 1 || events.front().value("stream", "") != stream.name)
      return 4;
    input.close();
    if (!std::filesystem::remove(batch) || !std::filesystem::remove(directory)) return 5;
  }
  return std::filesystem::remove(outbox) && std::filesystem::remove(path) ? 0 : 6;
}
