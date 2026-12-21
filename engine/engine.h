#pragma once
// engine.h — Composition-Dependent (CD) Blackjack strategy & telemetry engine.
//
// Computes exact Combinatorial Expected Value (EV) and Variance for every legal
// move (Hit, Stand, Double, Split, Surrender) and Insurance given the exact
// remaining deck composition, focused on maximizing profitability for:
//   - Evolution Infinite Blackjack (8D, S17, NDAS, 1 Split, 6CC, Peek, 50% pen)
//   - Classic 8D 50% Pen Blackjack (8D, S17, DAS, 1 Split, Peek, 50% pen)
//
// All EVs are expressed in units of the base bet (a 1:1 win = +1.0).

#include <array>
#include <cstdint>
#include <limits>
#include <string>
#include <vector>

namespace bj {

// ---------------------------------------------------------------------------
// Card ranks (1..13 map to A,2..10,J,Q,K; 0 = R_NONE)
// ---------------------------------------------------------------------------
enum Rank : int {
    R_NONE = 0,
    R_ACE = 1,
    R_2 = 2,
    R_3 = 3,
    R_4 = 4,
    R_5 = 5,
    R_6 = 6,
    R_7 = 7,
    R_8 = 8,
    R_9 = 9,
    R_10 = 10,
    R_J = 11,
    R_Q = 12,
    R_K = 13,
    R_COUNT = 14
};

// Blackjack point value of a rank (Ace = 11 by default; 1/11 handled by handTotal).
inline int faceValue(Rank r) {
    switch (r) {
        case R_ACE: return 11;
        case R_J: case R_Q: case R_K: return 10;
        default: return static_cast<int>(r);
    }
}

// Reduced value index 1..10 (1 = Ace, 2..9 = pips, 10 = 10/J/Q/K).
inline int cardVal(Rank r) {
    if (r >= R_10 && r <= R_K) return 10;
    return static_cast<int>(r);
}

// Human-readable label for a rank (empty string for R_NONE).
inline std::string rankLabel(Rank r) {
    switch (r) {
        case R_NONE: return "";
        case R_ACE: return "A";
        case R_10: return "10";
        case R_J: return "J";
        case R_Q: return "Q";
        case R_K: return "K";
        default: return std::to_string(static_cast<int>(r));
    }
}

// Hi-Lo tag for a rank:
//   - Standard 52-card shoe: 2..6 = +1, 7..9 = 0, 10/J/Q/K/A = -1 (+20 vs -20)
//   - Power BJ 44-card shoe (no 9s/10s): 8 = -1 so each deck is 0-sum (+20 vs -20)
//   - Fun Fun 21 / Spanish 21 48-card shoe (no 10s): Walker balanced Hi-Lo (A = -2,
//     J/Q/K = -1, 7..9 = 0, 2..6 = +1 -> strictly 0-sum balanced +20 vs -20).
inline int hiLoTag(Rank r, bool noNinesAndTens = false, bool noTens = false) {
    if (r == R_NONE) return 0;
    if (r >= R_2 && r <= R_6) return +1;
    if (noNinesAndTens) {
        if (r == R_8) return -1;
        if (r == R_7 || r == R_9 || r == R_10) return 0;
        return -1;  // J, Q, K, A
    }
    if (noTens) {
        if (r == R_ACE) return -2;
        if (r == R_10) return 0;
        if (r >= R_7 && r <= R_9) return 0;
        return -1;  // J, Q, K
    }
    if (r >= R_7 && r <= R_9) return 0;
    return -1;  // 10, J, Q, K, A
}

// ---------------------------------------------------------------------------
// 3-Tier Card Suit / Color Observation (Exact Suit ⊂ Color-Only ⊂ Unknown)
// ---------------------------------------------------------------------------
enum class SuitObs : int {
    Unknown  = 0,  // Rank-only (no suit/color observed)
    Spades   = 1,  // ♠ (Black)
    Clubs    = 2,  // ♣ (Black)
    Hearts   = 3,  // ♥ (Red)
    Diamonds = 4,  // ♦ (Red)
    Black    = 5,  // Color-only fallback (♠ or ♣)
    Red      = 6   // Color-only fallback (♥ or ♦)
};

inline const char* suitCode(SuitObs s) {
    switch (s) {
        case SuitObs::Spades:   return "S";
        case SuitObs::Clubs:    return "C";
        case SuitObs::Hearts:   return "H";
        case SuitObs::Diamonds: return "D";
        case SuitObs::Black:    return "B";
        case SuitObs::Red:      return "R";
        default:                return "";
    }
}

inline const char* suitGlyph(SuitObs s) {
    switch (s) {
        case SuitObs::Spades:   return "\xE2\x99\xA0"; // ♠
        case SuitObs::Clubs:    return "\xE2\x99\xA3"; // ♣
        case SuitObs::Hearts:   return "\xE2\x99\xA5"; // ♥
        case SuitObs::Diamonds: return "\xE2\x99\xA6"; // ♦
        case SuitObs::Black:    return "\xC2\xB7""B";  // ·B
        case SuitObs::Red:      return "\xC2\xB7""R";  // ·R
        default:                return "";
    }
}

inline SuitObs parseSuitObs(const std::string& str) {
    if (str == "S" || str == "s" || str == "spades")   return SuitObs::Spades;
    if (str == "C" || str == "c" || str == "clubs")    return SuitObs::Clubs;
    if (str == "H" || str == "h" || str == "hearts")   return SuitObs::Hearts;
    if (str == "D" || str == "d" || str == "diamonds") return SuitObs::Diamonds;
    if (str == "B" || str == "b" || str == "black")    return SuitObs::Black;
    if (str == "R" || str == "r" || str == "red")      return SuitObs::Red;
    return SuitObs::Unknown;
}

struct RankSuitState {
    std::array<int, 4> exactDealt{};  // 0=Spades, 1=Clubs, 2=Hearts, 3=Diamonds
    int blackDealt = 0;               // Color-only Black removals
    int redDealt = 0;                 // Color-only Red removals
    int unknownDealt = 0;             // Rank-only removals

    void reset() {
        exactDealt.fill(0);
        blackDealt = 0;
        redDealt = 0;
        unknownDealt = 0;
    }

    bool hasSuitOrColor() const {
        return exactDealt[0] > 0 || exactDealt[1] > 0 ||
               exactDealt[2] > 0 || exactDealt[3] > 0 ||
               blackDealt > 0 || redDealt > 0;
    }
};

struct SuitTelemetry {
    bool active = false;                  // true iff >=1 suit or color observation recorded
    int scannedCount = 0;                 // total cards with suit/color (paired + independent)
    int pairedCount = 0;                  // cards with per-rank suit/color
    int independentCount = 0;             // shoe-wide independent suit/color scans
    std::array<double, 4> remaining{};    // expected remaining [S, C, H, D]
    std::array<int, 4> dealtExact{};      // total exact dealt [S, C, H, D]
    int dealtBlackOnly = 0;               // total color-only Black dealt
    int dealtRedOnly = 0;                 // total color-only Red dealt
    std::string dominantSuit;             // "S", "C", "H", or "D"
    double dominantDeltaPct = 0.0;        // max suit share minus 0.25 (e.g. +0.062 = +6.2%)
    double pFlush3 = 0.0625;              // live 3-distinct-rank flush probability (fresh = 6.25%)
    std::array<std::array<double, 4>, R_COUNT> rankRemaining{};  // remaining [rank][S,C,H,D]
    std::array<std::array<int, 4>, R_COUNT> rankDealtExact{};    // exact dealt [rank][S,C,H,D]
    std::array<bool, R_COUNT> rankExact{};                       // true iff exact 4-suit tracking for rank
};

// ---------------------------------------------------------------------------
// Table presets & configurable rules (8D 50% Pen focus: Infinite, Classic, Power, Free Bet, Fun Fun 21)
// ---------------------------------------------------------------------------
enum class TablePreset : int {
    Infinite = 0, // Evolution Infinite Blackjack (8D, S17, NDAS, 1 split, 6CC, Peek, 50% pen)
    Classic  = 1, // Classic 8D Live Blackjack (Evolution/Sisal: 8D, S17, DAS, 1 split, Peek, 50% pen)
    Power    = 2, // Evolution Power Blackjack (8D no 9s/10s, S17, 2x/3x/4x incl. DAS, 1 split, Peek)
    FreeBet  = 3, // Evolution Free Bet Blackjack (8D, S17, Push 22, Free Dbl 9-11, Free Split non-10, 6CC)
    FunFun21 = 4  // Evolution Infinite Fun Fun 21 (8D no 10s, H17, DAS, Dbl any cards, 21 always wins, Bonus 21)
};

inline const char* presetName(TablePreset p) {
    switch (p) {
        case TablePreset::Infinite: return "infinite";
        case TablePreset::Classic:  return "classic";
        case TablePreset::Power:    return "power";
        case TablePreset::FreeBet:  return "freebet";
        case TablePreset::FunFun21: return "funfun21";
        default:                    return "infinite";
    }
}

inline bool isInfiniteFamilyPreset(TablePreset p) {
    return p != TablePreset::Classic;
}

inline double defaultPenetrationForPreset(TablePreset) {
    return 0.50;
}

struct Rules {
    TablePreset preset = TablePreset::Infinite;
    int decks = 8;                    // 1..8 (default 8D)
    bool dealerHitsSoft17 = false;    // H17 = true, S17 = false
    bool doubleAfterSplit = false;    // DAS
    bool europeanNoHoleCard = false;  // false = American Peek, true = ENHC
    bool lateSurrender = false;       // Late Surrender
    double blackjackPayout = 1.5;     // 1.5 (3:2) or 1.2 (6:5)
    bool sixCardCharlie = true;       // 6 cards <= 21 auto-wins 1:1
    int maxSplits = 1;                // 1 = 2 hands max, 3 = 4 hands max
    bool hitSplitAces = false;        // Can hit (and double if DAS) split Aces?
    bool resplitAces = false;         // Can re-split Aces (RSA)?

