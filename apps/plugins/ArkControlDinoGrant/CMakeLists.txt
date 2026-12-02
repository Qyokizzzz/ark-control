cmake_minimum_required(VERSION 3.24)
project(ArkControlDinoGrant LANGUAGES CXX)

if(NOT WIN32 OR NOT CMAKE_SIZEOF_VOID_P EQUAL 8 OR NOT MSVC)
  message(FATAL_ERROR "Build ArkControlDinoGrant using the Windows x64 MSVC toolchain")
endif()

set(ARKAPI_SDK "" CACHE PATH "ASE ArkApi checkout or SDK")
find_path(ARKAPI_INCLUDE API/ARK/Ark.h HINTS "${ARKAPI_SDK}" "${ARKAPI_SDK}/include" "${ARKAPI_SDK}/version/Core/Public" REQUIRED)
find_library(ARKAPI_LIBRARY ArkApi HINTS "${ARKAPI_SDK}" "${ARKAPI_SDK}/lib" "${ARKAPI_SDK}/out_lib" REQUIRED)

add_library(ArkControlDinoGrant SHARED Plugin.cpp)
target_compile_features(ArkControlDinoGrant PRIVATE cxx_std_20)
target_include_directories(ArkControlDinoGrant SYSTEM PRIVATE "${ARKAPI_INCLUDE}")
target_compile_definitions(ArkControlDinoGrant PRIVATE WIN32_LEAN_AND_MEAN NOMINMAX UNICODE _UNICODE)
target_compile_options(ArkControlDinoGrant PRIVATE /utf-8 /bigobj)
target_link_libraries(ArkControlDinoGrant PRIVATE "${ARKAPI_LIBRARY}")

install(TARGETS ArkControlDinoGrant RUNTIME DESTINATION ArkControlDinoGrant)
install(FILES PluginInfo.json DESTINATION ArkControlDinoGrant)
