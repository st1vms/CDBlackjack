# Blackjack CD Advantage Engine

A real-time, **Composition-Dependent (CD)** blackjack strategy engine and web
dashboard supporting **Evolution Infinite Blackjack**, **Classic Live Blackjack
(Evolution / Sisal)**, **Land-Based 6D/8D Shoes**, and **Single/Double Deck**
games. Type or click cards as they are dealt at the table and the engine
computes exact combinatorial EVs & variances, optimal play & live deviations,
Insurance/Even Money, pre-round shoe edge, Play-All Kelly bet sizing &
profitability analysis, and side-bet `+EV` moments.

Built in C++17 with a header-only HTTP/WebSocket server (`cpp-httplib`) and a
vanilla-JS frontend — no external runtime dependencies.

---

## Features

- **Exact Composition-Dependent (CD) Engine** — evaluates optimal play
  (`Hit / Stand / Double / Split / Surrender`) and exact variance from the true
  remaining shoe composition (`A..K`), including:
  - Exact **American Peek Bayesian hole-card conditioning** (conditioning both
    dealer outcomes and player draw probabilities on the dealer not holding BJ)
    vs **ENHC** (losing doubles/splits to dealer BJ).
  - Exact **Split** rules (`1..3` splits, no 3:2 BJ after split, split Aces
    1-card / Hit / RSA, DAS/NDAS) with **exact shared-dealer split covariance**.
  - **Six-Card Charlie** support (auto-wins 1:1 on 6+ cards ≤ 21, including
    exact 6CC multi-card Basic Strategy).
  - **Risk-Averse (RA)** certainty-equivalent plays and RA Insurance/Even Money
    using your actual active Play-All bet fraction of bankroll.
- **Four Table Presets** — switchable before or during a session:
  - **Infinite (Evo 8D)**: 8D, S17, NDAS, 1 Split, 6-Card Charlie, Peek, 50% pen (Any Pair + Bust It w/ BJ push + Hot 3 + 21+3).
  - **Classic (Evo/Sisal 8D)**: 8D, S17, DAS, 1 Split, Peek, 50% pen (Perfect Pairs + 21+3).
  - **Land 6D (75% Pen)**: 6D, S17, DAS, 3 Splits, Late Surrender, Peek, 75% pen.
  - **Double Deck (2D)**: 2D, H17, DAS, 3 Splits, Peek, 65% pen.
- **Play-All Kelly, Non-Kelly Optimal Ramp & Anti-Kick (`1-in-2`) Micro-Bankroll Mode**:
  - Supports **Kelly (Bankroll-Scaled)**, **Optimal Ramp (Non-Kelly)** (Markov shoe solver that auto-calibrates the exact Min-RoR / Max-SCORE ramp across `[Min Bet, Max Bet]` with optional chip rounding), and **Max-EV Step (Bang-Bang)** sizing.
  - Supports **Table Presence / Anti-Kick Policies** (`Play-All`, `1-in-2 Anti-Kick`, `1-in-3`, `Wong-In Only`) with a live `Played (Z)` / `Skipped (X)` tracker (`SKIP HAND` vs `MIN BET (MUST PLAY)`), optional **Cold-Shoe Wong-Out** (`Leave ≤ -0.6% / -0.8% / -1.0%`), **Side-Bet Skip Overrides** (e.g., `+EV` *Bust It* on Infinite 8D), and exact Gambler's Ruin `P(2x)` micro-bankroll telemetry.
  - **7-Seat Table Position Bar (`7 ← 1`)** in Classic / Land 6D / Double Deck
    presets (left-click = Your Seat green, right-click = Other Player blue, click
    again = neutral) drives exact **Multi-Hand Covariance Kelly** (`Cov ≈ 0.49`,
    `ρ ≈ 0.37` — the exact 73% rule, `+46% EV/rd` on 2 seats / `+72% EV/rd` on
    3 seats at equal RoR) and **Schlesinger table-crowding analysis**
    (`cards/round`, `rounds/shoe`, `EV/shoe`, and optimal seat-spreading hints).
- **Complete Deviation Detection & Hit-Bust Zone Verification**:
  - Computes exact rule-aware fresh-shoe Total-Dependent Basic Strategy for any
    rule combination (`1–8D`, `S17/H17`, `DAS/NDAS`, `Peek/ENHC`, `LS`, `6CC`,
    `6:5/3:2`) so live deviations have zero false positives.
  - Highlights **Illustrious 18 (#1–#18)**, **Fab 4 (#1–#4)**, full **Hit-Bust
    (`12–16` vs `2–A`)**, expanded Hard, Soft, Pair, Surrender, ENHC, 6-Card
    Charlie, 3+ card fallback (`Rh → Rs`), and Risk-Averse deviations in both the
    **Live Active Deviations** bar and the 30×10 **Live CD Strategy Grid**
    (`Post-Deal` / `Pre-Deal` modes, with exact `Δ(S−H)` margin tooltips).
- **Side Bets `+EV` Detector** (fast rank-only input with exact Bayesian suit probabilities):
  - **Infinite Mode**: Any Pair (`25:1 / 8:1`, 95.90% RTP), Bust It (`1:1..250:1` with exact Player-BJ Push rule, 94.12% RTP), Hot 3 (`100/20/4/2/1`, 94.60% RTP), 21+3 (`100/40/30/10/5`, 96.30% RTP).
  - **Classic / Land / 2D Modes**: Perfect Pairs (`25/12/6`, 95.90% RTP), 21+3 (96.30% RTP).

---

## Quick Start

```bash
# 1. Run exhaustive mathematical & deviation verification suite
./build.sh test

# 2. Run multi-threaded real-shoe profitability & empirical crossover simulator
./build.sh sim

# 3. Build and start the server (http://localhost:8080)
./build.sh run
```

### Other build commands

```bash
./build.sh          # compile -> build/blackjack_cd
./build.sh test     # compile and run tests/test_engine.cpp
./build.sh sim      # compile and run tests/sim_profitability.cpp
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
| `B` / `D` / `H` / `R` / `O` | Jump directly to Base / Dealer Up / My Hit / Dealer Draw / Table Hit |
| `+` or `Space` | Advance to next input mode (`Shift` steps back) |
| `F` | Toggle Auto-Flow (2 player cards → Dealer Up → My Hit) |
| `Tab` / `←` / `→` | Switch split hands (or step modes when not split) |
| `Backspace` | Undo last card (global in Stream, active mode in Exact Hand) |
| `U` or `.` / `,` | Undo last card globally |
| `Z` / `X` | Mark round **Played** (resets skip counter) / **Skipped** (increments anti-kick skip counter) |
| `Esc` | Clear pinned dealer column highlight in Strategy Grid |
| `N` or `Enter` | End round (clears hands, keeps depleted shoe) |

---

## Instructions Page & Maintenance

The dashboard includes an integrated instructions page at
[`/instructions.html`](static/instructions.html) (linked from the **Instructions**
button in the top-right header).

> **Maintenance rule:** Keep [`static/instructions.html`](static/instructions.html)
> synchronized whenever table presets, rule defaults, keyboard shortcuts, input
> modes, side-bet paytables, or dashboard telemetry panels are updated.
