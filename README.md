# Infinite Blackjack — CD Telemetry Dashboard

A real-time, **Composition-Dependent (CD)** blackjack strategy engine and web
dashboard for **Infinite Blackjack** (Evolution-style rules). Type cards as they
are dealt at the table and the app instantly computes the mathematically optimal
play (Hit / Stand / Double / Split / Surrender), the exact expected value of each
action, side-bet EVs, Kelly bet sizing, and the live deck composition.

Built in C++17 with a header-only HTTP/WebSocket server (cpp-httplib) and a
vanilla-JS frontend — no build-time dependencies beyond a C++17 compiler.

---

## Features

- **Exact CD engine** — evaluates optimal play from the *exact* remaining deck
  composition (per-rank card counts), not just a running count.
- **Infinite Blackjack rules** — 8 decks, S17, NDAS, 1 split, **Six-Card Charlie**
  (6 cards ≤ 21 auto-wins 1:1), American peek.
- **Four input modes** (mutually exclusive) so you can track the shared hand,
  the dealer up-card, your personal hit path, and other players' draws
  independently:
  | Mode | Purpose |
  |------|---------|
  | `SHARED` | Base / shared player hand (the first two community cards) |
  | `DEALER` | Dealer up-card |
  | `MY_HIT` | Your personal hit path (added to the evaluated hand) |
  | `TABLE_HIT` | Other players' draws (depletes the shoe only) |
- **Live telemetry** — running count, true count, decks remaining, cards left,
  per-action EV, optimal move, pre-round side bets (Any Pair, Bust It),
  Kelly bet sizing, deck-composition bar chart, recent-card log, and the last
  10 table/other hits.
- **Undo & reset** — `Backspace` undoes the last card of the *active* mode;
  `U` undoes the most-recently-used mode; **Reset Shoe** clears everything.
- **Configurable rules** — decks, H17/S17, DAS/NDAS, ENHC, late surrender,
  and Kelly fraction are all adjustable live from the UI.

---

## Requirements

- A **C++17** compiler (`g++` 9+ or `clang++` 10+).
- That's it. The only third-party dependency is the single-header
  [`httplib.h`](third_party/httplib.h) (cpp-httplib), already vendored in
  `third_party/`. No CMake, no package manager, no network access needed to build.

---

## Quick Start

```bash
# 1. Build and run (starts on http://localhost:8080)
./build.sh run

# 2. Open in your browser
#    http://localhost:8080
```

Or, step by step:

```bash
./build.sh          # compile -> build/blackjack_cd
./build/blackjack_cd 8080   # run on port 8080
```

### Other build commands

```bash
./build.sh cmake    # build with CMake instead of direct g++
./build.sh run 9000 # build (if needed) and run on port 9000
./build.sh clean    # delete the build/ directory
./build.sh help     # show help
```

> **Tip:** set `CXX=clang++ ./build.sh` to build with Clang instead of g++.

---

## Using the App

1. **Start the server** (`./build.sh run`) and open the printed URL.
2. **Pick an input mode** with the four buttons at the top:
   - Start in **Base Hand / Shared** and type the two community cards.
   - Switch to **Dealer Up-Card** and type the dealer's up-card.
   - Switch to **My Hit** for each card you draw.
   - Switch to **Table / Other Hit** for cards other players draw (these only
     affect the count/composition, not your hand).
3. **Type cards** using the key map below. The dashboard updates instantly.
4. **Undo** a card with `Backspace` (active mode) or `U` (most recent mode).
5. **Reset the shoe** with the **Reset Shoe** button when a new shoe is dealt.

### Key map

| Key | Card |
|-----|------|
| `1` | A (Ace) |
| `2`–`9` | 2 through 9 |
| `0` | 10 |
| `/` | J (Jack) |
| `*` | Q (Queen) |
| `-` | K (King) |
| `Backspace` | Undo last card (active mode) |
| `U` | Undo last card (most recent mode) |

### Reading the dashboard

- **Optimal Play** — the recommended action (Hit/Stand/Double/Split/Surrender)
  with the EV of each option; the best row is highlighted.
- **Expected Value** — EV per unit bet for each action (green = +EV, red = −EV).
- **Remaining Deck Composition** — bar chart of how many of each rank are left.
- **Side Bets** — pre-round EV and a green/red light for Any Pair and Bust It
  (dealer 3+ card bust). 21+3 and Hot 3 were removed because they depend on
  the player's own dealt cards and cannot be predicted before the round starts.
- **Kelly Bet Sizing** — your edge and the recommended bet size for the chosen
  Kelly fraction (slider: No bet → Full Kelly).
- **Recent Cards** — the last 20 cards recorded.
- **Table / Other Hits (last 10)** — the last 10 `TABLE_HIT` cards.

---

## How It Works

### The CD engine (`engine/`)

`CdEngine` keeps an exact `DeckState` (remaining count per rank) and computes the
expected value of every legal action by recursively exploring the player's draw
tree (`evHit` / `evStand` / `evDouble` / `evSplit`) against the dealer's final
outcome distribution (`dealerOutcome`). The dealer draw tree is memoized per
`(up-card, hole-card)` pair within a single evaluation, so it is computed once
instead of once per decision node.

- **Six-Card Charlie:** a hand of 6 cards totalling ≤ 21 returns EV `+1.0`
  (instant 1:1 win), overriding normal evaluation.
- **Kelly sizing:** `kellyFraction(edge, variance, fraction)` scales the full
  Kelly criterion by the chosen fraction (default Quarter-Kelly).

### The server (`server/`)

A single `CdEngine` instance is shared across connections (single-user local
tool). The WebSocket endpoint (`/ws`) accepts small JSON commands
(`card_input`, `undo`, `reset`, `settings`, `kelly`, `ping`) and pushes a full
telemetry JSON snapshot back after every message. The static `static/` directory
is served over HTTP, with an SPA fallback to `index.html`.

### The frontend (`static/`)

Vanilla JS, no frameworks. A `keydown` listener maps keys to cards and sends
`{type, mode, value}` over the WebSocket. Incoming telemetry is coalesced with
`requestAnimationFrame` so rapid keystrokes render at most once per frame. The
deck-composition chart is drawn on a `<canvas>` with no external library.

---

## Configuration

All rules can be changed live from the **Game Settings** panel (no rebuild
needed):

| Setting | Options |
|---------|---------|
| Decks | 1, 2, 3, 4, 6, 7, 8 (default **8**) |
| Soft 17 | Hit (H17) / Stand (S17, default) |
| Double After Split | Yes (DAS) / No (NDAS, default) |
| European No Hole Card | No (default) / Yes (ENHC) |
| Late Surrender | Yes / No (default) |
| Kelly fraction | slider 0 → 1 (default **0.25**, Quarter-Kelly) |

---

## Notes & Limitations

- **Single-user, local tool.** One engine instance; not designed for concurrent
  multi-client use or production deployment.
- **No authentication / TLS.** Intended for local use. If you expose it on a
  network, put it behind a reverse proxy with TLS.
- **EV depth.** The player draw tree is bounded (`kMaxHitDepth = 6`), which is
  more than enough for practical play (and required for Six-Card Charlie).

---