    // Power Blackjack, Free Bet Blackjack & Infinite Fun Fun 21 variant rules
    bool noNinesAndTens = false;          // Power BJ: 9s (R_9) and 10s (R_10) removed; J/Q/K remain (44 cards/deck)
    bool noTens = false;                  // Fun Fun 21: 10-spot cards (R_10) removed; 9s & J/Q/K remain (48 cards/deck)
    bool tripleQuadruple = false;         // Power BJ: allow 2x (Double), 3x (Triple), 4x (Quadruple) on 2 cards
    bool dealerPush22 = false;            // Free Bet BJ: dealer 22 pushes all surviving non-BJ non-Charlie hands
    bool freeDouble9_10_11 = false;       // Free Bet BJ: house-funded Free Double on 2-card Hard 9, 10, 11
    bool freeBetRestrictPaidDbl = false;  // Evolution Free Bet BJ: doubling only offered on Free-Double hands
    bool freeSplitNoTens = false;         // Free Bet BJ: house-funded Free Split on all pairs except 10-value
    bool freeBetRestrictSplitTens = false;// Evolution Free Bet BJ: 10-value pairs cannot be split
    bool player21AlwaysWins = false;      // Fun Fun 21: player 21 (incl. natural BJ) always beats dealer 21/BJ
    bool doubleOnAnyCards = false;        // Fun Fun 21: double down allowed on any number of cards (>= 2)
    bool funFunBonuses = false;           // Fun Fun 21: Bonus 21 (5c 2:1, 6c 3:1, 7c+ 4:1, 678 2/3/4:1, 777 3/4/5:1, Super 50:1)

    int cardsPerDeck() const { return noNinesAndTens ? 44 : (noTens ? 48 : 52); }
    int ranksPerSuit() const { return noNinesAndTens ? 11 : (noTens ? 12 : 13); }
    int maxPerRank(Rank r) const {
        if (r < R_ACE || r >= R_COUNT) return 0;
        if (noNinesAndTens && (r == R_9 || r == R_10)) return 0;
        if (noTens && r == R_10) return 0;
        return 4 * std::max(1, decks);
    }

    static Rules infinitePreset() {
        Rules r;
        r.preset = TablePreset::Infinite;
        r.decks = 8;
        r.dealerHitsSoft17 = false;
        r.doubleAfterSplit = false;
        r.europeanNoHoleCard = false;
        r.lateSurrender = false;
        r.blackjackPayout = 1.5;
        r.sixCardCharlie = true;
        r.maxSplits = 1;
        r.hitSplitAces = false;
        r.resplitAces = false;
        return r;
    }

    static Rules classicPreset(bool enhc = false, int maxSplits = 1) {
        Rules r;
        r.preset = TablePreset::Classic;
        r.decks = 8;
        r.dealerHitsSoft17 = false;
        r.doubleAfterSplit = true;
        r.europeanNoHoleCard = enhc;
        r.lateSurrender = false;
        r.blackjackPayout = 1.5;
        r.sixCardCharlie = false;
        r.maxSplits = maxSplits;
        r.hitSplitAces = false;
        r.resplitAces = false;
        return r;
    }

    static Rules powerPreset() {
        Rules r;
        r.preset = TablePreset::Power;
        r.decks = 8;
        r.dealerHitsSoft17 = false;
        r.doubleAfterSplit = true;
        r.europeanNoHoleCard = false;
        r.lateSurrender = false;
        r.blackjackPayout = 1.5;
        r.sixCardCharlie = false;
        r.maxSplits = 1;
        r.hitSplitAces = false;
        r.resplitAces = false;
        r.noNinesAndTens = true;
        r.tripleQuadruple = true;
        return r;
    }

    static Rules freeBetPreset(bool evoStrict = true) {
        Rules r;
        r.preset = TablePreset::FreeBet;
        r.decks = 8;
        r.dealerHitsSoft17 = !evoStrict; // Evolution Free Bet = S17; Vegas Geoff Hall = H17
        r.doubleAfterSplit = !evoStrict; // Evolution Free Bet = NDAS (98.45% RTP); Vegas = DAS
        r.europeanNoHoleCard = false;
        r.lateSurrender = false;
        r.blackjackPayout = 1.5;
        r.sixCardCharlie = evoStrict;    // Evolution Infinite Free Bet = 6CC active
        r.maxSplits = evoStrict ? 1 : 3;
        r.hitSplitAces = false;
        r.resplitAces = !evoStrict;
        r.dealerPush22 = true;
        r.freeDouble9_10_11 = true;
        r.freeBetRestrictPaidDbl = evoStrict;
        r.freeSplitNoTens = true;
        r.freeBetRestrictSplitTens = evoStrict;
        return r;
    }

    static Rules funFun21Preset() {
        Rules r;
        r.preset = TablePreset::FunFun21;
        r.decks = 8;
        r.dealerHitsSoft17 = true;       // Evolution Infinite Fun Fun 21 = H17
        r.doubleAfterSplit = true;       // DAS allowed
        r.europeanNoHoleCard = false;    // American Peek
        r.lateSurrender = false;         // No Surrender
        r.blackjackPayout = 1.5;         // 3:2 (and beats Dealer BJ!)
        r.sixCardCharlie = false;        // Replaced by 5c/6c/7c+ Bonus 21
        r.maxSplits = 1;                 // 1 Split (2 hands max)
        r.hitSplitAces = false;          // 1 card per split Ace
        r.resplitAces = false;
        r.noTens = true;                 // 48-card decks (no 10s; J/Q/K remain)
        r.player21AlwaysWins = true;     // Player 21/BJ always beats Dealer 21/BJ
        r.doubleOnAnyCards = true;       // Double down on any number of cards (>= 2)
        r.funFunBonuses = true;          // Bonus 21 + 50:1 Super Bonus (7-7-7 vs 7)
        return r;
    }
};

// ---------------------------------------------------------------------------
// Betting Mode, Anti-Kick Skip Policy & Table Limit Configuration
// ---------------------------------------------------------------------------
enum class BettingMode : int {
    Kelly = 0,       // Bankroll-scaled fractional Kelly (default, classic AP)
    OptimalRamp = 1, // Non-Kelly Spread Ramp: auto-calibrated slope c* for [minBet, maxBet]
    MaxEvStep = 2    // Non-Kelly Bang-Bang Step: minBet on forced -EV, maxBet immediately on +EV
};

inline const char* bettingModeName(BettingMode m) {
    switch (m) {
        case BettingMode::Kelly: return "kelly";
        case BettingMode::OptimalRamp: return "ramp";
        case BettingMode::MaxEvStep: return "step";
        default: return "kelly";
    }
}

enum class SkipPolicy : int {
    PlayAll = 0,     // Play 100% of rounds (0 consecutive skips)
    OneInTwo = 1,    // Anti-kick: play at least 1 hand every 2 rounds (max 1 consec skip)
    OneInThree = 2,  // Anti-kick: play at least 1 hand every 3 rounds (max 2 consec skips)
    WongInOnly = 3   // Pure Wong-In: sit out all -EV rounds, bet only when edge > 0
};

inline const char* skipPolicyName(SkipPolicy s) {
    switch (s) {
        case SkipPolicy::PlayAll: return "playall";
        case SkipPolicy::OneInTwo: return "1in2";
        case SkipPolicy::OneInThree: return "1in3";
        case SkipPolicy::WongInOnly: return "wongin";
        default: return "playall";
    }
}

inline int maxConsecSkipsForPolicy(SkipPolicy s) {
    switch (s) {
        case SkipPolicy::PlayAll: return 0;
        case SkipPolicy::OneInTwo: return 1;
        case SkipPolicy::OneInThree: return 2;
        case SkipPolicy::WongInOnly: return 9999;
        default: return 0;
    }
}

struct BettingConfig {
    double bankroll = 1000.0;
    double kellyFraction = 0.25;  // Kelly mode: fraction (0..1); OptimalRamp: 0=Min-RoR, 0.5=Max-SCORE, 1=Aggressive EV
    double minBet = 5.0;          // Table minimum bet (€/$)
    double maxBet = 100.0;        // Table max bet / spread cap (€/$)
    double penetration = 0.50;    // Shoe penetration fraction (0.25..0.90)
    int playerSeats = 1;          // Simultaneous player (green) seats on Classic tables (1..7)
    int otherSeats = 0;           // Other players' (blue) seats on Classic tables (0..6)

