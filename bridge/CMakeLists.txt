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

# claudebridge carries out what Claude asks for; claudepanel is what the user sees of it: the chat and
# the pointers. They are two files so that a fault in the second leaves the first at work.
add_library(claudebridge MODULE bridge.cpp)
add_library(claudepanel MODULE panel.cpp)
foreach(plugin claudebridge claudepanel)
    set_target_properties(${plugin} PROPERTIES PREFIX "" CXX_VISIBILITY_PRESET hidden)
    target_compile_options(${plugin} PRIVATE -Wall -Wextra)
    target_link_libraries(${plugin} PRIVATE Qt6::Core Qt6::Gui Qt6::Widgets Qt6::Network Qt6::Qml Qt6::Quick Qt6::QuickWidgets)
    if(MINGW)
        # Kdenlive's Windows build uses the UCRT runtime and ships libstdc++, libgcc and
        # winpthread next to kdenlive.exe; use those same copies.
        target_compile_definitions(${plugin} PRIVATE _UCRT)
        target_link_options(${plugin} PRIVATE -s)
    endif()
endforeach()
if(WIN32)
    target_link_libraries(claudepanel PRIVATE dwmapi user32)
endif()
