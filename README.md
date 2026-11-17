# Blackjack CD Advantage Engine

A real-time, **Composition-Dependent (CD)** blackjack strategy engine and web
dashboard supporting both **Infinite Blackjack** (Evolution-style) and
**Classic Live Blackjack** (Evolution / Sisal / ENHC). Type or click cards as
they are dealt at the table and the engine computes exact combinatorial EVs,
optimal play, Insurance/Even Money, pre-round shoe edge, side-bet +EV moments,
and Kelly bet sizing.

Built in C++17 with a header-only HTTP/WebSocket server (`cpp-httplib`) and a
vanilla-JS frontend — no external runtime dependencies.

---

## Features

- **Exact Composition-Dependent (CD) Engine** — evaluates optimal play
  (Hit / Stand / Double / Split / Surrender) and exact variance from the true
  remaining shoe composition (`A..K`), including:
  - Proper **American Peek** conditioning (dealer has no Blackjack when asking
    player action vs `A`/`10`) vs **ENHC** (loses doubles/splits to dealer BJ).
  - Exact **Split** rules (`1..3` splits, no 3:2 BJ after split, split Aces
    1-card rule / configurable Hit/RSA, DAS/NDAS).
  - **Six-Card Charlie** support (auto-wins 1:1 on 6+ cards ≤ 21).
  - **Risk-Averse (RA)** certainty-equivalent option vs pure EV-Max.
- **Dual Table Modes (Presets)** — switchable before or during a session:
  - **Classic (Evolution / Sisal)**: 8D, S17, DAS, 1 Split, American Peek, no 6-Card Charlie (Side Bets: Perfect Pairs + 21+3).
  - **Infinite Blackjack**: 8D, S17, NDAS, 1 Split, 6-Card Charlie, American Peek (Side Bets: Any Pair + Bust It + Hot 3 + 21+3).
- **Pre-Round Advantage & Kelly Bankroll Sizing**:
  - Computes exact **pre-round shoe edge** and **hand variance** across all
    initial hands (`550` combinations) to power **Wonging (`BET +EV` vs `WONG OUT / MIN`)**,
    **Kelly bet sizing** in both `%` and currency (`€/$`), **N0**, and **SCORE**.
  - **Insurance / Even Money** exact CD detector when dealer shows Ace (`P(10) > 1/3`).
  - **Basic Strategy & Illustrious 18 / Fab 4** deviation banner highlighting
    when exact CD play beats static Basic Strategy.
- **Side Bets `+EV` Detector** (mode-aware):
  - **Infinite Mode**: Any Pair (`25:1 / 8:1`), Bust It (`1:1..250:1`), Hot 3 (`100/20/4/2/1`), 21+3 (`100/40/30/10/5`).
  - **Classic Mode**: Perfect Pairs (`25/12/6`), 21+3 (`100/40/30/10/5`).
  - Highlights the best active side bet and recommends exact Kelly sizing whenever `EV > 0`.
- **Interactive Split Hands & Chronological Undo**:
  - Split pairs into `Hand 1`, `Hand 2`, ... (`P` or Split button) and track hits
    on each split hand independently.
  - Five input modes (`SHARED`, `DEALER`, `MY_HIT`, `DEALER_DRAW`, `TABLE_HIT`)
    with chronological global undo (`U`) and per-mode undo (`Backspace`).

---

## Quick Start

```bash
# 1. Run mathematical verification suite
./build.sh test

# 2. Build and start the server (http://localhost:8080)
./build.sh run
```

### Other build commands

```bash
./build.sh          # compile -> build/blackjack_cd
./build.sh test     # compile and run tests/test_engine.cpp
./build.sh cmake    # build with CMake + CTest
./build.sh run 9000 # build (if needed) and start on port 9000
./build.sh clean    # delete build/
```

---

## Keyboard Shortcuts

| Key | Action |
|-----|--------|
| `1` or `A` | Ace (`A`) |
| `2`–`9` | `2` through `9` |
| `0` or `T` | `10` |
| `/` or `J` | Jack (`J`) |
| `*` or `Q` | Queen (`Q`) |
| `-` or `K` | King (`K`) |
| `P` | Split active pair |
| `Backspace` | Undo last card of active mode |
| `U` | Undo last card globally |
| `N` | End round (clears hands, keeps depleted shoe) |

---

## Instructions Page & Maintenance

The dashboard includes an integrated instructions page at
[`/instructions.html`](static/instructions.html) (linked from the **Instructions**
button in the top-right header).

> **Maintenance rule:** Keep [`static/instructions.html`](static/instructions.html)
> synchronized whenever table presets, rule defaults, keyboard shortcuts, input
> modes, side-bet paytables, or dashboard telemetry panels are updated.
