cmake_minimum_required(VERSION 3.24)
# Run from the build directory. Keep the map's shared catalog pointer intact.
set(dll "${CMAKE_CURRENT_BINARY_DIR}/Release/ArkShop.dll")
if(NOT EXISTS "${dll}")
  message(FATAL_ERROR "Build ArkShop Release first")
endif()
set(stage "${CMAKE_CURRENT_BINARY_DIR}/package-update")
file(MAKE_DIRECTORY "${stage}/ArkShop")
file(COPY_FILE "${dll}" "${stage}/ArkShop/ArkShop.dll")
file(COPY_FILE "${CMAKE_CURRENT_LIST_DIR}/Configs/PluginInfo.json" "${stage}/ArkShop/PluginInfo.json")
file(COPY_FILE "${CMAKE_CURRENT_LIST_DIR}/LICENSE.TXT" "${stage}/ArkShop/LICENSE.TXT")
file(COPY_FILE "${CMAKE_CURRENT_LIST_DIR}/Configs/ShopModBridge.enabled" "${stage}/ArkShop/ShopModBridge.enabled")
execute_process(COMMAND "${CMAKE_COMMAND}" -E tar cf "${CMAKE_CURRENT_BINARY_DIR}/ArkShop-update.zip"
  --format=zip ArkShop/ArkShop.dll ArkShop/PluginInfo.json ArkShop/LICENSE.TXT ArkShop/ShopModBridge.enabled
  WORKING_DIRECTORY "${stage}" COMMAND_ERROR_IS_FATAL ANY)