    // Non-Kelly Micro-Bankroll, Anti-Kick Skip-Hand & Cold-Shoe Wong-Out extensions
    BettingMode bettingMode = BettingMode::Kelly;
    SkipPolicy skipPolicy = SkipPolicy::PlayAll;
    double chipStep = 0.0;        // Chip rounding increment (0 = exact cents; e.g. 0.5, 1.0, 5.0)
    double wongOutEdge = -1.0;    // Cold-shoe table-exit base threshold (e.g. -0.008; <= -0.20 disables)
    int consecSkips = 0;          // Live consecutive skipped rounds (0 = skip token ready)

    // 8D 50% Pen Profitability Extensions:
    int dynamicSpreadMax = 1;     // Classic 8D: 1 = static playerSeats; 2 = dynamic 1->2 on +EV; 3 = dynamic 1->3 on +EV
    bool wongOutAdaptive = false; // True = shoe-age-aware exit (tighter early in shoe, relaxed right before shuffle)
    bool combineBustIt = false;   // Infinite 8D: include covariance-aware +EV Bust It side-bet sizing & combined RoR
    double sideBetMin = 0.0;      // Table side-bet minimum stake (€/$); <=0 = auto (chipStep or min(minBet, 1.0))
    double sideBetMax = 0.0;      // Table side-bet maximum stake (€/$); <=0 = auto (maxBet)
};

// ---------------------------------------------------------------------------
// Exact remaining deck composition
// ---------------------------------------------------------------------------
struct DeckState {
    std::array<int, R_COUNT> remaining{};

    int totalRemaining() const {
        int t = 0;
        for (int r = R_ACE; r < R_COUNT; ++r) t += remaining[r];
        return t;
    }

    void reset(int numDecks, bool noNinesAndTens = false, bool noTens = false) {
        for (int r = R_ACE; r < R_COUNT; ++r) {
            bool disabled = (noNinesAndTens && (r == R_9 || r == R_10)) || (noTens && r == R_10);
            remaining[r] = disabled ? 0 : (4 * numDecks);
        }
    }

    bool canRemove(Rank r) const { return r >= R_ACE && r < R_COUNT && remaining[r] > 0; }
    void remove(Rank r) { if (canRemove(r)) --remaining[r]; }
    bool restore(Rank r, int maxPerRank) {
        if (r < R_ACE || r >= R_COUNT || remaining[r] >= maxPerRank) return false;
        ++remaining[r];
        return true;
    }
};

// ---------------------------------------------------------------------------
// Player hand representation & helpers
// ---------------------------------------------------------------------------
using Hand = std::vector<Rank>;

struct HandTotal {
    int total = 0;
    bool isSoft = false;
};

// Best non-bust total (or lowest total if >21); isSoft is true ONLY if an Ace
// is currently valued at 11.
inline HandTotal handTotal(const Hand& h) {
    int total = 0;
    int aces = 0;
    for (Rank r : h) {
        if (r == R_ACE) { ++aces; total += 1; }
        else if (r >= R_2 && r < R_COUNT) total += faceValue(r);
    }
    if (aces > 0 && total + 10 <= 21) {
        return {total + 10, true};
    }
    return {total, false};
}

inline bool isPair(const Hand& h) {
    return h.size() == 2 && h[0] != R_NONE && cardVal(h[0]) == cardVal(h[1]);
}

inline bool isExactRankPair(const Hand& h) {
    return h.size() == 2 && h[0] != R_NONE && h[0] == h[1];
}

// ---------------------------------------------------------------------------
// Actions & evaluation options
// ---------------------------------------------------------------------------
enum class Action : int {
    None = 0,
    Hit,
    Stand,
    Double,
    Triple,
    Quadruple,
    Split,
    Surrender
};

inline const char* actionName(Action a) {
    switch (a) {
        case Action::Hit:       return "Hit";
        case Action::Stand:     return "Stand";
        case Action::Double:    return "Double";
        case Action::Triple:    return "Triple";
        case Action::Quadruple: return "Quadruple";
        case Action::Split:     return "Split";
        case Action::Surrender: return "Surrender";
        default:                return "None";
    }
}

struct HandOptions {
    bool isSplitHand = false;
    bool isFreeHand = false;                // Free Bet BJ: true on house-funded free-split hands (0 real stake at risk)
    Rank splitOriginRank = R_NONE;
    int splitsUsed = 0;
    bool riskAverse = false;
    double riskBetFraction = 0.01;          // actual active bet / bankroll for RA certainty equivalent
    double insuranceRiskFraction = -1.0;    // optional exact multi-seat RA Insurance exposure (k * perSeat / B); <0 falls back to riskBetFraction
};

// ---------------------------------------------------------------------------
// EV result for a single in-round decision point
// ---------------------------------------------------------------------------
struct EvResult {
    double hit = -std::numeric_limits<double>::infinity();
    double stand = -std::numeric_limits<double>::infinity();
    double dbl = -std::numeric_limits<double>::infinity();
    double triple = -std::numeric_limits<double>::infinity();
    double quadruple = -std::numeric_limits<double>::infinity();
    double split = -std::numeric_limits<double>::infinity();
    double surrender = -std::numeric_limits<double>::infinity();

    // Exact variances per action (for diagnostics & verification)
    double hitVar = 0.0;
    double standVar = 0.0;
    double dblVar = 0.0;
    double tripleVar = 0.0;
    double quadrupleVar = 0.0;
    double splitVar = 0.0;
    double surrenderVar = 0.0;

    bool isFreeDouble = false;  // true iff dbl is a house-funded Free Double
    bool isFreeSplit = false;   // true iff split is a house-funded Free Split
    bool isFreeHand = false;    // true iff evaluating a post-Free-Split Free Hand

    Action best = Action::None;
    double bestEv = -std::numeric_limits<double>::infinity();

    Action evMaxBest = Action::None;
    double evMaxBestEv = -std::numeric_limits<double>::infinity();

    // Comparison against exact Fresh-Shoe Total-Dependent Basic Strategy
    Action basicStrategy = Action::None;
    bool isDeviation = false;
    bool isRiskAverseDeviation = false;
    double deviationGain = 0.0;
    std::string deviationNote;

    // Insurance & Even Money when dealer shows Ace
    bool insuranceAvailable = false;
    double insuranceEv = 0.0;       // EV per unit of insurance bet (pays 2:1, +EV when > 0)
    double dealerBjProb = 0.0;      // P(dealer hole is 10-value)
    bool takeInsurance = false;     // Respects RA if riskAverse == true, else insuranceEv > 0
    bool insuranceEvPositive = false;
    bool evenMoneyAvailable = false;
    bool takeEvenMoney = false;

