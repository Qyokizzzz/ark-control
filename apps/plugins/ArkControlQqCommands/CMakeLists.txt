cmake_minimum_required(VERSION 3.24)
project(ArkControlQqCommands LANGUAGES CXX)

if(NOT WIN32 OR NOT MSVC OR NOT CMAKE_SIZEOF_VOID_P EQUAL 8)
  message(FATAL_ERROR "Build ArkControlQqCommands with Windows x64 MSVC")
endif()

set(ARKAPI_SDK "" CACHE PATH "ASE ArkApi SDK")
find_path(ARKAPI_INCLUDE API/ARK/Ark.h HINTS "${ARKAPI_SDK}/version/Core/Public" "${ARKAPI_SDK}/include" REQUIRED)
find_library(ARKAPI_LIBRARY ArkApi HINTS "${ARKAPI_SDK}/out_lib" "${ARKAPI_SDK}/lib" REQUIRED)

add_library(ArkControlQqCommands SHARED
  Plugin.cpp PlayerCommands.cpp PlayerPresence.cpp Suicide.cpp WalletRefresh.cpp
  ../shared/GameSupport.cpp ../shared/EventSpool.cpp)
target_compile_features(ArkControlQqCommands PRIVATE cxx_std_20)
target_include_directories(ArkControlQqCommands SYSTEM PRIVATE "${ARKAPI_INCLUDE}")
# Initialize the shared spool mutexes through the runtime already loaded by ShooterGameServer.
target_compile_definitions(ArkControlQqCommands PRIVATE
  WIN32_LEAN_AND_MEAN NOMINMAX UNICODE _UNICODE _DISABLE_CONSTEXPR_MUTEX_CONSTRUCTOR)
target_compile_options(ArkControlQqCommands PRIVATE /utf-8 /bigobj)
target_precompile_headers(ArkControlQqCommands PRIVATE <API/ARK/Ark.h> <json.hpp>)
target_link_libraries(ArkControlQqCommands PRIVATE "${ARKAPI_LIBRARY}" ole32)

install(TARGETS ArkControlQqCommands RUNTIME DESTINATION ArkControlQqCommands)
install(FILES PluginInfo.json DESTINATION ArkControlQqCommands)
