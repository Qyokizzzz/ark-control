cmake_minimum_required(VERSION 3.24)
project(ArkControlTribeProtection LANGUAGES CXX)

if(NOT WIN32 OR NOT MSVC OR NOT CMAKE_SIZEOF_VOID_P EQUAL 8)
  message(FATAL_ERROR "Build ArkControlTribeProtection with Windows x64 MSVC")
endif()

set(ARKAPI_SDK "" CACHE PATH "ASE ArkApi SDK")
find_path(ARKAPI_INCLUDE API/ARK/Ark.h HINTS "${ARKAPI_SDK}/version/Core/Public" "${ARKAPI_SDK}/include" REQUIRED)
find_library(ARKAPI_LIBRARY ArkApi HINTS "${ARKAPI_SDK}/out_lib" "${ARKAPI_SDK}/lib" REQUIRED)

add_library(ArkControlTribeProtection SHARED
  Plugin.cpp ../shared/GameSupport.cpp)
target_compile_features(ArkControlTribeProtection PRIVATE cxx_std_20)
target_include_directories(ArkControlTribeProtection SYSTEM PRIVATE "${ARKAPI_INCLUDE}")
# Initialize mutexes through the runtime already loaded by ShooterGameServer.
target_compile_definitions(ArkControlTribeProtection PRIVATE
  WIN32_LEAN_AND_MEAN NOMINMAX UNICODE _UNICODE _DISABLE_CONSTEXPR_MUTEX_CONSTRUCTOR)
target_compile_options(ArkControlTribeProtection PRIVATE /utf-8 /bigobj)
target_precompile_headers(ArkControlTribeProtection PRIVATE <API/ARK/Ark.h> <json.hpp>)
target_link_libraries(ArkControlTribeProtection PRIVATE "${ARKAPI_LIBRARY}" ole32)

if(BUILD_TESTING)
  enable_testing()
  add_executable(ScheduleTest ScheduleTest.cpp)
  target_compile_features(ScheduleTest PRIVATE cxx_std_20)
  add_test(NAME ProtectionSchedule COMMAND ScheduleTest)
endif()

install(TARGETS ArkControlTribeProtection RUNTIME DESTINATION ArkControlTribeProtection)
install(FILES PluginInfo.json DESTINATION ArkControlTribeProtection)
