cmake_minimum_required(VERSION 3.24)
project(ArkControlPlayerGuard LANGUAGES CXX)

if(NOT WIN32 OR NOT MSVC OR NOT CMAKE_SIZEOF_VOID_P EQUAL 8)
  message(FATAL_ERROR "Build ArkControlPlayerGuard with Windows x64 MSVC")
endif()

set(ARKAPI_SDK "" CACHE PATH "ASE ArkApi SDK")
find_path(ARKAPI_INCLUDE API/ARK/Ark.h HINTS "${ARKAPI_SDK}/version/Core/Public" "${ARKAPI_SDK}/include" REQUIRED)
find_library(ARKAPI_LIBRARY ArkApi HINTS "${ARKAPI_SDK}/out_lib" "${ARKAPI_SDK}/lib" REQUIRED)

add_library(ArkControlPlayerGuard SHARED
  Plugin.cpp Guard.cpp C4.cpp BuildingZones.cpp Loot.cpp Armor.cpp Weapons.cpp Ballistics.cpp
  ../shared/GameSupport.cpp ../shared/EventSpool.cpp)
target_compile_features(ArkControlPlayerGuard PRIVATE cxx_std_20)
target_include_directories(ArkControlPlayerGuard SYSTEM PRIVATE "${ARKAPI_INCLUDE}")
# Initialize mutexes through the runtime already loaded by ShooterGameServer.
target_compile_definitions(ArkControlPlayerGuard PRIVATE
  WIN32_LEAN_AND_MEAN NOMINMAX UNICODE _UNICODE _DISABLE_CONSTEXPR_MUTEX_CONSTRUCTOR)
target_compile_options(ArkControlPlayerGuard PRIVATE /utf-8 /bigobj)
target_precompile_headers(ArkControlPlayerGuard PRIVATE <API/ARK/Ark.h> <json.hpp>)
target_link_libraries(ArkControlPlayerGuard PRIVATE "${ARKAPI_LIBRARY}" ole32)

if(BUILD_TESTING)
  enable_testing()
  add_executable(ArkControlPlayerGuardStartupTest StartupTest.cpp)
  target_compile_features(ArkControlPlayerGuardStartupTest PRIVATE cxx_std_20)
  add_test(NAME PlayerGuardStartup COMMAND ArkControlPlayerGuardStartupTest)
  add_executable(ArkControlPlayerGuardStateTest PlayerStateTest.cpp)
  target_compile_features(ArkControlPlayerGuardStateTest PRIVATE cxx_std_20)
  add_test(NAME PlayerGuardPlayerState COMMAND ArkControlPlayerGuardStateTest)
  add_executable(ArkControlEventSpoolTest ../shared/EventSpoolTest.cpp ../shared/EventSpool.cpp)
  target_compile_features(ArkControlEventSpoolTest PRIVATE cxx_std_20)
  target_include_directories(ArkControlEventSpoolTest SYSTEM PRIVATE "${ARKAPI_INCLUDE}")
  target_compile_definitions(ArkControlEventSpoolTest PRIVATE
    WIN32_LEAN_AND_MEAN NOMINMAX UNICODE _UNICODE _DISABLE_CONSTEXPR_MUTEX_CONSTRUCTOR)
  target_compile_options(ArkControlEventSpoolTest PRIVATE /utf-8 /bigobj)
  add_test(NAME PlayerEventSpool COMMAND ArkControlEventSpoolTest)
endif()

install(TARGETS ArkControlPlayerGuard RUNTIME DESTINATION ArkControlPlayerGuard)
install(FILES Config.json PluginInfo.json DESTINATION ArkControlPlayerGuard)
