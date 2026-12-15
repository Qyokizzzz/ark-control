#pragma once
#include <Windows.h>
#include <json.hpp>
#include <atomic>
#include <filesystem>
#include <fstream>
#include <stdexcept>
#include <string>

// Bound to one map. No UObject, ArkApi interface or RCON connection enters the pool.
class GrantIO {
  using Json = nlohmann::json;
  using Path = std::filesystem::path;
  enum class Stage { idle, reading, ready, executing, writing };
  std::atomic<Stage> stage{Stage::idle};
  Path folder;
  std::string id;
  Json request, receipt;
  PTP_WORK work;
 public:
  explicit GrantIO(Path path) : folder(std::move(path)), work(CreateThreadpoolWork(Run, this, nullptr)) {
    if (!work) throw std::runtime_error("Cannot start grant worker");
  }
  GrantIO(const GrantIO&) = delete;
  GrantIO& operator=(const GrantIO&) = delete;
  ~GrantIO() {
    WaitForThreadpoolWorkCallbacks(work, FALSE);
    CloseThreadpoolWork(work);
  }

  // Single game-thread producer. A new lease can supersede a cancelled preparation.
  bool Prepare(const std::string& lease) {
    const auto current = stage.load(std::memory_order_acquire);
    if (current != Stage::idle && current != Stage::ready) return false;
    if (current == Stage::ready && id == lease) return true;
    id = lease;
    stage.store(Stage::reading, std::memory_order_release);
    SubmitThreadpoolWork(work);
    return true;
  }
  const Json* Claim(const std::string& lease) noexcept {
    if (stage.load(std::memory_order_acquire) != Stage::ready || id != lease) return nullptr;
    stage.store(Stage::executing, std::memory_order_release);
    return &request;
  }
  void Complete(Json result) noexcept {
    receipt = std::move(result);
    stage.store(Stage::writing, std::memory_order_release);
    SubmitThreadpoolWork(work);
  }
  static bool Write(const Path& target, const Json& value) {
    auto temp = target;
    temp += L".tmp";
    std::ofstream out(temp, std::ios::binary | std::ios::trunc);
    out << value.dump();
    out.close();
    return out && MoveFileExW(temp.c_str(), target.c_str(), MOVEFILE_WRITE_THROUGH);
  }

 private:
  bool ProcessFile() {
    namespace fs = std::filesystem;
    const auto working = folder / (id + ".working");
    const auto target = folder / (id + ".receipt.json");
    if (stage.load(std::memory_order_acquire) == Stage::reading) {
      request = nullptr;
      if (fs::exists(target)) return false;
      const auto pending = folder / (id + ".json");
      if (!MoveFileExW(pending.c_str(), working.c_str(), MOVEFILE_WRITE_THROUGH)) return false;
      if (fs::file_size(working) <= 512 * 1024) {
        std::ifstream file(working, std::ios::binary);
        if (file) request = Json::parse(file, nullptr, false);
      }
      if (request.is_object() && request.contains("leaseId") && request.at("leaseId") == id) {
        // Publish the ready flag before the marker becomes visible to the agent.
        // Do not access request or id after handing them off to the game thread.
        const auto marker = folder / (id + ".prepared.json");
        const Json ready{{"leaseId", id}, {"supportsGender", true}};
        stage.store(Stage::ready, std::memory_order_release);
        try { Write(marker, ready); } catch (...) {}
        return true;
      }
      receipt = {{"outcome","stats-rejected"}};
    }
    receipt["leaseId"] = id;
    if (Write(target, receipt)) {
      std::error_code ignored;
      fs::remove(working, ignored);
    }
    request = nullptr;
    receipt = nullptr;
    return false;
  }
  static void CALLBACK Run(PTP_CALLBACK_INSTANCE, void* context, PTP_WORK) noexcept {
    auto& self = *static_cast<GrantIO*>(context);
    try { if (self.ProcessFile()) return; } catch (...) {}
    self.stage.store(Stage::idle, std::memory_order_release);
  }
};
