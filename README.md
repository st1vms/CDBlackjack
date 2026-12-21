# Blackjack CD Advantage Engine

A real-time, **Composition-Dependent (CD)** blackjack strategy engine and web
dashboard focused on maximizing profitability for **Evolution Infinite Blackjack**,
**Evolution Power Blackjack**, **Evolution Free Bet Blackjack**, **Evolution Infinite
Fun Fun 21 Blackjack**, and **Classic 8D Live Blackjack (Evolution / Sisal)** (8D, 50% pen).
Type or click cards as they are dealt at the table and the engine computes exact
combinatorial EVs & variances, live **Dealer Hidden Card (D2 / Hole)** and next-card
predictions, complete next-card-aware live deviations (including Power `2×/3×/4×`
multipliers, Free Bet `Free Double / Free Split` & post-split Free-Hand plays,
Fun Fun 21 Bonus 21 / multi-card Double-Anytime plays, and 4-card / 5-card 6-Card
Charlie plays), exact Insurance/Even Money predictions, pre-round shoe edge, exact
Min-RoR / Max-SCORE Optimal Ramp & Kelly bet sizing, anti-kick skip tracking, and
side-bet `+EV` moments.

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
    exact composition-aware 3-, 4-, and 5-card 6CC Basic Strategy and a live
    4c/5c Charlie grid in Stream + Grid mode).
  - **Exact Composition-Dependent Insurance & Even Money** (`tens / rem` in
    Post-Deal, `tens / (rem - 1)` in Pre-Deal, exact `3×10s − N` margin,
    Pre-Deal 0/1/2-Ten conditional EVs, and exact multi-seat Risk-Averse
    Insurance/Even Money).
- **Five Focused 8D 50% Penetration Table Modes** — switchable before or during a session:
  - **Infinite (Evo 8D)**: 8D (416c), S17, NDAS, 1 Split, 6-Card Charlie, Peek, 50% pen (Any Pair + Bust It w/ BJ push + Hot 3 + 21+3).
  - **Power BJ (Evo 8D)**: 8D with **9s & 10s removed** (`J/Q/K` remain, 44c/deck = 352c, `98.80%` RTP), S17, **2× / 3× / 4× Double/Triple/Quadruple** on any 2 cards including after split (`DAS`), 1 Split, Peek, 0-sum balanced count (`8 = -1`), exact defensive `2×` vs `4×` & Risk-Averse `2×/3×/4×` selection (Evolution 44-card side-bet paytables: Any Pair `20/7` 96.58%, 21+3 `100/35/25/8/5` 96.09%, Hot 3 `100/20/4/2/1` 96.21%, Bust It `250/100/25/8/2/1` 94.71%).
  - **Free Bet (Evo 8D)**: 8D (416c, `98.45%` RTP), S17, NDAS (Vegas DAS configurable), **Dealer 22 Push**, **Free Double** (`FD/FDs`) on 2-card Hard `9–11`, **Free Split** (`FP`) on non-10 pairs (`A..9`), 6-Card Charlie, Peek, dedicated live **Post-Free-Split Free-Hand Strategy Grid & CD Deviations** (`0` risk on bust/loss), plus configurable Vegas H17 / DAS / Paid-Double / Paid-Split-10s rules (Any Pair + Bust It + Hot 3 + 21+3).
  - **Fun Fun 21 (Evo 8D)**: 8D with **10-spot cards removed** (`9s` & `J/Q/K` remain, 48c/deck = 384c, `99.37%` RTP), H17, DAS, 1 Split, **Double Down on ANY number of cards (≥ 2)**, **Player 21 / Natural BJ always beats Dealer 21 / BJ**, exact **Bonus 21** (`5c 2:1`, `6c 3:1`, `7c+ 4:1`, `6-7-8 2/3/4:1`, `7-7-7 3/4/5:1`) & **Super Bonus 21 (`7-7-7` vs Dealer `7` = `50:1`)**, dedicated live **Bonus 21 & Multi-Card Double Grid**, Walker balanced 48-card Hi-Lo (`A = -2`, strictly 0-sum), and Evolution 48-card side bets (**Match** `24/15/12/6/3` `97.01%`, **Bust It** `1/2/6/50/100/250` `98.15%`, **21+3** `97.53%`, **Hot 3** `97.14%`).
  - **Classic (8D 50%)**: 8D (416c), S17, DAS, 1 Split, Peek, 50% pen (Perfect Pairs + 21+3, 7-seat multi-hand covariance bar).
