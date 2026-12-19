cmake_minimum_required(VERSION 3.24)
project(ArkControlElementTransfer LANGUAGES CXX)

if(NOT WIN32 OR NOT MSVC OR NOT CMAKE_SIZEOF_VOID_P EQUAL 8)
  message(FATAL_ERROR "Build ArkControlElementTransfer with Windows x64 MSVC")
endif()

set(ARKAPI_SDK "" CACHE PATH "ASE ArkApi checkout or SDK")
find_path(ARKAPI_INCLUDE API/ARK/Ark.h
  HINTS "${ARKAPI_SDK}/version/Core/Public" "${ARKAPI_SDK}/include" "${ARKAPI_SDK}"
  REQUIRED)
find_library(ARKAPI_LIBRARY ArkApi
  HINTS "${ARKAPI_SDK}/out_lib" "${ARKAPI_SDK}/lib" "${ARKAPI_SDK}"
  REQUIRED)

add_library(ArkControlElementTransfer SHARED Plugin.cpp)
target_compile_features(ArkControlElementTransfer PRIVATE cxx_std_20)
target_include_directories(ArkControlElementTransfer SYSTEM PRIVATE "${ARKAPI_INCLUDE}")
target_compile_definitions(ArkControlElementTransfer PRIVATE WIN32_LEAN_AND_MEAN NOMINMAX UNICODE _UNICODE)
target_compile_options(ArkControlElementTransfer PRIVATE /utf-8 /bigobj)
target_link_libraries(ArkControlElementTransfer PRIVATE "${ARKAPI_LIBRARY}")

if(BUILD_TESTING)
  enable_testing()
  add_executable(ArkControlElementTransferTest ElementTransferTest.cpp)
  target_compile_features(ArkControlElementTransferTest PRIVATE cxx_std_20)
  add_test(NAME ElementTransfer COMMAND ArkControlElementTransferTest)
endif()

install(TARGETS ArkControlElementTransfer RUNTIME DESTINATION ArkControlElementTransfer)
install(FILES PluginInfo.json DESTINATION ArkControlElementTransfer)