    // Live Next-Card & Dealer-Hidden-Card impact metrics (conditioned on Peek/ENHC)
    double nextBustProb = 0.0;      // Exact P(next drawn card busts hand)
    double nextBustDelta = 0.0;     // Live shift vs fresh-shoe baseline
    double nextPatProb = 0.0;       // Exact P(next drawn card makes 17..21)
    double nextPatDelta = 0.0;      // Live shift vs fresh-shoe baseline
    double dealerHolePatProb = 0.0; // Exact P(dealer 2-card Pat 17..20 | dealerUp, peek)
    double dealerBustProb = 0.0;    // Exact P(dealer finishes Bust | dealerUp, peek)
    double dealerPush22Prob = 0.0;  // Exact P(dealer finishes 22 | dealerUp, peek)
    bool bonus21Active = false;     // Fun Fun 21: hand is eligible for Bonus 21 / Super Bonus
};

// ---------------------------------------------------------------------------
// Pre-round side-bet metrics & best-moment detector
// ---------------------------------------------------------------------------
struct SideBetMetrics {
    std::string id;
    std::string name;
    bool applicable = true;
    double ev = 0.0;
    double winProb = 0.0;
    double variance = 0.0;
    double kellyUnits = 0.0;       // Fractional exact discrete log-utility Kelly (kellyFrac * exactFullKelly)
    bool profitable = false;

    // Exact discrete log-utility & live joint-portfolio sizing fields
    double exactFullKelly = 0.0;   // Exact argmax_{w in [0,1)} E[ln(1 + w * X)] over exact payout tiers
    double quadFullKelly = 0.0;    // Mean-variance approximation EV / Var (for diagnostics)
    double covWithMain = 0.0;      // Live exact Cov(Main, SideBet) on current shoe
    double corrWithMain = 0.0;     // Live exact Corr(Main, SideBet) on current shoe
    double minEdgeToBet = 0.0;     // Live minimum EV required to clear cov hurdle + min chip utility > 0
    double maxSafeBet = 0.0;       // Zero-growth overbetting ceiling (€/$ where marginal growth returns to 0)
    double rawOptimalBet = 0.0;    // Continuous joint-optimal stake (€/$) before discrete chip rounding
    double recommendedBet = 0.0;   // Final discrete joint-optimal stake (€/$) respecting limits, chips & cov
    double expectedProfit = 0.0;   // Expected profit (€/$) = recommendedBet * ev
    double logGrowthGain = 0.0;    // Marginal CRRA/log-growth gain at recommendedBet
    std::string signal = "SKIP";   // "BET", "SNIPE", "HOLD", "WARM", "SKIP"
    std::string reason;            // Concise actionable explanation (when to bet / why held / stake summary)
};

struct SideBetResults {
    SideBetMetrics anyPair;          // Infinite/Power/FreeBet BJ: 25:1/8:1 (Power 20:1/7:1)
    SideBetMetrics perfectPairs;     // Classic BJ: 25:1 / 12:1 / 6:1
    SideBetMetrics matchDealer;      // Fun Fun 21: Match the Dealer (24/15/12/6/3 -> 97.01% RTP)
    SideBetMetrics bustIt;           // Infinite-family BJ: 3c 1:1..8+ 250:1 (+ Player BJ push!)
    SideBetMetrics hot3;             // Infinite-family BJ: 777 100:1, 21s 20:1, 21u 4:1, 20 2:1, 19 1:1
    SideBetMetrics twentyOnePlus3;   // All modes: ST 100:1, SF 40:1, Trips 30:1, Str 10:1, Flush 5:1

    // Live informational dealer bust probability once dealer up-card is known
    double liveDealerBustProb = 0.0;
    double liveBustItEv = 0.0;

    // Exact pre-deal Bust It card-count breakdown (Player-BJ-push adjusted; sums to bustIt.winProb)
    double bustProb3c = 0.0;           // 3-card dealer bust (1:1)
    double bustProb4c = 0.0;           // 4-card dealer bust (2:1)
    double bustProb5c = 0.0;           // 5-card dealer bust (9:1)
    double bustProb6Plus = 0.0;        // 6+ card dealer bust (50:1 / 100:1 / 250:1)
    double bustProbPush = 0.0;         // Player Natural BJ automatic push (0:1)
    double bustProb6c = 0.0;           // 6-card dealer bust (50:1)
    double bustProb7c = 0.0;           // 7-card dealer bust (100:1)
    double bustProb8Plus = 0.0;        // 8+ card dealer bust (250:1)
    double bustLowDensityDelta = 0.0;  // Remaining density delta of 2/3/A vs fresh (3/13)

    // Exact pre-deal Hot 3 tier breakdown (sums to hot3.winProb)
    double hot3Prob19_20 = 0.0;        // Total 19 (1:1) or 20 (2:1)
    double hot3Prob19 = 0.0;           // Total 19 (1:1)
    double hot3Prob20 = 0.0;           // Total 20 (2:1)
    double hot3Prob21 = 0.0;           // Total 21 suited (20:1) or unsuited (4:1), excl. 7-7-7
    double hot3Prob21Unsuited = 0.0;   // Total 21 unsuited (4:1)
    double hot3Prob21Suited = 0.0;     // Total 21 suited (20:1)
    double hot3Prob777 = 0.0;          // 7-7-7 (100:1)
    double hot3FuelDensityDelta = 0.0; // Remaining density delta of 7/A vs fresh (2/13)

    // Exact pre-deal Any Pair / Perfect Pairs tier breakdown (sums to winProb)
    double pairProbSuited = 0.0;       // Same rank + same suit (25:1)
    double pairProbColored = 0.0;      // Same rank + same color diff suit (12:1 PP / 8:1 AP)
    double pairProbMixed = 0.0;        // Same rank + diff color (6:1 PP / 8:1 AP)

    // Exact pre-deal Match the Dealer tier breakdown (Fun Fun 21, sums to matchDealer.winProb)
    double matchProbDblSuited = 0.0;   // Double Suited Match (24:1)
    double matchProbSuitedNon = 0.0;   // Suited + Non-Suited Match (15:1)
    double matchProbSuited = 0.0;      // Single Suited Match (12:1)
    double matchProbDblNon = 0.0;      // Double Non-Suited Match (6:1)
    double matchProbNonSuited = 0.0;   // Single Non-Suited Match (3:1)

    // Exact pre-deal 21+3 tier breakdown (sums to twentyOnePlus3.winProb)
    double p21Flush = 0.0;             // Flush (5:1)
    double p21Straight = 0.0;          // Straight (10:1)
    double p21Trips = 0.0;             // Three of a Kind unsuited (30:1)
    double p21StraightFlush = 0.0;     // Straight Flush (40:1)
    double p21SuitedTrips = 0.0;       // Suited Trips (100:1)

    // Exact live pairwise covariances among side bets
    double covPair21Plus3 = 0.0;       // Live Cov(AnyPair or PerfectPairs, 21+3)
    double covHot321Plus3 = 0.0;       // Live Cov(Hot3, 21+3)
    double covPairHot3 = 0.0;          // Live Cov(AnyPair or PerfectPairs, Hot3)

    // Best pre-round side bet among those applicable in the active preset
    std::string bestSideBetId;
    std::string bestSideBetName;
    double bestSideBetEv = -1.0;
    double bestSideBetKelly = 0.0;
    bool anySideBetProfitable = false;