- **Exact Dealer Hidden Card (`D2 / Hole`) Predictions & Next-Card-Aware Deviations**:
  - Live **Dealer Hidden Card (D2 / Hole)** forecast conditioned on any Dealer Up-Card (`Any | 2..10, A`) with exact American Peek exclusion & renormalization vs. ENHC, Pre-Deal vs. Post-Deal up-card conditioning, `S17/H17` 2-card starting states (`Pat 17–20`, `Stiff 12–16`, `Most Likely Total`), exact final dealer outcomes (`Bust`, `Push 22`, `17–19`, `20–21`), and hottest valid hole ranks — displayed in the 4-column Initial Deal Estimator (all Infinite modes), Classic Stream bar, and Exact Hand panel.
  - Every Strategy Grid cell and Active Deviation across **all four Infinite modes** (`Infinite`, `Power BJ`, `Free Bet`, `Fun Fun 21`) and `Classic` incorporates exact live without-replacement next-card draw probabilities and post-peek dealer hole-card distributions (including widened multi-draw exact Pass-2 verification on borderline and deep-shoe cells) and exposes live `Next: Bust % (±Δ), Pat % (±Δ)` and `D2 Pat %, Dlr Bust %` drivers directly in tooltips.
- **Exact Min-RoR / Max-SCORE Optimal Ramp, Kelly & Anti-Kick (`1-in-2`) Profitability Engine**:
  - Supports **Optimal Ramp (Non-Kelly)** (calibrated Markov shoe solver using dense log sweep + exact Lagrangian fixed point `c*_MinRoR = Var / (2·EV)` and `c*_MaxSCORE = Var / EV` + local discrete chip refinement to strictly minimize RoR across `[Min Bet, Max Bet]`), **Kelly (Bankroll-Scaled)**, and **Max-EV Step (Bang-Bang)** sizing.
  - Supports **Table Presence / Anti-Kick Policies** (`Play-All`, `1-in-2 Anti-Kick`, `1-in-3`, `Wong-In Only`) with a live `Played (Z)` / `Skipped (X)` tracker (`SKIP HAND` vs `MIN BET (MUST PLAY)`), **Smart Adaptive Shoe-Age Wong-Out** (tighter early exit to avoid 25–35 rounds of `-EV` grinding, smoothly relaxed near the 50% cut card to avoid pointless late-shoe hops, alongside fixed thresholds), **Combined Main + `Bust It` Covariance-Aware Sizing & RoR** on Infinite 8D (`Cov(Main, BustIt) = +0.8834`, automatic `SNIPE BUST IT` skip override when net `+EV`, and Markov shoe-level combined EV/RoR modeling), and exact Gambler's Ruin `P(2x)` telemetry.
  - **Per-Seat Round Bankroll Rows (`Lock` / `2×` / `Win` / `Loss`)**: Renders one bet row per active seat (each defaulting to the suggested per-seat bet), with independent **Lock**, **2×** (double & lock), manual override, and **Win (`W`)** / **Loss (`L`)** buttons that update your bankroll and unlock the next bet suggestion.
  - **7-Seat Table Position Bar (`7 ← 1`) & Dynamic Seat Spreading (`1→2` / `1→3`)** in Classic 8D 50% mode
    (left-click = Your Seat green, right-click = Other Player blue, click
    again = neutral) drives exact **Multi-Hand Covariance Kelly** (`Cov ≈ 0.49`,
    `ρ ≈ 0.37` — the exact 73% rule, `+46% EV/rd` on 2 seats / `+72% EV/rd` on
    3 seats at equal RoR), **Dynamic `1→2` / `1→3` Seat Spreading** (holds 1 seat on `-EV`/thin `+EV` and automatically spreads to 2–3 seats on strong `+EV` with exact Markov EV/SCORE/RoR modeling), and **Schlesinger table-crowding analysis**
    (`cards/round`, `rounds/shoe`, `EV/shoe`, and optimal seat-spreading hints).
