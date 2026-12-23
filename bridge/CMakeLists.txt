# SPDX-License-Identifier: GPL-3.0-or-later
cmake_minimum_required(VERSION 3.21)
project(claudebridge LANGUAGES CXX)
set(CMAKE_CXX_STANDARD 17)
set(CMAKE_CXX_STANDARD_REQUIRED ON)
set(CMAKE_AUTOMOC ON)
if(NOT CMAKE_BUILD_TYPE)
    set(CMAKE_BUILD_TYPE Release)
endif()

# Build against the OLDEST Qt you want to support: Qt loads plugins built with an
# older minor version than its own, never with a newer one.
find_package(Qt6 6.8 REQUIRED COMPONENTS Core Gui Widgets Network Qml Quick QuickWidgets)

add_library(claudebridge MODULE bridge.cpp)
set_target_properties(claudebridge PROPERTIES PREFIX "" CXX_VISIBILITY_PRESET hidden)
target_compile_options(claudebridge PRIVATE -Wall -Wextra)
target_link_libraries(claudebridge PRIVATE Qt6::Core Qt6::Gui Qt6::Widgets Qt6::Network Qt6::Qml Qt6::Quick Qt6::QuickWidgets)

if(MINGW)
    # Kdenlive's Windows build uses the UCRT runtime and ships libstdc++, libgcc and
    # winpthread next to kdenlive.exe; use those same copies.
    target_compile_definitions(claudebridge PRIVATE _UCRT)
    target_link_options(claudebridge PRIVATE -s)
endif()
