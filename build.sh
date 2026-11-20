#!/usr/bin/env bash
#
# build.sh — Build and verify the Blackjack CD Advantage Engine app.
#
# Usage:
#   ./build.sh              # Build server with g++ (fast, no CMake needed)
#   ./build.sh test         # Build and run exhaustive math & deviation suite
#   ./build.sh sim          # Build and run multi-threaded profitability & crossover simulator
#   ./build.sh cmake        # Build with CMake (alternative)
#   ./build.sh run          # Build (if needed) and start the server
#   ./build.sh run 9000     # Build and start on port 9000
#   ./build.sh clean        # Remove build artifacts
#   ./build.sh help         # Show this help
#
set -euo pipefail

# Resolve the directory this script lives in (project root).
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cd "$SCRIPT_DIR"

BUILD_DIR="build"
BIN="$BUILD_DIR/blackjack_cd"
CXX="${CXX:-g++}"
CXXFLAGS="-std=c++17 -O2 -I engine -I third_party"
LDFLAGS="-pthread"

usage() {
    sed -n '2,13p' "$0" | sed 's/^# \{0,1\}//'
}

do_build() {
    echo "==> Building blackjack_cd with $CXX ..."
    mkdir -p "$BUILD_DIR"
    $CXX $CXXFLAGS -o "$BIN" server/server.cpp engine/engine.cpp $LDFLAGS
    echo "==> Build complete: $BIN"
}

do_build_cmake() {
    echo "==> Building blackjack_cd with CMake ..."
    mkdir -p "$BUILD_DIR"
    cmake -S . -B "$BUILD_DIR" -DCMAKE_BUILD_TYPE=Release
    cmake --build "$BUILD_DIR" --config Release
    echo "==> Build complete: $BUILD_DIR/blackjack_cd"
}

do_run() {
    local port="${1:-8080}"
    if [[ ! -x "$BIN" ]]; then
        do_build
    fi
    echo "==> Starting server on http://localhost:$port"
    echo "    Open http://localhost:$port in your browser."
    echo "    Press Ctrl+C to stop."
    exec "$BIN" "$port"
}

do_test() {
    echo "==> Building and running test_engine with $CXX ..."
    mkdir -p "$BUILD_DIR"
    $CXX -std=c++17 -O2 -Wall -Wextra -I engine -o "$BUILD_DIR/test_engine" tests/test_engine.cpp engine/engine.cpp
    "$BUILD_DIR/test_engine"
}

do_sim() {
    echo "==> Building and running sim_profitability with $CXX ..."
    mkdir -p "$BUILD_DIR"
    $CXX -std=c++17 -O2 -Wall -Wextra -pthread -I engine -o "$BUILD_DIR/sim_profitability" tests/sim_profitability.cpp engine/engine.cpp
    "$BUILD_DIR/sim_profitability"
}

do_clean() {
    echo "==> Removing $BUILD_DIR ..."
    rm -rf "$BUILD_DIR"
    echo "==> Done."
}

case "${1:-build}" in
    build)
        do_build
        ;;
    test)
        do_test
        ;;
    sim)
        do_sim
        ;;
    cmake)
        do_build_cmake
        ;;
    run)
        do_run "${2:-8080}"
        ;;
    clean)
        do_clean
        ;;
    help|--help|-h)
        usage
        ;;
    *)
        echo "Unknown command: $1"
        usage
        exit 1
        ;;
esac
