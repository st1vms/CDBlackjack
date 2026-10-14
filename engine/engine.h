#pragma once
// engine.h — Composition-Dependent (CD) Blackjack engine.
//
// Computes exact Combinatorial Expected Value (EV) for every legal move
// (Hit, Stand, Double, Split, Surrender) given the exact remaining deck
// composition, using dynamic programming + recursive trees with Nairn-style
// memoization of dealer probabilities.
//
// All EVs are expressed in units of the base bet (i.e. a win of 1 unit = +1.0).

#include <array>
#include <cstdint>
#include <limits>
#include <map>
#include <string>
#include <vector>

namespace bj {

// ---------------------------------------------------------------------------
// Card ranks
// ---------------------------------------------------------------------------
// Index 0 is unused (reserved). Ranks 1..13 map to A,2,3,...,10,J,Q,K.
// We store deck counts indexed by rank (1..13).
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
    R_COUNT = 14  // number of distinct ranks (1..13)
};

// Face value of a rank for hand-total purposes (Ace handled separately as 1/11).
inline int faceValue(Rank r) {
    switch (r) {
        case R_ACE: return 11;
        case R_J: case R_Q: case R_K: return 10;
        default: return static_cast<int>(r);  // 2..10
    }
}

// Hi-Lo tag for a rank.
inline int hiLoTag(Rank r) {
    if (r >= R_2 && r <= R_6) return +1;
    if (r >= R_7 && r <= R_9) return 0;
    return -1;  // 10,J,Q,K,A
}

// ---------------------------------------------------------------------------
// Game rules / configuration
// ---------------------------------------------------------------------------
struct Rules {
    int decks = 8;            // 1..8 (Infinite Blackjack uses 8 decks)
    bool dealerHitsSoft17 = false;  // H17 = true, S17 = false (Infinite BJ: S17)
    bool doubleAfterSplit = false;  // DAS (Infinite BJ: NDAS)
    bool europeanNoHoleCard = false; // ENHC (Infinite BJ uses American peek)
    bool lateSurrender = false;   // Late Surrender available (Infinite BJ: none)
    double blackjackPayout = 1.5; // 3:2 = 1.5, 6:5 = 1.2
    bool sixCardCharlie = true;   // 6 cards without busting = automatic 1:1 win
};

// ---------------------------------------------------------------------------
// Deck state: exact remaining composition
// ---------------------------------------------------------------------------
struct DeckState {
    // remaining[r] = number of cards of rank r still in the shoe (r in 1..13)
    std::array<int, R_COUNT> remaining{};
    int totalRemaining() const {
        int t = 0;
        for (int r = 1; r < R_COUNT; ++r) t += remaining[r];
        return t;
    }
    void reset(int numDecks) {
        for (int r = 1; r < R_COUNT; ++r) remaining[r] = 4 * numDecks;
    }
    bool canRemove(Rank r) const { return remaining[r] > 0; }
    void remove(Rank r) { if (remaining[r] > 0) --remaining[r]; }
    void restore(Rank r) { ++remaining[r]; }
};

// ---------------------------------------------------------------------------
// Player hand representation
// ---------------------------------------------------------------------------
// A hand is a multiset of ranks. We represent it as a sorted vector of ranks
// (Ace = R_ACE). Soft/hard and pair detection are derived helpers.
using Hand = std::vector<Rank>;

// Compute the best (highest, non-bust) total for a hand, treating aces as 11
// where possible. Returns {total, isSoft}.
struct HandTotal {
    int total = 0;
    bool isSoft = false;
};

inline HandTotal handTotal(const Hand& h) {
    int total = 0;
    int aces = 0;
    for (Rank r : h) {
        if (r == R_ACE) { ++aces; total += 1; }
        else total += faceValue(r);
    }
    if (aces > 0 && total + 10 <= 21) {
        total += 10;
        return {total, true};
    }
    return {total, aces > 0};
}

// Is this hand a pair (exactly two cards of the same rank)?
inline bool isPair(const Hand& h) {
    return h.size() == 2 && h[0] == h[1];
}

// ---------------------------------------------------------------------------
// Actions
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

// ---------------------------------------------------------------------------
// EV result for a single decision point
// ---------------------------------------------------------------------------
struct EvResult {
    double hit = -std::numeric_limits<double>::infinity();
    double stand = -std::numeric_limits<double>::infinity();
    double dbl = -std::numeric_limits<double>::infinity();
    double split = -std::numeric_limits<double>::infinity();
    double surrender = -std::numeric_limits<double>::infinity();
    Action best = Action::None;
    double bestEv = -std::numeric_limits<double>::infinity();
};

// ---------------------------------------------------------------------------
// Side-bet EV results
//
// All side bets are evaluated PRE-ROUND, i.e. before any card of the round is
// dealt, using only the current shoe composition (and, for Bust It, the
// dealer up-card once it is known). 21+3 and Hot 3 were removed: they depend
// on the player's own dealt cards and therefore cannot be predicted before the
// round starts.
// ---------------------------------------------------------------------------
struct SideBetResults {
    // Bust It: probability the dealer busts with 3+ cards given the up-card.
    double bustItProb = 0.0;
    // Bust It: EV per unit (1:1 payout on a 3+ card dealer bust).
    double bustIt = 0.0;
    // Any Pair: EV per unit for the player's next two cards (perfect /
    // colored / mixed pair). Pre-round: the player's cards are not yet dealt,
    // so this is the expected EV of placing the bet on a fresh two-card hand.
    double anyPair = 0.0;
};