- **Complete Deviation Detection & Hit-Bust Zone Verification**:
  - Computes exact rule-aware fresh-shoe Total-Dependent Basic Strategy for any
    rule combination so live deviations have zero false positives.
  - Highlights **Illustrious 18 (#1–#18)**, **Fab 4 (#1–#4)**, full **Hit-Bust
    (`12–16` vs `2–A`)**, expanded Hard, Soft, Pair (with exact pair-specific
    labels), Surrender, ENHC, 6-Card Charlie (3c/4c/5c), 3+ card fallback
    (`Rh → Rs` / `D ↔ Ds`), and Risk-Averse deviations in both the
    **Live Active Deviations** bar and the **Live CD Strategy Grid**
    (`Post-Deal` / `Pre-Deal` modes, with exact `Δ(S−H)` margin tooltips).
- **Side Bets `+EV` Detector & Stealth Suit/Color Scanner** (fast rank-only input with exact Bayesian suit probabilities, plus a built-in zero-interaction `getDisplayMedia` **Stealth Card Suit & Color Scanner** supporting embedded casino iframes & popup windows, **30–60 FPS Fast Hole** tracking on Infinite, physical-felt temporal-delta tracking on Classic 7-Seat, `♠ ♣ ♥ ♦` classification with automatic `Red/Black` fallback, and exact 3-tier hierarchical combinatorics in both **Auto-Count** and **Paired Queue** modes):
  - **Infinite / Power / Free Bet / Fun Fun 21 Modes**: Any Pair (`25:1 / 8:1`, 95.90% RTP; Power `20/7` 96.58%), **Match** on Fun Fun 21 (`24/15/12/6/3`, 97.01% RTP), Bust It (`1:1..250:1` with exact Player-BJ Push rule, 94.12% Infinite / 94.71% Power / 98.15% Fun Fun 21 RTP, live `3c / 4c / 5c / 6c+` bust breakdown & `2/3/A` fuel delta), Hot 3 (`100/20/4/2/1`, 94.60% Infinite / 96.21% Power / 97.14% Fun Fun 21 RTP, live `19–20 / 21 / 777` odds & `7/A` fuel delta), 21+3 (`100/40/30/10/5`, 96.30% standard / 96.09% Power / 97.53% Fun Fun 21 RTP, live `Flush / Str / Trips / SF` breakdown & dominant suit delta).
  - **Classic 8D Mode**: Perfect Pairs (`25/12/6`, 95.90% RTP), 21+3 (96.30% RTP).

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
| `W` / `L` | Settle round **Won** (`+Round Bet`) / **Lost** (`−Round Bet`) — auto-adjusts bankroll & unlocks next bet suggestion |
| `C` / `Shift+Enter` | Confirm next (`C`) or all (`Shift+Enter`) queued Rank+Suit scanner detections |
| `V` / `Shift+V` | Dismiss queued scan (`V` = duplicate, `Shift+V` = log `NOT A CARD` negative to Trainer Inbox) |
| `Esc` | Clear pinned dealer column highlight in Strategy Grid |
| `N` or `Enter` | End round (clears hands, keeps depleted shoe) |

---

## Dedicated Persistent Scanner Trainer Studio (`/trainer.html`)

Open [`/trainer.html`](static/trainer.html) (or click **Trainer Studio** in the dashboard header) to train and persist two independent card recognition models (**Evolution Infinite** and **Classic 7-Seat**) stored on disk under `data/scanner/{infinite,classic}/`:
- Live `getDisplayMedia` capture with instant `Space` freeze-frame, 8-second burst clip scrubbing, and fast keyboard labeling (`A, 2–9, 0/T, J, Q, K` + `S/C/H/D` + `N` for `NOT A CARD`).
- Background Web Worker training of a 3-head neural + multi-prototype ensemble (`Card Validator`, `4-Suit`, `13-Rank`) with confusion matrices and deterministic clip replay benchmarking to eliminate duplicates.
- **Repo Default vs. Local Calibration Profiles:** Optimal tracked defaults live in `data/scanner/{infinite,classic}/config.json`, while machine-specific window crops/zones/threshold overrides save to gitignored local profiles under `data/scanner/{infinite,classic}/profiles/` (with explicit Save, Save As Profile, Rename, Delete, Revert, and Set as Repo Default controls synced across Dashboard and Trainer Studio).

---

## Instructions Page & Maintenance

The dashboard includes an integrated instructions page at
[`/instructions.html`](static/instructions.html) (linked from the **Instructions**
button in the top-right header).

> **Maintenance rule:** Keep [`static/instructions.html`](static/instructions.html)
> synchronized whenever table presets, rule defaults, keyboard shortcuts, input
> modes, side-bet paytables, or dashboard telemetry panels are updated.
