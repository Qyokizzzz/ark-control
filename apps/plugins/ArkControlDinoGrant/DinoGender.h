#pragma once
#include <json.hpp>

// Only touch the newly spawned actor. Legacy jobs leave the game's choice intact.
template <typename Dino>
bool ApplyDinoGender(Dino& dino, const nlohmann::json& request) {
  const auto female = request.find("female");
  if (female == request.end() || !dino.bUsesGender()()) return true;
  if (!female->is_boolean()) return false;
  const bool selected = female->get<bool>();
  dino.bIsFemale().Set(selected);
  return dino.bIsFemale()() == selected;
}
