#include "Orders.h"
#include <Windows.h>
#include <fstream>

using namespace Shop;
using namespace std::chrono_literals;
namespace fs = std::filesystem;

namespace {
constexpr std::uint64_t steam = 76512345678901234ULL;
template<class Check> bool Wait(Check check) {
  for (int i = 0; i < 120; ++i) {
    if (check()) return true;
    std::this_thread::sleep_for(50ms);
  }
  return false;
}

json Read(const fs::path& path) {
  std::ifstream file(path, std::ios::binary);
  return json::parse(file);
}

void Reply(const fs::path& path, const std::string& text) {
  auto temp = path;
  temp += L".tmp";
  std::ofstream out(temp, std::ios::binary);
  out << text;
  out.close();
  fs::rename(temp, path);
}
}

int main() {
  const auto dir = fs::current_path() / ("orders-test-" + std::to_string(GetCurrentProcessId()));
  if (!fs::create_directory(dir)) return 1;
  const auto request = dir / "one.request.json";
  const auto reply = dir / "one.reply.json";
  const auto receipt = dir / "one.receipt.json";
  const auto deadline = Clock::now() + 60s;
  {
    Orders queue(dir);
    if (!queue.Submit("one", steam, true, deadline, {{"id", "one"}})) return 2;
    if (queue.Submit("two", steam, true, deadline, {}) ||
        queue.Submit("one", steam + 1, true, deadline, {})) return 3;
    if (!Wait([&] { return fs::exists(request); }) || Read(request).at("id") != "one") return 4;
    Reply(reply, R"({"quantity":3,"expiresAt":123456789})");
    Ticket job;
    if (!Wait([&] { job = queue.Claim()[0]; return !!job; }) || job->reply.at("quantity") != 3) return 5;
    if (queue.Claim()[0]) return 6;
    if (!fs::create_directory(receipt)) return 7;
    job->attempted = true;
    job->Finish(Outcome{"delivered", "已发货"});
    job->Finish(Outcome{"failed", "重复提交不得覆盖结果"});
    std::this_thread::sleep_for(1100ms);
    if (!fs::exists(reply) || queue.Claim()[0] || fs::exists(request)) return 8;
    if (!fs::remove(receipt)) return 9;
    if (!Wait([&] { return !fs::exists(reply); })) return 10;
    auto result = Read(receipt);
    if (result.at("id") != "one" || result.at("steamId") != "76512345678901234" ||
        result.at("outcome") != "delivered" || result.at("reason") != "已发货") return 11;
    if (!queue.Submit("two", steam, true, deadline, {})) return 12;
    Reply(dir / "two.reply.json", R"({"lines":["余额不足"]})");
    if (!Wait([&] { job = queue.Claim()[0]; return !!job; }) || !job->reply.contains("lines")) return 13;
    job->Finish(std::nullopt);
    if (!queue.Submit("three", steam + 1, true, deadline, {})) return 14;
    Reply(dir / "three.reply.json", R"({"quantity":1})");
    if (!Wait([&] { job = queue.Claim()[0]; return !!job; })) return 15;
    job->attempted = true; // interrupted after delivery began, before a confirmed result
    if (!queue.Submit("four", steam + 2, true, deadline, {})) return 16;
    if (!queue.Submit("five", steam + 3, false, deadline, {})) return 17;
  }
  if (fs::exists(dir / "two.receipt.json") || fs::exists(dir / "five.receipt.json") ||
      Read(dir / "three.receipt.json").at("outcome") != "uncertain" ||
      Read(dir / "four.receipt.json").at("outcome") != "failed") return 18;
  {
    Orders queue(dir);
    if (!queue.Submit("late", steam, true, Clock::now() - 1s, {})) return 19;
    Ticket job;
    if (!Wait([&] { job = queue.Claim()[0]; return !!job; }) || !job->rejected) return 20;
    job->Finish(std::nullopt);
    if (fs::exists(dir / "late.request.json")) return 21;
    if (!Wait([&] { return queue.Submit("bad", steam, true, deadline, {}); })) return 22;
    Reply(dir / "bad.reply.json", "{bad");
    if (!Wait([&] { job = queue.Claim()[0]; return !!job; }) || !job->reply.is_null()) return 23;
    job->Finish(Outcome{"failed", "invalid"});
  }
  if (Read(dir / "bad.receipt.json").at("outcome") != "failed") return 24;
  for (const auto& file : fs::directory_iterator(dir)) {
    if (!file.path().filename().string().ends_with(".receipt.json") || !fs::remove(file)) return 25;
  }
  return fs::remove(dir) ? 0 : 26;
}
