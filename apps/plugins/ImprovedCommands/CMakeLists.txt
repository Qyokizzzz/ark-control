cmake_minimum_required(VERSION 3.24)
project(ImprovedCommands LANGUAGES CXX)

if(NOT WIN32 OR NOT MSVC OR NOT CMAKE_SIZEOF_VOID_P EQUAL 8)
  message(FATAL_ERROR "Build ImprovedCommands with the Windows x64 MSVC toolchain")
endif()

set(ARKAPI_SDK "" CACHE PATH "ASE Framework-ArkServerApi checkout or SDK")
set(ARKPLUGINLIBRARY_SOURCE "" CACHE PATH "ark-mod/ArkPluginLibrary checkout")
set(ASE_PLUGINS_SOURCE "" CACHE PATH "Michidu/Ark-Server-Plugins checkout for ASE ArkShop and Permissions")

find_path(ARKAPI_INCLUDE API/ARK/Ark.h HINTS
  "${ARKAPI_SDK}/version/Core/Public" "${ARKAPI_SDK}/include" REQUIRED)
find_library(ARKAPI_LIBRARY ArkApi HINTS
  "${ARKAPI_SDK}/out_lib" "${ARKAPI_SDK}/lib" REQUIRED)
find_path(ARKPLUGINLIBRARY_INCLUDE ArkPluginLibrary/ArkPluginLibrary.h HINTS
  "${ARKPLUGINLIBRARY_SOURCE}" REQUIRED)
find_path(ARKSHOP_INCLUDE Points.h HINTS
  "${ASE_PLUGINS_SOURCE}/ArkShop/ArkShop/Public" REQUIRED)
find_library(ARKSHOP_LIBRARY ArkShop HINTS
  "${ASE_PLUGINS_SOURCE}/ArkShop/out_lib" REQUIRED)
find_path(PERMISSIONS_INCLUDE ArkPermissions.h HINTS
  "${ASE_PLUGINS_SOURCE}/Permissions/Permissions/Public" REQUIRED)
find_library(PERMISSIONS_LIBRARY Permissions HINTS
  "${ASE_PLUGINS_SOURCE}/Permissions/out_lib" REQUIRED)

set(library_utils "${ARKPLUGINLIBRARY_INCLUDE}/ArkPluginLibrary/Utils.cpp")
set_property(DIRECTORY APPEND PROPERTY CMAKE_CONFIGURE_DEPENDS "${library_utils}")
file(READ "${library_utils}" utils_source)
# The pinned helper library predates ArkApi field accessors returning values directly.
string(REPLACE "NameField()()" "NameField()" utils_source "${utils_source}")
file(CONFIGURE OUTPUT "${CMAKE_CURRENT_BINARY_DIR}/ArkPluginLibraryUtils.cpp"
  CONTENT "${utils_source}" @ONLY)

file(GLOB command_sources CONFIGURE_DEPENDS ImprovedCommands/Commands/*.cpp)
add_library(ImprovedCommands SHARED
  ImprovedCommands/ImprovedCommands.cpp
  ImprovedCommands/Utils.cpp
  ${command_sources}
  "${ARKPLUGINLIBRARY_INCLUDE}/ArkPluginLibrary/ArkPluginLibrary.cpp"
  "${CMAKE_CURRENT_BINARY_DIR}/ArkPluginLibraryUtils.cpp")
target_compile_features(ImprovedCommands PRIVATE cxx_std_17)
target_compile_definitions(ImprovedCommands PRIVATE WIN32_LEAN_AND_MEAN NOMINMAX UNICODE _UNICODE)
target_compile_options(ImprovedCommands PRIVATE /utf-8 /bigobj)
target_include_directories(ImprovedCommands SYSTEM PRIVATE
  "${ARKAPI_INCLUDE}" "${ARKPLUGINLIBRARY_INCLUDE}" "${ARKPLUGINLIBRARY_INCLUDE}/ArkPluginLibrary"
  "${ARKSHOP_INCLUDE}" "${PERMISSIONS_INCLUDE}")
target_link_libraries(ImprovedCommands PRIVATE "${ARKAPI_LIBRARY}" "${ARKSHOP_LIBRARY}" "${PERMISSIONS_LIBRARY}" delayimp)
target_link_options(ImprovedCommands PRIVATE /DELAYLOAD:ArkShop.dll /DELAYLOAD:Permissions.dll)

install(TARGETS ImprovedCommands RUNTIME DESTINATION ImprovedCommands)
install(FILES Configs/Config.json Configs/PluginInfo.json LICENSE DESTINATION ImprovedCommands)
install(FILES "${ARKPLUGINLIBRARY_INCLUDE}/LICENSE" DESTINATION ImprovedCommands RENAME ArkPluginLibrary-LICENSE.txt)