    // Exact joint multi-bet side-bet portfolio recommendation (Main + ALL applicable side bets)
    double totalRecommendedBet = 0.0;  // Total stake across all recommended side bets (€/$)
    double totalExpectedProfit = 0.0;  // Expected side-bet profit (€/$)
    double combinedRoundEv = 0.0;      // Combined Main + Side Bets expected profit (€/$)
    double combinedRoundSd = 0.0;      // Combined Main + Side Bets std dev (€/$) incl. exact cov matrix
    double jointLogGrowthGain = 0.0;   // Exact joint CRRA/log-growth gain from recommended side-bet portfolio
    bool anyRecommended = false;       // True iff >=1 applicable side bet has recommendedBet > 0
    bool overrideSkip = false;         // True iff sniping side bet(s) on SKIP HAND is net +EV & positive growth
    double effectiveSbMin = 1.0;       // Resolved minimum side-bet stake (€/$)
    double effectiveSbMax = 100.0;     // Resolved maximum side-bet stake (€/$)
};

// ---------------------------------------------------------------------------
// Pre-round shoe advantage & Play-All bet sizing metrics
// ---------------------------------------------------------------------------
struct PreRoundMetrics {
    double edge = 0.0;               // Exact pre-round CD shoe EV per unit bet
    double variance = 1.30;          // Exact pre-round single-hand variance (with split cov & ins var)
    double stdDev = 1.14;
    double multiHandCov = 0.49;      // Exact shared-dealer Cov(X_1, X_2) between two seats (~0.48-0.49)
    double multiHandCorr = 0.37;     // Exact shared-dealer correlation rho = Cov / Var (~0.37, 73% rule)
    int activePlayerSeats = 1;       // Active player (green) seats used for sizing (1 in Infinite)
    int activeOtherSeats = 0;        // Active other-player (blue) seats at table (0 in Infinite)
    double kellyBetUnits = 0.0;      // Unclamped fractional Kelly fraction of bankroll PER SEAT
    double recommendedBet = 0.0;     // Play-All clamped bet PER SEAT: minBet (-EV), clamp(kelly, min, max) (+EV)
    double recommendedBetPerSeat = 0.0;  // Alias of recommendedBet (explicit per-seat bet)
    double recommendedTotalBet = 0.0;    // Total wager across all active player seats (k * perSeat)
    double recommendedUnits = 1.0;   // recommendedBetPerSeat / minBet
    double betFraction = 0.0;        // recommendedTotalBet / bankroll
    double marginalRiskFrac = 0.0;   // Marginal RA exposure per hand: (perSeat / B) * (1 + (k-1)*rho)
    double insuranceRiskFrac = 0.0;  // Exact multi-seat RA Insurance exposure: k * (perSeat / B) (rho_ins = 1.0)
    double spread = 20.0;            // maxBet / minBet
    double n0 = 0.0;                 // Instantaneous N0 (rounds) = Var(round) / EV(round)^2
    double score = 0.0;              // Instantaneous Schlesinger SCORE = 1,000,000 / N0
    int suggestedSeats = 1;          // Optimal player seat count (1 on -EV; 2-3 on +EV when available)
    double multiHandGainPct = 0.0;   // Equal-RoR EV boost from k seats: k / (1 + (k-1)*rho) - 1
    std::string seatHint;            // Concise multi-hand / table-crowding tactical hint
    bool wongIn = false;             // true iff edge > 0 (positive-EV shoe)
    bool shouldSkip = false;         // true iff skipPolicy allows skipping this -EV round
    bool mustPlayAntiKick = false;   // true iff -EV round where consecSkips >= maxSkips (must play minBet)
    bool wongOut = false;            // true iff wongOutEdge enabled and edge <= effectiveWongOutEdge
    double effectiveWongOutEdge = -1.0; // Active exit threshold at current shoe depth (adaptive or fixed)
    int dynamicSpreadMax = 1;        // Effective dynamic max seats (1 = static, 2 = 1->2, 3 = 1->3)
    bool dynamicSpreadActive = false;// true iff dynamic spreading is currently recommending >1 seats
    // Combined Main + Bust It live covariance-aware sizing (Infinite 8D when combineBustIt == true)
    double bustItRecBet = 0.0;       // Recommended covariance-adjusted Bust It stake (€/$)
    double combinedRoundEv = 0.0;    // Combined expected profit (€/$) of main + Bust It this round
    double combinedRoundVar = 0.0;   // Combined variance (€^2) including +2*b_m*b_s*Cov(Main,BustIt)
    bool bustItOverrideSkip = false; // true iff +EV Bust It overrides SKIP HAND (net +EV & resets skip)
    int consecSkips = 0;             // Current consecutive skipped rounds
    int maxConsecSkips = 0;          // Allowed consecutive skips under active SkipPolicy
    double effectiveRampSlope = 0.0; // Effective slope c used in OptimalRamp mode (0 in Kelly)
    double rampMaxEdge = 0.0;        // Positive edge where bet reaches maxBet in OptimalRamp mode
    std::string betSignal;           // "BET +EV", "SNIPE BUST IT", "SKIP HAND", "MIN BET (MUST PLAY)", "LEAVE TABLE (-EV)", "MIN BET (-EV)", "SHOE EMPTY"
};

// ---------------------------------------------------------------------------
// Shoe-level Profitability Profile (Play-All / 1-in-N Anti-Kick / Wong-Out / Non-Kelly)
// ---------------------------------------------------------------------------
struct PlayAllProfile {
    bool profitable = false;
    double baseEdge = 0.0;           // Fresh-shoe base edge
    double evPerHand = 0.0;          // Expected profit per table round across player's seats (€/$)
    double evPer100Hands = 0.0;      // Expected profit per 100 table rounds (€/$)
    double evPerShoe = 0.0;          // Expected profit per full shoe (€/$)
    double avgBet = 0.0;             // Average total bet per PLAYED round (€/$)
    double iba = 0.0;                // Initial Bet Advantage = totalProfit / totalWagered
    double sdPerHand = 0.0;          // Played-round SD in currency (€/$)
    double shoeN0 = 0.0;             // Shoe-level N0 (played rounds) = Var(played) / EV(played)^2
    double shoeScore = 0.0;          // Shoe-level Schlesinger SCORE = 1,000,000 / shoeN0
    double riskOfRuin = 1.0;         // Approximate infinite-horizon RoR (0..1)
    double positiveCountFreq = 0.0;  // Fraction of table rounds with shoe edge > 0
    double cardsPerRound = 5.4;      // Expected cards consumed per round: 2.7 * (1 + totalSeats)
    int roundsPerShoe = 0;           // Expected table rounds before cut card (or Wong-Out exit)
    double playerSharePct = 1.0;     // Share of shoe hands captured by player: k / (k + m)
    double multiHandCorr = 0.37;     // Fresh-shoe shared-dealer correlation rho (~0.37)
    int minProfitableSpread = 0;     // Minimum 1:N spread needed for EV > 0 under active policy (0 if > 200)
    double playRate = 1.0;           // Fraction of table rounds played (1.0 Play-All, ~0.60 1-in-2, ~0.22 Wong-In)
    double evPer100Played = 0.0;     // Expected profit per 100 PLAYED hands (€/$)
    double probDoubleBankroll = 0.5; // Gambler's Ruin P(2B before 0) = 1 / (1 + RoR) (0.5 if EV=0, <0.5 if -EV)
    double optimalRampSlope = 0.0;   // Auto-calibrated ramp slope c* (used in OptimalRamp mode)
    double rampMaxEdge = 0.0;        // Edge where OptimalRamp hits maxBet (e.g. 0.0075 = +0.75%)
    double avgActiveSeats = 1.0;     // Average green seats played per played round (reflects dynamic 1->2/1->3)
    double bustItFreq = 0.0;         // Fraction of played/table rounds where Bust It is bet (Infinite combined mode)
    double bustItEvPer100 = 0.0;     // Incremental EV per 100 played rounds contributed by Bust It (€/$)
    double wongOutExitRate = 0.0;    // Fraction of shoes exited early via Cold-Shoe Wong-Out (0..1)
    std::string rampSummary;         // Compact human-readable unit ramp ladder
    std::string verdict;             // "PROFITABLE", "MARGINAL", or "UNPROFITABLE"
    std::string advice;              // Concrete recommendation (spread / penetration / skip / bankroll / seats)
};

// ---------------------------------------------------------------------------
// Live CD Strategy Matrix (Hard / Soft / Pairs vs Dealer 2..A)
// ---------------------------------------------------------------------------
struct GridCell {
    std::string code;          // "H", "S", "D", "Ds", "P", "Rh", "Rs", "Rp"
    std::string basicCode;     // Corresponding fresh-shoe Basic Strategy code
    Action best = Action::None;
    double bestEv = 0.0;
    double hitStandMargin = 0.0;  // evStand - evHit (>0 favors Stand, <0 favors Hit)
    bool isDeviation = false;  // Differs from fresh-shoe Basic Strategy (primary or fallback or RA)
    bool isRiskAverseDev = false;
    double evGain = 0.0;       // EV gained over Basic Strategy
    Action basic = Action::None;
    std::string note;          // Named deviation label (I18, Fab 4, Soft, Pair, 6CC, Bonus21, RA...)

    // Live Next-Card & Dealer-Hidden-Card probabilities driving this cell
    double nextBustProb = 0.0;
    double nextBustDelta = 0.0;
    double nextPatProb = 0.0;
    double nextPatDelta = 0.0;
    double dealerHolePatProb = 0.0;
    double dealerBustProb = 0.0;
    double dealerPush22Prob = 0.0;
};

struct GridRow {
    std::string label;
    std::array<GridCell, 10> cells{};  // Dealer 2..10, A
};

struct ActiveDeviation {
    std::string hand;
    std::string dealer;
    std::string cdCode;
    std::string basicCode;
    double evGain = 0.0;
    std::string note;
    bool isRiskAverse = false;
    std::string category;          // "ins", "hard", "soft", "pair", "fallback", "charlie", "free_hand", "bonus21", "cd_split", "ra"

