// engine.cpp — Composition-Dependent Blackjack engine implementation.
//
// Exact Combinatorial EV via dynamic programming + recursive trees.
// Dealer probabilities are memoized (Nairn-style) within a decision to avoid
// recomputing the same dealer draw subtree.

#include "engine.h"

#include <algorithm>
#include <cmath>
#include <functional>
#include <unordered_map>

namespace bj {

namespace {

// Encode a (up, hole) pair into a single cache key.
inline std::size_t dealerKey(Rank up, Rank hole) {
    return static_cast<std::size_t>(up) * 16 + static_cast<std::size_t>(hole);
}

// Encode a player hand into a cache key (sorted ranks, base-14).
// Hands are small (<= 7 cards realistically); we pack into a string key.
inline std::string handKey(const Hand& h) {
    std::string k;
    k.reserve(h.size() * 2);
    for (Rank r : h) {
        k.push_back(static_cast<char>('a' + (r - 1)));  // 1..13 -> a..m
    }
    return k;
}

}  // namespace

CdEngine::CdEngine(Rules rules) : rules_(std::move(rules)) {
    deck_.reset(rules_.decks);
}

void CdEngine::setRules(const Rules& r) {
    rules_ = r;
    deck_.reset(rules_.decks);
    cardHistory_.clear();
}

void CdEngine::resetDeck() {
    deck_.reset(rules_.decks);
    cardHistory_.clear();
}

bool CdEngine::recordCard(Rank r) {
    if (r < R_ACE || r >= R_COUNT) return false;
    if (!deck_.canRemove(r)) return false;
    deck_.remove(r);
    cardHistory_.push_back(r);
    return true;
}

bool CdEngine::undoCard() {
    if (cardHistory_.empty()) return false;
    Rank r = cardHistory_.back();
    cardHistory_.pop_back();
    deck_.restore(r);
    return true;
}

int CdEngine::runningCount() const {
    int rc = 0;
    for (int r = R_ACE; r < R_COUNT; ++r) {
        int fresh = 4 * rules_.decks;
        int seen = fresh - deck_.remaining[r];
        rc += hiLoTag(static_cast<Rank>(r)) * seen;
    }
    return rc;
}

double CdEngine::decksRemaining() const {
    return deck_.totalRemaining() / 52.0;
}

double CdEngine::trueCount() const {
    double dr = decksRemaining();
    if (dr <= 0.0) return 0.0;  // no cards left; undefined true count
    if (dr < 1.0 / 52.0) dr = 1.0 / 52.0;  // clamp to avoid extreme values
    return runningCount() / dr;
}

// ---------------------------------------------------------------------------
// Dealer outcome distribution (memoized per (up, hole) within a call tree).
// ---------------------------------------------------------------------------
CdEngine::DealerOutcome CdEngine::dealerOutcome(Rank up, Rank hole, DeckState deck) const {
    // Memoize on (up, hole): the distribution depends only on these plus the
    // current deck composition, which is fixed for the duration of evaluate().
    std::size_t key = dealerKey(up, hole);
    auto mit = dealerMemo_.find(key);
    if (mit != dealerMemo_.end()) return mit->second;

    // Remove the hole card from the deck (it's dealt face-down).
    if (deck.canRemove(hole)) deck.remove(hole);

    DealerOutcome out{};
    auto ht = handTotal({up, hole});
    int total = ht.total;
    bool isSoft = ht.isSoft;

    // Blackjack check (only meaningful for the dealer's natural).
    if (total == 21 && up == R_ACE && hole == R_10) {
        // Could be A+10 or 10+A; treat as blackjack.
        out.probBlackjack = 1.0;
        out.standTotals[21] = 1.0;
        dealerMemo_[key] = out;
        return out;
    }

    // Dealer drawing rules:
    //  - Must hit on 12..16.
    //  - On soft 17: hit if H17, else stand.
    //  - On hard 17+: stand.
    //  - On soft 18+: stand.
    auto shouldHit = [&](int t, bool soft) {
        if (t <= 16) return true;
        if (t == 17 && soft) return rules_.dealerHitsSoft17;
        return false;
    };

    // Recursive draw with memoization on (total, isSoft).
    // State space is tiny (totals 4..21, soft flag) -> small map.
    using State = std::pair<int, bool>;  // {total, soft}
    std::map<State, DealerOutcome> memo;

    std::function<DealerOutcome(const State&)> draw = [&](const State& s) -> DealerOutcome {
        auto it = memo.find(s);
        if (it != memo.end()) return it->second;

        DealerOutcome res{};
        if (!shouldHit(s.first, s.second)) {
            // Stand.
            if (s.first > 21) {
                res.probBust = 1.0;
            } else {
                res.standTotals[s.first] = 1.0;
            }
            memo[s] = res;
            return res;
        }

        // Hit: draw a card from `deck`.
        int totalCards = deck.totalRemaining();
        if (totalCards <= 0) {
            // No cards left; dealer stands on current total.
            if (s.first > 21) res.probBust = 1.0;
            else res.standTotals[s.first] = 1.0;
            memo[s] = res;
            return res;
        }

        for (int r = R_ACE; r < R_COUNT; ++r) {
            Rank rank = static_cast<Rank>(r);
            int n = deck.remaining[rank];
            if (n <= 0) continue;
            double p = static_cast<double>(n) / totalCards;

            // Draw this card.
            deck.remove(rank);
            int newTotal = s.first + (rank == R_ACE ? 11 : faceValue(rank));
            bool newSoft = s.second || (rank == R_ACE);
            // If ace pushed total over 21, convert 11 -> 1.
            if (newTotal > 21 && rank == R_ACE) {
                newTotal -= 10;
                newSoft = false;
            }
            // If total > 21 and not an ace conversion, it's a bust.
            DealerOutcome sub = draw({newTotal, newSoft && newTotal <= 21});
            deck.restore(rank);

            res.probBust += p * sub.probBust;
            for (int t = 0; t <= 21; ++t) res.standTotals[t] += p * sub.standTotals[t];
        }
        memo[s] = res;
        return res;
    };

    out = draw({total, isSoft});
    dealerMemo_[key] = out;
    return out;
}

// ---------------------------------------------------------------------------
// Compare player vs dealer final totals -> payout in units of base bet.
// ---------------------------------------------------------------------------
double CdEngine::compareTotals(int playerTotal, int dealerTotal,
                               bool playerBlackjack, bool dealerBlackjack) const {
    // Blackjacks.
    if (playerBlackjack && !dealerBlackjack) return rules_.blackjackPayout;
    if (!playerBlackjack && dealerBlackjack) return -1.0;
    if (playerBlackjack && dealerBlackjack) return 0.0;  // push

    // Busts.
    if (playerTotal > 21) return -1.0;
    if (dealerTotal > 21) return +1.0;

    if (playerTotal > dealerTotal) return +1.0;
    if (playerTotal < dealerTotal) return -1.0;
    return 0.0;  // push
}

// ---------------------------------------------------------------------------
// EV of standing: average over all possible hole cards (or use known hole).
// ---------------------------------------------------------------------------
double CdEngine::evStand(const Hand& hand, Rank up, DeckState deck,
                         bool holeKnown, Rank hole) const {
    auto ht = handTotal(hand);
    if (ht.total > 21) return -1.0;  // already bust
    // Six-Card Charlie: 6 cards without busting is an automatic 1:1 win,
    // overriding normal dealer-outcome evaluation (even vs. dealer Blackjack).
    if (rules_.sixCardCharlie && hand.size() == 6 && ht.total <= 21) {
        return 1.0;
    }
    bool playerBJ = (hand.size() == 2 && ht.total == 21);

    int totalCards = deck.totalRemaining();
    if (totalCards <= 0) {
        // No hole card possible; dealer stands on up-card alone (edge case).
        return compareTotals(ht.total, up, playerBJ, false);
    }

    double ev = 0.0;
    if (holeKnown) {
        // Single hole card.
        if (!deck.canRemove(hole)) return -1.0;
        deck.remove(hole);
        DealerOutcome do_ = dealerOutcome(up, hole, deck);
        deck.restore(hole);
        if (do_.probBlackjack > 0.0) {
            ev += do_.probBlackjack * compareTotals(ht.total, 21, playerBJ, true);
        }
        for (int t = 0; t <= 21; ++t) {
            if (do_.standTotals[t] > 0.0) {
                ev += do_.standTotals[t] * compareTotals(ht.total, t, playerBJ, false);
            }
        }
        ev += do_.probBust * compareTotals(ht.total, 22, playerBJ, false);
        return ev;
    }

    // Average over all possible hole cards.
    for (int r = R_ACE; r < R_COUNT; ++r) {
        Rank rank = static_cast<Rank>(r);
        int n = deck.remaining[rank];
        if (n <= 0) continue;
        double p = static_cast<double>(n) / totalCards;
        deck.remove(rank);
        DealerOutcome do_ = dealerOutcome(up, rank, deck);
        deck.restore(rank);
        if (do_.probBlackjack > 0.0) {
            ev += p * do_.probBlackjack * compareTotals(ht.total, 21, playerBJ, true);
        }
        for (int t = 0; t <= 21; ++t) {
            if (do_.standTotals[t] > 0.0) {
                ev += p * do_.standTotals[t] * compareTotals(ht.total, t, playerBJ, false);
            }
        }
        ev += p * do_.probBust * compareTotals(ht.total, 22, playerBJ, false);
    }
    return ev;
}

// ---------------------------------------------------------------------------
// EV of hitting: draw one card, then play optimally (recursive).
// Depth-limited to keep computation real-time.
// ---------------------------------------------------------------------------
static constexpr int kMaxHitDepth = 6;  // max additional hits to consider (reach 6-card Charlie)

double CdEngine::evHit(const Hand& hand, Rank up, DeckState deck,
                       bool holeKnown, Rank hole, int depth) const {
    auto ht = handTotal(hand);
    if (ht.total > 21) return -1.0;

    int totalCards = deck.totalRemaining();
    if (totalCards <= 0) return evStand(hand, up, deck, holeKnown, hole);

    // Depth limit: if we've already considered kMaxHitDepth additional hits,
    // just stand (approximation to keep computation fast).
    if (depth >= kMaxHitDepth) {
        return evStand(hand, up, deck, holeKnown, hole);
    }

    double ev = 0.0;
    for (int r = R_ACE; r < R_COUNT; ++r) {
        Rank rank = static_cast<Rank>(r);
        int n = deck.remaining[rank];
        if (n <= 0) continue;
        double p = static_cast<double>(n) / totalCards;

        Hand newHand = hand;
        newHand.push_back(rank);
        std::sort(newHand.begin(), newHand.end());
        auto nht = handTotal(newHand);

        deck.remove(rank);
        double subEv;
        if (nht.total > 21) {
            subEv = -1.0;  // bust
        } else if (rules_.sixCardCharlie && newHand.size() == 6 && nht.total <= 21) {
            subEv = 1.0;  // Six-Card Charlie: guaranteed 1:1 win, no further draws
        } else if (nht.total == 21) {
            subEv = evStand(newHand, up, deck, holeKnown, hole);
        } else {
            // Play optimally: max of stand / hit / double (if allowed).
            double best = evStand(newHand, up, deck, holeKnown, hole);
            double hitEv = evHit(newHand, up, deck, holeKnown, hole, depth + 1);
            best = std::max(best, hitEv);
            // Double only on first two cards.
            if (newHand.size() == 2) {
                double dblEv = evDouble(newHand, up, deck, holeKnown, hole);
                best = std::max(best, dblEv);
            }
            subEv = best;
        }
        deck.restore(rank);
        ev += p * subEv;
    }
    return ev;
}

// ---------------------------------------------------------------------------
// EV of doubling: draw exactly one card, then stand.
// ---------------------------------------------------------------------------
double CdEngine::evDouble(const Hand& hand, Rank up, DeckState deck,
                          bool holeKnown, Rank hole) const {
    auto ht = handTotal(hand);
    if (ht.total > 21) return -1.0;

    int totalCards = deck.totalRemaining();
    if (totalCards <= 0) return evStand(hand, up, deck, holeKnown, hole);

    double ev = 0.0;
    for (int r = R_ACE; r < R_COUNT; ++r) {
        Rank rank = static_cast<Rank>(r);
        int n = deck.remaining[rank];
        if (n <= 0) continue;
        double p = static_cast<double>(n) / totalCards;

        Hand newHand = hand;
        newHand.push_back(rank);
        std::sort(newHand.begin(), newHand.end());
        auto nht = handTotal(newHand);

        deck.remove(rank);
        double subEv;
        if (nht.total > 21) {
            subEv = -1.0;  // bust on the double
        } else if (rules_.sixCardCharlie && newHand.size() == 6 && nht.total <= 21) {
            subEv = 1.0;  // Six-Card Charlie on the double
        } else {
            subEv = evStand(newHand, up, deck, holeKnown, hole);
        }
        deck.restore(rank);
        ev += p * subEv;
    }
    return ev;
}

// ---------------------------------------------------------------------------
// EV of splitting a pair: play two independent hands of (rank, drawnCard).
// Each sub-hand is played optimally. DAS controls whether the second hand
// can double.
// ---------------------------------------------------------------------------
double CdEngine::evSplit(const Hand& pair, Rank up, DeckState deck,
                         bool holeKnown, Rank hole) const {
    if (!isPair(pair)) return -std::numeric_limits<double>::infinity();
    Rank rank = pair[0];

    int totalCards = deck.totalRemaining();
    if (totalCards <= 0) return -std::numeric_limits<double>::infinity();

    // Draw the first split card.
    double ev = 0.0;
    for (int r = R_ACE; r < R_COUNT; ++r) {
        Rank c1 = static_cast<Rank>(r);
        int n1 = deck.remaining[c1];
        if (n1 <= 0) continue;
        double p1 = static_cast<double>(n1) / totalCards;

        deck.remove(c1);
        // Hand 1 = (rank, c1). Play optimally.
        Hand h1 = {rank, c1};
        std::sort(h1.begin(), h1.end());
        auto ht1 = handTotal(h1);
        double ev1;
        if (ht1.total > 21) {
            ev1 = -1.0;
        } else {
            ev1 = evStand(h1, up, deck, holeKnown, hole);
            if (ht1.total < 21) ev1 = std::max(ev1, evHit(h1, up, deck, holeKnown, hole));
            if (ht1.total < 21 && rules_.doubleAfterSplit) {
                ev1 = std::max(ev1, evDouble(h1, up, deck, holeKnown, hole));
            }
        }

        // Draw the second split card (deck already has c1 removed).
        int totalCards2 = deck.totalRemaining();
        double ev2 = 0.0;
        if (totalCards2 > 0) {
            for (int r2 = R_ACE; r2 < R_COUNT; ++r2) {
                Rank c2 = static_cast<Rank>(r2);
                int n2 = deck.remaining[c2];
                if (n2 <= 0) continue;
                double p2 = static_cast<double>(n2) / totalCards2;

                Hand h2 = {rank, c2};
                std::sort(h2.begin(), h2.end());
                auto ht2 = handTotal(h2);
                double ev2sub;
                if (ht2.total > 21) {
                    ev2sub = -1.0;
                } else {
                    ev2sub = evStand(h2, up, deck, holeKnown, hole);
                    if (ht2.total < 21) ev2sub = std::max(ev2sub, evHit(h2, up, deck, holeKnown, hole));
                    if (ht2.total < 21 && rules_.doubleAfterSplit) {
                        ev2sub = std::max(ev2sub, evDouble(h2, up, deck, holeKnown, hole));
                    }
                }
                ev2 += p2 * ev2sub;
            }
        }
        deck.restore(c1);
        ev += p1 * (ev1 + ev2);  // both hands contribute (each is a unit bet)
    }
    return ev;
}

// ---------------------------------------------------------------------------
// Top-level evaluate: compute EV for every legal action.
// ---------------------------------------------------------------------------
EvResult CdEngine::evaluate(const Hand& playerHand, Rank dealerUp) const {
    EvResult res{};
    DeckState deck = deck_;  // work on a copy
    dealerMemo_.clear();    // fresh dealer-distribution cache for this call

    // No cards dealt yet — nothing to evaluate.
    if (playerHand.empty()) {
        res.best = Action::None;
        res.bestEv = 0.0;
        return res;
    }

    auto ht = handTotal(playerHand);
    bool isPairHand = isPair(playerHand);
    bool firstTwo = (playerHand.size() == 2);

    // Stand (always legal if not busted).
    if (ht.total <= 21) {
        res.stand = evStand(playerHand, dealerUp, deck, /*holeKnown=*/false, R_NONE);
    }

    // Hit (legal if not 21 and not busted).
    if (ht.total < 21) {
        res.hit = evHit(playerHand, dealerUp, deck, /*holeKnown=*/false, R_NONE);
    }

    // Double (legal on first two cards, not 21, not a pair we'd rather split —
    // but doubling a pair is still legal in most rules; we allow it).
    if (firstTwo && ht.total < 21) {
        res.dbl = evDouble(playerHand, dealerUp, deck, /*holeKnown=*/false, R_NONE);
    }

    // Split (legal on a pair, and not aces against a 10 in ENHC per rules doc —
    // we keep it simple: allow all pairs; the EV will reflect the tradeoff).
    if (isPairHand) {
        res.split = evSplit(playerHand, dealerUp, deck, /*holeKnown=*/false, R_NONE);
    }

    // Surrender (legal on first two cards, late surrender, not a blackjack).
    if (firstTwo && rules_.lateSurrender && ht.total != 21) {
        res.surrender = evSurrender();
    }

    // Pick the best legal action.
    res.bestEv = -std::numeric_limits<double>::infinity();
    res.best = Action::None;
    auto consider = [&](Action a, double v) {
        if (std::isfinite(v) && v > res.bestEv) {
            res.bestEv = v;
            res.best = a;
        }
    };
    consider(Action::Stand, res.stand);
    consider(Action::Hit, res.hit);
    consider(Action::Double, res.dbl);
    consider(Action::Split, res.split);
    consider(Action::Surrender, res.surrender);

    return res;
}

// ---------------------------------------------------------------------------
// Kelly criterion
// ---------------------------------------------------------------------------
double CdEngine::kellyFraction(double edge, double variance, double fraction) {
    if (variance <= 0.0 || edge <= 0.0) return 0.0;
    // Full Kelly: f* = edge / variance (for a bet where win = +1, loss = -1
    // approximated; here edge is in units per unit bet).
    double fullKelly = edge / variance;
    return fullKelly * fraction;
}

// ---------------------------------------------------------------------------
// Side bets
// ---------------------------------------------------------------------------
SideBetResults CdEngine::sideBets(const Hand& playerFirstTwo, Rank dealerUp) const {
    SideBetResults sb{};

    // All three side bets (21+3, Any Pair, Hot 3) are evaluated from the
    // player's first two cards + the dealer up-card. These three cards are
    // known at bet time, so each outcome is deterministic: EV per unit =
    // payout - 1 (subtract the 1-unit bet).
    // NOTE: DeckState tracks ranks only (no suits), so suit-based categories
    // (21+3 straight-flush/flush, Any Pair perfect/colored) are approximated
    // by rank patterns, matching the engine's rank-only design.
    if (playerFirstTwo.size() >= 2) {
        Rank a = playerFirstTwo[0];
        Rank b = playerFirstTwo[1];
        Rank d = dealerUp;
        Hand three = {a, b, d};
        std::sort(three.begin(), three.end());

        // --- 21+3 ---
        // 21 (A+A+10-value) -> 100:1, trips -> 30:1, straight -> 10:1,
        // pair -> 2:1. (Straight-flush 40:1 and flush 5:1 need suits -> skipped.)
        // NOTE: 21+3 uses blackjack-style totals (A=11, 10-value=10), NOT
        // the raw rank enum values.
        {
            int t = handTotal(three).total;
            bool isTrips = (three[0] == three[1] && three[1] == three[2]);
            bool isPair = (three[0] == three[1] || three[1] == three[2] || three[0] == three[2]);
            bool isStraight = false;
            // Rank-based straight detection (A low or high, 10/J/Q/K consecutive).
            if (!isTrips && !isPair) {
                int lo = three[0], hi = three[2];
                bool consecutive = (three[1] == lo + 1 && three[2] == lo + 2);
                bool aceHigh = (three[0] == R_ACE && three[1] == R_2 && three[2] == R_3);
                bool aceLow  = (three[0] == R_Q && three[1] == R_K && three[2] == R_ACE);
                isStraight = consecutive || aceHigh || aceLow;
                (void)hi;
            }
            double payout = 0.0;
            if (t == 21) payout = 100.0;
            else if (isTrips) payout = 30.0;
            else if (isStraight) payout = 10.0;
            else if (isPair) payout = 2.0;
            sb.twentyPlus3 = payout - 1.0;
        }

        // --- Any Pair ---
        // Perfect (3 same rank+suit) -> 30:1, colored (3 same rank) -> 10:1,
        // mixed (any two match) -> 2:1. Suits not tracked -> perfect/colored
        // both collapse to the same-rank case; we use the higher (perfect) pay
        // for three-of-a-kind as the rank-based approximation.
        {
            bool trips = (a == b && b == d);
            bool anyPair = (a == b || b == d || a == d);
            double payout = 0.0;
            if (trips) payout = 30.0;
            else if (anyPair) payout = 2.0;
            sb.anyPair = payout - 1.0;
        }

        // --- Hot 3 ---
        // 7-7-7 -> 300:1, total 21 -> 40:1, total 20 -> 40:1, total 19 -> 30:1.
        {
            int t = handTotal(three).total;
            bool sevenSevenSeven = (a == R_7 && b == R_7 && d == R_7);
            double payout = 0.0;
            if (sevenSevenSeven) payout = 300.0;
            else if (t == 21) payout = 40.0;
            else if (t == 20) payout = 40.0;
            else if (t == 19) payout = 30.0;
            sb.hot3 = payout - 1.0;
        }
    }

    // --- Bust It (dealer busts with 3+ cards) ---
    // Reuses the dealer-outcome model: probBust already reflects the dealer
    // drawing to 17+, so multi-card busts are inherent. Pays 1:1 on a bust.
    sb.bustItProb = dealerBustProb(dealerUp);
    sb.bustIt = sb.bustItProb - 1.0;

    return sb;
}

double CdEngine::dealerBustProb(Rank dealerUp) const {
    DeckState deck = deck_;
    int totalCards = deck.totalRemaining();
    if (totalCards <= 0) return 0.0;
    double prob = 0.0;
    for (int r = R_ACE; r < R_COUNT; ++r) {
        Rank hole = static_cast<Rank>(r);
        int n = deck.remaining[hole];
        if (n <= 0) continue;
        double p = static_cast<double>(n) / totalCards;
        deck.remove(hole);
        DealerOutcome do_ = dealerOutcome(dealerUp, hole, deck);
        deck.restore(hole);
        prob += p * do_.probBust;
    }
    return prob;
}

// ---------------------------------------------------------------------------
// Telemetry snapshot
// ---------------------------------------------------------------------------
Telemetry CdEngine::telemetry(const Hand& playerHand, Rank dealerUp) const {
    Telemetry t{};
    t.runningCount = runningCount();
    t.trueCount = trueCount();
    t.decksRemaining = decksRemaining();
    t.deck = deck_.remaining;
    t.totalRemaining = deck_.totalRemaining();
    t.kellyFraction = 0.25;  // default Quarter-Kelly; UI can override

    t.ev = evaluate(playerHand, dealerUp);
    t.sideBets = sideBets(playerHand, dealerUp);

    // Six-Card Charlie indicator for the UI.
    t.charlie = rules_.sixCardCharlie && playerHand.size() == 6 &&
               handTotal(playerHand).total <= 21;

    // Kelly bet sizing: edge = best EV (in units per unit bet). Variance of a
    // single hand is approximated ~ 1.0 (unit bet, win/loss ~ ±1).
    double edge = std::max(0.0, t.ev.bestEv);
    double variance = 1.0;
    t.edge = edge;
    t.kellyBetUnits = kellyFraction(edge, variance, t.kellyFraction);

    // Human-readable labels.
    auto label = [](Rank r) -> std::string {
        switch (r) {
            case R_ACE: return "A";
            case R_10: return "10";
            case R_J: return "J";
            case R_Q: return "Q";
            case R_K: return "K";
            default: return std::to_string(static_cast<int>(r));
        }
    };
    std::string ph;
    for (Rank r : playerHand) { if (!ph.empty()) ph += "+"; ph += label(r); }
    t.playerHand = ph;
    t.dealerUp = label(dealerUp);
    t.optimalMove = actionName(t.ev.best);

    // Recent cards (last 20).
    int n = static_cast<int>(cardHistory_.size());
    int start = std::max(0, n - 20);
    for (int i = start; i < n; ++i) {
        t.recentCards.push_back(label(cardHistory_[i]));
    }
    return t;
}

}  // namespace bj
