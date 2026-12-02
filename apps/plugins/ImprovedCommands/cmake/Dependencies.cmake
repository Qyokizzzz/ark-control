set(ARKAPI_SDK "" CACHE PATH "Optional local ASE Framework-ArkServerApi checkout or SDK")
set(ARKPLUGINLIBRARY_SOURCE "" CACHE PATH "Optional local ark-mod/ArkPluginLibrary checkout")
set(ASE_PLUGINS_SOURCE "" CACHE PATH "Optional local ASE ArkShop and Permissions source checkout")

function(pinned_checkout output name repository revision)
  set(directory "${CMAKE_CURRENT_BINARY_DIR}/_deps/${name}-${revision}")
  set(ready "${directory}/.improved-commands-ready")
  set(sparse_spec "${ARGN}\n")
  set(cached_spec "")
  if(EXISTS "${ready}")
    file(READ "${ready}" cached_spec)
  endif()
  if(NOT "${cached_spec}" STREQUAL "${sparse_spec}")
    find_package(Git 2.25 REQUIRED)
    file(MAKE_DIRECTORY "${directory}")
    set(git "${CMAKE_COMMAND}" -E env GIT_TERMINAL_PROMPT=0 "${GIT_EXECUTABLE}"
      -c core.longpaths=true -c credential.helper= -c http.version=HTTP/1.1 -C "${directory}")
    message(STATUS "Preparing ${name} build files at ${revision}")
    execute_process(COMMAND ${git} init --quiet COMMAND_ERROR_IS_FATAL ANY)
    execute_process(COMMAND ${git} config core.longpaths true COMMAND_ERROR_IS_FATAL ANY)
    execute_process(COMMAND ${git} config remote.origin.url "${repository}" COMMAND_ERROR_IS_FATAL ANY)
    execute_process(COMMAND ${git} config remote.origin.promisor true COMMAND_ERROR_IS_FATAL ANY)
    execute_process(COMMAND ${git} config remote.origin.partialclonefilter blob:none
      COMMAND_ERROR_IS_FATAL ANY)
    execute_process(COMMAND ${git} sparse-checkout set --cone ${ARGN} COMMAND_ERROR_IS_FATAL ANY)
    execute_process(COMMAND ${git} rev-parse --verify HEAD
      OUTPUT_VARIABLE current_revision OUTPUT_STRIP_TRAILING_WHITESPACE ERROR_QUIET)
    if(NOT "${current_revision}" STREQUAL "${revision}")
      execute_process(COMMAND ${git} fetch --quiet --depth 1 --filter=blob:none origin "${revision}"
        COMMAND_ERROR_IS_FATAL ANY)
      execute_process(COMMAND ${git} checkout --quiet --detach "${revision}" COMMAND_ERROR_IS_FATAL ANY)
    endif()
    file(WRITE "${ready}" "${sparse_spec}")
  endif()
  set(${output} "${directory}" PARENT_SCOPE)
endfunction()

function(resolve_arkapi_sdk directory)
  find_path(arkapi_include API/ARK/Ark.h PATHS
    "${directory}/version/Core/Public" "${directory}/include" "${directory}"
    NO_CACHE NO_DEFAULT_PATH)
  find_library(arkapi_library ArkApi PATHS "${directory}/out_lib" "${directory}/lib" "${directory}"
    NO_CACHE NO_DEFAULT_PATH)
  set(ARKAPI_INCLUDE "${arkapi_include}" PARENT_SCOPE)
  set(ARKAPI_LIBRARY "${arkapi_library}" PARENT_SCOPE)
endfunction()

set(ARKAPI_INCLUDE "")
set(ARKAPI_LIBRARY "")
if(ARKAPI_SDK)
  resolve_arkapi_sdk("${ARKAPI_SDK}")
endif()
if(NOT ARKAPI_INCLUDE OR NOT ARKAPI_LIBRARY)
  if(ARKAPI_SDK)
    message(STATUS "Using pinned ASE ArkApi SDK because ARKAPI_SDK=${ARKAPI_SDK} has no complete SDK")
  endif()
  pinned_checkout(arkapi_source ase-arkapi
    https://github.com/ServersHub/Framework-ArkServerApi.git d9d1497a540d7edf33d573edffe7656404a09682
    version/Core out_lib)
  resolve_arkapi_sdk("${arkapi_source}")
endif()
if(NOT ARKAPI_INCLUDE OR NOT ARKAPI_LIBRARY)
  message(FATAL_ERROR "The ASE SDK must contain API/ARK/Ark.h and the x64 ArkApi.lib import library.")
endif()
message(STATUS "ASE ArkApi SDK headers at ${ARKAPI_INCLUDE}")

set(ARKPLUGINLIBRARY_INCLUDE "${ARKPLUGINLIBRARY_SOURCE}")
if(NOT EXISTS "${ARKPLUGINLIBRARY_INCLUDE}/ArkPluginLibrary/ArkPluginLibrary.cpp" OR
   NOT EXISTS "${ARKPLUGINLIBRARY_INCLUDE}/ArkPluginLibrary/Utils.cpp" OR
   NOT EXISTS "${ARKPLUGINLIBRARY_INCLUDE}/ArkPluginLibrary/ArkPluginLibrary.h" OR
   NOT EXISTS "${ARKPLUGINLIBRARY_INCLUDE}/LICENSE")
  pinned_checkout(ARKPLUGINLIBRARY_INCLUDE ark-plugin-library
    https://github.com/ark-mod/ArkPluginLibrary.git 91cd8eb2cf820e692d35aa6483b1a255472ca531
    ArkPluginLibrary)
endif()

set(ase_plugins "${ASE_PLUGINS_SOURCE}")
if(NOT EXISTS "${ase_plugins}/ArkShop/ArkShop/Public/Points.h" OR
   NOT EXISTS "${ase_plugins}/ArkShop/out_lib/ArkShop.lib" OR
   NOT EXISTS "${ase_plugins}/Permissions/Permissions/Public/ArkPermissions.h" OR
   NOT EXISTS "${ase_plugins}/Permissions/out_lib/Permissions.lib")
  pinned_checkout(ase_plugins ase-plugins
    https://github.com/Michidu/Ark-Server-Plugins.git 65ada1d42ac1d8ef0340ea1d2368ef232edf8292
    ArkShop/ArkShop/Public ArkShop/out_lib Permissions/Permissions/Public Permissions/out_lib)
endif()
set(ARKSHOP_INCLUDE "${ase_plugins}/ArkShop/ArkShop/Public")
set(ARKSHOP_LIBRARY "${ase_plugins}/ArkShop/out_lib/ArkShop.lib")
set(PERMISSIONS_INCLUDE "${ase_plugins}/Permissions/Permissions/Public")
set(PERMISSIONS_LIBRARY "${ase_plugins}/Permissions/out_lib/Permissions.lib")