    // Live Next-Card & Dealer-Hidden-Card drivers for this deviation
    double nextBustProb = 0.0;
    double nextBustDelta = 0.0;
    double nextPatProb = 0.0;
    double nextPatDelta = 0.0;
    double dealerHolePatProb = 0.0;
    double dealerBustProb = 0.0;
    double dealerPush22Prob = 0.0;
};

struct StrategyGrid {
    std::vector<GridRow> hard;     // <=7, 8..17, 18+
    std::vector<GridRow> soft;     // A,2 .. A,9
    std::vector<GridRow> pairs;    // 2,2 .. A,A
    std::vector<GridRow> charlie;  // Live 6-Card Charlie multi-card rows (4c & 5c, Infinite/6CC only)
    std::vector<GridRow> freeHand; // Live Post-Free-Split Free-Hand rows (Free Bet BJ only)
    std::vector<GridRow> bonus21;  // Live Bonus 21 & 3c/4c/5c Double-Anytime rows (Fun Fun 21 only)
    std::vector<ActiveDeviation> activeDeviations;
    double insuranceEv = 0.0;      // live EV per unit of Insurance vs Ace
    double dealerBjProb = 0.0;     // exact P(hole == 10 | dealer up == A)
    int insuranceTens = 0;         // remaining 10-value cards
    int insuranceDenom = 0;        // exact unseen cards denominator (rem-1 in Pre-Deal, rem in Post-Deal)
    int insuranceMargin = 0;       // exact 3*tens - denom (>0 strictly +EV)
    bool takeInsurance = false;
    bool takeEvenMoney = false;    // respects RA certainty equivalent for natural BJ vs A
    bool evenMoneyRaOverride = false;
    bool insCondSplit = false;     // Pre-Deal: 0T/1T/2T conditional Insurance disagrees with overall shoe
    double insEv0Tens = 0.0;       // Pre-Deal conditional Insurance EV if holding 0 Tens
    double insEv1Ten = 0.0;        // Pre-Deal conditional Insurance EV if holding 1 Ten
    double insEv2Tens = 0.0;       // Pre-Deal conditional Insurance EV if holding 2 Tens
    bool preDealMode = false;      // false = Post-Deal (Streamed), true = Pre-Deal (Next Hand)
    int deviationCount = 0;
    int charlieDeviationCount = 0;
    int freeHandDeviationCount = 0;
    int bonus21DeviationCount = 0;
    int cdSplitDeviationCount = 0;
};

// ---------------------------------------------------------------------------
// Exact Next-Round Initial Deal Forecast (Infinite-family modes: Infinite, Power, Free Bet)
// Computed strictly without replacement from live remaining shoe vs fresh-shoe baseline.
// ---------------------------------------------------------------------------
struct InitialDealBucket {
    double prob = 0.0;        // Live probability (0..1)
    double freshProb = 0.0;   // Fresh-shoe baseline probability under active rules (0..1)
    double delta = 0.0;       // prob - freshProb
};

struct InitialRankForecast {
    Rank rank = R_NONE;       // R_ACE..R_K
    std::string label;        // "A", "2", ..., "K"
    int remaining = 0;        // Live remaining count of this rank
    int freshCount = 0;       // Fresh-shoe count of this rank (0 if disabled in Power BJ)
    int hiLo = 0;             // Hi-Lo tag (+1, 0, -1 under active rules)
    bool enabled = true;      // false for 9 & 10 in Power BJ
    double prob = 0.0;        // Live 1-card draw probability
    double freshProb = 0.0;   // Fresh-shoe 1-card draw probability
    double delta = 0.0;       // prob - freshProb
};

struct InitialDealForecast {
    bool applicable = false;  // true for Infinite, Power BJ, Free Bet
    bool valid = false;       // true when totalRemaining >= 1
    bool hasTwoCard = false;  // true when totalRemaining >= 2
    int totalRemaining = 0;
    bool uniform = true;      // true when all enabled ranks match fresh-shoe proportions

    // Per-rank 1-card draw forecast in A..K order (13 entries)
    std::vector<InitialRankForecast> ranks;

    // Top enriched / depleted enabled ranks vs fresh-shoe baseline
    std::vector<InitialRankForecast> hottest;
    std::vector<InitialRankForecast> coldest;

    // Hi-Lo next-card draw groups (respects Power BJ 8 = -1 rule)
    InitialDealBucket drawLow{};   // Hi-Lo +1 (2..6)
    InitialDealBucket drawMid{};   // Hi-Lo  0 (7..9, or 7 only in Power BJ)
    InitialDealBucket drawHigh{};  // Hi-Lo -1 (10/J/Q/K/A, plus 8 in Power BJ)

    // Player Initial 2-Card Hand (P1 + P2) — exact disjoint partition summing to 1.0:
    InitialDealBucket playerBj{};        // Natural Blackjack (A + 10-val)
    InitialDealBucket playerHard20{};    // Hard 20 (10-val + 10-val)
    InitialDealBucket playerPat17_19{};  // Hard 17, 18, 19
    InitialDealBucket playerDouble9_11{};// Hard 9, 10, 11 (Free Double zone in Free Bet)
    InitialDealBucket playerStiff12_16{};// Hard 12, 13, 14, 15, 16
    InitialDealBucket playerLow4_8{};    // Hard 4, 5, 6, 7, 8
    InitialDealBucket playerSoft12_20{}; // Soft 12 (A+A) through Soft 20 (A+9)

    // Overlapping pair metrics for P1 + P2:
    InitialDealBucket playerRankPair{};     // Exact rank match (r1 == r2, Any Pair trigger)
    InitialDealBucket playerSplitPair{};    // Splittable value pair (cardVal(r1) == cardVal(r2))
    InitialDealBucket playerFreeSplitPair{};// Non-10 pairs (A..9, Free Split trigger in Free Bet)

    // Dealer Up-Card (D1) — exact disjoint partition summing to 1.0:
    InitialDealBucket dealerWeak2_6{};   // 2..6 (bust up-cards)
    InitialDealBucket dealerMid7_9{};    // 7..9 (7..8 in Power BJ)
    InitialDealBucket dealerTen{};       // 10/J/Q/K (J/Q/K in Power BJ)
    InitialDealBucket dealerAce{};       // A
    InitialDealBucket dealerStrong10A{}; // 10-val + A combined
    InitialDealBucket dealerBj{};        // Exact 2-card Dealer Natural BJ (D1+D2 = 21)
};

// ---------------------------------------------------------------------------
// Exact Dealer Hidden Card (Hole Card / D2) Prediction
// Models exact live without-replacement probabilities conditioned on Dealer Up-Card,
// American Peek (excluding BJ hole cards post-peek) vs ENHC, S17 vs H17, and Push 22.
// ---------------------------------------------------------------------------
struct DealerHoleCardView {
    Rank upRank = R_NONE;               // R_NONE = unconditional ("Any"), else R_2..R_10, R_ACE
    std::string upLabel;                // "Any", "2", ..., "10", "A"
    bool valid = false;
    bool enabled = true;                // false for Dealer 9 in Power BJ
    bool peekActive = false;            // true iff !ENHC && (upVal == 1 || upVal == 10)
    int unseenDenom = 0;                // Unseen cards before peek exclusion
    int validHoleDenom = 0;             // Valid hole cards after peek exclusion
    bool uniform = true;

    // Pre-peek Dealer BJ risk (P(hole=10|A), P(hole=A|10), or overall 2-card Dealer BJ for "Any")
    InitialDealBucket bjRisk{};

    // Hidden Card (D2) value buckets (exact disjoint partition over valid hole cards, summing to 1.0)
    InitialDealBucket holeLow2_6{};     // 2..6
    InitialDealBucket holeMid7_9{};     // 7..9 (7..8 in Power BJ)
    InitialDealBucket holeTen{};        // 10/J/Q/K (0.0 post-peek when D1=A)
    InitialDealBucket holeAce{};        // A (0.0 post-peek when D1=10)

    // Resulting Dealer 2-Card Starting Hand (D1 + D2), respecting S17/H17 & Peek/ENHC
    InitialDealBucket startPat17_20{};  // Stands immediately on 2 cards (incl. S17 if !H17)
    InitialDealBucket startStiff12_16{};// Hard 12..16 (must hit into bust zone)
    InitialDealBucket startLowDraw{};   // Safe draw (<=11, soft <=16, or S17 if H17)

