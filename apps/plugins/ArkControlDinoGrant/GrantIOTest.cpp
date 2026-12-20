#include "GrantIO.h"
#include "DinoGender.h"
#include "DinoDelivery.h"
#include <chrono>

namespace fs = std::filesystem;
using Json = nlohmann::json;

void Check(bool ok) {
  if (!ok) throw std::runtime_error("grant I/O test failed");
}

struct TestFlag {
  bool value;
  bool operator()() const { return value; }
  void Set(bool next) { value = next; }
};
struct TestDino {
  TestFlag usesGender, female;
  TestFlag& bUsesGender() { return usesGender; }
  TestFlag& bIsFemale() { return female; }
};

int main() {
  static_assert(VerifyTrap(true, true, 1, 2) == TrapOutcome::Delivered);
  static_assert(VerifyTrap(false, true, 1, 1) == TrapOutcome::KeepNearby);
  static_assert(VerifyTrap(true, true, 1, 1) == TrapOutcome::Uncertain);
  static_assert(VerifyTrap(false, true, 1, 2) == TrapOutcome::Uncertain);
  static_assert(VerifyTrap(false, false, 1, 1) == TrapOutcome::Uncertain);
  int preparations = 0, inserts = 0, traps = 0;
  auto prepare = [&] { ++preparations; return true; };
  auto insert = [&] { ++inserts; return "uncertain"; };
  auto trap = [&] { ++traps; return "soul"; };
  Check(std::string(DeliverCreature(true, prepare, insert, trap)) == "soul");
  Check(preparations == 0 && inserts == 0 && traps == 1);
  Check(std::string(DeliverCreature(false, [] { return false; }, insert, trap)) == "soul");
  Check(inserts == 0 && traps == 2);
  Check(std::string(DeliverCreature(false, prepare, insert, trap)) == "uncertain");
  Check(preparations == 1 && inserts == 1 && traps == 2);
  TestDino dino{{true}, {true}};
  Check(ApplyDinoGender(dino, {{"female", false}}) && !dino.female());
  Check(ApplyDinoGender(dino, {{"female", true}}) && dino.female());
  Check(ApplyDinoGender(dino, Json::object()) && dino.female());
  Check(!ApplyDinoGender(dino, {{"female", "false"}}) && dino.female());
  dino.usesGender.Set(false);
  Check(ApplyDinoGender(dino, {{"female", false}}) && dino.female());
  const auto path = fs::temp_directory_path() / ("ark-grant-test-" + std::to_string(GetCurrentProcessId()));
  Check(fs::create_directory(path));
  const std::string id = "bb211936-2290-44a1-849e-229abdef7135";
  const auto target = path / (id + ".receipt.json");
  const auto marker = path / (id + ".prepared.json");
  const auto request = path / (id + ".json");
  Check(GrantIO::Write(request, {{"leaseId",id},{"kind","materials"}}));
  {
    GrantIO worker(path);
    Check(!worker.Claim(id));
    Check(worker.Prepare(id));
    for (int i = 0; i < 5000 && !fs::exists(marker); ++i) Sleep(1);
    Check(fs::exists(marker) && !fs::exists(request));
    Check(Json::parse(std::ifstream(marker)).at("supportsGender") == true);
    Check(!worker.Claim("different"));
    const auto* parsed = worker.Claim(id);
    Check(parsed && parsed->at("kind")=="materials" && !worker.Claim(id));
    worker.Complete({{"outcome","delivered"}});
    Check(!worker.Claim(id));
  }
  Check(Json::parse(std::ifstream(target)).at("outcome")=="delivered");
  Check(!fs::exists(path/(id+".working")));
  fs::remove(marker);
  {
    GrantIO restarted(path);
    Check(restarted.Prepare(id));
  }
  Check(!fs::exists(marker));
  fs::remove(target);
  Check(GrantIO::Write(request, {{"leaseId","wrong"}}));
  {
    GrantIO worker(path);
    Check(worker.Prepare(id));
  }
  Check(Json::parse(std::ifstream(target)).at("outcome")=="stats-rejected");
  Check(!fs::exists(marker));
  fs::remove(target);
  Check(fs::remove(path));
}
