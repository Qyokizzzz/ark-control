cmake_minimum_required(VERSION 3.24)
project(ArkControlQqCommands LANGUAGES CXX)

if(NOT WIN32 OR NOT MSVC OR NOT CMAKE_SIZEOF_VOID_P EQUAL 8)
  message(FATAL_ERROR "Build ArkControlQqCommands with Windows x64 MSVC")
endif()

set(ARKAPI_SDK "" CACHE PATH "ASE ArkApi SDK")
find_path(ARKAPI_INCLUDE API/ARK/Ark.h HINTS "${ARKAPI_SDK}/version/Core/Public" "${ARKAPI_SDK}/include" REQUIRED)
find_library(ARKAPI_LIBRARY ArkApi HINTS "${ARKAPI_SDK}/out_lib" "${ARKAPI_SDK}/lib" REQUIRED)

add_library(ArkControlQqCommands SHARED
  Plugin.cpp PlayerCommands.cpp PlayerPresence.cpp Suicide.cpp ../shared/Orders.cpp
  ../shared/GameSupport.cpp ../shared/EventSpool.cpp)
target_compile_features(ArkControlQqCommands PRIVATE cxx_std_20)
target_include_directories(ArkControlQqCommands SYSTEM PRIVATE "${ARKAPI_INCLUDE}")
# Initialize the shared spool mutexes through the runtime already loaded by ShooterGameServer.
target_compile_definitions(ArkControlQqCommands PRIVATE
  WIN32_LEAN_AND_MEAN NOMINMAX UNICODE _UNICODE _DISABLE_CONSTEXPR_MUTEX_CONSTRUCTOR)
target_compile_options(ArkControlQqCommands PRIVATE /utf-8 /bigobj)
target_precompile_headers(ArkControlQqCommands PRIVATE <API/ARK/Ark.h> <json.hpp>)
target_link_libraries(ArkControlQqCommands PRIVATE "${ARKAPI_LIBRARY}" ole32 crypt32)

if(BUILD_TESTING)
  enable_testing()
  add_executable(ArkControlPaymentTest ../shared/OrdersTest.cpp ../shared/Orders.cpp)
  target_compile_features(ArkControlPaymentTest PRIVATE cxx_std_20)
  target_include_directories(ArkControlPaymentTest SYSTEM PRIVATE "${ARKAPI_INCLUDE}")
  target_compile_definitions(ArkControlPaymentTest PRIVATE NOMINMAX _DISABLE_CONSTEXPR_MUTEX_CONSTRUCTOR)
  target_compile_options(ArkControlPaymentTest PRIVATE /utf-8)
  add_test(NAME PaymentQueue COMMAND ArkControlPaymentTest)
  add_executable(ArkControlInlineReplyTest InlineReplyTest.cpp)
  target_link_libraries(ArkControlInlineReplyTest PRIVATE crypt32)
  target_compile_features(ArkControlInlineReplyTest PRIVATE cxx_std_20)
  target_compile_definitions(ArkControlInlineReplyTest PRIVATE _DISABLE_CONSTEXPR_MUTEX_CONSTRUCTOR)
  target_compile_options(ArkControlInlineReplyTest PRIVATE /utf-8)
  add_test(NAME QqInlineReply COMMAND ArkControlInlineReplyTest)
  add_executable(ArkControlConfigWatcherTest ../shared/ConfigWatcherTest.cpp)
  target_compile_features(ArkControlConfigWatcherTest PRIVATE cxx_std_20)
  target_compile_definitions(ArkControlConfigWatcherTest PRIVATE _DISABLE_CONSTEXPR_MUTEX_CONSTRUCTOR)
  add_test(NAME PluginConfigWatcher COMMAND ArkControlConfigWatcherTest)
endif()

install(TARGETS ArkControlQqCommands RUNTIME DESTINATION ArkControlQqCommands)
install(FILES PluginInfo.json DESTINATION ArkControlQqCommands)