    // Resulting Dealer Final Outcome (exactDealerDist given D1 + hidden card + dealer draws)
    InitialDealBucket finalBust{};      // Total dealer bust (22+)
    InitialDealBucket finalBust22{};    // Exact dealer 22 (Free Bet Push 22)
    InitialDealBucket finalBust23Plus{};// Dealer 23+ bust (wins even under Push 22)
    InitialDealBucket final17_19{};     // Dealer finishes 17, 18, or 19
    InitialDealBucket final20_21{};     // Dealer finishes 20 or 21 (non-BJ post-peek)

    double expectedHoleVal = 0.0;       // Mean point value of valid hidden card
    double freshExpectedHoleVal = 0.0;
    std::string topStartLabel;          // Most likely 2-card total (e.g. "20", "16", "S18")
    double topStartProb = 0.0;

    // Top enriched / depleted valid hidden card ranks (excludes peek-excluded & disabled ranks)
    std::vector<InitialRankForecast> hottest;
    std::vector<InitialRankForecast> coldest;
};

struct DealerHoleForecast {
    bool valid = false;
    bool preDealMode = false;           // false = Post-Deal (D1 already removed), true = Pre-Deal (removes D1)
    bool americanPeek = true;           // !rules_.europeanNoHoleCard
    bool dealerPush22 = false;          // rules_.dealerPush22
    bool h17 = false;                   // rules_.dealerHitsSoft17
    int activeUpCol = -1;               // 0..9 when dealerUp != R_NONE, else -1
    DealerHoleCardView unconditional{}; // Unconditional ("Any" up-card)
    std::array<DealerHoleCardView, 10> byUpCard{}; // Indexed 0..9 -> Dealer 2..10, A
};

// ---------------------------------------------------------------------------
// Full telemetry snapshot pushed to the UI
// ---------------------------------------------------------------------------
struct Telemetry {
    int runningCount = 0;
    double trueCount = 0.0;
    int flooredTrueCount = 0;
    double decksRemaining = 0.0;
    std::array<int, R_COUNT> deck{};
    int totalRemaining = 0;
    double penetrationPlayed = 0.0;  // % of shoe dealt so far (0..1)
    double tenDensity = 0.0;         // % of remaining cards worth 10 (fresh = 30.77%)
    double aceDensity = 0.0;         // % of remaining cards that are Aces (fresh = 7.69%)

    EvResult ev{};
    PreRoundMetrics preRound{};
    PlayAllProfile playAll{};
    SideBetResults sideBets{};
    SuitTelemetry suits{};
    InitialDealForecast initialDeal{};
    DealerHoleForecast dealerHole{};

    BettingConfig betting{};
    double kellyFraction = 0.25;
    bool riskAverse = false;
    int handTotal = 0;
    bool handSoft = false;
    bool charlie = false;

    std::vector<std::string> recentCards;
    std::string optimalMove = "—";
    std::string playerHand;
    std::string dealerUp;
};

// ---------------------------------------------------------------------------
// The CD engine
// ---------------------------------------------------------------------------
class CdEngine {
public:
    explicit CdEngine(Rules rules = Rules::infinitePreset());

    // Update rules. By default preserves shoe composition if `decks` is unchanged.
    // Returns true if the shoe was reset (decks changed or forceReset = true).
    bool setRules(const Rules& r, bool forceReset = false);

    void resetDeck();
    bool recordCard(Rank r, SuitObs suit = SuitObs::Unknown);
    bool restoreCard(Rank r, SuitObs suit = SuitObs::Unknown);
    bool undoCard();

    // Retroactively attach/upgrade suit/color on an already-recorded card of rank `r`
    // (returns EffectiveSuitObs applied after capacity check).
    SuitObs upgradeCardSuit(Rank r, SuitObs oldSuit, SuitObs newSuit);

    // Independent shoe-wide suit/color tracking (Auto-Count mode & round-end flushes).
    bool recordIndependentSuit(SuitObs suit);
    bool undoIndependentSuit();
    bool adjustIndependentSuit(SuitObs suit, int delta);
    void resetSuits();
    SuitTelemetry suitTelemetry() const;
    SuitObs lastEffectiveCardSuit() const { return lastEffectiveSuit_; }

    // Evaluate optimal play for `playerHand` vs `dealerUp` (assumes playerHand & dealerUp
    // have already been removed from the remaining shoe `deck_`).
    EvResult evaluate(const Hand& playerHand, Rank dealerUp, const HandOptions& opts = {}) const;

    // Exact Fresh-Shoe Total-Dependent Basic Strategy for the active rules.
    Action basicStrategyAction(const Hand& playerHand, Rank dealerUp, const HandOptions& opts = {}) const;

    // Exact Fresh-Shoe Basic Strategy 2-card grid code ("H","S","D","Ds","P","Rh","Rs","Rp").
    std::string basicStrategyCode(const Hand& playerHand, Rank dealerUp, const HandOptions& opts = {}) const;

    // Exact pre-round shoe edge, variance, Kelly & Play-All sizing, N0, SCORE (cached per shoe state).
    PreRoundMetrics preRoundMetrics(double kellyFraction) const;
    PreRoundMetrics preRoundMetrics(const BettingConfig& betting) const;

    // Analytical Play-All full-shoe profitability profile (cached per rules + betting config).
    PlayAllProfile playAllProfile(const BettingConfig& betting) const;

    // Exact pre-round side-bet EVs, variances, exact discrete log-Kelly & joint portfolio sizing.
    SideBetResults sideBets(Rank dealerUp, double kellyFraction) const;
    SideBetResults sideBets(Rank dealerUp, const BettingConfig& betting,
                            const PreRoundMetrics* preRoundOpt = nullptr) const;

    // Live 30x10 Composition-Dependent Strategy Matrix for the current shoe.
    // When `preDeal` is false (default, Streamed/Post-Deal), evaluates on `deck_` as-is.
    // When `preDeal` is true (Next-Hand preview), hypothetically removes each cell's hand & up-card.
    StrategyGrid strategyGrid(bool riskAverse = false, double riskBetFraction = 0.01,
                              bool preDeal = false, double insRiskFraction = -1.0) const;

    // Exact next-round initial-card probability estimator (Infinite, Power BJ, Free Bet, Fun Fun 21).
    InitialDealForecast initialDealForecast() const;

    // Exact Dealer Hidden Card (Hole Card / D2) prediction across all up-cards (2..10, A) + unconditional.
    DealerHoleForecast dealerHoleForecast(Rank activeDealerUp = R_NONE, bool preDeal = false) const;

    // Build full telemetry snapshot.
    Telemetry telemetry(const Hand& playerHand, Rank dealerUp,
                        double kellyFraction = 0.25,
                        const HandOptions& opts = {},
                        bool preDeal = false) const;
    Telemetry telemetry(const Hand& playerHand, Rank dealerUp,
                        const BettingConfig& betting,
                        const HandOptions& opts = {},
                        bool preDeal = false) const;

    static double kellyFraction(double edge, double variance, double fraction);

    // Conditional dealer bust probability (3+ cards) given up-card.
    double dealerBustProb(Rank dealerUp) const;

    int runningCount() const;
    double trueCount() const;
    int flooredTrueCount() const;
    double decksRemaining() const;
    double penetrationPlayed() const;

    const Rules& rules() const { return rules_; }
    const DeckState& deck() const { return deck_; }

private:
    struct BasicStrategyTables {
        // Indexed by [row][upIdx] where upIdx in 0..9 maps to 2,3,4,5,6,7,8,9,10,A
        // Hard totals 4..21
        std::array<std::array<Action, 10>, 22> hard2{};        // 2-card (D + LS)
        std::array<std::array<Action, 10>, 22> hardNoSurr{};   // 2-card no LS (D only)
        std::array<std::array<Action, 10>, 22> hardNoDbl{};    // 3+ cards / NDAS post-split
        std::array<std::array<Action, 10>, 22> hard3c{};       // 3-card (for 6CC)
        std::array<std::array<Action, 10>, 22> hard4c{};       // 4-card (for 6CC)
        std::array<std::array<Action, 10>, 22> hard5c{};       // 5-card (for 6CC)
        std::array<std::array<std::string, 10>, 22> hardCode{};

