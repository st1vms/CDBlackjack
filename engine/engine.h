#pragma once
// engine.h — Composition-Dependent (CD) Blackjack strategy & telemetry engine.
//
// Computes exact Combinatorial Expected Value (EV) and Variance for every legal
// move (Hit, Stand, Double, Split, Surrender) and Insurance given the exact
// remaining deck composition, supporting both Classic (Evolution/Sisal) and
// Infinite Blackjack rule variants.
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

// Hi-Lo tag for a rank.
inline int hiLoTag(Rank r) {
    if (r >= R_2 && r <= R_6) return +1;
    if (r >= R_7 && r <= R_9) return 0;
    if (r == R_NONE) return 0;
    return -1;  // 10, J, Q, K, A
}

// ---------------------------------------------------------------------------
// Table presets & configurable rules
// ---------------------------------------------------------------------------
enum class TablePreset : int {
    Infinite = 0,  // Evolution Infinite Blackjack (8D, S17, NDAS, 1 split, 6CC, Peek)
    Classic = 1    // Classic Live Blackjack (Evolution/Sisal: 8D, S17, DAS, no 6CC)
};

struct Rules {
    TablePreset preset = TablePreset::Infinite;
    int decks = 8;                    // 1..8
    bool dealerHitsSoft17 = false;    // H17 = true, S17 = false
    bool doubleAfterSplit = false;    // DAS
    bool europeanNoHoleCard = false;  // false = American Peek, true = ENHC
    bool lateSurrender = false;       // Late Surrender
    double blackjackPayout = 1.5;     // 1.5 (3:2) or 1.2 (6:5)
    bool sixCardCharlie = true;       // 6 cards <= 21 auto-wins 1:1
    int maxSplits = 1;                // 1 = 2 hands max, 3 = 4 hands max
    bool hitSplitAces = false;        // Can hit/double split Aces?
    bool resplitAces = false;         // Can re-split Aces (RSA)?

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

    void reset(int numDecks) {
        for (int r = R_ACE; r < R_COUNT; ++r) remaining[r] = 4 * numDecks;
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
    Split,
    Surrender
};

inline const char* actionName(Action a) {
    switch (a) {
        case Action::Hit: return "Hit";
        case Action::Stand: return "Stand";
        case Action::Double: return "Double";
        case Action::Split: return "Split";
        case Action::Surrender: return "Surrender";
        default: return "None";
    }
}

struct HandOptions {
    bool isSplitHand = false;
    Rank splitOriginRank = R_NONE;
    int splitsUsed = 0;
    bool riskAverse = false;
    double riskBetFraction = 0.01;  // typical active bet fraction for RA certainty equivalent
};

// ---------------------------------------------------------------------------
// EV result for a single in-round decision point
// ---------------------------------------------------------------------------
struct EvResult {
    double hit = -std::numeric_limits<double>::infinity();
    double stand = -std::numeric_limits<double>::infinity();
    double dbl = -std::numeric_limits<double>::infinity();
    double split = -std::numeric_limits<double>::infinity();
    double surrender = -std::numeric_limits<double>::infinity();

    Action best = Action::None;
    double bestEv = -std::numeric_limits<double>::infinity();

    Action evMaxBest = Action::None;
    double evMaxBestEv = -std::numeric_limits<double>::infinity();

    // Comparison against Total-Dependent Basic Strategy
    Action basicStrategy = Action::None;
    bool isDeviation = false;
    double deviationGain = 0.0;
    std::string deviationNote;

    // Insurance & Even Money when dealer shows Ace
    bool insuranceAvailable = false;
    double insuranceEv = 0.0;       // EV per unit of insurance bet (pays 2:1, +EV when > 0)
    double dealerBjProb = 0.0;      // P(dealer hole is 10-value)
    bool takeInsurance = false;
    bool evenMoneyAvailable = false;
    bool takeEvenMoney = false;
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
    double kellyUnits = 0.0;
    bool profitable = false;
};

struct SideBetResults {
    SideBetMetrics anyPair;          // Infinite BJ: 25:1 suited / 8:1 unsuited
    SideBetMetrics perfectPairs;     // Classic BJ: 25:1 / 12:1 / 6:1
    SideBetMetrics bustIt;           // Infinite BJ: 3c 1:1, 4c 2:1, 5c 9:1, 6c 50:1, 7c 100:1, 8+ 250:1
    SideBetMetrics hot3;             // Infinite BJ: 777 100:1, 21s 20:1, 21u 4:1, 20 2:1, 19 1:1
    SideBetMetrics twentyOnePlus3;   // Both: ST 100:1, SF 40:1, Trips 30:1, Str 10:1, Flush 5:1

    // Live informational dealer bust probability once dealer up-card is known
    double liveDealerBustProb = 0.0;
    double liveBustItEv = 0.0;