// ---------------------------------------------------------------------------
// Full telemetry snapshot pushed to the UI
// ---------------------------------------------------------------------------
struct Telemetry {
    int runningCount = 0;
    double trueCount = 0.0;
    double decksRemaining = 0.0;
    std::array<int, R_COUNT> deck{};   // remaining per rank
    int totalRemaining = 0;
    EvResult ev{};
    SideBetResults sideBets{};
    double kellyFraction = 0.25;       // fraction of full Kelly (default Quarter)
    double kellyBetUnits = 0.0;        // recommended bet in units of bankroll
    double edge = 0.0;                 // player edge (EV of best move) in units
    std::vector<std::string> recentCards;  // last N card labels
    std::string optimalMove = "—";
    std::string playerHand = "";
    std::string dealerUp = "";
    bool charlie = false;                  // true if hand is a 6-Card Charlie
    std::string tableHits = "[]";          // last 10 TABLE_HIT card labels as JSON array
};

// ---------------------------------------------------------------------------
// The CD engine
// ---------------------------------------------------------------------------
class CdEngine {
public:
    explicit CdEngine(Rules rules);

    // Configure / reconfigure rules (rebuilds caches).
    void setRules(const Rules& r);

    // Deck management.
    void resetDeck();
    bool recordCard(Rank r);   // returns false if card not available
    bool undoCard();           // restore last recorded card

    // Evaluate the optimal play for the player's current hand vs dealer up-card.
    // `playerHand` is the player's cards so far; `dealerUp` is the dealer's
    // up-card. Returns the EV result for each legal action.
    EvResult evaluate(const Hand& playerHand, Rank dealerUp) const;

    // Build a full telemetry snapshot for the current state.
    Telemetry telemetry(const Hand& playerHand, Rank dealerUp) const;

    // Kelly criterion: given the player edge (in units per unit bet) and the
    // variance of a single hand, return the optimal fraction of bankroll to bet.
    // `fraction` scales full Kelly (0.25 = Quarter-Kelly, 0.5 = Half-Kelly).
    static double kellyFraction(double edge, double variance, double fraction);

    // Pre-round side-bet EVs for the current deck. `dealerUp` is the dealer's
    // up-card (R_NONE before it is dealt). Bust It is computed from the
    // dealer's 3+ card bust probability; Any Pair is the expected EV of the
    // player's next two cards. Both are valid before the round's cards are
    // dealt, so they can be shown pre-round.
    SideBetResults sideBets(Rank dealerUp) const;

    // Probability the dealer busts with 3+ cards given the up-card (Bust It).
    double dealerBustProb(Rank dealerUp) const;

    // Hi-Lo running count from the deck state (vs. a fresh shoe).
    int runningCount() const;
    double trueCount() const;
    double decksRemaining() const;

    const Rules& rules() const { return rules_; }
    const DeckState& deck() const { return deck_; }

private:
    Rules rules_;
    DeckState deck_;
    std::vector<Rank> cardHistory_;  // for undo

    // --- Memoization caches (Nairn-style) ---
    // Dealer final-total distribution cache.
    // Key: (upCard, holeCard, ...). We cache the dealer's outcome distribution
    // for a given (up, hole) pair as a map from final total -> probability.
    // Because the deck changes every card, we cache per-deck-snapshot via a
    // generation counter; simpler: recompute but memoize within a single
    // evaluate() call using a local map.
    struct DealerOutcome {
        // probBust, probStand(total), probBlackjack
        double probBust = 0.0;
        std::array<double, 22> standTotals{};  // index = total (0..21)
        double probBlackjack = 0.0;
    };

    // Compute dealer outcome distribution given up + hole, drawing from `deck`.
    // `deck` is mutated (cards removed) during the dealer's draw; the caller
    // passes a copy.
    DealerOutcome dealerOutcome(Rank up, Rank hole, DeckState deck) const;

    // Per-evaluate() memoization of dealer outcome distributions. The dealer's
    // final-total distribution depends only on (up, hole) and the current deck
    // composition, which is constant across a single evaluate() call. Caching
    // it here means the dealer draw tree is computed once per (up, hole) pair
    // instead of once per player decision node (a large speedup).
    mutable std::map<std::size_t, DealerOutcome> dealerMemo_;

    // EV of the player standing on `hand` vs dealer (up, hole known or not).
    // If `holeKnown` is false we average over all possible hole cards.
    double evStand(const Hand& hand, Rank up, DeckState deck, bool holeKnown, Rank hole) const;

    // EV of the player hitting: draw one card, then play optimally.
    // `depth` limits recursion to keep computation real-time.
    double evHit(const Hand& hand, Rank up, DeckState deck, bool holeKnown, Rank hole, int depth = 0) const;

    // EV of doubling: draw exactly one card, then stand.
    double evDouble(const Hand& hand, Rank up, DeckState deck, bool holeKnown, Rank hole) const;

    // EV of splitting a pair: play two separate hands of (rank, drawnCard).
    double evSplit(const Hand& pair, Rank up, DeckState deck, bool holeKnown, Rank hole) const;

    // EV of surrender: -0.5 (lose half the bet).
    static double evSurrender() { return -0.5; }

    // Compare player final total vs dealer final total -> payout in units.
    // playerTotal: player's final total (21 = blackjack handled by caller).
    // dealerTotal: dealer's final total; dealerBust if >21.
    double compareTotals(int playerTotal, int dealerTotal, bool playerBlackjack, bool dealerBlackjack) const;
};

}  // namespace bj