        // Soft totals 12..21
        std::array<std::array<Action, 10>, 22> soft2{};        // 2-card (D + LS)
        std::array<std::array<Action, 10>, 22> softNoSurr{};   // 2-card no LS
        std::array<std::array<Action, 10>, 22> softNoDbl{};    // 3+ cards / NDAS post-split
        std::array<std::array<Action, 10>, 22> soft3c{};       // 3-card (for 6CC)
        std::array<std::array<Action, 10>, 22> soft4c{};       // 4-card (for 6CC)
        std::array<std::array<Action, 10>, 22> soft5c{};       // 5-card (for 6CC)
        std::array<std::array<std::string, 10>, 22> softCode{};

        // Pairs 1..10 (1 = Ace, 2..9 = pips, 10 = 10-val)
        std::array<std::array<Action, 10>, 11> pairInitial{};  // Initial pair (Split + D + LS)
        std::array<std::array<Action, 10>, 11> pairResplit{};  // Post-split pair (Split if allowed, DAS, no LS)
        std::array<std::array<std::string, 10>, 11> pairCode{};

        // Free-Hand (Post-Free-Split, 0 real stake at risk) tables for Free Bet Blackjack
        std::array<std::array<Action, 10>, 22> freeHard2{};
        std::array<std::array<Action, 10>, 22> freeHardNoDbl{};
        std::array<std::array<std::string, 10>, 22> freeHardCode{};
        std::array<std::array<Action, 10>, 22> freeSoft2{};
        std::array<std::array<Action, 10>, 22> freeSoftNoDbl{};
        std::array<std::array<std::string, 10>, 22> freeSoftCode{};
        std::array<std::array<Action, 10>, 11> freePairResplit{};

        // Fun Fun 21 Bonus-21 & Multi-Card Double-Anytime Basic Strategy tables
        std::array<std::array<Action, 10>, 22> hard3cDbl{};
        std::array<std::array<Action, 10>, 22> hard4cDbl{};
        std::array<std::array<Action, 10>, 22> hard5cDbl{};
        std::array<std::array<Action, 10>, 22> soft3cDbl{};
        std::array<std::array<Action, 10>, 22> soft4cDbl{};
        std::array<std::array<Action, 10>, 22> soft5cDbl{};
        std::array<std::array<std::string, 10>, 22> hard3cCode{};
        std::array<std::array<std::string, 10>, 22> hard4cCode{};
        std::array<std::array<std::string, 10>, 22> hard5cCode{};
        std::array<std::array<std::string, 10>, 22> soft3cCode{};
        std::array<std::array<std::string, 10>, 22> soft4cCode{};
        std::array<std::array<std::string, 10>, 22> soft5cCode{};
        // Bonus-21 2-card specific chase tables: [0]=6+7, [1]=6+8, [2]=7+8, [3]=7+7 (no split/vs 7 Super Bonus)
        std::array<std::array<Action, 10>, 4> bonus2cAct{};
        std::array<std::array<std::string, 10>, 4> bonus2cCode{};
    };

    struct CardRecord {
        Rank rank = R_NONE;
        SuitObs suit = SuitObs::Unknown;
    };

    struct ShoeSuitPool {
        std::array<int, 4> exactDealt{};  // 0=S, 1=C, 2=H, 3=D
        int blackDealt = 0;
        int redDealt = 0;
        std::vector<SuitObs> history;

        void reset() {
            exactDealt.fill(0);
            blackDealt = 0;
            redDealt = 0;
            history.clear();
        }

        bool hasAny() const {
            return exactDealt[0] > 0 || exactDealt[1] > 0 ||
                   exactDealt[2] > 0 || exactDealt[3] > 0 ||
                   blackDealt > 0 || redDealt > 0;
        }
    };

    Rules rules_;
    DeckState deck_;
    std::array<RankSuitState, R_COUNT> rankSuits_{};
    ShoeSuitPool shoeSuits_{};
    std::vector<CardRecord> cardHistory_;
    SuitObs lastEffectiveSuit_ = SuitObs::Unknown;
    uint64_t stateVersion_ = 1;
    uint64_t suitVersion_ = 1;
    uint64_t rulesVersion_ = 1;

    // Cached exact Fresh-Shoe Total-Dependent Basic Strategy for rules_
    mutable uint64_t cachedBsRulesVersion_ = 0;
    mutable BasicStrategyTables bs_{};
    mutable double freshShoeEdge_ = 0.0;
    mutable double freshShoeVar_ = 1.30;
    mutable double freshShoeCov_ = 0.49;

    // Cached pre-round & side-bet computations per stateVersion_
    struct Joint3CardOutcome {
        double prob = 0.0;
        double xPair = -1.0;  // AnyPair (Infinite) or PerfectPairs (Classic) net profit/unit
        double xHot3 = -1.0;  // Hot 3 net profit/unit
        double x21p3 = -1.0;  // 21+3 net profit/unit
        double mainEv = 0.0;  // Conditional E[Main | this outcome]
    };

    mutable uint64_t cachedPreRoundVersion_ = 0;
    mutable double cachedPreRoundEv_ = 0.0;
    mutable double cachedPreRoundVar_ = 1.30;
    mutable double cachedPreRoundCov_ = 0.49;
    mutable std::array<std::array<std::array<double, 11>, 11>, 11> cachedMainEvTriple_{};
    mutable std::array<double, 11> cachedMainNoBjByUp_{};
    mutable std::array<double, 11> cachedMainBustNumByUp_{};
    mutable std::array<double, 11> cachedBustProbNoBjByUp_{};
    mutable double cachedPlayerBjMainEv_ = 1.43;

    mutable uint64_t cachedSideBetVersion_ = 0;
    mutable uint64_t cachedSideBetSuitVersion_ = 0;
    mutable Rank cachedSideBetDealer_ = R_NONE;
    mutable bool cachedSideBetHasMainCov_ = false;
    mutable SideBetResults cachedSideBets_{};
    mutable std::vector<Joint3CardOutcome> cachedJoint3Outcomes_;
    mutable std::array<double, 8> cachedBustProbs_{};
    mutable std::array<double, 8> cachedBustMainEv_{};

    mutable uint64_t cachedGridVersion_ = 0;
    mutable bool cachedGridRiskAverse_ = false;
    mutable double cachedGridRiskFrac_ = -1.0;
    mutable double cachedGridInsRiskFrac_ = -1.0;
    mutable bool cachedGridPreDeal_ = false;
    mutable StrategyGrid cachedGrid_{};

    mutable uint64_t cachedHoleVersion_ = 0;
    mutable bool cachedHolePreDeal_ = false;
    mutable DealerHoleForecast cachedHole_{};

    // Cached Markov PlayAllProfile (depends only on rulesVersion_ + static BettingConfig fields)
    struct ProfileCacheKey {
        uint64_t rulesVer = 0;
        double bankroll = -1.0;
        double kellyFraction = -1.0;
        double minBet = -1.0;
        double maxBet = -1.0;
        double penetration = -1.0;
        int playerSeats = -1;
        int otherSeats = -1;
        BettingMode bettingMode = BettingMode::Kelly;
        SkipPolicy skipPolicy = SkipPolicy::PlayAll;
        double chipStep = -1.0;
        double wongOutEdge = -1.0;
        int dynamicSpreadMax = 1;
        bool wongOutAdaptive = false;
        bool combineBustIt = false;
        bool operator==(const ProfileCacheKey& o) const {
            return rulesVer == o.rulesVer && bankroll == o.bankroll &&
                   kellyFraction == o.kellyFraction && minBet == o.minBet &&
                   maxBet == o.maxBet && penetration == o.penetration &&
                   playerSeats == o.playerSeats && otherSeats == o.otherSeats &&
                   bettingMode == o.bettingMode && skipPolicy == o.skipPolicy &&
                   chipStep == o.chipStep && wongOutEdge == o.wongOutEdge &&
                   dynamicSpreadMax == o.dynamicSpreadMax &&
                   wongOutAdaptive == o.wongOutAdaptive &&
                   combineBustIt == o.combineBustIt;
        }
    };
    mutable ProfileCacheKey cachedProfileKey_{};
    mutable PlayAllProfile cachedProfile_{};

    void ensureBasicStrategy() const;
    void ensurePreRoundCache() const;
    void ensureSideBetBase(Rank dealerUp, bool needMainCov) const;
    void bumpVersion() { ++stateVersion_; ++suitVersion_; }
    void bumpSuitVersion() { ++suitVersion_; }
};

}  // namespace bj