    // Best pre-round side bet among those applicable in the active preset
    std::string bestSideBetId;
    std::string bestSideBetName;
    double bestSideBetEv = -1.0;
    double bestSideBetKelly = 0.0;
    bool anySideBetProfitable = false;
};

// ---------------------------------------------------------------------------
// Pre-round shoe advantage metrics (Kelly, Wonging, N0, SCORE)
// ---------------------------------------------------------------------------
struct PreRoundMetrics {
    double edge = 0.0;            // Exact pre-round CD shoe EV per unit bet
    double variance = 1.30;       // Exact pre-round hand variance
    double stdDev = 1.14;
    double kellyBetUnits = 0.0;   // Recommended fraction of bankroll
    double n0 = 0.0;              // Hands needed to overcome 1 SD (inf if edge <= 0)
    double score = 0.0;           // Schlesinger SCORE proxy = 100 * edge^2 / variance
    bool wongIn = false;          // true if edge > 0
    std::string betSignal;        // "BET +EV" or "WONG OUT / MIN"
};

// ---------------------------------------------------------------------------
// Live CD Strategy Matrix (Hard / Soft / Pairs vs Dealer 2..A)
// ---------------------------------------------------------------------------
struct GridCell {
    std::string code;          // "H", "S", "D", "Ds", "P", "Rh", "Rs", "Rp"
    Action best = Action::None;
    double bestEv = 0.0;
    bool isDeviation = false;  // differs from static Basic Strategy
    double evGain = 0.0;       // EV gained over Basic Strategy
    Action basic = Action::None;
};

struct GridRow {
    std::string label;
    std::array<GridCell, 10> cells{};  // Dealer 2..10, A
};

struct StrategyGrid {
    std::vector<GridRow> hard;   // <=7, 8..17, 18+
    std::vector<GridRow> soft;   // A,2 .. A,9
    std::vector<GridRow> pairs;  // 2,2 .. A,A
    double insuranceEv = 0.0;    // live EV of Insurance vs Ace
    double dealerBjProb = 0.0;   // live P(10) in remaining shoe
    bool takeInsurance = false;
    int deviationCount = 0;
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
    double tenDensity = 0.0;      // % of remaining cards worth 10 (fresh = 30.77%)
    double aceDensity = 0.0;      // % of remaining cards that are Aces (fresh = 7.69%)

    EvResult ev{};
    PreRoundMetrics preRound{};
    SideBetResults sideBets{};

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
    bool recordCard(Rank r);
    bool restoreCard(Rank r);
    bool undoCard();

    // Evaluate optimal play for `playerHand` vs `dealerUp`.
    EvResult evaluate(const Hand& playerHand, Rank dealerUp, const HandOptions& opts = {}) const;

    // Static Total-Dependent Basic Strategy for the active rules.
    Action basicStrategyAction(const Hand& playerHand, Rank dealerUp, const HandOptions& opts = {}) const;

    // Exact pre-round shoe edge, variance, Kelly sizing, N0, SCORE (cached per shoe state).
    PreRoundMetrics preRoundMetrics(double kellyFraction) const;

    // Exact pre-round side-bet EVs and variances (cached per shoe state).
    SideBetResults sideBets(Rank dealerUp, double kellyFraction) const;

    // Live 30x10 Composition-Dependent Strategy Matrix for the current shoe.
    StrategyGrid strategyGrid(bool riskAverse = false, double riskBetFraction = 0.01) const;

    // Build full telemetry snapshot.
    Telemetry telemetry(const Hand& playerHand, Rank dealerUp,
                        double kellyFraction = 0.25,
                        const HandOptions& opts = {}) const;

    static double kellyFraction(double edge, double variance, double fraction);

    // Conditional dealer bust probability (3+ cards) given up-card.
    double dealerBustProb(Rank dealerUp) const;

    int runningCount() const;
    double trueCount() const;
    int flooredTrueCount() const;
    double decksRemaining() const;

    const Rules& rules() const { return rules_; }
    const DeckState& deck() const { return deck_; }

private:
    Rules rules_;
    DeckState deck_;
    std::vector<Rank> cardHistory_;
    uint64_t stateVersion_ = 1;

    // Cached pre-round & side-bet computations per stateVersion_
    mutable uint64_t cachedPreRoundVersion_ = 0;
    mutable double cachedPreRoundEv_ = 0.0;
    mutable double cachedPreRoundVar_ = 1.30;

    mutable uint64_t cachedSideBetVersion_ = 0;
    mutable Rank cachedSideBetDealer_ = R_NONE;
    mutable SideBetResults cachedSideBets_{};

    mutable uint64_t cachedGridVersion_ = 0;
    mutable bool cachedGridRiskAverse_ = false;
    mutable StrategyGrid cachedGrid_{};

    void bumpVersion() { ++stateVersion_; }
};

}  // namespace bj
