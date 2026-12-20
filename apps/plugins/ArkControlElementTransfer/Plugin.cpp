#include <API/ARK/Ark.h>
#include <vector>
#include "ElementTransfer.h"

namespace {
constexpr auto target = "AShooterPlayerController.ServerUploadCurrentCharacterAndItems_Implementation";
constexpr auto dropTarget = "AShooterPlayerController.ServerDropAllNotReadyForUploadItems_Implementation";
bool installed = false, dropInstalled = false, checkReady = false;
DECLARE_HOOK(Drop, void, AShooterPlayerController*);
DECLARE_HOOK(Upload, void, AShooterPlayerController*, UPrimalInventoryComponent*);

struct Change {
  TWeakObjectPtr<UPrimalItem> item;
  bool prevent;
  bool tribute;
};

struct Transfer {
  std::vector<Change> changes;

  void Prepare(AShooterPlayerController* controller, const char* stage) {
    int matched = 0, blocked = 0;
    auto* world = ArkApi::GetApiUtils().GetWorld();
    auto* character = controller->GetPlayerCharacter();
    auto* inventory = character ? character->MyInventoryComponentField() : nullptr;
    if (!inventory) return;
    // The RPC argument may be a terminal. Only inspect the survivor's backpack.
    for (auto* item : inventory->InventoryItemsField()) {
      if (!item || !item->ClassField()) continue;
      if (!CanCarryClass<UStruct>(item->ClassField(), item->bIsBlueprint()(), item->bIsEngram()(),
              [](UStruct* type) { return type->SuperStructField(); },
              [](UStruct* type) { return type->NameField().ToString().ToString(); })) continue;
      ++matched;
      const bool prevent = item->bPreventUpload()();
      const bool tribute = item->bCanBeArkTributeItem()();
      if (prevent || !tribute) {
        changes.push_back({GetWeakReference(item), prevent, tribute});
        item->bPreventUpload().Set(false);
        item->bCanBeArkTributeItem().Set(true);
      }
      if (checkReady && world && !item->IsReadyToUpload(world)) ++blocked;
    }
    Log::GetLog()->info("{} matched={} changed={} notReady={}", stage, matched, changes.size(),
                        checkReady && world ? blocked : -1);
  }

  void Restore() noexcept {
    // A successful upload may have destroyed the source stack.
    for (auto& change : changes) {
      if (auto* item = change.item.Get()) {
        item->bPreventUpload().Set(change.prevent);
        item->bCanBeArkTributeItem().Set(change.tribute);
      }
    }
    changes.clear();
  }
  ~Transfer() { Restore(); }
};

void Prepare(Transfer& transfer, AShooterPlayerController* pc, const char* stage) {
  try {
    if (pc) transfer.Prepare(pc, stage);
  } catch (...) {
    transfer.Restore();
    Log::GetLog()->warn("{} preparation failed, using original rules", stage);
  }
}

// The pre-transfer discard request can run before the upload RPC.
void Hook_Drop(AShooterPlayerController* pc) {
  Transfer transfer;
  Prepare(transfer, pc, "pre-drop");
  Drop_original(pc);
}

void Hook_Upload(AShooterPlayerController* pc, UPrimalInventoryComponent* terminal) {
  Transfer transfer;
  Prepare(transfer, pc, "upload");
  Upload_original(pc, terminal);
}

bool Available(const char* name) {
  try {
    auto address = GetAddress(name);
    return address && address != GetModuleHandleW(nullptr);
  } catch (...) { return false; }
}

template<class T> bool Install(const char* name, T* hook, T** original) {
  try {
    return Available(name) && ArkApi::GetHooks().SetHook(name, hook, original);
  } catch (...) { return false; }
}
}

extern "C" __declspec(dllexport) void Plugin_Init() {
  Log::Get().Init("ArkControlElementTransfer");
  checkReady = Available("UPrimalItem.IsReadyToUpload");
  installed = Install(target, &Hook_Upload, &Upload_original);
  dropInstalled = installed && Install(dropTarget, &Hook_Drop, &Drop_original);
  Log::GetLog()->info("upload={} pre-drop={} readiness={}", installed, dropInstalled, checkReady);
}

extern "C" __declspec(dllexport) void Plugin_Unload() {
  if (dropInstalled) ArkApi::GetHooks().DisableHook(dropTarget, &Hook_Drop);
  if (installed) ArkApi::GetHooks().DisableHook(target, &Hook_Upload);
  dropInstalled = installed = false;
}
