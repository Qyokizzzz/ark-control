#include "Writer.h"

#include <Windows.h>
#include <json.hpp>
#include <fstream>

namespace fs = std::filesystem;
using nlohmann::json;
using namespace Bridge;

int main() {
  const auto root = fs::current_path() / ("bridge-test-" + std::to_string(GetCurrentProcessId()));
  if (!fs::create_directory(root)) return 1;
  const auto events = root / "logs" / "events.jsonl";
  const auto players = root / "players" / "ArkControlPlayers.json";
  const auto instant = Clock::from_time_t(1704067200);
  {
    // A file in place of the log directory forces the first write to fail.
    std::ofstream blocked(events.parent_path());
    blocked.close();
    Writer writer(events, players);
    if (!writer.Publish(Event{21, "部落", "\"日志\"\n第二行", instant})) return 2;
    writer.Publish(Snapshot{instant, {{76512345678901234ULL, "旧", ""}}});
    for (int i = 0; i < 100 && !fs::exists(players); ++i)
      std::this_thread::sleep_for(std::chrono::milliseconds(50));
    if (!fs::exists(players)) return 3;
    for (size_t i = 1; i < Writer::eventLimit; ++i)
      if (!writer.Publish(Event{22, {}, std::to_string(i), instant})) return 4;
    if (writer.Publish(Event{23, {}, "full", instant})) return 5;
    if (!fs::remove(events.parent_path())) return 6;
    writer.Publish(Snapshot{instant, {{76512345678901234ULL, "中间", ""}}});
    writer.Publish(Snapshot{instant, {{76512345678901234ULL, "新", "192.0.2.5:1234"},
        {76512345678901235ULL, "name", ""}}});
  }
  {
    std::ifstream source(events, std::ios::binary);
    std::string line, prefix;
    size_t index = 0;
    while (std::getline(source, line)) {
      const auto event = json::parse(line);
      if (!index) {
        if (event.at("tribeId") != "21" || event.at("tribeName") != "部落" ||
            event.at("text") != "\"日志\"\n第二行" || event.at("occurredAt") != "2024-01-01T00:00:00Z")
          return 7;
        const auto id = event.at("sourceId").get<std::string>();
        prefix = id.substr(0, id.rfind(':') + 1);
      } else if (event.at("tribeName") != "22" || event.at("text") != std::to_string(index)) return 8;
      if (event.at("sourceId") != prefix + std::to_string(++index)) return 9;
    }
    if (index != Writer::eventLimit) return 10;
    std::ifstream file(players, std::ios::binary);
    auto snapshot = json::parse(file);
    auto& rows = snapshot.at("players");
    if (snapshot.at("sampledAt") != "2024-01-01T00:00:00Z" || rows.size() != 2 ||
        rows[0].at("name") != "新" || rows[0].at("steamId") != "76512345678901234" ||
        rows[0].at("ip") != "192.0.2.5" || rows[1].contains("ip")) return 11;
  }
  {
    Writer writer(events, players);
    if (writer.Publish(Event{21, {}, std::string(Writer::byteLimit + 1, 'x'), instant})) return 12;
  }
  if (!fs::remove(events) || !fs::remove(players) || !fs::remove(events.parent_path()) ||
      !fs::remove(players.parent_path()) || !fs::remove(root)) return 13;
  return 0;
}
