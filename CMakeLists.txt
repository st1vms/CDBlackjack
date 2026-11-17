cmake_minimum_required(VERSION 3.10)
project(BlackjackCD CXX)

set(CMAKE_CXX_STANDARD 17)
set(CMAKE_CXX_STANDARD_REQUIRED ON)

if(NOT CMAKE_BUILD_TYPE)
    set(CMAKE_BUILD_TYPE Release)
endif()

set(CMAKE_CXX_FLAGS_RELEASE "${CMAKE_CXX_FLAGS_RELEASE} -O2")

# --- Source layout ---
# engine/  : CD engine (header + impl)
# server/  : HTTP + WebSocket server (uses cpp-httplib, header-only)
# static/  : web UI served by the server
# third_party/httplib.h : single-header cpp-httplib

add_executable(blackjack_cd
    server/server.cpp
    engine/engine.cpp
)

target_include_directories(blackjack_cd PRIVATE
    ${CMAKE_SOURCE_DIR}/engine
    ${CMAKE_SOURCE_DIR}/third_party
)

# cpp-httplib is header-only; no extra link libs needed on most platforms.
# On some systems you may need to link pthread.
find_package(Threads REQUIRED)
target_link_libraries(blackjack_cd PRIVATE Threads::Threads)

enable_testing()
add_executable(test_engine
    tests/test_engine.cpp
    engine/engine.cpp
)
target_include_directories(test_engine PRIVATE ${CMAKE_SOURCE_DIR}/engine)
add_test(NAME test_engine COMMAND test_engine)

# Convenience target to copy static/ next to the binary (optional).
add_custom_command(TARGET blackjack_cd POST_BUILD
    COMMAND ${CMAKE_COMMAND} -E echo "Build complete. Run:"
    COMMAND ${CMAKE_COMMAND} -E echo "  cd ${CMAKE_SOURCE_DIR} && ./build/blackjack_cd [port]"
)
