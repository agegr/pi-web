cmake_minimum_required(VERSION 3.28)
project(desktop_sound LANGUAGES C CXX)

set(CMAKE_MSVC_RUNTIME_LIBRARY "MultiThreaded$<$<CONFIG:Debug>:Debug>")
include(FetchContent)
# Official source archive and checksum from the vcpkg opus port.
set(OPUS_STATIC_RUNTIME ON)
set(OPUS_BUILD_TESTING OFF)
set(OPUS_BUILD_PROGRAMS OFF)
set(OPUS_PACKAGE_VERSION 1.6.1)
FetchContent_Declare(opus
  URL https://github.com/xiph/opus/archive/v${OPUS_PACKAGE_VERSION}.tar.gz
  URL_HASH SHA512=b9a504f8576c977df57caee808412ab95e7424e9a64e3dd4045f05616c3ed58706bc3549195b61e25721e299547509d15206d246d96f1a307b82562b703b412c
  EXCLUDE_FROM_ALL)
FetchContent_MakeAvailable(opus)

add_executable(sound WIN32 sound.cpp)
target_compile_features(sound PRIVATE cxx_std_17)
target_compile_definitions(sound PRIVATE UNICODE _UNICODE NOMINMAX WIN32_LEAN_AND_MEAN)
target_link_libraries(sound PRIVATE opus ole32 wtsapi32)
add_executable(check-sound check-sound.cpp)
target_compile_features(check-sound PRIVATE cxx_std_17)
target_link_libraries(check-sound PRIVATE opus)

install(TARGETS sound DESTINATION .)
install(FILES "${opus_SOURCE_DIR}/COPYING" DESTINATION . RENAME opus-LICENSE)
