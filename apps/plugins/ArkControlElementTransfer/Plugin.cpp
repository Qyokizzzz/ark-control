#include <API/ARK/Ark.h>
#include <vector>
#include "ElementTransfer.h"

namespace {
constexpr auto target = "AShooterPlayerController.ServerUploadCurrentCharacterAndItems_Implementation";
bool installed = false;
DECLARE_HOOK(Upload, void, AShooterPlayerController*, UPrimalInventoryComponent*);

struct Change {
  TWeakObjectPtr<UPrimalItem> item;
  bool prevent;
  bool tribute;
};

struct Transfer {
  std::vector<Change> changes;

  void Prepare(AShooterPlayerController* controller) {
    auto* character = controller->GetPlayerCharacter();
    auto* inventory = character ? character->MyInventoryComponentField() : nullptr;
    if (!inventory) return;
    // The RPC argument may be a terminal. Only inspect the survivor's backpack.
    for (auto* item : inventory->InventoryItemsField()) {
      if (!item || !item->ClassField()) continue;
      const auto name = item->ClassField()->NameField().ToString().ToString();
      if (!CanCarry(name, item->bIsBlueprint()(), item->bIsEngram()())) continue;
      const bool prevent = item->bPreventUpload()();
      const bool tribute = item->bCanBeArkTributeItem()();
      if (!prevent && tribute) continue;
      changes.push_back({GetWeakReference(item), prevent, tribute});
      item->bPreventUpload().Set(false);
      item->bCanBeArkTributeItem().Set(true);
    }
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

void Hook_Upload(AShooterPlayerController* pc, UPrimalInventoryComponent* terminal) {
  Transfer transfer;
  try {
    if (pc) transfer.Prepare(pc);
  } catch (...) {
    transfer.Restore();
    std::fprintf(stderr, "[ArkControlElementTransfer] Using original transfer rules.\n");
  }
  Upload_original(pc, terminal);
}
}

extern "C" __declspec(dllexport) void Plugin_Init() {
  auto address = GetAddress(target);
  if (address && address != GetModuleHandleW(nullptr))
    installed = ArkApi::GetHooks().SetHook(target, &Hook_Upload, &Upload_original);
  std::fprintf(stderr, "[ArkControlElementTransfer] Upload hook %s.\n", installed ? "ready" : "unavailable");
}

extern "C" __declspec(dllexport) void Plugin_Unload() {
  if (installed) ArkApi::GetHooks().DisableHook(target, &Hook_Upload);
  installed = false;
}
