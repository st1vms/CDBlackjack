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

find_package(Threads REQUIRED)
target_link_libraries(blackjack_cd PRIVATE Threads::Threads)

enable_testing()
add_executable(test_engine
    tests/test_engine.cpp
    engine/engine.cpp
)
target_include_directories(test_engine PRIVATE ${CMAKE_SOURCE_DIR}/engine)
add_test(NAME test_engine COMMAND test_engine)

add_executable(sim_profitability
    tests/sim_profitability.cpp
    engine/engine.cpp
)
target_include_directories(sim_profitability PRIVATE ${CMAKE_SOURCE_DIR}/engine)
target_link_libraries(sim_profitability PRIVATE Threads::Threads)

add_custom_command(TARGET blackjack_cd POST_BUILD
    COMMAND ${CMAKE_COMMAND} -E echo "Build complete. Run:"
    COMMAND ${CMAKE_COMMAND} -E echo "  cd ${CMAKE_SOURCE_DIR} && ./build/blackjack_cd [port]"
)
