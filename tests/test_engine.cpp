// test_engine.cpp — Exhaustive mathematical, exactness, and deviation
// verification suite for CdEngine.

#include <algorithm>
#include <cassert>
#include <cmath>
#include <iomanip>
#include <iostream>
#include <string>
#include <vector>

#include "engine.h"

namespace {

int g_passed = 0;

void check(bool cond, const std::string& name) {
    if (!cond) {
        std::cerr << "[FAIL] " << name << "\n";
        std::exit(1);
    }
    ++g_passed;
}

void checkNear(double actual, double expected, double tol, const std::string& name) {
    if (!std::isfinite(actual) || std::fabs(actual - expected) > tol) {
        std::cerr << "[FAIL] " << name << ": expected " << expected
                  << " +- " << tol << ", got " << actual << "\n";
        std::exit(1);
    }
    ++g_passed;
}

void recordRemoved(bj::CdEngine& eng, const bj::Hand& h, bj::Rank up) {
    for (bj::Rank r : h) assert(eng.recordCard(r));
    if (up != bj::R_NONE) assert(eng.recordCard(up));
}

// Helper: deplete `lowSets` copies of {2,3,4,5,6} (positive TC) or `highSets` copies of {10,J,Q,K,A} (negative TC).
void depleteLow(bj::CdEngine& eng, int sets) {
    for (int k = 0; k < sets; ++k) {
        for (bj::Rank lr : {bj::R_2, bj::R_3, bj::R_4, bj::R_5, bj::R_6}) {
            eng.recordCard(lr);
        }
    }
}

void depleteHigh(bj::CdEngine& eng, int sets) {
    for (int k = 0; k < sets; ++k) {
        for (bj::Rank hr : {bj::R_10, bj::R_J, bj::R_Q, bj::R_K, bj::R_ACE}) {
            eng.recordCard(hr);
        }
    }
}

// Helper custom rule configurations for verifying rule-general math (LS, H17, 2D) without extra presets
bj::Rules makeSixDeckLsRules() {
    bj::Rules r = bj::Rules::classicPreset(false, 3);
    r.decks = 6;
    r.lateSurrender = true;
    return r;
}

bj::Rules makeDoubleDeckH17Rules() {
    bj::Rules r = bj::Rules::classicPreset(false, 3);
    r.decks = 2;
    r.dealerHitsSoft17 = true;
    return r;
}

}  // namespace

int main() {
    using namespace bj;

    // -----------------------------------------------------------------------
    // 1. HandTotal soft-flag check
    // -----------------------------------------------------------------------
    {
        auto ht1 = handTotal({R_ACE, R_6});
        check(ht1.total == 17 && ht1.isSoft, "A+6 is Soft 17");

        auto ht2 = handTotal({R_ACE, R_10, R_5});
        check(ht2.total == 16 && !ht2.isSoft, "A+10+5 is Hard 16 (not soft)");

        auto ht3 = handTotal({R_ACE, R_ACE, R_9});
        check(ht3.total == 21 && ht3.isSoft, "A+A+9 is Soft 21");
    }

    // -----------------------------------------------------------------------
    // 2. Brute-Force Exactness Check for American Peek Bayesian Conditioning
    //    (Constructs a small depleted 1D shoe and enumerates ALL (hole, draw) pairs!)
    // -----------------------------------------------------------------------
    {
        Rules r1 = Rules::classicPreset(false, 1);
        r1.decks = 1;
        CdEngine eng(r1);
        // Leave ONLY 12 cards: 4 Tens (10s), 4 Aces, 4 Eights (dealer stands on A+8=19, A+A+8=20, etc.)
        // Even cleaner: leave ONLY 10s, 8s, 9s (dealer always stands immediately after hole card!)
        for (int rk = R_ACE; rk <= R_K; ++rk) {
            if (rk == R_10 || rk == R_8 || rk == R_9) continue;
            for (int k = 0; k < 4; ++k) eng.recordCard(static_cast<Rank>(rk));
        }
        // Remaining shoe: 4 Tens, 4 Eights, 4 Nines (12 cards total).
        // Dealer shows Ace (already removed from shoe!). American Peek => hole != 10.
        // Player holds 11 (6+5, already removed). Player doubles (draws 1 card v, stands on 11+v).
        // Exact brute-force enumeration over all ordered (hole, draw) with hole != 10:
        std::vector<int> shoe;
        for (int k = 0; k < 4; ++k) shoe.push_back(10);
        for (int k = 0; k < 4; ++k) shoe.push_back(8);
        for (int k = 0; k < 4; ++k) shoe.push_back(9);

        double sumPay = 0.0, sumPay2 = 0.0;
        int validPairs = 0;
        for (size_t ih = 0; ih < shoe.size(); ++ih) {
            int hole = shoe[ih];
            if (hole == 10) continue;  // American Peek excluded dealer BJ!
            int dTot = 11 + hole;      // 19 or 20 (dealer stands immediately!)
            for (size_t id = 0; id < shoe.size(); ++id) {
                if (id == ih) continue;
                int pTot = 11 + shoe[id];  // 19, 20, or 21
                double pay = (pTot > dTot) ? 2.0 : ((pTot < dTot) ? -2.0 : 0.0);
                sumPay += pay;
                sumPay2 += pay * pay;
                ++validPairs;
            }
        }
        double bruteEv = sumPay / validPairs;
        double bruteVar = sumPay2 / validPairs - bruteEv * bruteEv;

        EvResult ev = eng.evaluate({R_6, R_5}, R_ACE);
        checkNear(ev.dbl, bruteEv, 1e-12, "American Peek Bayesian Double EV matches brute force to 1e-12");
        checkNear(ev.dblVar, bruteVar, 1e-12, "American Peek Bayesian Double Var matches brute force to 1e-12");

        // Also test Dealer up = 10 (hole != Ace): leave 4 Aces, 4 Eights, 4 Nines (12 cards)
        CdEngine eng10(r1);
        for (int rk = R_ACE; rk <= R_K; ++rk) {
            if (rk == R_ACE || rk == R_8 || rk == R_9) continue;
            for (int k = 0; k < 4; ++k) eng10.recordCard(static_cast<Rank>(rk));
        }
        std::vector<int> shoe10;
        for (int k = 0; k < 4; ++k) shoe10.push_back(1);
        for (int k = 0; k < 4; ++k) shoe10.push_back(8);
        for (int k = 0; k < 4; ++k) shoe10.push_back(9);
        sumPay = 0.0; sumPay2 = 0.0; validPairs = 0;
        for (size_t ih = 0; ih < shoe10.size(); ++ih) {
            int hole = shoe10[ih];
            if (hole == 1) continue;  // Peek excluded dealer BJ!
            int dTot = 10 + hole;     // 18 or 19
            for (size_t id = 0; id < shoe10.size(); ++id) {
                if (id == ih) continue;
                int v = shoe10[id];
                int pTot = (v == 1) ? 21 : (10 + v);  // 18, 19, or 21
                double pay = (pTot > dTot) ? 2.0 : ((pTot < dTot) ? -2.0 : 0.0);
                sumPay += pay;
                sumPay2 += pay * pay;
                ++validPairs;
            }
        }
        double bruteEv10 = sumPay / validPairs;
        EvResult ev10 = eng10.evaluate({R_6, R_4}, R_10);
        checkNear(ev10.dbl, bruteEv10, 1e-12, "American Peek vs 10 Bayesian Double EV matches brute force to 1e-12");
    }

    // -----------------------------------------------------------------------
    // 3. Double 2x payout & American Peek vs ENHC
    // -----------------------------------------------------------------------
    {
        CdEngine eng(Rules::infinitePreset());
        Hand h{R_6, R_5};
        recordRemoved(eng, h, R_6);
        EvResult ev = eng.evaluate(h, R_6);
        check(ev.best == Action::Double, "11 vs 6 must recommend Double");
        checkNear(ev.dbl, 2.0 * 0.3334, 0.03, "11 vs 6 Double EV ~ +0.67");
        check(ev.dbl > ev.hit, "11 vs 6 Double EV strictly beats Hit EV");
    }
    {
        Hand h11{R_6, R_5};
        CdEngine peekEng(Rules::classicPreset(false, 1));
        recordRemoved(peekEng, h11, R_10);
        check(peekEng.evaluate(h11, R_10).best == Action::Double, "11 vs 10 Peek -> Double");

        CdEngine enhcEng(Rules::classicPreset(true, 3));
        recordRemoved(enhcEng, h11, R_10);
        check(enhcEng.evaluate(h11, R_10).best == Action::Hit, "11 vs 10 ENHC -> Hit");

        CdEngine enhc11A(Rules::classicPreset(true, 3));
        recordRemoved(enhc11A, h11, R_ACE);
        check(enhc11A.evaluate(h11, R_ACE).best == Action::Hit, "11 vs A ENHC -> Hit");

        Hand h88{R_8, R_8};
        CdEngine peek88(Rules::classicPreset(false, 1));
        recordRemoved(peek88, h88, R_10);
        check(peek88.evaluate(h88, R_10).best == Action::Split, "8,8 vs 10 Peek -> Split");

        CdEngine enhc88(Rules::classicPreset(true, 3));
        recordRemoved(enhc88, h88, R_10);
        check(enhc88.evaluate(h88, R_10).best == Action::Hit, "8,8 vs 10 ENHC -> Hit");

        CdEngine enhc88A(Rules::classicPreset(true, 3));
        recordRemoved(enhc88A, h88, R_ACE);
        check(enhc88A.evaluate(h88, R_ACE).best == Action::Hit, "8,8 vs A ENHC -> Hit");

        Hand hAA{R_ACE, R_ACE};
        CdEngine enhcAA10(Rules::classicPreset(true, 3));
        recordRemoved(enhcAA10, hAA, R_10);
        check(enhcAA10.evaluate(hAA, R_10).best == Action::Split, "A,A vs 10 ENHC -> Split");

        CdEngine enhcAAA(Rules::classicPreset(true, 3));
        recordRemoved(enhcAAA, hAA, R_ACE);
        check(enhcAAA.evaluate(hAA, R_ACE).best == Action::Hit, "A,A vs A ENHC -> Hit");
    }

    // -----------------------------------------------------------------------
    // 4. Split Aces, Post-Split Rules & Shared-Dealer Split Covariance
    // -----------------------------------------------------------------------
    {
        CdEngine eng(Rules::infinitePreset());
        Hand hAA{R_ACE, R_ACE};
        recordRemoved(eng, hAA, R_6);
        EvResult ev = eng.evaluate(hAA, R_6);
        check(ev.best == Action::Split, "A,A vs 6 -> Split");
        checkNear(ev.split, 0.6786, 0.015, "A,A vs 6 exact EV ~ +0.6786");
        checkNear(ev.splitVar, 2.38, 0.10, "A,A vs 6 shared-dealer split variance ~ 2.38 (not ~1.70)");

        // Post-split Ace + 4 vs 6 cannot hit/double when !hitSplitAces
        CdEngine eng2(Rules::infinitePreset());
        Hand postA4{R_ACE, R_4};
        recordRemoved(eng2, postA4, R_6);
        HandOptions opts;
        opts.isSplitHand = true;
        opts.splitOriginRank = R_ACE;
        EvResult evPost = eng2.evaluate(postA4, R_6, opts);
        check(evPost.best == Action::Stand, "Split Ace + 4 cannot hit -> Stand");
        check(!std::isfinite(evPost.hit), "Split Ace hit is illegal when !hitSplitAces");

        // When hitSplitAces && DAS are both enabled, post-split Ace + 4 vs 6 CAN double!
        Rules rHitA = Rules::classicPreset(false, 1);
        rHitA.hitSplitAces = true;
        CdEngine engHitA(rHitA);
        recordRemoved(engHitA, postA4, R_6);
        EvResult evHitA = engHitA.evaluate(postA4, R_6, opts);
        check(std::isfinite(evHitA.hit) && std::isfinite(evHitA.dbl) && evHitA.best == Action::Double,
              "Split Ace + 4 vs 6 with hitSplitAces+DAS -> Double");

        // Post-split Ace + 10 vs 6 pays 1:1 (EV < 1.0, never 1.5!)
        CdEngine eng3(Rules::infinitePreset());
        Hand postAT{R_ACE, R_10};
        recordRemoved(eng3, postAT, R_6);
        EvResult evPost21 = eng3.evaluate(postAT, R_6, opts);
        check(evPost21.best == Action::Stand, "Post-split A+10 -> Stand");
        check(evPost21.stand < 1.0 && evPost21.stand > 0.5, "Post-split A+10 pays 1:1 not 3:2");

        // 3-split variance > 1-split variance for 8,8 vs 6
        CdEngine sp1(Rules::classicPreset(false, 1));
        recordRemoved(sp1, {R_8, R_8}, R_6);
        CdEngine sp3(Rules::classicPreset(false, 3));
        recordRemoved(sp3, {R_8, R_8}, R_6);
        EvResult evSp1 = sp1.evaluate({R_8, R_8}, R_6);
        EvResult evSp3 = sp3.evaluate({R_8, R_8}, R_6);
        checkNear(evSp1.splitVar, 4.35, 0.15, "8,8 vs 6 1-split shared-dealer variance ~ 4.35");
        checkNear(evSp3.splitVar, 5.19, 0.20, "8,8 vs 6 3-split shared-dealer variance ~ 5.19");
        check(evSp3.splitVar > evSp1.splitVar, "3-split variance exceeds 1-split variance");
    }

    // -----------------------------------------------------------------------
    // 5. Six-Card Charlie Logic & 6CC Basic Strategy
    // -----------------------------------------------------------------------
    {
        CdEngine engChar(Rules::infinitePreset());
        Hand h6{R_2, R_2, R_3, R_3, R_4, R_5};  // 6 cards = 19
        recordRemoved(engChar, h6, R_10);
        EvResult ev6 = engChar.evaluate(h6, R_10);
        checkNear(ev6.stand, 1.0, 1e-9, "6-Card Charlie auto-wins +1.0");

        // 5-card 17 vs 10: Hit with 6CC (and 6CC Basic Strategy recognizes it!), Stand without 6CC!
        Hand h5{R_2, R_2, R_3, R_4, R_6};
        CdEngine eng5Inf(Rules::infinitePreset());
        recordRemoved(eng5Inf, h5, R_10);
        EvResult ev5Inf = eng5Inf.evaluate(h5, R_10);
        check(ev5Inf.best == Action::Hit, "5-card 17 vs 10 with 6CC -> Hit for Charlie");
        check(ev5Inf.basicStrategy == Action::Hit, "6CC Basic Strategy knows 5-card 17 vs 10 = Hit");

        CdEngine eng5Cls(Rules::classicPreset(false, 1));
        recordRemoved(eng5Cls, h5, R_10);
        check(eng5Cls.evaluate(h5, R_10).best == Action::Stand,
              "5-card 17 vs 10 without 6CC -> Stand");

        // 6CC Fresh-shoe Basic Strategy correctly reflects A,2 vs 5 = Hit, A,4 vs 4 = Hit, 2,2 vs 4 = Hit
        // AND exact composition-removed 5-card 17 vs 8 = Stand (fixing unremoved-deck bias!)
        CdEngine infBs(Rules::infinitePreset());
        check(infBs.basicStrategyAction({R_ACE, R_2}, R_5) == Action::Hit,
              "6CC Infinite Basic Strategy: A,2 vs 5 = Hit");
        check(infBs.basicStrategyAction({R_ACE, R_4}, R_4) == Action::Hit,
              "6CC Infinite Basic Strategy: A,4 vs 4 = Hit");
        check(infBs.basicStrategyAction({R_2, R_2}, R_4) == Action::Hit,
              "6CC Infinite Basic Strategy: 2,2 vs 4 = Hit");
        check(infBs.basicStrategyAction({R_2, R_2, R_3, R_4, R_6}, R_8) == Action::Stand,
              "6CC Infinite Basic Strategy: 5-card 17 vs 8 = Stand (composition-aware)");
        check(infBs.basicStrategyAction({R_ACE, R_2, R_2, R_2, R_2}, R_6) == Action::Hit,
              "6CC Infinite Basic Strategy: 5-card Soft 19 vs 6 = Hit (guaranteed 6CC win)");

        // Live 6-Card Charlie grid in strategyGrid() matches evaluate() 100% and has 0 false devs on fresh Pre-Deal!
        auto gInfFreshPre = infBs.strategyGrid(false, 0.01, true);
        check(!gInfFreshPre.charlie.empty(), "Infinite strategyGrid exposes live 4c/5c 6-Card Charlie rows");
        int charlieFalseDevs = 0;
        for (const auto& row : gInfFreshPre.charlie) {
            for (int col = 0; col < 10; ++col) {
                if (row.cells[col].isDeviation) ++charlieFalseDevs;
            }
        }
        check(charlieFalseDevs == 0, "Fresh 8D Infinite Pre-Deal 6-Card Charlie grid has 0 false deviations");
        auto gClsFresh = CdEngine(Rules::classicPreset(false, 1)).strategyGrid(false, 0.01, true);
        check(gClsFresh.charlie.empty(), "Classic 8D strategyGrid omits 6-Card Charlie rows");
    }

    // -----------------------------------------------------------------------
    // 6. COMPLETE ILLUSTRIOUS 18 (#1 through #18) — Positive & Negative TC!
    // -----------------------------------------------------------------------
    {
        // I18 #1: Insurance exact 1/3 boundary + Even Money
        CdEngine insEng(Rules::infinitePreset());
        const Rank nonTens[8] = {R_2, R_3, R_4, R_5, R_6, R_7, R_8, R_9};
        for (int i = 0; i < 29; ++i) insEng.recordCard(nonTens[i % 8]);
        auto gBelow = insEng.strategyGrid(false, 0.01);
        check(!gBelow.takeInsurance && gBelow.insuranceEv < 0.0, "I18 #1: 128/387 < 1/3 -> NO Insurance");

        for (int i = 29; i < 33; ++i) insEng.recordCard(nonTens[i % 8]);
        auto gAbove = insEng.strategyGrid(false, 0.01);
        check(gAbove.takeInsurance && gAbove.insuranceEv > 0.0, "I18 #1: 128/383 > 1/3 -> TAKE Insurance");
        check(!gAbove.activeDeviations.empty() && gAbove.activeDeviations[0].hand == "INS",
              "I18 #1 Insurance appears first in activeDeviations when +EV");

        // Even Money on natural BJ vs Ace
        EvResult evEm = insEng.evaluate({R_ACE, R_10}, R_ACE);
        check(evEm.evenMoneyAvailable && evEm.takeEvenMoney, "I18 #1: Take Even Money when P(10) > 1/3");

        auto checkPosDev = [](const char* name, Rules r, Hand h, Rank up, int lowSets, Action exp) {
            CdEngine eng(r);
            recordRemoved(eng, h, up);
            depleteLow(eng, lowSets);
            EvResult ev = eng.evaluate(h, up);
            check(ev.best == exp && ev.isDeviation, name);
        };
        auto checkNegDev = [](const char* name, Rules r, Hand h, Rank up, int highSets, Action exp) {
            CdEngine eng(r);
            recordRemoved(eng, h, up);
            depleteHigh(eng, highSets);
            EvResult ev = eng.evaluate(h, up);
            check(ev.best == exp && ev.isDeviation, name);
        };

        Rules rS17 = Rules::classicPreset(false, 1);
        Rules rH17 = Rules::classicPreset(false, 1);
        rH17.dealerHitsSoft17 = true;

        checkPosDev("I18 #2  16 vs 10 -> Stand (+TC)",      rS17, {R_10, R_6},  R_10,  4, Action::Stand);
        checkPosDev("I18 #3  15 vs 10 -> Stand (+TC)",      rS17, {R_10, R_5},  R_10,  8, Action::Stand);
        checkPosDev("I18 #4  10,10 vs 5 -> Split (+TC)",    rS17, {R_10, R_10}, R_5,   8, Action::Split);
        checkPosDev("I18 #5  10,10 vs 6 -> Split (+TC)",    rS17, {R_10, R_10}, R_6,   8, Action::Split);
        checkPosDev("I18 #6  10 vs 10 -> Double (+TC)",     rS17, {R_6, R_4},   R_10, 10, Action::Double);
        checkPosDev("I18 #7  12 vs 3 -> Stand (+TC)",       rS17, {R_10, R_2},  R_3,   5, Action::Stand);
        checkPosDev("I18 #8  12 vs 2 -> Stand (+TC)",       rS17, {R_10, R_2},  R_2,  11, Action::Stand);
        checkPosDev("I18 #9  11 vs A -> Double (+TC S17)",  rS17, {R_6, R_5},   R_ACE, 3, Action::Double);
        checkNegDev("I18 #9  11 vs A -> Hit (-TC H17)",     rH17, {R_6, R_5},   R_ACE, 5, Action::Hit);
        checkPosDev("I18 #10 9 vs 2 -> Double (+TC)",       rS17, {R_6, R_3},   R_2,   4, Action::Double);
        checkPosDev("I18 #11 10 vs A -> Double (+TC)",      rS17, {R_6, R_4},   R_ACE, 8, Action::Double);
        checkPosDev("I18 #12 9 vs 7 -> Double (+TC)",       rS17, {R_6, R_3},   R_7,   7, Action::Double);
        checkPosDev("I18 #13 16 vs 9 -> Stand (+TC)",       rS17, {R_10, R_6},  R_9,   8, Action::Stand);
        checkNegDev("I18 #14 13 vs 2 -> Hit (-TC)",         rS17, {R_10, R_3},  R_2,   4, Action::Hit);
        checkNegDev("I18 #15 12 vs 4 -> Hit (-TC)",         rS17, {R_10, R_2},  R_4,   3, Action::Hit);
        checkNegDev("I18 #16 12 vs 5 -> Hit (-TC)",         rS17, {R_10, R_2},  R_5,   6, Action::Hit);
        checkNegDev("I18 #17 12 vs 6 -> Hit (-TC S17)",     rS17, {R_10, R_2},  R_6,   4, Action::Hit);
        checkNegDev("I18 #18 13 vs 3 -> Hit (-TC)",         rS17, {R_10, R_3},  R_3,   6, Action::Hit);

        // -------------------------------------------------------------------
        // 7. COMPLETE FAB 4 (#1 through #4) + Extra Surrender Deviations!
        // -------------------------------------------------------------------
        Rules rLsS17 = makeSixDeckLsRules();  // 6D S17 DAS 3sp LS Peek
        Rules rLsH17 = rLsS17;
        rLsH17.dealerHitsSoft17 = true;

        checkPosDev("Fab4 #1 14 vs 10 -> Surrender (+TC)",        rLsS17, {R_10, R_4}, R_10,  7, Action::Surrender);
        checkPosDev("Fab4 #2 15 vs 9 -> Surrender (+TC)",         rLsS17, {R_10, R_5}, R_9,   5, Action::Surrender);
        checkNegDev("Fab4 #3 15 vs 10 -> Hit (-TC vs Surr BS)",   rLsS17, {R_10, R_5}, R_10,  4, Action::Hit);
        checkPosDev("Fab4 #4 15 vs A -> Surrender (+TC S17)",     rLsS17, {R_10, R_5}, R_ACE, 6, Action::Surrender);
        checkNegDev("Fab4 #4 15 vs A -> Hit (-TC H17)",           rLsH17, {R_10, R_5}, R_ACE, 5, Action::Hit);

        // Extra Surrender Deviations
        checkPosDev("Surr Dev 16 vs 8 -> Surrender (+TC)",        rLsS17, {R_10, R_6}, R_8,   8, Action::Surrender);
        checkNegDev("Surr Dev 16 vs 9 -> Hit (-TC)",              rLsS17, {R_10, R_6}, R_9,   5, Action::Hit);
        checkPosDev("Surr Dev 17 vs A -> Stand (+TC H17)",        rLsH17, {R_10, R_7}, R_ACE,  8, Action::Stand);
        {
            // Pure Composition-Dependent deviation invisible to Hi-Lo (tag 0 cards: 7, 8, 9)!
            CdEngine eng789(rLsH17);
            recordRemoved(eng789, {R_10, R_7}, R_ACE);
            for (int k = 0; k < 10; ++k) for (Rank mr : {R_7, R_8, R_9}) eng789.recordCard(mr);
            EvResult ev789 = eng789.evaluate({R_10, R_7}, R_ACE);
            check(ev789.best == Action::Stand && ev789.isDeviation && ev789.stand > -0.46,
                  "Pure CD Dev: 17 vs A H17 LS Stands (+5.3% over Surr) when 7/8/9 depleted (RC=0!)");
        }
        {
            // Pure CD Surrender override: shoe enriched in 6s + 10s (7,8,9,2,3,4,5 depleted)
            // pushes dealer-10 bust prob > 30% while hitting 16 busts -> Stand beats both Hit & Surrender (-0.50)!
            CdEngine eng16s(rLsS17);
            recordRemoved(eng16s, {R_10, R_6}, R_10);
            for (int k = 0; k < 22; ++k) {
                for (Rank mr : {R_7, R_8, R_9, R_2, R_3, R_4, R_5, R_10, R_J, R_ACE}) eng16s.recordCard(mr);
            }
            EvResult ev16s = eng16s.evaluate({R_10, R_6}, R_10);
            check(ev16s.best == Action::Stand && ev16s.isDeviation && ev16s.stand > -0.5,
                  "Pure CD Dev: 16 vs 10 Stands over both Hit & Surrender (-0.50)");
        }

        // -------------------------------------------------------------------
        // 8. EXPANDED HARD, SOFT, PAIR & ENHC DEVIATIONS (20+ spots!)
        // -------------------------------------------------------------------
        Rules r6d = makeSixDeckLsRules();
        r6d.lateSurrender = false;
        Rules r6dNdas = r6d;
        r6dNdas.doubleAfterSplit = false;
        Rules r6dH17 = r6d;
        r6dH17.dealerHitsSoft17 = true;
        Rules rEnhc = Rules::classicPreset(true, 3);

        // Expanded Hard
        checkPosDev("Hard Dev 8 vs 6 -> Double (+TC)",     r6d,  {R_6, R_2}, R_6,   6, Action::Double);
        checkPosDev("Hard Dev 8 vs 5 -> Double (+TC)",     r6d,  {R_6, R_2}, R_5,  10, Action::Double);
        checkNegDev("Hard Dev 9 vs 3 -> Hit (-TC)",        r6d,  {R_6, R_3}, R_3,   4, Action::Hit);
        checkNegDev("Hard Dev 10 vs 9 -> Hit (-TC)",       r6d,  {R_6, R_4}, R_9,  10, Action::Hit);
        checkNegDev("Hard Dev 11 vs 10 -> Hit (-TC Peek)", r6d,  {R_6, R_5}, R_10, 11, Action::Hit);
        checkNegDev("Hard Dev 14 vs 2 -> Hit (-TC)",       r6d,  {R_10, R_4}, R_2,  8, Action::Hit);
        checkNegDev("Hard Dev 15 vs 2 -> Hit (-TC)",       r6d,  {R_10, R_5}, R_2, 11, Action::Hit);
        checkPosDev("Hard Dev 16 vs 7 -> Stand (+TC)",     r6d,  {R_10, R_6}, R_7, 16, Action::Stand);
        checkPosDev("Hard Dev 16 vs 8 -> Stand (+TC)",     r6d,  {R_10, R_6}, R_8, 14, Action::Stand);

        // Expanded Soft
        checkPosDev("Soft Dev A,8 vs 6 -> Double (+TC S17)", r6d,    {R_ACE, R_8}, R_6, 4, Action::Double);
        checkNegDev("Soft Dev A,8 vs 6 -> Stand (-TC H17)",  r6dH17, {R_ACE, R_8}, R_6, 4, Action::Stand);
        checkPosDev("Soft Dev A,8 vs 5 -> Double (+TC)",     r6d,    {R_ACE, R_8}, R_5, 5, Action::Double);
        checkPosDev("Soft Dev A,8 vs 4 -> Double (+TC)",     r6d,    {R_ACE, R_8}, R_4, 8, Action::Double);
        checkPosDev("Soft Dev A,7 vs 2 -> Double (+TC S17)", r6d,    {R_ACE, R_7}, R_2, 4, Action::Double);
        checkNegDev("Soft Dev A,7 vs 2 -> Stand (-TC H17)",  r6dH17, {R_ACE, R_7}, R_2, 4, Action::Stand);
        {
            // A,6 vs 2: positive count driven by 5 & 6 removal (retaining 2,3,4 double-improvers) -> Double!
            CdEngine engA62(r6d);
            recordRemoved(engA62, {R_ACE, R_6}, R_2);
            for (int k = 0; k < 8; ++k) { engA62.recordCard(R_5); engA62.recordCard(R_6); }
            EvResult evA62 = engA62.evaluate({R_ACE, R_6}, R_2);
            check(evA62.best == Action::Double && evA62.isDeviation,
                  "Soft Dev A,6 vs 2 -> Double (+TC)");
        }
        checkPosDev("Soft Dev A,2 vs 4 -> Double (+TC)",     r6d,    {R_ACE, R_2}, R_4, 8, Action::Double);

        // Expanded Pairs
        checkPosDev("Pair Dev 10,10 vs 4 -> Split (+TC)",      r6d,     {R_10, R_10}, R_4, 12, Action::Split);
        checkPosDev("Pair Dev 9,9 vs 7 -> Split (+TC)",        r6d,     {R_9, R_9},   R_7,  8, Action::Split);
        checkPosDev("Pair Dev 9,9 vs A -> Split (+TC)",        r6d,     {R_9, R_9},   R_ACE,8, Action::Split);
        checkPosDev("Pair Dev 6,6 vs 2 -> Split (+TC NDAS)",   r6dNdas, {R_6, R_6},   R_2,  6, Action::Split);
        checkNegDev("Pair Dev 6,6 vs 2 -> Hit (-TC DAS)",      r6d,     {R_6, R_6},   R_2,  5, Action::Hit);
        checkPosDev("Pair Dev 4,4 vs 4 -> Split (+TC DAS)",    r6d,     {R_4, R_4},   R_4,  6, Action::Split);
        checkPosDev("Pair Dev 3,3 vs 2 -> Split (+TC NDAS)",   r6dNdas, {R_3, R_3},   R_2, 12, Action::Split);
        checkNegDev("Pair Dev 3,3 vs 2 -> Hit (-TC DAS)",      r6d,     {R_3, R_3},   R_2,  4, Action::Hit);
        checkPosDev("Pair Dev 2,2 vs 3 -> Split (+TC NDAS)",   r6dNdas, {R_2, R_2},   R_3,  4, Action::Split);
        checkPosDev("ENHC Dev 8,8 vs 10 -> Stand (+TC ENHC)",  rEnhc,   {R_8, R_8},   R_10, 8, Action::Stand);
    }

    // -----------------------------------------------------------------------
    // 9. Risk-Averse (RA) Deviations, RA Insurance & Grid Cache Invalidation
    // -----------------------------------------------------------------------
    {
        // Construct shoe where 10 vs 10 barely crosses to Double in EV-Max, so RA keeps it Hit!
        CdEngine eng(makeSixDeckLsRules());
        Hand h10{R_6, R_4};
        recordRemoved(eng, h10, R_10);
        bool foundBorderline = false;
        const Rank lows[5] = {R_2, R_3, R_4, R_5, R_6};
        for (int step = 0; step < 80; ++step) {
            eng.recordCard(lows[step % 5]);
            EvResult evMax = eng.evaluate(h10, R_10);
            if (evMax.best == Action::Double && (evMax.dbl - evMax.hit) < 0.03) {
                HandOptions raOpts{};
                raOpts.riskAverse = true;
                raOpts.riskBetFraction = 0.05;
                EvResult evRa = eng.evaluate(h10, R_10, raOpts);
                check(evRa.best == Action::Hit && evRa.evMaxBest == Action::Double,
                      "RA mode avoids marginal high-variance Double on 10 vs 10");
                check(evRa.isRiskAverseDeviation, "RA override flagged on EvResult");
                foundBorderline = true;
                break;
            }
        }
        check(foundBorderline, "Found borderline 10 vs 10 Double for RA verification");

        // Risk-Averse Even Money takes Even Money slightly below P(10) = 1/3 (zero variance!)
        CdEngine emEng(Rules::infinitePreset());
        const Rank nonTens[8] = {R_2, R_3, R_4, R_5, R_6, R_7, R_8, R_9};
        for (int i = 0; i < 30; ++i) emEng.recordCard(nonTens[i % 8]);  // 128/386 = 33.16% < 33.33%
        HandOptions raEm{};
        raEm.riskAverse = true;
        raEm.riskBetFraction = 0.05;
        EvResult evEmMax = emEng.evaluate({R_ACE, R_10}, R_ACE);
        EvResult evEmRa = emEng.evaluate({R_ACE, R_10}, R_ACE, raEm);
        check(!evEmMax.takeEvenMoney && evEmRa.takeEvenMoney,
              "RA mode takes zero-variance Even Money slightly below 33.33%");

        // Verify strategyGrid() cache properly distinguishes riskBetFraction & preDeal!
        CdEngine gEng(Rules::classicPreset(false, 1));
        auto gLowRisk = gEng.strategyGrid(true, 0.0025, false);
        auto gHighRisk = gEng.strategyGrid(true, 0.25, false);
        // At 25% bet fraction, Risk-Averse suppresses several marginal doubles/splits!
        int diffs = 0;
        for (size_t i = 0; i < gLowRisk.hard.size(); ++i)
            for (int c = 0; c < 10; ++c)
                if (gLowRisk.hard[i].cells[c].best != gHighRisk.hard[i].cells[c].best) ++diffs;
        for (size_t i = 0; i < gLowRisk.soft.size(); ++i)
            for (int c = 0; c < 10; ++c)
                if (gLowRisk.soft[i].cells[c].best != gHighRisk.soft[i].cells[c].best) ++diffs;
        check(diffs > 0, "strategyGrid() cache respects riskBetFraction changes in RA mode");

        // Verify 3+ card fallback deviation detection: 16 vs 10 with LS shifts Rh -> Rs at +TC!
        CdEngine lsEng(makeSixDeckLsRules());
        auto gFreshLs = lsEng.strategyGrid(false, 0.01, true);
        check(gFreshLs.hard[9].cells[8].code == "Rh", "Fresh 6D LS Grid 16 vs 10 -> Rh");
        depleteLow(lsEng, 4);
        auto gRichLs = lsEng.strategyGrid(false, 0.01, true);
        check(gRichLs.hard[9].cells[8].code == "Rs" && gRichLs.hard[9].cells[8].isDeviation,
              "Positive-count 6D LS Grid 16 vs 10 flags Rh -> Rs fallback deviation");
    }

    // -----------------------------------------------------------------------
    // 10. StrategyGrid 100% Consistency with evaluate() Across All 300 Cells
    //     + Zero False Deviations on Fresh 8D Shoes
    // -----------------------------------------------------------------------
    {
        auto verifyGridMatchesEval = [](const char* label, Rules r, int lowSets) {
            CdEngine eng(r);
            depleteLow(eng, lowSets);
            StrategyGrid g = eng.strategyGrid(false, 0.01, false);
            static const Rank cols[10] = {R_2, R_3, R_4, R_5, R_6, R_7, R_8, R_9, R_10, R_ACE};
            struct RowDef { Rank r1; Rank r2; };
            static const RowDef hardRows[12] = {
                {R_2, R_5}, {R_6, R_2}, {R_7, R_2}, {R_6, R_4},
                {R_6, R_5}, {R_10, R_2}, {R_10, R_3}, {R_10, R_4},
                {R_10, R_5}, {R_10, R_6}, {R_10, R_7}, {R_10, R_8}
            };
            static const RowDef softRows[8] = {
                {R_ACE, R_2}, {R_ACE, R_3}, {R_ACE, R_4}, {R_ACE, R_5},
                {R_ACE, R_6}, {R_ACE, R_7}, {R_ACE, R_8}, {R_ACE, R_9}
            };
            static const RowDef pairRows[10] = {
                {R_2, R_2}, {R_3, R_3}, {R_4, R_4}, {R_5, R_5}, {R_6, R_6},
                {R_7, R_7}, {R_8, R_8}, {R_9, R_9}, {R_10, R_10}, {R_ACE, R_ACE}
            };
            int mismatches = 0;
            auto cmp = [&](const std::vector<GridRow>& rows, const RowDef* defs) {
                for (size_t i = 0; i < rows.size(); ++i) {
                    Hand h{defs[i].r1, defs[i].r2};
                    for (int c = 0; c < 10; ++c) {
                        if (eng.evaluate(h, cols[c]).best != rows[i].cells[c].best) ++mismatches;
                    }
                }
            };
            cmp(g.hard, hardRows);
            cmp(g.soft, softRows);
            cmp(g.pairs, pairRows);
            check(mismatches == 0, std::string("300-cell Grid matches evaluate() 100% on ") + label);
        };

        verifyGridMatchesEval("8D Infinite fresh", Rules::infinitePreset(), 0);
        verifyGridMatchesEval("8D Infinite rich",  Rules::infinitePreset(), 10);
        verifyGridMatchesEval("8D Classic fresh",  Rules::classicPreset(false, 1), 0);
        verifyGridMatchesEval("6D Custom LS rich", makeSixDeckLsRules(), 6);
        verifyGridMatchesEval("2D Custom H17 fresh", makeDoubleDeckH17Rules(), 0);
        {
            Rules r1 = Rules::classicPreset(false, 3);
            r1.decks = 1;
            verifyGridMatchesEval("1D fresh", r1, 0);
            verifyGridMatchesEval("1D rich",  r1, 2);
        }

        // Fresh 8D Pre-Deal grids must have 0 false deviations
        check(CdEngine(Rules::infinitePreset()).strategyGrid(false, 0.01, true).deviationCount == 0,
              "Fresh 8D Infinite Pre-Deal Grid has 0 false deviations");
        check(CdEngine(Rules::classicPreset(false, 1)).strategyGrid(false, 0.01, true).deviationCount == 0,
              "Fresh 8D Classic Pre-Deal Grid has 0 false deviations");
        check(CdEngine(Rules::classicPreset(true, 3)).strategyGrid(false, 0.01, true).deviationCount == 0,
              "Fresh 8D ENHC Pre-Deal Grid has 0 false deviations");
    }

    // -----------------------------------------------------------------------
    // 11. Side Bets Exact RTPs (including Bust It 94.12% with Player-BJ Push!)
    // -----------------------------------------------------------------------
    {
        CdEngine infEng(Rules::infinitePreset());
        auto sbInf = infEng.sideBets(R_NONE, 0.25);
        checkNear(sbInf.anyPair.ev, -0.04096, 0.0005, "8D Any Pair EV = -4.10%");
        checkNear(sbInf.bustIt.ev, -0.05883, 0.0005, "8D Bust It EV = -5.88% (Evolution 94.12% RTP w/ BJ push)");
        checkNear(sbInf.hot3.ev, -0.05405, 0.0005, "8D Hot 3 EV = -5.41%");
        checkNear(sbInf.twentyOnePlus3.ev, -0.03704, 0.0005, "8D 21+3 EV = -3.70%");
        check(!sbInf.anySideBetProfitable, "Fresh 8D Infinite has no +EV side bets");

        CdEngine clsEng(Rules::classicPreset(false, 1));
        auto sbCls = clsEng.sideBets(R_NONE, 0.25);
        checkNear(sbCls.perfectPairs.ev, -0.04096, 0.0005, "8D Perfect Pairs EV = -4.10%");
        checkNear(sbCls.twentyOnePlus3.ev, -0.03704, 0.0005, "8D Classic 21+3 EV = -3.70%");

        // Skewed 8D Bust It +EV detection
        CdEngine bustEng(Rules::infinitePreset());
        for (Rank r : {R_ACE, R_7, R_8, R_9}) {
            for (int k = 0; k < 28; ++k) bustEng.recordCard(r);
        }
        auto sbBust = bustEng.sideBets(R_NONE, 0.25);
        check(sbBust.bustIt.profitable && sbBust.bustIt.kellyUnits > 0.0,
              "8D Bust It detects +EV on A/7/8/9-depleted shoe");
        checkNear(sbBust.bustIt.ev, 0.1247, 0.002, "8D Bust It skewed EV = +12.47%");

        // 1D 7-saturated Hot 3 & 21+3 +EV detection
        Rules r1 = Rules::infinitePreset();
        r1.decks = 1;
        CdEngine hotEng(r1);
        for (int r = R_ACE; r <= R_K; ++r) {
            if (r == R_7) continue;
            for (int k = 0; k < 3; ++k) hotEng.recordCard(static_cast<Rank>(r));
        }
        auto sbHot = hotEng.sideBets(R_NONE, 0.25);
        check(sbHot.anySideBetProfitable && sbHot.hot3.profitable && sbHot.twentyOnePlus3.profitable,
              "7-saturated shoe triggers +EV Hot 3 & 21+3");
    }

    // -----------------------------------------------------------------------
    // 12. Pre-Round Edge, Fixed Schlesinger SCORE, Play-All Bet Sizing & Profile
    // -----------------------------------------------------------------------
    {
        BettingConfig cfg{5000.0, 0.25, 5.0, 100.0, 0.50};

        CdEngine infEng(Rules::infinitePreset());
        auto pmFresh = infEng.preRoundMetrics(cfg);
        checkNear(pmFresh.edge, -0.00457, 0.0004, "8D Infinite fresh edge ~ -0.46%");
        check(!pmFresh.wongIn && pmFresh.betSignal == "MIN BET (-EV)",
              "Play-All fresh 8D signals MIN BET (-EV)");
        checkNear(pmFresh.recommendedBet, 5.0, 1e-9,
                  "Play-All fresh 8D recommends table minBet (5.0)");
        checkNear(pmFresh.recommendedUnits, 1.0, 1e-9, "Play-All fresh 8D = 1.0x min bet");

        // Deplete low cards -> +EV -> Kelly scales up cleanly inside [minBet, maxBet]
        depleteLow(infEng, 16);
        auto pmRich = infEng.preRoundMetrics(cfg);
        check(pmRich.edge > 0.01 && pmRich.wongIn && pmRich.betSignal == "BET +EV",
              "High count shoe signals BET +EV");
        check(pmRich.recommendedBet > cfg.minBet && pmRich.recommendedBet <= cfg.maxBet,
              "Play-All +EV bet ramps within [minBet, maxBet]");
        checkNear(pmRich.score, 1000000.0 / pmRich.n0, 1e-3,
                  "Fixed Schlesinger SCORE == 1,000,000 / N0");

        // Check Play-All Profile distinguishes profitable 6D deep-pen vs narrow-spread 50% pen 8D
        CdEngine land6(makeSixDeckLsRules());
        BettingConfig landCfg{5000.0, 0.50, 5.0, 80.0, 0.75};
        auto paLand = land6.playAllProfile(landCfg);
        check(paLand.profitable && paLand.evPer100Hands > 0.0 && paLand.shoeScore > 10.0,
              "Custom 6D 75% pen 1:16 Play-All profile is PROFITABLE");

        BettingConfig narrowEvoCfg{5000.0, 0.50, 5.0, 40.0, 0.50};
        auto paEvoNarrow = CdEngine(Rules::infinitePreset()).playAllProfile(narrowEvoCfg);
        check(!paEvoNarrow.profitable && paEvoNarrow.verdict == "UNPROFITABLE",
              "Evolution 8D 50% pen narrow 1:8 Play-All profile accurately warns UNPROFITABLE");

        BettingConfig wideEvoCfg{15000.0, 0.50, 1.0, 50.0, 0.50};
        auto paEvoWide = CdEngine(Rules::infinitePreset()).playAllProfile(wideEvoCfg);
        check(paEvoWide.profitable && paEvoWide.evPer100Hands > 0.0,
              "Evolution 8D 50% pen wide 1:50 Play-All profile is PROFITABLE");
    }

    // -----------------------------------------------------------------------
    // 13. Mode-safe restoreCard & negative TC flooring
    // -----------------------------------------------------------------------
    {
        CdEngine eng(Rules::infinitePreset());
        eng.recordCard(R_5);
        eng.recordCard(R_ACE);
        eng.recordCard(R_6);
        check(eng.runningCount() == 1, "RC == +1");
        check(eng.restoreCard(R_ACE), "restoreCard(R_ACE) succeeds");
        check(eng.runningCount() == 2, "RC == +2 after restoring Ace");
        check(eng.deck().remaining[R_ACE] == 32, "Ace count restored to 32");

        CdEngine negEng(Rules::infinitePreset());
        negEng.recordCard(R_10);
        check(negEng.flooredTrueCount() == -1, "Negative TC -0.125 floors to -1");
    }

    // -----------------------------------------------------------------------
    // 14. Exhaustive Hit-Bust Zone (12..16 vs 2..A) Audit & Pass-2 Rh/Rs Exactness
    // -----------------------------------------------------------------------
    {
        // 14a. Every single one of the 50 Hit-Bust cells (Hard 12..16 x Dealer 2..A)
        // in strategyGrid() matches full recursive evaluate() AND exposes exact hitStandMargin.
        // Test across fresh, +TC, -TC, and borderline Late-Surrender shoes!
        const Rank kUp[10] = {R_2, R_3, R_4, R_5, R_6, R_7, R_8, R_9, R_10, R_ACE};
        const std::pair<int, std::pair<Rank, Rank>> kStiffs[5] = {
            {5, {R_10, R_2}},  // Hard 12 (grid.hard index 5)
            {6, {R_10, R_3}},  // Hard 13
            {7, {R_10, R_4}},  // Hard 14
            {8, {R_10, R_5}},  // Hard 15
            {9, {R_10, R_6}}   // Hard 16
        };

        auto verifyHitBustGridExact = [&](const CdEngine& eng, const std::string& tag) {
            auto grid = eng.strategyGrid(false, 0.01, false);
            int primaryMismatches = 0;
            int fallbackMismatches = 0;
            double maxMarginErr = 0.0;
            double maxBorderlineErr = 0.0;
            std::string worstCell;

            for (const auto& st : kStiffs) {
                const auto& row = grid.hard[st.first];
                Hand h{st.second.first, st.second.second};
                for (int col = 0; col < 10; ++col) {
                    const auto& cell = row.cells[col];
                    EvResult ev = eng.evaluate(h, kUp[col]);
                    if (cell.best != ev.best) {
                        ++primaryMismatches;
                    }
                    double exactMargin = ev.stand - ev.hit;
                    double err = std::fabs(cell.hitStandMargin - exactMargin);
                    if (err > maxMarginErr) {
                        maxMarginErr = err;
                        worstCell = row.label + " vs " + rankLabel(kUp[col]) +
                                    " (exact=" + std::to_string(exactMargin) +
                                    ", grid=" + std::to_string(cell.hitStandMargin) + ")";
                    }
                    if (std::fabs(exactMargin) < 0.005) {
                        maxBorderlineErr = std::max(maxBorderlineErr, err);
                    }
                    if (cell.best == Action::Surrender) {
                        bool gridStandFb = (cell.code == "Rs");
                        bool exactStandFb = (ev.stand > ev.hit);
                        if (std::fabs(exactMargin) > 1e-6 && gridStandFb != exactStandFb) {
                            ++fallbackMismatches;
                        }
                    }
                }
            }
            check(primaryMismatches == 0, tag + ": 0/50 Hit-Bust primary mismatches vs evaluate()");
            check(fallbackMismatches == 0, tag + ": 0/50 Hit-Bust 3+card Rh/Rs fallback mismatches");
            check(maxBorderlineErr < 1e-9, tag + ": Hit-Bust borderline cells (|S-H|<0.5%) match evaluate() to 1e-9 (" + worstCell + ")");
            check(maxMarginErr < 2e-3, tag + ": Hit-Bust non-borderline hitStandMargin within 0.2% (" + worstCell + ")");
        };

        // Test 1: Custom 6D LS borderline shoe where 16 vs 10 Surrender gap > 0.5% while |S - H| < 0.1%!
        {
            CdEngine land(makeSixDeckLsRules());
            verifyHitBustGridExact(land, "Custom 6D LS Fresh");

            // Slightly enrich shoe so 16 vs 10 crosses right across the Rh -> Rs boundary
            land.recordCard(R_5);
            land.recordCard(R_6);
            verifyHitBustGridExact(land, "Custom 6D LS Borderline Rh/Rs");

            // Strong positive shoe
            depleteLow(land, 14);
            verifyHitBustGridExact(land, "Custom 6D LS High +TC");
            auto gHigh = land.strategyGrid(false, 0.01, false);
            check(gHigh.hard[9].cells[8].code == "Rs" && gHigh.hard[9].cells[8].isDeviation,
                  "Custom 6D LS High +TC: 16 vs 10 shifts from Rh to Rs fallback deviation");
            check(gHigh.hard[9].cells[8].hitStandMargin > 0.0,
                  "Custom 6D LS High +TC: 16 vs 10 hitStandMargin > 0");
        }

        // Test 2: Custom 2D H17 depleted negative shoe
        {
            CdEngine dd(makeDoubleDeckH17Rules());
            depleteHigh(dd, 5);
            verifyHitBustGridExact(dd, "Custom 2D H17 Negative TC");
        }

        // 14b. Pure Composition-Dependent Hit-Bust shifts (10+6 vs 9+7 on 16 vs 10; 10+2 vs 8+4 on 12 vs 4)
        {
            Rules r1 = Rules::classicPreset(false, 1);
            r1.decks = 1;
            // Fresh 1D: 12 vs 4 with 10+2 vs 8+4
            CdEngine e10_2(r1);
            e10_2.recordCard(R_10); e10_2.recordCard(R_2); e10_2.recordCard(R_4);
            auto ev10_2 = e10_2.evaluate({R_10, R_2}, R_4);

            CdEngine e8_4(r1);
            e8_4.recordCard(R_8); e8_4.recordCard(R_4); e8_4.recordCard(R_4);
            auto ev8_4 = e8_4.evaluate({R_8, R_4}, R_4);

            check(ev10_2.hit > ev10_2.stand, "1D CD Hit-Bust: 10+2 vs 4 favors Hit (fewer 10s left to bust)");
            check(ev8_4.stand > ev8_4.hit, "1D CD Hit-Bust: 8+4 vs 4 favors Stand (more 10s left + fewer 4s)");

            // Fresh 1D: 16 vs 10 with 10+6 vs 9+7 (9+7 removes no 10s & no 6s -> even stronger Stand or distinct EV!)
            CdEngine e10_6(r1);
            e10_6.recordCard(R_10); e10_6.recordCard(R_6); e10_6.recordCard(R_10);
            auto ev10_6 = e10_6.evaluate({R_10, R_6}, R_10);

            CdEngine e9_7(r1);
            e9_7.recordCard(R_9); e9_7.recordCard(R_7); e9_7.recordCard(R_10);
            auto ev9_7 = e9_7.evaluate({R_9, R_7}, R_10);
            check(std::fabs((ev10_6.stand - ev10_6.hit) - (ev9_7.stand - ev9_7.hit)) > 0.003,
                  "1D CD Hit-Bust: 10+6 vs 10 and 9+7 vs 10 show genuine CD margin difference");
        }

        // 14c. Extreme Hit-Bust deviation labels (stiffs vs 2..6 in extreme -TC, stiffs vs 7..A in extreme +TC)
        {
            CdEngine negCls(Rules::classicPreset(false, 1));
            // Remove massive chunk of 10s and Aces -> extreme negative TC
            for (int k = 0; k < 24; ++k) {
                negCls.recordCard(R_10); negCls.recordCard(R_J);
                negCls.recordCard(R_Q);  negCls.recordCard(R_K);
            }
            for (int k = 0; k < 16; ++k) negCls.recordCard(R_ACE);

            auto ev13v4 = negCls.evaluate({R_10, R_3}, R_4);
            check(ev13v4.best == Action::Hit && ev13v4.isDeviation &&
                  ev13v4.deviationNote.find("Hit 13 vs 4") != std::string::npos,
                  "Extreme -TC Hit-Bust: 13 vs 4 Hits with explicit label");
            auto ev14v5 = negCls.evaluate({R_10, R_4}, R_5);
            check(ev14v5.best == Action::Hit && ev14v5.isDeviation &&
                  ev14v5.deviationNote.find("Hit 14 vs 5") != std::string::npos,
                  "Extreme -TC Hit-Bust: 14 vs 5 Hits with explicit label");
            auto ev16v2 = negCls.evaluate({R_10, R_6}, R_2);
            check(ev16v2.best == Action::Hit && ev16v2.isDeviation &&
                  ev16v2.deviationNote.find("Hit 16 vs 2") != std::string::npos,
                  "Extreme -TC Hit-Bust: 16 vs 2 Hits with explicit label");

            CdEngine posCls(Rules::classicPreset(false, 1));
            depleteLow(posCls, 26);  // Extreme +TC
            auto ev15v9 = posCls.evaluate({R_10, R_5}, R_9);
            check(ev15v9.best == Action::Stand && ev15v9.isDeviation &&
                  ev15v9.deviationNote.find("Stand 15 vs 9") != std::string::npos,
                  "Extreme +TC Hit-Bust: 15 vs 9 Stands with explicit label");

            // 14 vs 10 Stands when 5/6/7 (player 19/20/21-makers) are depleted while 2..4 & 10s remain
            CdEngine cd14v10(Rules::classicPreset(false, 1));
            for (Rank r : {R_5, R_6, R_7, R_ACE}) {
                for (int k = 0; k < 30; ++k) cd14v10.recordCard(r);
            }
            auto ev14v10 = cd14v10.evaluate({R_10, R_4}, R_10);
            check(ev14v10.best == Action::Stand && ev14v10.isDeviation &&
                  ev14v10.deviationNote.find("Stand 14 vs 10") != std::string::npos,
                  "CD Hit-Bust: 14 vs 10 Stands when 5/6/7/A depleted, with explicit label");
        }

        // 14d. Card-entry order invariance (dealing/typing cards out of order produces identical EV & Grid)
        {
            std::vector<Rank> seqA = {R_2, R_5, R_10, R_ACE, R_6, R_3, R_K, R_4, R_7, R_5, R_Q, R_2};
            std::vector<Rank> seqB = {R_K, R_2, R_7, R_5, R_3, R_ACE, R_Q, R_4, R_10, R_6, R_2, R_5};
            CdEngine engA(Rules::classicPreset(false, 1));
            CdEngine engB(Rules::classicPreset(false, 1));
            for (Rank r : seqA) engA.recordCard(r);
            for (Rank r : seqB) engB.recordCard(r);

            auto pmA = engA.preRoundMetrics(0.25);
            auto pmB = engB.preRoundMetrics(0.25);
            checkNear(pmA.edge, pmB.edge, 1e-12, "Order invariance: preRound edge identical");
            checkNear(pmA.multiHandCov, pmB.multiHandCov, 1e-12, "Order invariance: multiHandCov identical");

            auto evA = engA.evaluate({R_10, R_6}, R_10);
            auto evB = engB.evaluate({R_10, R_6}, R_10);
            checkNear(evA.stand, evB.stand, 1e-12, "Order invariance: 16 vs 10 Stand EV identical");
            checkNear(evA.hit, evB.hit, 1e-12, "Order invariance: 16 vs 10 Hit EV identical");
        }
    }

    // -----------------------------------------------------------------------
    // 15. Multi-Hand Shared-Dealer Covariance Kelly & 7-Seat Table Crowding
    // -----------------------------------------------------------------------
    {
        CdEngine cls(Rules::classicPreset(false, 1));
        BettingConfig cfg1{10000.0, 0.25, 5.0, 200.0, 0.50, 1, 0};
        BettingConfig cfg2{10000.0, 0.25, 5.0, 200.0, 0.50, 2, 0};
        BettingConfig cfg3{10000.0, 0.25, 5.0, 200.0, 0.50, 3, 0};

        auto pmFresh1 = cls.preRoundMetrics(cfg1);
        auto pmFresh2 = cls.preRoundMetrics(cfg2);
        check(pmFresh1.multiHandCov > 0.45 && pmFresh1.multiHandCov < 0.53,
              "Fresh 8D Classic shared-dealer Cov(X1,X2) in exact range [0.45, 0.53]");
        check(pmFresh1.multiHandCorr > 0.34 && pmFresh1.multiHandCorr < 0.42,
              "Fresh 8D Classic shared-dealer correlation rho in exact range [0.34, 0.42] (73% rule)");
        check(pmFresh2.suggestedSeats == 1 &&
              pmFresh2.seatHint.find("drop to 1") != std::string::npos,
              "-EV shoe with 2 player seats warns to drop to 1 seat");
        checkNear(pmFresh2.recommendedBetPerSeat, 5.0, 1e-9,
                  "-EV 2 seats recommends minBet per seat");
        checkNear(pmFresh2.recommendedTotalBet, 10.0, 1e-9,
                  "-EV 2 seats total wager = 2 * minBet");

        // Enrich shoe to strong +EV where Kelly is inside (minBet, maxBet)
        depleteLow(cls, 14);
        auto pmPos1 = cls.preRoundMetrics(cfg1);
        auto pmPos2 = cls.preRoundMetrics(cfg2);
        auto pmPos3 = cls.preRoundMetrics(cfg3);
        BettingConfig cfgWithOthers{10000.0, 0.25, 5.0, 200.0, 0.50, 1, 3};
        BettingConfig cfgHuMaxCap{10000.0, 0.25, 5.0, 20.0, 0.50, 1, 0};
        auto pmPosOthers = cls.preRoundMetrics(cfgWithOthers);
        auto pmPosCap = cls.preRoundMetrics(cfgHuMaxCap);

        const double rho = pmPos1.multiHandCorr;
        check(pmPos1.edge > 0.01 && pmPos1.suggestedSeats == 1,
              "+EV HU uncapped advises 1 seat for max EV/shoe (Schlesinger theorem)");
        check(pmPosOthers.suggestedSeats >= 2,
              "+EV with 3 other (blue) players suggests spreading to >= 2 seats");
        check(pmPosCap.suggestedSeats >= 2,
              "+EV HU when max-bet capped suggests spreading to >= 2 seats");
        checkNear(pmPos2.kellyBetUnits, pmPos1.kellyBetUnits / (1.0 + rho), 1e-9,
                  "Exact 2-seat correlated Kelly: f_2 == f_1 / (1 + rho)");
        checkNear(pmPos3.kellyBetUnits, pmPos1.kellyBetUnits / (1.0 + 2.0 * rho), 1e-9,
                  "Exact 3-seat correlated Kelly: f_3 == f_1 / (1 + 2*rho)");
        check(pmPos2.recommendedTotalBet > pmPos1.recommendedTotalBet * 1.35,
              "2 seats deploys > +35% total optimal wager at identical RoR");
        checkNear(pmPos2.multiHandGainPct, 2.0 / (1.0 + rho) - 1.0, 1e-9,
                  "2-seat equal-RoR EV boost == 2 / (1 + rho) - 1");
        checkNear(pmPos2.score, pmPos1.score * (2.0 / (1.0 + rho)), 1e-3,
                  "2-seat instantaneous SCORE scales by 2 / (1 + rho)");

        // Infinite mode ignores multi-seat config
        CdEngine inf(Rules::infinitePreset());
        BettingConfig infSeats{5000.0, 0.25, 5.0, 100.0, 0.50, 3, 4};
        auto pmInf = inf.preRoundMetrics(infSeats);
        check(pmInf.activePlayerSeats == 1 && pmInf.activeOtherSeats == 0,
              "Infinite preset enforces 1 active seat & 0 other seats");

        // Table crowding in PlayAllProfile (Classic 8D 50% pen)
        CdEngine clsCrowd(Rules::classicPreset(false, 1));
        BettingConfig huCfg{5000.0, 0.50, 5.0, 80.0, 0.50, 1, 0};
        BettingConfig crowdedCfg{5000.0, 0.50, 5.0, 80.0, 0.50, 1, 5};
        auto paHu = clsCrowd.playAllProfile(huCfg);
        auto paCrowd = clsCrowd.playAllProfile(crowdedCfg);
        checkNear(paHu.cardsPerRound, 5.4, 1e-9, "Heads-up cardsPerRound == 5.4");
        checkNear(paCrowd.cardsPerRound, 18.9, 1e-9, "6-seat table cardsPerRound == 18.9");
        check(paCrowd.roundsPerShoe < paHu.roundsPerShoe / 2,
              "5 other blue players shrink roundsPerShoe by > 2x");
        checkNear(paCrowd.playerSharePct, 1.0 / 6.0, 1e-9,
                  "1 green + 5 blue seats gives 16.67% shoe share");
    }

    // -----------------------------------------------------------------------
    // 16. Micro-Bankroll Non-Kelly Optimal Ramp, 1-in-2 Anti-Kick & Wong-Out
    // -----------------------------------------------------------------------
    {
        CdEngine inf(Rules::infinitePreset());

        // 16a. Kelly at €100 micro-BR on €1-€5 Infinite 8D 50% pen stays clamped & unprofitable
        BettingConfig microKelly{100.0, 0.50, 1.0, 5.0, 0.50, 1, 0,
                                 BettingMode::Kelly, SkipPolicy::PlayAll, 1.0, -1.0, 0};
        auto paMicroKelly = inf.playAllProfile(microKelly);
        check(!paMicroKelly.profitable && paMicroKelly.verdict == "UNPROFITABLE",
              "Micro-BR (€100) Kelly Play-All on 8D 50% pen is unprofitable");

        // 16b. Non-Kelly Optimal Ramp + 1-in-2 Anti-Kick on €1-€5 turns strictly +EV!
        BettingConfig micro12{100.0, 0.25, 1.0, 5.0, 0.50, 1, 0,
                              BettingMode::OptimalRamp, SkipPolicy::OneInTwo, 1.0, -1.0, 0};
        auto paMicro12 = inf.playAllProfile(micro12);
        check(paMicro12.profitable && paMicro12.evPer100Played > 0.15 && paMicro12.evPer100Hands > 0.08,
              "Micro-BR (€100) €1-€5 Optimal Ramp + 1-in-2 Anti-Kick is strictly +EV on Infinite 8D 50% pen");
        check(paMicro12.playRate > 0.55 && paMicro12.playRate < 0.66,
              "1-in-2 Anti-Kick plays ~60% of table rounds");
        check(paMicro12.probDoubleBankroll > 0.50 && paMicro12.riskOfRuin < 1.0,
              "1-in-2 +EV micro-BR has P(2x) > 50% and RoR < 100%");
        check(!paMicro12.rampSummary.empty() && paMicro12.optimalRampSlope > 100.0,
              "OptimalRamp auto-calibrates finite slope c* and populates rampSummary");

        // 16c. Adding Cold-Shoe Wong-Out (-0.8%) boosts EV, SCORE, and P(2x) while cutting RoR
        BettingConfig microWo = micro12;
        microWo.wongOutEdge = -0.008;
        auto paMicroWo = inf.playAllProfile(microWo);
        check(paMicroWo.profitable && paMicroWo.evPer100Played > paMicro12.evPer100Played * 1.5,
              "Cold-Shoe Wong-Out (-0.8%) boosts 1-in-2 EV/100 played by > +50%");
        check(paMicroWo.shoeScore > paMicro12.shoeScore * 2.0 && paMicroWo.riskOfRuin < paMicro12.riskOfRuin,
              "Cold-Shoe Wong-Out (> 2x SCORE) strictly reduces micro-BR RoR");

        // 16d. Live Anti-Kick Skip State Machine & Wong-Out Signal in preRoundMetrics()
        auto pmSkip = inf.preRoundMetrics(microWo);  // fresh shoe (-0.46%), consecSkips=0 -> SKIP HAND
        check(pmSkip.shouldSkip && !pmSkip.mustPlayAntiKick && !pmSkip.wongOut &&
              pmSkip.betSignal == "SKIP HAND" && pmSkip.recommendedBet == 0.0,
              "1-in-2 fresh -EV round with skip token ready signals SKIP HAND (€0)");

        BettingConfig microMust = microWo;
        microMust.consecSkips = 1;
        auto pmMust = inf.preRoundMetrics(microMust);
        check(!pmMust.shouldSkip && pmMust.mustPlayAntiKick && !pmMust.wongOut &&
              pmMust.betSignal == "MIN BET (MUST PLAY)" && std::fabs(pmMust.recommendedBet - 1.0) < 1e-9,
              "1-in-2 fresh -EV round after 1 skip signals MIN BET (MUST PLAY) (€1)");

        // Cold shoe drops below -0.8% -> LEAVE TABLE (-EV)
        CdEngine coldInf(Rules::infinitePreset());
        depleteHigh(coldInf, 6);
        auto pmLeave = coldInf.preRoundMetrics(microMust);
        check(pmLeave.wongOut && pmLeave.betSignal == "LEAVE TABLE (-EV)" && pmLeave.recommendedBet == 0.0,
              "Cold shoe below wongOutEdge signals LEAVE TABLE (-EV) even if anti-kick was due");

        // Positive shoe ramps cleanly in €1 chip steps on €100 micro-BR, and RA doesn't reject 11 vs 9!
        CdEngine hotInf(Rules::infinitePreset());
        depleteLow(hotInf, 10);
        auto pmHot = hotInf.preRoundMetrics(micro12);
        check(pmHot.wongIn && pmHot.betSignal == "BET +EV" && pmHot.recommendedBet >= 2.0 && pmHot.recommendedBet <= 5.0,
              "OptimalRamp ramps bet above €1 min on +EV shoe even with €100 bankroll");
        checkNear(pmHot.recommendedBet, std::round(pmHot.recommendedBet), 1e-9,
                  "Chip rounding (€1 step) produces exact integer euro bets");
        check(pmHot.marginalRiskFrac < 0.02,
              "Non-Kelly micro-BR anchors RA exposure so overbetting doesn't blow up riskFrac");

        Hand h11{R_6, R_5};
        HandOptions raMicro{};
        raMicro.riskAverse = true;
        raMicro.riskBetFraction = std::max(0.0025, pmHot.marginalRiskFrac);
        check(hotInf.evaluate(h11, R_9, raMicro).best == Action::Double,
              "RA mode in Non-Kelly micro-BR still Doubles core 11 vs 9");

        // MaxEvStep immediately bets maxBet on any +EV
        BettingConfig stepCfg = micro12;
        stepCfg.bettingMode = BettingMode::MaxEvStep;
        auto pmStep = hotInf.preRoundMetrics(stepCfg);
        checkNear(pmStep.recommendedBet, 5.0, 1e-9, "MaxEvStep bets maxBet (€5) immediately on +EV");

        // Classic 8D 50% pen €1-€5 with 1-in-2 + OptimalRamp is also strictly +EV
        CdEngine cls8(Rules::classicPreset(false, 1));
        auto paCls12 = cls8.playAllProfile(micro12);
        check(paCls12.profitable && paCls12.evPer100Played > 0.10,
              "Classic 8D 50% pen €1-€5 Optimal Ramp + 1-in-2 Anti-Kick is strictly +EV");
    }

    // -----------------------------------------------------------------------
    // 17. Exact Insurance Accuracy (Pre-Deal vs Post-Deal, Margin, 0/1/2-Ten,
    //     RA Even Money in Grid, Multi-Seat RA Exposure, Post-Hit/Split Guard)
    // -----------------------------------------------------------------------
    {
        // 17a. Exact 1/3 boundary difference between Pre-Deal (denom = rem-1) and Post-Deal (denom = rem)!
        // 8D shoe: 128 Tens, 416 cards total. Remove 32 non-Tens -> 384 cards left (128 Tens, 32 Aces).
        // Post-Deal (Ace already removed): 128/384 = 1/3 exact -> margin = 0 -> NO Insurance.
        // Pre-Deal (Ace not yet removed):  128/383 > 1/3       -> margin = +1 -> TAKE Insurance!
        CdEngine insBoundary(Rules::classicPreset(false, 1));
        const Rank nonTens[8] = {R_2, R_3, R_4, R_5, R_6, R_7, R_8, R_9};
        for (int i = 0; i < 32; ++i) insBoundary.recordCard(nonTens[i % 8]);
        auto gPost = insBoundary.strategyGrid(false, 0.01, false);
        auto gPre  = insBoundary.strategyGrid(false, 0.01, true);
        check(gPost.insuranceTens == 128 && gPost.insuranceDenom == 384 && gPost.insuranceMargin == 0 && !gPost.takeInsurance,
              "Post-Deal Insurance at exact 128/384: margin == 0, NO Insurance");
        check(gPre.insuranceTens == 128 && gPre.insuranceDenom == 383 && gPre.insuranceMargin == 1 && gPre.takeInsurance,
              "Pre-Deal Insurance at 128/(384-1)=128/383: margin == +1, TAKE Insurance");
        check(gPre.insEv0Tens > gPre.insEv1Ten && gPre.insEv1Ten > gPre.insEv2Tens,
              "Pre-Deal conditional Insurance EV strictly decreases from 0-Ten to 1-Ten to 2-Ten hands");
        check(gPre.insEv0Tens > 0.0 && gPre.insEv2Tens < 0.0,
              "Near 1/3 boundary, holding 0 Tens is +EV Insurance while holding 2 Tens is -EV Insurance");

        // 17b. Risk-Averse Even Money in strategyGrid() when P(10) is slightly below 1/3
        CdEngine raEmEng(Rules::infinitePreset());
        for (int i = 0; i < 30; ++i) raEmEng.recordCard(nonTens[i % 8]);  // 128/386 = 33.16%
        auto gRaEm = raEmEng.strategyGrid(true, 0.05, false, 0.05);
        check(!gRaEm.takeInsurance && gRaEm.takeEvenMoney && gRaEm.evenMoneyRaOverride,
              "strategyGrid() surfaces RA Even Money override slightly below 1/3");
        check(!gRaEm.activeDeviations.empty() && gRaEm.activeDeviations[0].hand == "EVEN$",
              "RA Even Money appears first in grid.activeDeviations as EVEN$");

        // 17c. Insurance NOT available on 3+ card hands or post-split hands
        CdEngine guardEng(Rules::classicPreset(false, 1));
        recordRemoved(guardEng, {R_5, R_5, R_6}, R_ACE);
        auto ev3c = guardEng.evaluate({R_5, R_5, R_6}, R_ACE);
        check(!ev3c.insuranceAvailable, "Insurance unavailable on 3+ card hands");
        HandOptions splitOpts{};
        splitOpts.isSplitHand = true;
        splitOpts.splitOriginRank = R_8;
        auto evSplitHand = guardEng.evaluate({R_8, R_10}, R_ACE, splitOpts);
        check(!evSplitHand.insuranceAvailable, "Insurance unavailable on post-split hands");

        // 17d. Multi-seat insuranceRiskFrac scales with k (rho_ins = 1.0, > marginalRiskFrac!)
        CdEngine msEng(Rules::classicPreset(false, 1));
        depleteLow(msEng, 12);
        BettingConfig msCfg{10000.0, 0.25, 5.0, 200.0, 0.50, 2, 1};
        auto pmMs = msEng.preRoundMetrics(msCfg);
        check(pmMs.insuranceRiskFrac > pmMs.marginalRiskFrac * 1.30,
              "2-seat Classic insuranceRiskFrac (2*b/B, rho=1) exceeds marginalRiskFrac ((1+rho)*b/B)");
    }

    // -----------------------------------------------------------------------
    // 18. Exact OptimalRamp Min-RoR & Max-SCORE Optimization + Clean Formatting
    //     + Pair Deviation Labels (No Pair Mislabeled as Hard Total!)
    // -----------------------------------------------------------------------
    {
        // 18a. Min-RoR (0.00) strictly beats Max-SCORE (0.50) and Max-EV Step on RoR & P(2x)
        //      across BOTH Infinite 8D 50% and Classic 8D 50% (narrow & wide spreads)!
        auto verifyMinRorOptimal = [](const char* label, Rules r, double br, double minB, double maxB,
                                      SkipPolicy sp, double chipStep, double wo, int kSeats) {
            CdEngine eng(r);
            BettingConfig cMin{br, 0.00, minB, maxB, 0.50, kSeats, 0, BettingMode::OptimalRamp, sp, chipStep, wo, 0};
            BettingConfig cBal{br, 0.25, minB, maxB, 0.50, kSeats, 0, BettingMode::OptimalRamp, sp, chipStep, wo, 0};
            BettingConfig cSc {br, 0.50, minB, maxB, 0.50, kSeats, 0, BettingMode::OptimalRamp, sp, chipStep, wo, 0};
            BettingConfig cSt {br, 0.50, minB, maxB, 0.50, kSeats, 0, BettingMode::MaxEvStep,   sp, chipStep, wo, 0};

            auto pMin = eng.playAllProfile(cMin);
            auto pBal = eng.playAllProfile(cBal);
            auto pSc  = eng.playAllProfile(cSc);
            auto pSt  = eng.playAllProfile(cSt);

            check(pMin.profitable && pSc.profitable, std::string(label) + ": Min-RoR & Max-SCORE are +EV");
            check(pMin.riskOfRuin <= pBal.riskOfRuin + 1e-6 && pMin.riskOfRuin <= pSc.riskOfRuin + 1e-6,
                  std::string(label) + ": Min-RoR (0.00) achieves <= RoR of Balanced & Max-SCORE");
            check(pMin.riskOfRuin < pSt.riskOfRuin,
                  std::string(label) + ": Min-RoR (0.00) strictly reduces RoR vs Max-EV Step");
            check(pMin.probDoubleBankroll >= pSc.probDoubleBankroll - 1e-6,
                  std::string(label) + ": Min-RoR maximizes P(2x) >= Max-SCORE");
            check(pSc.shoeScore >= pMin.shoeScore - 1e-3 && pSc.shoeScore >= pSt.shoeScore - 1e-2,
                  std::string(label) + ": Max-SCORE (0.50) achieves >= SCORE of Min-RoR & Max-EV Step");
            check(pMin.rampSummary.find("e+") == std::string::npos,
                  std::string(label) + ": rampSummary has clean currency formatting (no scientific notation)");
        };

        verifyMinRorOptimal("Inf 8D 50% €1-5 1in2 WO",    Rules::infinitePreset(),      100.0, 1.0,   5.0, SkipPolicy::OneInTwo, 1.0, -0.008, 1);
        verifyMinRorOptimal("Cls 8D 50% €1-5 1in2 WO",    Rules::classicPreset(false,1),100.0, 1.0,   5.0, SkipPolicy::OneInTwo, 1.0, -0.008, 1);
        verifyMinRorOptimal("Cls 8D 50% €5-100 PA WO",    Rules::classicPreset(false,1),5000.0,5.0, 100.0, SkipPolicy::PlayAll,  5.0, -0.008, 1);
        verifyMinRorOptimal("Cls 8D 50% €5-100 1in2 WO",  Rules::classicPreset(false,1),5000.0,5.0, 100.0, SkipPolicy::OneInTwo, 5.0, -0.008, 1);
        verifyMinRorOptimal("Inf 8D 50% €1-50 PA WO",     Rules::infinitePreset(),      2500.0,1.0,  50.0, SkipPolicy::PlayAll,  1.0, -0.008, 1);
        verifyMinRorOptimal("Cls 8D 50% 2-Seat 1in2 WO",  Rules::classicPreset(false,1),5000.0,5.0, 100.0, SkipPolicy::OneInTwo, 5.0, -0.008, 2);

        // 18b. Zero discontinuity between Kelly and OptimalRamp when using the same slope!
        {
            CdEngine eng(Rules::classicPreset(false, 1));
            BettingConfig rampCfg{5000.0, 0.00, 5.0, 100.0, 0.50, 1, 0,
                                  BettingMode::OptimalRamp, SkipPolicy::PlayAll, 0.0, -1.0, 0};
            auto pRamp = eng.playAllProfile(rampCfg);
            // Match exact slope c in Kelly mode (kellyFrac * bankroll == pRamp.optimalRampSlope)
            BettingConfig kellySame = rampCfg;
            kellySame.bettingMode = BettingMode::Kelly;
            kellySame.bankroll = pRamp.optimalRampSlope * 2.0;
            kellySame.kellyFraction = 0.50;
            auto pKelly = eng.playAllProfile(kellySame);
            checkNear(pRamp.evPer100Played, pKelly.evPer100Played, 1e-6,
                      "Zero mode discontinuity: Kelly & OptimalRamp at identical slope give identical EV/100");
            checkNear(pRamp.shoeScore, pKelly.shoeScore, 1e-4,
                      "Zero mode discontinuity: Kelly & OptimalRamp at identical slope give identical SCORE");
        }

        // 18c. Pair deviations are NEVER mislabeled as Hard total deviations (except 5,5)!
        {
            CdEngine pEng(Rules::classicPreset(false, 1));
            depleteHigh(pEng, 8);
            auto ev66v3 = pEng.evaluate({R_6, R_6}, R_3);
            check(ev66v3.best == Action::Hit && ev66v3.isDeviation &&
                  ev66v3.deviationNote.find("Pair Dev:") != std::string::npos &&
                  ev66v3.deviationNote.find("6,6") != std::string::npos,
                  "Pair 6,6 vs 3 negative-TC deviation gets Pair Dev label (not Hard 12)");
            auto ev99v3 = pEng.evaluate({R_9, R_9}, R_3);
            check(ev99v3.best == Action::Stand && ev99v3.isDeviation &&
                  ev99v3.deviationNote.find("Pair Dev:") != std::string::npos &&
                  ev99v3.deviationNote.find("9s") != std::string::npos,
                  "Pair 9,9 vs 3 negative-TC deviation gets Pair Dev label");

            CdEngine pInf(Rules::infinitePreset());
            depleteHigh(pInf, 16);
            auto ev77v2 = pInf.evaluate({R_7, R_7}, R_2);
            check(ev77v2.best == Action::Hit && ev77v2.isDeviation &&
                  ev77v2.deviationNote.find("Pair Dev:") != std::string::npos &&
                  ev77v2.deviationNote.find("7,7") != std::string::npos,
                  "Pair 7,7 vs 2 negative-TC deviation gets Pair Dev label (not Hard 14)");
        }
    }

    // -----------------------------------------------------------------------
    // 19. Dynamic Seat Spreading (1->2 / 1->3 on +EV) in Classic 8D 50%
    // -----------------------------------------------------------------------
    {
        CdEngine cls(Rules::classicPreset(false, 1));
        BettingConfig dyn2{5000.0, 0.00, 5.0, 100.0, 0.50, 2, 3,
                           BettingMode::OptimalRamp, SkipPolicy::PlayAll, 5.0, -0.008, 0};
        dyn2.dynamicSpreadMax = 2;
        BettingConfig dyn3 = dyn2;
        dyn3.playerSeats = 1;
        dyn3.otherSeats = 4;   // 7 - 4 = 3 available seats; Schlesinger 3-vs-2 ratio > 1 even at high-TC rho~0.40
        dyn3.dynamicSpreadMax = 3;

        // Fresh -EV shoe holds 1 seat even if playerSeats==2
        auto pmFresh = cls.preRoundMetrics(dyn2);
        check(pmFresh.activePlayerSeats == 1 && !pmFresh.dynamicSpreadActive &&
              std::fabs(pmFresh.recommendedTotalBet - 5.0) < 1e-9,
              "Dynamic 1->2 holds 1 seat (1x minBet) on fresh -EV shoe");

        // Thin +EV shoe (just barely > 0) stays at 1 seat rather than forcing 2 seats
        CdEngine thinCls(Rules::classicPreset(false, 1));
        BettingConfig dynKelly{2000.0, 0.25, 10.0, 100.0, 0.50, 1, 2,
                               BettingMode::Kelly, SkipPolicy::PlayAll, 0.0, -1.0, 0};
        dynKelly.dynamicSpreadMax = 2;
        depleteLow(thinCls, 3);  // slight +EV (~+0.3%), raw1 ~ 500 * 0.003 / 1.3 ~ €1.15 < €10 * 1.37
        auto pmThin = thinCls.preRoundMetrics(dynKelly);
        check(pmThin.edge > 0.0 && pmThin.activePlayerSeats == 1 && !pmThin.dynamicSpreadActive,
              "Dynamic 1->2 stays at 1 seat on thin +EV below correlated 2-seat threshold");

        // Strong +EV shoe automatically spreads to 2 (or 3) seats with exact correlated sizing
        CdEngine hotCls(Rules::classicPreset(false, 1));
        depleteLow(hotCls, 16);
        auto pmHot2 = hotCls.preRoundMetrics(dyn2);
        auto pmHot3 = hotCls.preRoundMetrics(dyn3);
        check(pmHot2.activePlayerSeats == 2 && pmHot2.dynamicSpreadActive &&
              pmHot2.recommendedTotalBet > pmHot2.recommendedBetPerSeat * 1.99,
              "Dynamic 1->2 automatically spreads to 2 active seats on strong +EV");
        check(pmHot3.activePlayerSeats == 3 && pmHot3.dynamicSpreadActive,
              "Dynamic 1->3 automatically spreads to 3 active seats on strong +EV with 4 other players");

        // Schlesinger Heads-Up optimality: HU uncapped holds 1 seat, HU max-bet-capped spreads to 2 seats!
        BettingConfig huUncap{10000.0, 0.25, 5.0, 200.0, 0.50, 1, 0,
                              BettingMode::Kelly, SkipPolicy::PlayAll, 0.0, -1.0, 0};
        huUncap.dynamicSpreadMax = 2;
        BettingConfig huCap = huUncap;
        huCap.maxBet = 20.0;
        auto pmHuUncap = hotCls.preRoundMetrics(huUncap);
        auto pmHuCap   = hotCls.preRoundMetrics(huCap);
        check(pmHuUncap.activePlayerSeats == 1 && !pmHuUncap.dynamicSpreadActive,
              "Dynamic 1->2 heads-up holds 1 seat when uncapped (Schlesinger HU theorem)");
        check(pmHuCap.activePlayerSeats == 2 && pmHuCap.dynamicSpreadActive,
              "Dynamic 1->2 heads-up automatically spreads to 2 seats when max-bet capped");

        // Full table (6 other players -> only 1 seat available) clamps dynamicSpreadMax to 1
        BettingConfig fullTbl = dyn3;
        fullTbl.playerSeats = 1;
        fullTbl.otherSeats = 6;
        auto pmFull = hotCls.preRoundMetrics(fullTbl);
        check(pmFull.dynamicSpreadMax == 1 && pmFull.activePlayerSeats == 1 && !pmFull.dynamicSpreadActive,
              "Dynamic spread clamps cleanly to 1 seat when 6 other blue seats fill the table");

        // Infinite mode ignores dynamicSpreadMax
        CdEngine infEng(Rules::infinitePreset());
        depleteLow(infEng, 16);
        auto pmInfDyn = infEng.preRoundMetrics(dyn3);
        check(pmInfDyn.dynamicSpreadMax == 1 && pmInfDyn.activePlayerSeats == 1 && !pmInfDyn.dynamicSpreadActive,
              "Infinite mode ignores dynamicSpreadMax and stays at 1 seat");

        // Shoe-level Markov profile:
        // (a) In Min-RoR (0.00): Dynamic 1->2 strictly minimizes RoR (< Static 1-seat & < Static 2-seat)
        //     and strictly beats both on SCORE and P(2x)!
        BettingConfig stat1 = dyn2; stat1.playerSeats = 1; stat1.dynamicSpreadMax = 1;
        BettingConfig stat2 = dyn2; stat2.playerSeats = 2; stat2.dynamicSpreadMax = 1;
        BettingConfig dyn2_m4 = dyn3; dyn2_m4.dynamicSpreadMax = 2;
        auto paS1 = cls.playAllProfile(stat1);
        auto paS2 = cls.playAllProfile(stat2);
        auto paD2 = cls.playAllProfile(dyn2);
        auto paD2m4 = cls.playAllProfile(dyn2_m4);
        auto paD3 = cls.playAllProfile(dyn3);

        check(paD2.profitable && paD2.avgActiveSeats > 1.05 && paD2.avgActiveSeats < 1.95,
              "Dynamic 1->2 profile is +EV with avgActiveSeats strictly in (1.05, 1.95)");
        check(paD2.riskOfRuin < paS1.riskOfRuin && paD2.riskOfRuin < paS2.riskOfRuin,
              "Dynamic 1->2 Min-RoR strictly achieves lower RoR than BOTH Static 1-seat and Static 2-seat");
        check(paD2.shoeScore > paS1.shoeScore && paD2.shoeScore > paS2.shoeScore,
              "Dynamic 1->2 Min-RoR strictly achieves higher SCORE than BOTH Static 1-seat and Static 2-seat");
        check(paD3.avgActiveSeats > paD2m4.avgActiveSeats && paD3.riskOfRuin <= paD2m4.riskOfRuin + 1e-4,
              "Dynamic 1->3 (m=4) spreads further than 1->2 (m=4) with equal/lower RoR");
        check(paD2.rampSummary.find("1→2s") != std::string::npos &&
              paD3.rampSummary.find("1→3s") != std::string::npos,
              "Dynamic spread prefixes rampSummary with 1→2s / 1→3s");

        // (b) At matched Kelly fraction (0.50): Dynamic 1->2 strictly beats Static 1-seat on EV/100 & SCORE
        //     AND strictly beats Static 2-seat on EV/100, SCORE, AND RoR simultaneously!
        BettingConfig kS1{10000.0, 0.50, 5.0, 100.0, 0.50, 1, 2, BettingMode::Kelly, SkipPolicy::PlayAll, 0.0, -0.008, 0};
        BettingConfig kS2 = kS1; kS2.playerSeats = 2;
        BettingConfig kD2 = kS1; kD2.dynamicSpreadMax = 2;
        auto pkS1 = cls.playAllProfile(kS1);
        auto pkS2 = cls.playAllProfile(kS2);
        auto pkD2 = cls.playAllProfile(kD2);
        check(pkD2.evPer100Played > pkS1.evPer100Played * 1.15 && pkD2.shoeScore > pkS1.shoeScore * 1.15,
              "Dynamic 1->2 Kelly strictly boosts EV/100 (> +15%) and SCORE (> +15%) vs Static 1-seat");
        check(pkD2.evPer100Played > pkS2.evPer100Played && pkD2.shoeScore > pkS2.shoeScore &&
              pkD2.riskOfRuin < pkS2.riskOfRuin,
              "Dynamic 1->2 Kelly strictly beats Static 2-seat on EV/100, SCORE, AND RoR");
    }

    // -----------------------------------------------------------------------
    // 20. Smart Adaptive Shoe-Age Wong-Out
    // -----------------------------------------------------------------------
    {
        CdEngine inf(Rules::infinitePreset());
        BettingConfig adapCfg{100.0, 0.25, 1.0, 5.0, 0.50, 1, 0,
                              BettingMode::OptimalRamp, SkipPolicy::OneInTwo, 1.0, -0.008, 0};
        adapCfg.wongOutAdaptive = true;

        BettingConfig tightAdap = adapCfg;
        tightAdap.wongOutEdge = -0.0065;

        // Fresh shoe NEVER triggers adaptive Wong-Out (even on tight -0.65%)
        auto pm0 = inf.preRoundMetrics(adapCfg);
        auto pm0Tight = inf.preRoundMetrics(tightAdap);
        check(!pm0.wongOut && pm0.effectiveWongOutEdge < pm0.edge,
              "Fresh shoe never triggers Smart Adaptive Wong-Out (-0.80%)");
        check(!pm0Tight.wongOut && pm0Tight.effectiveWongOutEdge < pm0Tight.edge,
              "Fresh shoe never triggers Tight Smart Adaptive Wong-Out (-0.65%)");

        // Burn balanced pairs across ranks so RC stays ~0 while penetration advances from 0% -> 45%+
        int pairCursor = 0;
        const Rank balA[6] = {R_2, R_3, R_4, R_5, R_6, R_7};
        const Rank balB[6] = {R_10, R_J, R_Q, R_K, R_ACE, R_8};
        auto burnBalanced = [&](CdEngine& e, int pairs) {
            for (int i = 0; i < pairs; ++i) {
                int k = pairCursor++ % 6;
                e.recordCard(balA[k]);
                e.recordCard(balB[k]);
            }
        };
        double wo0 = pm0.effectiveWongOutEdge;
        burnBalanced(inf, 21);  // 42/416 = 10.1% dealt
        double wo10 = inf.preRoundMetrics(adapCfg).effectiveWongOutEdge;
        burnBalanced(inf, 31);  // 104/416 = 25.0% dealt
        double wo25 = inf.preRoundMetrics(adapCfg).effectiveWongOutEdge;
        burnBalanced(inf, 42);  // 188/416 = 45.2% dealt
        double wo45 = inf.preRoundMetrics(adapCfg).effectiveWongOutEdge;

        check(wo0 > wo10 && wo10 > wo25 && wo25 > wo45,
              "Smart Adaptive Wong-Out threshold strictly relaxes from 0% -> 10% -> 25% -> 45% dealt");
        check(wo10 > -0.0080 && wo45 < -0.0110,
              "Smart Adaptive (-0.80% base) is tighter than -0.80% early and looser than -1.10% late");

        // Fixed Wong-Out remains constant regardless of shoe depth
        BettingConfig fixCfg = adapCfg;
        fixCfg.wongOutAdaptive = false;
        checkNear(inf.preRoundMetrics(fixCfg).effectiveWongOutEdge, -0.0080, 1e-9,
                  "Fixed Wong-Out keeps effectiveWongOutEdge constant at base threshold");

        // Live trigger contrast:
        // Early shoe (~8% dealt) slightly cold (~-0.73% edge): Adaptive (-0.67%) exits, Fixed (-0.80%) stays!
        CdEngine earlyCold(Rules::infinitePreset());
        depleteLow(earlyCold, 3);
        depleteHigh(earlyCold, 3);  // 30 EOR-balanced cards (7.2% dealt, edge ~ -0.50%)
        for (Rank r : {R_10, R_J, R_Q, R_9}) earlyCold.recordCard(r);  // 34 cards (8.2%), edge ~ -0.73%
        auto pmEarlyAdap = earlyCold.preRoundMetrics(adapCfg);
        auto pmEarlyFix  = earlyCold.preRoundMetrics(fixCfg);
        check(pmEarlyAdap.edge < pmEarlyAdap.effectiveWongOutEdge && pmEarlyAdap.wongOut && !pmEarlyFix.wongOut,
              "Early cold shoe (~8% dealt, ~-0.73% edge): Adaptive exits while Fixed stays");

        // Late shoe (~45% dealt) moderately cold (~-1.03% edge): Fixed (-0.80%) exits, Adaptive (-1.28%) stays!
        CdEngine lateCold(Rules::infinitePreset());
        for (int k = 0; k < 14; ++k) {
            for (int rk = R_ACE; rk < R_COUNT; ++rk) lateCold.recordCard(static_cast<Rank>(rk));
        }  // 182 exact proportional cards (43.75% dealt, exact fresh edge -0.46%)
        for (Rank r : {R_10, R_J, R_Q, R_K, R_10}) lateCold.recordCard(r);  // 187 cards (45.0% dealt), edge ~ -1.03%
        auto pmLateAdap = lateCold.preRoundMetrics(adapCfg);
        auto pmLateFix  = lateCold.preRoundMetrics(fixCfg);
        check(pmLateFix.wongOut && !pmLateAdap.wongOut,
              "Late moderately-cold shoe (~45% dealt, ~-1.03% edge): Fixed table-hops while Adaptive finishes last hands");

        // Shoe-level Markov profile tracks wongOutExitRate and improves EV & RoR vs Stay
        CdEngine freshInf(Rules::infinitePreset());
        BettingConfig stayCfg = adapCfg;
        stayCfg.wongOutEdge = -1.0;
        stayCfg.wongOutAdaptive = false;
        auto paStay = freshInf.playAllProfile(stayCfg);
        auto paAdap = freshInf.playAllProfile(adapCfg);
        checkNear(paStay.wongOutExitRate, 0.0, 1e-9, "Wong-Out disabled has 0% wongOutExitRate");
        check(paAdap.wongOutExitRate > 0.25 && paAdap.wongOutExitRate < 0.85,
              "Smart Adaptive Wong-Out reports realistic shoe exit rate in (25%, 85%)");
        check(paAdap.evPer100Played > paStay.evPer100Played * 1.4 && paAdap.riskOfRuin < paStay.riskOfRuin,
              "Smart Adaptive Wong-Out boosts EV/100 played by > +40% and strictly cuts RoR vs Stay");
    }

    // -----------------------------------------------------------------------
    // 21. Combined Main + Bust It Covariance-Aware Sizing & Combined RoR (Infinite 8D)
    // -----------------------------------------------------------------------
    {
        CdEngine freshInf(Rules::infinitePreset());
        BettingConfig combCfg{100.0, 0.25, 1.0, 5.0, 0.50, 1, 0,
                              BettingMode::OptimalRamp, SkipPolicy::OneInTwo, 1.0, -0.008, 0};
        combCfg.wongOutAdaptive = true;
        combCfg.combineBustIt = true;

        // Fresh shoe: Bust It is -5.88%, so bustItRecBet == 0 and normal SKIP HAND applies
        auto pmFresh = freshInf.preRoundMetrics(combCfg);
        checkNear(pmFresh.bustItRecBet, 0.0, 1e-9, "Fresh Infinite shoe recommends €0 Bust It");
        check(!pmFresh.bustItOverrideSkip && pmFresh.shouldSkip,
              "Fresh Infinite shoe with combineBustIt still skips -EV round normally");

        // Skewed shoe (deplete A, 7, 8, 9 -> main hand is -EV while Bust It surges to strong +EV!)
        CdEngine snipeInf(Rules::infinitePreset());
        for (Rank r : {R_ACE, R_7, R_8, R_9}) {
            for (int k = 0; k < 28; ++k) snipeInf.recordCard(r);
        }
        auto sbCheck = snipeInf.sideBets(R_NONE, 0.25);
        check(sbCheck.bustIt.ev > 0.04, "A/7/8/9-depleted Infinite shoe produces > +4% Bust It EV");

        // Without combineBustIt: 1-in-2 signals SKIP HAND (€0)
        BettingConfig noComb = combCfg;
        noComb.combineBustIt = false;
        noComb.wongOutEdge = -1.0;  // keep at table to test skip override cleanly
        BettingConfig withComb = noComb;
        withComb.combineBustIt = true;

        auto pmNoComb = snipeInf.preRoundMetrics(noComb);
        auto pmSnipe  = snipeInf.preRoundMetrics(withComb);
        check(pmNoComb.shouldSkip && pmNoComb.betSignal == "SKIP HAND",
              "Main-only 1-in-2 skips A/7/8/9-depleted -EV shoe");
        check(pmSnipe.bustItOverrideSkip && !pmSnipe.shouldSkip &&
              pmSnipe.betSignal == "SNIPE BUST IT" &&
              std::fabs(pmSnipe.recommendedBet - 1.0) < 1e-9 &&
              pmSnipe.bustItRecBet >= 1.0 && pmSnipe.combinedRoundEv > 0.0,
              "Combined Bust It overrides SKIP HAND into SNIPE BUST IT with net +EV");

        // Positive covariance Cov(Main, BustIt) = +0.8834 increases combined variance above independent sum
        double indepVar = pmSnipe.recommendedBet * pmSnipe.recommendedBet * pmSnipe.variance
                        + pmSnipe.bustItRecBet * pmSnipe.bustItRecBet * sbCheck.bustIt.variance;
        check(pmSnipe.combinedRoundVar > indepVar + 1.5 * pmSnipe.recommendedBet * pmSnipe.bustItRecBet,
              "Combined round variance includes positive +2*b_m*b_s*Cov(Main,BustIt) covariance term");

        // Covariance sizing penalty: larger main bet strictly reduces Bust It stake at same risk slope S
        BettingConfig covLo{10000.0, 0.25, 5.0, 200.0, 0.50, 1, 0,
                            BettingMode::Kelly, SkipPolicy::PlayAll, 0.0, -1.0, 0};
        covLo.combineBustIt = true;
        BettingConfig covHi = covLo;
        covHi.minBet = 80.0;  // larger main bet forces larger covariance penalty b_m * 0.8834
        auto pmCovLo = snipeInf.preRoundMetrics(covLo);
        auto pmCovHi = snipeInf.preRoundMetrics(covHi);
        check(pmCovLo.bustItRecBet > pmCovHi.bustItRecBet + 1.0,
              "Covariance-aware sizing trims Bust It stake when main bet is larger");

        // Classic mode ignores combineBustIt
        CdEngine clsIgn(Rules::classicPreset(false, 1));
        for (Rank r : {R_ACE, R_7, R_8, R_9}) {
            for (int k = 0; k < 28; ++k) clsIgn.recordCard(r);
        }
        auto pmClsIgn = clsIgn.preRoundMetrics(withComb);
        auto paClsIgn = clsIgn.playAllProfile(withComb);
        checkNear(pmClsIgn.bustItRecBet, 0.0, 1e-9, "Classic mode ignores combineBustIt live");
        checkNear(paClsIgn.bustItFreq, 0.0, 1e-9, "Classic mode ignores combineBustIt in playAllProfile");

        // Shoe-level Markov profile:
        // (a) Play-All Stay (BR=5000, exact chips): raw Bust It +EV frequency matches real-shoe ~4.5%!
        BettingConfig stayBust{5000.0, 0.50, 5.0, 100.0, 0.50, 1, 0,
                               BettingMode::Kelly, SkipPolicy::PlayAll, 0.0, -1.0, 0};
        stayBust.combineBustIt = true;
        auto paStayBust = freshInf.playAllProfile(stayBust);
        std::cout << std::fixed << std::setprecision(4)
                  << "  [Sec21] PlayAll Stay BustIt: freq=" << paStayBust.bustItFreq * 100.0
                  << "% | bustEV=+" << paStayBust.bustItEvPer100 << "/100p\n";
        check(paStayBust.bustItFreq > 0.025 && paStayBust.bustItFreq < 0.065,
              "Infinite 8D 50% Play-All Stay Bust It frequency matches empirical ~4.5% (within 2.5-6.5%)");
        check(paStayBust.bustItEvPer100 > 0.25,
              "Infinite 8D 50% Play-All Stay Bust It contributes substantial incremental EV/100");

        // (b) Micro-BR (€1-€5, 1-in-2, Adaptive WO, €1 chips): Combined Main + Bust It boosts EV/100, SCORE, P(2x) & cuts RoR!
        BettingConfig baseMicro = combCfg;
        baseMicro.combineBustIt = false;
        auto paMainOnly = freshInf.playAllProfile(baseMicro);
        auto paCombined = freshInf.playAllProfile(combCfg);
        std::cout << std::fixed << std::setprecision(4)
                  << "  [Sec21] Micro-BR MainOnly: EV/100p=" << paMainOnly.evPer100Played
                  << " | RoR=" << paMainOnly.riskOfRuin * 100.0 << "% | SCORE=" << paMainOnly.shoeScore << "\n"
                  << "  [Sec21] Micro-BR Combined: EV/100p=" << paCombined.evPer100Played
                  << " | RoR=" << paCombined.riskOfRuin * 100.0 << "% | SCORE=" << paCombined.shoeScore
                  << " | freq=" << paCombined.bustItFreq * 100.0 << "% | bustEV=+" << paCombined.bustItEvPer100 << "\n";

        check(paCombined.bustItFreq > 0.004 && paCombined.bustItFreq < 0.060,
              "Infinite 8D 50% Micro-BR Adaptive WO Bust It plays selective high-+EV spots (0.4-6%)");
        check(paCombined.bustItEvPer100 > 0.02,
              "Infinite 8D 50% Micro-BR combineBustIt adds positive incremental Bust It EV/100");
        check(paCombined.evPer100Played > paMainOnly.evPer100Played,
              "Combined Main + Bust It strictly raises EV/100 played vs main-only");
        check(paCombined.shoeScore > paMainOnly.shoeScore &&
              paCombined.riskOfRuin < paMainOnly.riskOfRuin &&
              paCombined.probDoubleBankroll > paMainOnly.probDoubleBankroll,
              "Combined Main + Bust It strictly improves SCORE, lowers RoR, and raises P(2x)");
        check(paCombined.rampSummary.find("+ Bust It") != std::string::npos,
              "Combined Bust It appends '+ Bust It' to rampSummary");

        // Pre-deal Bust It & Hot 3 breakdown sum identities and fuel-density drivers
        auto sbFresh0 = freshInf.sideBets(R_NONE, 0.25);
        checkNear(sbFresh0.bustProb3c + sbFresh0.bustProb4c + sbFresh0.bustProb5c + sbFresh0.bustProb6Plus,
                  sbFresh0.bustIt.winProb, 1e-12,
                  "Pre-deal Bust It 3c+4c+5c+6c+ probabilities sum identically to bustIt.winProb");
        checkNear(sbFresh0.hot3Prob19_20 + sbFresh0.hot3Prob21 + sbFresh0.hot3Prob777,
                  sbFresh0.hot3.winProb, 1e-12,
                  "Pre-deal Hot 3 19-20+21+777 probabilities sum identically to hot3.winProb");
        checkNear(sbFresh0.bustLowDensityDelta, 0.0, 1e-12, "Fresh shoe Bust It 2/3/A fuel delta == 0");
        checkNear(sbFresh0.hot3FuelDensityDelta, 0.0, 1e-12, "Fresh shoe Hot 3 7/A fuel delta == 0");

        // Depleting 7/8/9/10 boosts Bust It 5c & 6c+ probabilities and positive 2/3/A fuel delta
        CdEngine bustFuel(Rules::infinitePreset());
        for (Rank r : {R_7, R_8, R_9, R_10}) {
            for (int k = 0; k < 24; ++k) bustFuel.recordCard(r);
        }
        auto sbBustFuel = bustFuel.sideBets(R_NONE, 0.25);
        checkNear(sbBustFuel.bustProb3c + sbBustFuel.bustProb4c + sbBustFuel.bustProb5c + sbBustFuel.bustProb6Plus,
                  sbBustFuel.bustIt.winProb, 1e-12,
                  "Depleted shoe Bust It breakdown still sums identically to bustIt.winProb");
        check(sbBustFuel.bustProb6Plus > sbFresh0.bustProb6Plus * 1.4 && sbBustFuel.bustLowDensityDelta > 0.05,
              "Depleting 7/8/9/10 strongly raises Bust It 6c+ bust odds and 2/3/A fuel delta");

        // Depleting 2/3/4/10 boosts Hot 3 777 odds and positive 7/A fuel delta
        CdEngine hotFuel(Rules::infinitePreset());
        for (Rank r : {R_2, R_3, R_4, R_10}) {
            for (int k = 0; k < 24; ++k) hotFuel.recordCard(r);
        }
        auto sbHotFuel = hotFuel.sideBets(R_NONE, 0.25);
        checkNear(sbHotFuel.hot3Prob19_20 + sbHotFuel.hot3Prob21 + sbHotFuel.hot3Prob777,
                  sbHotFuel.hot3.winProb, 1e-12,
                  "Depleted shoe Hot 3 breakdown still sums identically to hot3.winProb");
        check(sbHotFuel.hot3Prob777 > sbFresh0.hot3Prob777 * 2.0 && sbHotFuel.hot3FuelDensityDelta > 0.04,
              "Depleting 2/3/4/10 more than doubles Hot 3 7-7-7 odds and raises 7/A fuel delta");
    }

    // -----------------------------------------------------------------------
    // 22. Exact 3-Tier Suit & Color Combinatorics (Paired 4-Suit, Color-Only
    //     Fallback, Mixed Exchangeability, Independent Auto-Count & Undo/Bind)
    // -----------------------------------------------------------------------
    {
        // A. Brute-Force Exactness Check for Paired 4-Suit Tracking (D = 2)
        struct PhysCard { Rank r; int s; }; // s: 0=S, 1=C, 2=H, 3=D
        static constexpr SuitObs IDX_TO_SUIT[4] = {
            SuitObs::Spades, SuitObs::Clubs, SuitObs::Hearts, SuitObs::Diamonds
        };

        std::vector<PhysCard> keep = {
            {R_7, 0}, {R_7, 0}, {R_7, 1},
            {R_8, 0}, {R_8, 2},
            {R_9, 0}, {R_9, 3},
            {R_ACE, 0}, {R_ACE, 0},
            {R_10, 0}, {R_10, 1}, {R_10, 2},
            {R_2, 3}, {R_2, 3}
        };

        auto setupExactShoe = [&](TablePreset preset) {
            Rules rl = (preset == TablePreset::Infinite)
                ? Rules::infinitePreset()
                : Rules::classicPreset(false, 1);
            rl.decks = 2;
            CdEngine eng(rl);
            std::array<std::array<int, 4>, R_COUNT> remCnt{};
            for (const auto& c : keep) remCnt[c.r][c.s]++;
            for (int r = R_ACE; r < R_COUNT; ++r) {
                for (int s = 0; s < 4; ++s) {
                    int toRemove = 2 - remCnt[r][s];
                    for (int k = 0; k < toRemove; ++k) {
                        check(eng.recordCard(static_cast<Rank>(r), IDX_TO_SUIT[s]),
                              "Exact 4-suit setup card removal succeeds");
                    }
                }
            }
            return eng;
        };

        CdEngine infExact = setupExactShoe(TablePreset::Infinite);
        CdEngine clsExact = setupExactShoe(TablePreset::Classic);
        auto sbInfEx = infExact.sideBets(R_NONE, 0.25);
        auto sbClsEx = clsExact.sideBets(R_NONE, 0.25);

        // Brute-force all C(14, 2) = 91 pairs
        double bfApRet = 0.0, bfApRet2 = 0.0;
        double bfPpRet = 0.0, bfPpRet2 = 0.0;
        int nPairs = 0;
        for (size_t i = 0; i < keep.size(); ++i) {
            for (size_t j = i + 1; j < keep.size(); ++j) {
                ++nPairs;
                if (keep[i].r == keep[j].r) {
                    bool sameSuit = (keep[i].s == keep[j].s);
                    bool sameCol = ((keep[i].s < 2) == (keep[j].s < 2));
                    double rAp = sameSuit ? 26.0 : 9.0;
                    double rPp = sameSuit ? 26.0 : (sameCol ? 13.0 : 7.0);
                    bfApRet += rAp; bfApRet2 += rAp * rAp;
                    bfPpRet += rPp; bfPpRet2 += rPp * rPp;
                }
            }
        }
        bfApRet /= nPairs; bfApRet2 /= nPairs;
        bfPpRet /= nPairs; bfPpRet2 /= nPairs;

        checkNear(sbInfEx.anyPair.ev, bfApRet - 1.0, 1e-12,
                  "Paired 4-Suit Any Pair EV matches brute force to 1e-12");
        checkNear(sbInfEx.anyPair.variance, bfApRet2 - bfApRet * bfApRet, 1e-12,
                  "Paired 4-Suit Any Pair Variance matches brute force to 1e-12");
        checkNear(sbClsEx.perfectPairs.ev, bfPpRet - 1.0, 1e-12,
                  "Paired 4-Suit Perfect Pairs EV matches brute force to 1e-12");
        checkNear(sbClsEx.perfectPairs.variance, bfPpRet2 - bfPpRet * bfPpRet, 1e-12,
                  "Paired 4-Suit Perfect Pairs Variance matches brute force to 1e-12");

        // Brute-force all C(14, 3) = 364 triples for 21+3 and Hot 3
        auto isStraight3 = [](int r0, int r1, int r2) {
            int v[3] = {r0, r1, r2};
            if (v[0] > v[1]) std::swap(v[0], v[1]);
            if (v[1] > v[2]) std::swap(v[1], v[2]);
            if (v[0] > v[1]) std::swap(v[0], v[1]);
            if (v[0] + 1 == v[1] && v[1] + 1 == v[2]) return true;
            return (v[0] == R_ACE && v[1] == R_Q && v[2] == R_K);
        };
        auto best3Tot = [](Rank a, Rank b, Rank c) {
            Hand h{a, b, c};
            return handTotal(h).total;
        };

        double bf21Ret = 0.0, bf21Ret2 = 0.0;
        double bfH3Ret = 0.0, bfH3Ret2 = 0.0;
        int nTriples = 0;
        for (size_t i = 0; i < keep.size(); ++i) {
            for (size_t j = i + 1; j < keep.size(); ++j) {
                for (size_t k = j + 1; k < keep.size(); ++k) {
                    ++nTriples;
                    const auto& A = keep[i];
                    const auto& B = keep[j];
                    const auto& C = keep[k];
                    bool flush = (A.s == B.s && B.s == C.s);
                    bool trips = (A.r == B.r && B.r == C.r);
                    bool str = (!trips && A.r != B.r && B.r != C.r && A.r != C.r && isStraight3(A.r, B.r, C.r));
                    double r21 = 0.0;
                    if (trips) r21 = flush ? 101.0 : 31.0;
                    else if (str) r21 = flush ? 41.0 : 11.0;
                    else if (flush) r21 = 6.0;
                    bf21Ret += r21; bf21Ret2 += r21 * r21;

                    double rH3 = 0.0;
                    if (A.r == R_7 && B.r == R_7 && C.r == R_7) {
                        rH3 = 101.0;
                    } else {
                        int tot = best3Tot(A.r, B.r, C.r);
                        if (tot == 21) rH3 = flush ? 21.0 : 5.0;
                        else if (tot == 20) rH3 = 3.0;
                        else if (tot == 19) rH3 = 2.0;
                    }
                    bfH3Ret += rH3; bfH3Ret2 += rH3 * rH3;
                }
            }
        }
        bf21Ret /= nTriples; bf21Ret2 /= nTriples;
        bfH3Ret /= nTriples; bfH3Ret2 /= nTriples;

        checkNear(sbInfEx.twentyOnePlus3.ev, bf21Ret - 1.0, 1e-12,
                  "Paired 4-Suit 21+3 EV matches brute force to 1e-12");
        checkNear(sbInfEx.twentyOnePlus3.variance, bf21Ret2 - bf21Ret * bf21Ret, 1e-12,
                  "Paired 4-Suit 21+3 Variance matches brute force to 1e-12");
        checkNear(sbInfEx.p21Flush + sbInfEx.p21Straight + sbInfEx.p21Trips +
                  sbInfEx.p21StraightFlush + sbInfEx.p21SuitedTrips,
                  sbInfEx.twentyOnePlus3.winProb, 1e-12,
                  "21+3 tier probabilities sum identically to twentyOnePlus3.winProb");
        checkNear(sbInfEx.hot3.ev, bfH3Ret - 1.0, 1e-12,
                  "Paired 4-Suit Hot 3 EV matches brute force to 1e-12");
        checkNear(sbInfEx.hot3.variance, bfH3Ret2 - bfH3Ret * bfH3Ret, 1e-12,
                  "Paired 4-Suit Hot 3 Variance matches brute force to 1e-12");

        // B. Brute-Force Exactness Check for Mixed Exact + Color-Only + Unknown (Exchangeability)
        // 2D shoe where ONLY rank 7 remains (all other ranks removed):
        // Rank 7 starts with {2S, 2C, 2H, 2D} (8 cards).
        // Remove: 1 Spades (exact), 1 Black (color-only from remaining {1S, 2C}), 1 Unknown (from remaining 6 cards).
        // 5 Sevens remain! Enumerate all 3 * 6 = 18 equally-likely sequential removal paths!
        Rules rlMix = Rules::classicPreset(false, 1);
        rlMix.decks = 2;
        CdEngine mixEng(rlMix);
        for (int r = R_ACE; r < R_COUNT; ++r) {
            if (r == R_7) continue;
            for (int k = 0; k < 8; ++k) mixEng.recordCard(static_cast<Rank>(r));
        }
        mixEng.recordCard(R_7, SuitObs::Spades);
        mixEng.recordCard(R_7, SuitObs::Black);
        mixEng.recordCard(R_7, SuitObs::Unknown);

        // Initial pool after removing 1 exact Spade: {S, C, C, H, H, D, D} (3 Black: 1S+2C; 4 Red: 2H+2D)
        std::vector<int> afterExact = {0, 1, 1, 2, 2, 3, 3};
        double sumMixPp = 0.0, sumMix21 = 0.0;
        int pathCount = 0;
        for (size_t bIdx = 0; bIdx < 3; ++bIdx) { // Uniform choice of 1 Black card from {0, 1, 1}
            std::vector<int> afterBlack;
            for (size_t i = 0; i < afterExact.size(); ++i) {
                if (i != bIdx) afterBlack.push_back(afterExact[i]);
            }
            for (size_t uIdx = 0; uIdx < afterBlack.size(); ++uIdx) { // Uniform choice of 1 Unknown from 6
                std::vector<int> rem5;
                for (size_t i = 0; i < afterBlack.size(); ++i) {
                    if (i != uIdx) rem5.push_back(afterBlack[i]);
                }
                ++pathCount;
                // Exact PP return on rem5 (C(5,2)=10 pairs, all same rank 7!)
                double pp = 0.0;
                for (size_t i = 0; i < 5; ++i) {
                    for (size_t j = i + 1; j < 5; ++j) {
                        bool ss = (rem5[i] == rem5[j]);
                        bool sc = ((rem5[i] < 2) == (rem5[j] < 2));
                        pp += ss ? 26.0 : (sc ? 13.0 : 7.0);
                    }
                }
                sumMixPp += pp / 10.0;

                // Exact 21+3 return on rem5 (C(5,3)=10 triples, all Trips 7-7-7!)
                double r21 = 0.0;
                for (size_t i = 0; i < 5; ++i) {
                    for (size_t j = i + 1; j < 5; ++j) {
                        for (size_t k = j + 1; k < 5; ++k) {
                            bool fl = (rem5[i] == rem5[j] && rem5[j] == rem5[k]);
                            r21 += fl ? 101.0 : 31.0;
                        }
                    }
                }
                sumMix21 += r21 / 10.0;
            }
        }
        auto sbMix = mixEng.sideBets(R_NONE, 0.25);
        checkNear(sbMix.perfectPairs.ev, (sumMixPp / pathCount) - 1.0, 1e-12,
                  "3-Tier Mixed (Exact + Color-Only + Unknown) Perfect Pairs EV matches brute force to 1e-12");
        checkNear(sbMix.twentyOnePlus3.ev, (sumMix21 / pathCount) - 1.0, 1e-12,
                  "3-Tier Mixed (Exact + Color-Only + Unknown) 21+3 Suited Trips EV matches brute force to 1e-12");

        // C. Independent Auto-Count Mode: Spade Enrichment & Exact Boundaries
        CdEngine autoEng(Rules::infinitePreset()); // 8D = 104 per suit
        // Deal 208 rank-only cards evenly (16 of each rank -> 208 cards remain)
        for (int r = R_ACE; r < R_COUNT; ++r) {
            for (int k = 0; k < 16; ++k) autoEng.recordCard(static_cast<Rank>(r));
        }
        auto sbBeforeSuits = autoEng.sideBets(R_NONE, 0.25);
        check(!sbBeforeSuits.twentyOnePlus3.profitable, "Balanced 208-card shoe without suit skew is -EV on 21+3");

        // Scanner independently observed: only 19 Spades dealt, vs 63 Clubs, 63 Hearts, 63 Diamonds dealt (208 scans -> 85S, 41C, 41H, 41D left!)
        for (int k = 0; k < 19; ++k) check(autoEng.recordIndependentSuit(SuitObs::Spades), "Scan S");
        for (int k = 0; k < 63; ++k) check(autoEng.recordIndependentSuit(SuitObs::Clubs), "Scan C");
        for (int k = 0; k < 63; ++k) check(autoEng.recordIndependentSuit(SuitObs::Hearts), "Scan H");
        for (int k = 0; k < 63; ++k) check(autoEng.recordIndependentSuit(SuitObs::Diamonds), "Scan D");

        auto sbAutoSkew = autoEng.sideBets(R_NONE, 0.25);
        auto stAuto = autoEng.suitTelemetry();
        check(stAuto.active && stAuto.scannedCount == 208, "Independent Auto-Count telemetry tracks 208 scanned cards");
        check(stAuto.dominantSuit == "S" && stAuto.dominantDeltaPct > 0.15, "Spades identified as dominant suit (+15%+ share)");
        check(stAuto.pFlush3 > 0.088, "Spade concentration lifts 3-card Flush probability from 6.25% above 8.8%");
        check(sbAutoSkew.twentyOnePlus3.profitable && sbAutoSkew.twentyOnePlus3.ev > 0.025,
              "Strong Spade concentration flips 21+3 into > +2.5% +EV in Auto-Count mode");

        // Extreme single-suit boundary: deplete all remaining C, H, D -> only Spades left!
        for (int k = 0; k < 41; ++k) {
            autoEng.recordIndependentSuit(SuitObs::Clubs);
            autoEng.recordIndependentSuit(SuitObs::Hearts);
            autoEng.recordIndependentSuit(SuitObs::Diamonds);
        }
        auto stOnlySpades = autoEng.suitTelemetry();
        auto sbOnlySpades = autoEng.sideBets(R_NONE, 0.25);
        checkNear(stOnlySpades.pFlush3, 1.0, 1e-12, "Single remaining suit gives pFlush3 == 1.0");
        check(sbOnlySpades.twentyOnePlus3.ev >= 5.0 - 1e-9, "Guaranteed Flush+ gives 21+3 EV >= +500%");

        // Reset suits restores exact rank-only baseline without losing deck count
        autoEng.resetSuits();
        check(autoEng.deck().totalRemaining() == 208, "resetSuits preserves exact remaining rank counts");
        checkNear(autoEng.sideBets(R_NONE, 0.25).twentyOnePlus3.ev, sbBeforeSuits.twentyOnePlus3.ev, 1e-12,
                  "resetSuits restores exact rank-only Bayesian 21+3 EV");

        // D. Retroactive upgradeCardSuit (bind_suit), undoCard, and Over-Capacity Guard
        CdEngine bindDirect(Rules::classicPreset(false, 1));
        CdEngine bindRetro(Rules::classicPreset(false, 1));
        bindDirect.recordCard(R_J, SuitObs::Diamonds);
        bindDirect.recordCard(R_J, SuitObs::Diamonds);
        bindRetro.recordCard(R_J, SuitObs::Unknown);
        bindRetro.recordCard(R_J, SuitObs::Unknown);
        check(bindRetro.upgradeCardSuit(R_J, SuitObs::Unknown, SuitObs::Diamonds) == SuitObs::Diamonds, "bind_suit 1");
        check(bindRetro.upgradeCardSuit(R_J, SuitObs::Unknown, SuitObs::Diamonds) == SuitObs::Diamonds, "bind_suit 2");
        checkNear(bindDirect.sideBets(R_NONE, 0.25).perfectPairs.ev,
                  bindRetro.sideBets(R_NONE, 0.25).perfectPairs.ev, 1e-15,
                  "Retroactive upgradeCardSuit matches direct suited recordCard to 1e-15");

        bindRetro.undoCard();
        bindRetro.undoCard();
        checkNear(bindRetro.sideBets(R_NONE, 0.25).perfectPairs.ev, -0.04096, 0.0005,
                  "undoCard cleanly restores both rank and suit counts to fresh 8D RTP");

        // Over-capacity safety: scanning 12 Spades of R_ACE in 8D (only 8 Spades of R_ACE exist!)
        // must never block rank removal!
        CdEngine capEng(Rules::infinitePreset());
        for (int k = 0; k < 12; ++k) {
            check(capEng.recordCard(R_ACE, SuitObs::Spades),
                  "Over-capacity suit scan gracefully degrades without blocking rank removal");
        }
        check(capEng.deck().remaining[R_ACE] == 20, "All 12 Aces removed accurately despite scanner over-count on Spades");

        // E. Manual Suit Tracking Independence: clicking/adjusting one suit NEVER alters the other 3 suits
        CdEngine indEng(Rules::infinitePreset());  // 8D = 104 per suit
        // Deal 15 unsuited ranks (previously caused scale = N / poolSum to shift all 4 suits!)
        for (int k = 0; k < 15; ++k) indEng.recordCard(static_cast<Rank>(R_2 + (k % 9)));
        auto st0 = indEng.suitTelemetry();
        checkNear(st0.remaining[0], 104.0, 1e-9, "Unsuited ranks leave tracked Spades at 104");
        checkNear(st0.remaining[1], 104.0, 1e-9, "Unsuited ranks leave tracked Clubs at 104");
        checkNear(st0.remaining[2], 104.0, 1e-9, "Unsuited ranks leave tracked Hearts at 104");
        checkNear(st0.remaining[3], 104.0, 1e-9, "Unsuited ranks leave tracked Diamonds at 104");

        // Clicking Spades 5 times decrements ONLY Spades by 5; C, H, D remain identically 104
        for (int k = 0; k < 5; ++k) check(indEng.adjustIndependentSuit(SuitObs::Spades, 1), "Manual click S");
        auto stS = indEng.suitTelemetry();
        checkNear(stS.remaining[0], 99.0, 1e-9, "5 clicks on Spades -> 99 Spades remaining");
        checkNear(stS.remaining[1], 104.0, 1e-9, "Clicking Spades never alters Clubs");
        checkNear(stS.remaining[2], 104.0, 1e-9, "Clicking Spades never alters Hearts");
        checkNear(stS.remaining[3], 104.0, 1e-9, "Clicking Spades never alters Diamonds");

        // Clicking Hearts 3 times decrements ONLY Hearts; S stays 99, C & D stay 104
        check(indEng.adjustIndependentSuit(SuitObs::Hearts, 3), "Manual click H x3");
        auto stH = indEng.suitTelemetry();
        checkNear(stH.remaining[0], 99.0, 1e-9, "Clicking Hearts never alters Spades");
        checkNear(stH.remaining[1], 104.0, 1e-9, "Clicking Hearts never alters Clubs");
        checkNear(stH.remaining[2], 101.0, 1e-9, "3 clicks on Hearts -> 101 Hearts remaining");
        checkNear(stH.remaining[3], 104.0, 1e-9, "Clicking Hearts never alters Diamonds");

        // Right-clicking Spades restores ONLY Spades (+1 -> 100); C, H, D unchanged
        check(indEng.adjustIndependentSuit(SuitObs::Spades, -1), "Right-click restore S");
        auto stSRest = indEng.suitTelemetry();
        checkNear(stSRest.remaining[0], 100.0, 1e-9, "Right-clicking Spades restores Spades to 100");
        checkNear(stSRest.remaining[1], 104.0, 1e-9, "Restoring Spades never alters Clubs");
        checkNear(stSRest.remaining[2], 101.0, 1e-9, "Restoring Spades never alters Hearts");
        checkNear(stSRest.remaining[3], 104.0, 1e-9, "Restoring Spades never alters Diamonds");

        // Mixed with color-only scans (11 Black-only): clicking Spades decrements ONLY Spades by 1, not Clubs
        for (int k = 0; k < 11; ++k) check(indEng.recordIndependentSuit(SuitObs::Black), "Black-only scan");
        auto stBlkBefore = indEng.suitTelemetry();
        check(indEng.adjustIndependentSuit(SuitObs::Spades, 1), "Click S after Black-only scans");
        auto stBlkAfter = indEng.suitTelemetry();
        checkNear(stBlkAfter.remaining[0], stBlkBefore.remaining[0] - 1.0, 1e-9,
                  "Clicking Spades after Black-only scans decrements Spades by exactly 1.0");
        checkNear(stBlkAfter.remaining[1], stBlkBefore.remaining[1], 1e-9,
                  "Clicking Spades after Black-only scans leaves Clubs completely unchanged");

        // Exhausting Spades completely and clicking Spades again never steals from Clubs
        CdEngine exEng(Rules::infinitePreset());
        for (int k = 0; k < 104; ++k) check(exEng.recordIndependentSuit(SuitObs::Spades), "Deplete all 104 S");
        check(!exEng.recordIndependentSuit(SuitObs::Spades), "105th Spade click is a clean no-op");
        auto stEx = exEng.suitTelemetry();
        checkNear(stEx.remaining[0], 0.0, 1e-9, "Exhausted Spades stays at 0");
        checkNear(stEx.remaining[1], 104.0, 1e-9, "Over-clicking exhausted Spades never steals from Clubs");

        // Per-rank 4-suit composition telemetry (13 ranks x [S, C, H, D])
        CdEngine compEng(Rules::infinitePreset()); // 8D -> 8 of each card
        auto stFresh = compEng.suitTelemetry();
        for (int r = R_ACE; r < R_COUNT; ++r) {
            check(stFresh.rankExact[r], "Fresh shoe rankExact is true");
            for (int s = 0; s < 4; ++s) {
                checkNear(stFresh.rankRemaining[r][s], 8.0, 1e-9, "Fresh 8D shoe has 8 of every rank+suit");
            }
        }
        check(compEng.recordCard(R_7, SuitObs::Hearts), "Deal 7H");
        check(compEng.recordCard(R_7, SuitObs::Hearts), "Deal second 7H");
        check(compEng.recordCard(R_ACE, SuitObs::Spades), "Deal AS");
        check(compEng.recordCard(R_K, SuitObs::Black), "Deal color-only Black K");
        check(compEng.recordCard(R_Q, SuitObs::Unknown), "Deal unsuited Q");
        auto stComp = compEng.suitTelemetry();
        check(stComp.rankExact[R_7], "7s remain exact with 4-suit removals");
        checkNear(stComp.rankRemaining[R_7][2], 6.0, 1e-9, "7H remaining drops to 6");
        checkNear(stComp.rankRemaining[R_7][0], 8.0, 1e-9, "7S stays 8");
        checkNear(stComp.rankRemaining[R_ACE][0], 7.0, 1e-9, "AS remaining drops to 7");
        check(!stComp.rankExact[R_K], "Color-only Black K marks rankExact false");
        checkNear(stComp.rankRemaining[R_K][0], 7.5, 1e-9, "Color-only Black K splits evenly on KS");
        checkNear(stComp.rankRemaining[R_K][1], 7.5, 1e-9, "Color-only Black K splits evenly on KC");
        checkNear(stComp.rankRemaining[R_K][2], 8.0, 1e-9, "Color-only Black K leaves KH at 8");
        checkNear(stComp.rankRemaining[R_K][3], 8.0, 1e-9, "Color-only Black K leaves KD at 8");
        check(!stComp.rankExact[R_Q], "Unsuited Q marks rankExact false");
        checkNear(stComp.rankRemaining[R_Q][0], 7.75, 1e-9, "Unsuited Q expects 7.75 per suit");
        for (int r = R_ACE; r < R_COUNT; ++r) {
            double rowSum = stComp.rankRemaining[r][0] + stComp.rankRemaining[r][1] +
                            stComp.rankRemaining[r][2] + stComp.rankRemaining[r][3];
            checkNear(rowSum, static_cast<double>(compEng.deck().remaining[r]), 1e-9,
                      "Per-rank suit remaining always sums to exact deck.remaining[r]");
        }
        check(compEng.undoCard(), "Undo unsuited Q");
        auto stUndo = compEng.suitTelemetry();
        check(stUndo.rankExact[R_Q], "Undoing unsuited Q restores rankExact=true");
        checkNear(stUndo.rankRemaining[R_Q][0], 8.0, 1e-9, "Undoing Q restores 8.0 per suit");
    }

    // -----------------------------------------------------------------------
    // 23. Complete Deviations, Edge-Rule Fixes, Charlie & Conditional Splits
    // -----------------------------------------------------------------------
    {
        // A. RSA (resplitAces=true, hitSplitAces=false): post-split A,A MUST split!
        Rules rRsa = Rules::classicPreset(false, 3);
        rRsa.resplitAces = true;
        rRsa.hitSplitAces = false;
        CdEngine rsaEng(rRsa);
        HandOptions rsaOpts{};
        rsaOpts.isSplitHand = true;
        rsaOpts.splitOriginRank = R_ACE;
        rsaOpts.splitsUsed = 1;
        check(rsaEng.basicStrategyAction({R_ACE, R_ACE}, R_6, rsaOpts) == Action::Split,
              "RSA Basic Strategy splits post-split A,A vs 6 when resplitAces=true & hitSplitAces=false");
        auto evRsa = rsaEng.evaluate({R_ACE, R_ACE}, R_6, rsaOpts);
        check(evRsa.best == Action::Split && evRsa.split > evRsa.stand,
              "RSA evaluate() splits post-split A,A vs 6");

        // B. Post-split A,A Soft 12 when hitSplitAces=true, DAS=true, resplitAces=false
        Rules rHsa = Rules::classicPreset(false, 1);
        rHsa.hitSplitAces = true;
        rHsa.doubleAfterSplit = true;
        rHsa.resplitAces = false;
        CdEngine hsaEng(rHsa);
        hsaEng.recordCard(R_ACE);
        hsaEng.recordCard(R_ACE);
        hsaEng.recordCard(R_6);
        HandOptions hsaOpts{};
        hsaOpts.isSplitHand = true;
        hsaOpts.splitOriginRank = R_ACE;
        hsaOpts.splitsUsed = 1;
        Action bsSoft12 = hsaEng.basicStrategyAction({R_ACE, R_ACE}, R_6, hsaOpts);
        check(bsSoft12 == Action::Hit || bsSoft12 == Action::Double,
              "Post-split Soft 12 (A,A with hitSplitAces & no RSA) has valid Hit/Double Basic Strategy (not None)");
        auto evHsa = hsaEng.evaluate({R_ACE, R_ACE}, R_6, hsaOpts);
        check(evHsa.best == bsSoft12 && !evHsa.isDeviation,
              "Fresh-shoe post-split Soft 12 (A,A) matches exact Basic Strategy with no false deviation");

        // C. Post-split non-resplittable 8,8 gets Hard 16 deviation label (not Pair label)
        CdEngine ps88(Rules::classicPreset(false, 1));
        for (int k = 0; k < 48; ++k) ps88.recordCard(R_5); // push TC positive so 16 vs 10 stands
        for (int k = 0; k < 24; ++k) ps88.recordCard(R_4);
        HandOptions psOpts{};
        psOpts.isSplitHand = true;
        psOpts.splitOriginRank = R_8;
        psOpts.splitsUsed = 1; // maxSplits == 1 -> cannot resplit!
        auto evPs88 = ps88.evaluate({R_8, R_8}, R_10, psOpts);
        check(evPs88.best == Action::Stand && evPs88.isDeviation,
              "High-count post-split non-resplittable 8,8 vs 10 stands as deviation");
        check(evPs88.deviationNote.find("16 vs 10") != std::string::npos,
              "Post-split non-resplittable 8,8 deviation labeled as Hard 16 vs 10 (not Pair)");

        // D. ENHC 6-Card Charlie: dealer BJ still beats 6CC under ENHC, auto-wins 1.0 under Peek
        Rules rEnhc6cc = Rules::infinitePreset();
        rEnhc6cc.europeanNoHoleCard = true;
        CdEngine enhc6Eng(rEnhc6cc);
        CdEngine peek6Eng(Rules::infinitePreset());
        Hand h6c{R_2, R_3, R_3, R_4, R_4, R_4};
        auto evEnhc6 = enhc6Eng.evaluate(h6c, R_ACE);
        auto evPeek6 = peek6Eng.evaluate(h6c, R_ACE);
        checkNear(evPeek6.stand, 1.0, 1e-12, "American Peek 6-Card Charlie vs Ace auto-wins +1.0");
        double pBjFresh = static_cast<double>(4 * 4 * 8) / (52 * 8);
        checkNear(evEnhc6.stand, 1.0 - 2.0 * pBjFresh, 1e-9,
                  "ENHC 6-Card Charlie vs Ace accounts for dealer Blackjack loss (1 - 2*P(BJ))");

        // E. 6-Card Charlie Grid (16 rows incl. 4c S19, 5c 12, 5c 18, 5c S18+) & Active Deviations
        CdEngine infFresh(Rules::infinitePreset());
        auto gFreshInf = infFresh.strategyGrid(false, 0.01, true);
        check(gFreshInf.charlie.size() == 16, "Infinite 6CC grid has all 16 Charlie rows");
        check(gFreshInf.charlieDeviationCount == 0 && gFreshInf.deviationCount == 0,
              "Fresh 8D Infinite Pre-Deal grid has 0 false Charlie or CD-Split deviations");

        CdEngine infNeg(Rules::infinitePreset());
        for (int k = 0; k < 28; ++k) {
            infNeg.recordCard(R_10);
            infNeg.recordCard(R_J);
            infNeg.recordCard(R_Q);
            infNeg.recordCard(R_ACE);
        }
        auto gNegInf = infNeg.strategyGrid(false, 0.01, true);
        check(gNegInf.charlieDeviationCount > 0,
              "Negative-TC Infinite shoe surfaces 6-Card Charlie deviations in charlieDeviationCount");
        bool saw4cS19 = false;
        for (const auto& d : gNegInf.activeDeviations) {
            if (d.hand == "4c S19" && d.category == "charlie") { saw4cS19 = true; break; }
        }
        check(saw4cS19, "4c S19 Charlie deviation appears in activeDeviations with category=='charlie'");

        CdEngine infPos(Rules::infinitePreset());
        for (Rank r : {R_2, R_3, R_4, R_5, R_6}) {
            for (int k = 0; k < 24; ++k) infPos.recordCard(r);
        }
        auto gPosInf = infPos.strategyGrid(false, 0.01, true);
        bool saw5c12 = false;
        for (const auto& d : gPosInf.activeDeviations) {
            if (d.hand == "5c 12" && d.category == "charlie") { saw5c12 = true; break; }
        }
        check(saw5c12, "High-TC 5c 12 Charlie Stand deviation appears in activeDeviations");

        // F. Pre-Deal 2-Card Composition-Dependent (CD) Hand Split Detection
        //    (1) Fresh 1D: canonical 10+2 vs 4 hits while 9+3/8+4/7+5 stand (annotated on 12 vs 4 cell & dev note)
        //    (2) Slightly +TC 1D (remove one 5): canonical 10+6 vs 10 still Hits (== Basic) while 9+7 vs 10
        //        flips to Stand (!= Basic), firing an explicit cd_split active deviation!
        Rules r1d = Rules::classicPreset(false, 1);
        r1d.decks = 1;
        CdEngine cdSplitEng(r1d);
        auto g1dFresh = cdSplitEng.strategyGrid(false, 0.01, true);
        check(g1dFresh.hard[5].cells[2].note.find("CD Split: 9+3") != std::string::npos,
              "Fresh 1D Hard 12 vs 4 annotates CD Split: 9+3 -> S vs canonical 10+2 -> H");
        cdSplitEng.recordCard(R_5);
        auto g1d = cdSplitEng.strategyGrid(false, 0.01, true);
        bool saw97Split = false;
        for (const auto& d : g1d.activeDeviations) {
            if (d.category == "cd_split" && d.hand == "9+7" && d.dealer == "10" && d.cdCode == "S") {
                saw97Split = true;
            }
        }
        check(g1d.cdSplitDeviationCount > 0 && saw97Split,
              "Pre-Deal strategyGrid detects 9+7 vs 10 -> Stand CD hand split while 10+6 vs 10 still Hits");

        // G. Pre-Deal Conditional Insurance Split (INS(0T) when uncond is -EV & SKIP w/ 2T when uncond is +EV)
        // Build N = 302, Tens = 100 -> Pre-Deal denom = 301 -> 3*100 - 301 = -1 (NO uncond),
        // but 0T denom = 299 -> 3*100 - 299 = +1 (TAKE with 0 Tens!)
        CdEngine insCond0(Rules::infinitePreset());
        // Fresh 8D has 416 cards, 128 Tens, 288 non-Tens.
        // Remove 28 Tens (leaving 100) and 86 non-Tens (leaving 202) -> N = 302!
        for (int k = 0; k < 28; ++k) insCond0.recordCard(R_10);
        {
            int remNonT = 86;
            for (int r = R_2; r <= R_9 && remNonT > 0; ++r) {
                int take = std::min(remNonT, 16);
                for (int k = 0; k < take; ++k) insCond0.recordCard(static_cast<Rank>(r));
                remNonT -= take;
            }
        }
        auto gIns0 = insCond0.strategyGrid(false, 0.01, true);
        check(!gIns0.takeInsurance && gIns0.insCondSplit && gIns0.insEv0Tens > 0.0,
              "Pre-Deal T=100, N=302 triggers insCondSplit with +EV 0-Ten Insurance");
        check(!gIns0.activeDeviations.empty() &&
              gIns0.activeDeviations[0].hand == "INS(0T)" &&
              gIns0.activeDeviations[0].category == "ins",
              "Conditional Pre-Deal INS(0T) surfaces first in activeDeviations");

        // Remove 1 more non-Ten? Wait: want N=302, T=101 -> denom=301 -> 3*101-301=+2 (TAKE uncond),
        // while 2T has T=99, denom=299 -> 3*99-299=-2 (SKIP w/ 2 Tens!)
        CdEngine insCond2(Rules::infinitePreset());
        for (int k = 0; k < 27; ++k) insCond2.recordCard(R_10); // 101 Tens left
        {
            int remNonT = 87;
            for (int r = R_2; r <= R_9 && remNonT > 0; ++r) {
                int take = std::min(remNonT, 16);
                for (int k = 0; k < take; ++k) insCond2.recordCard(static_cast<Rank>(r));
                remNonT -= take;
            }
        }
        auto gIns2 = insCond2.strategyGrid(false, 0.01, true);
        check(gIns2.takeInsurance && gIns2.insCondSplit && gIns2.insEv2Tens < 0.0,
              "Pre-Deal T=101, N=302 triggers insCondSplit with -EV 2-Ten Insurance");
        check(!gIns2.activeDeviations.empty() &&
              gIns2.activeDeviations[0].note.find("SKIP w/ 2 Tens") != std::string::npos,
              "Pre-Deal TAKE Insurance annotates [SKIP w/ 2 Tens] when 2T flips negative");

        // H. Exact without-replacement suitTelemetry().pFlush3
        Rules r1Fl = Rules::classicPreset(false, 1);
        r1Fl.decks = 2;
        CdEngine flEng(r1Fl);
        // Leave ONLY 2 Spades of Ace and 2 Hearts of King (N = 4 -> 0 possible 3-card flushes!)
        for (int r = R_ACE; r < R_COUNT; ++r) {
            for (int s = 0; s < 4; ++s) {
                SuitObs so = static_cast<SuitObs>(static_cast<int>(SuitObs::Spades) + s);
                if (r == R_ACE && s == 0) continue; // keep 2 AS
                if (r == R_K && s == 2) continue;   // keep 2 KH
                flEng.recordCard(static_cast<Rank>(r), so);
                flEng.recordCard(static_cast<Rank>(r), so);
            }
        }
        auto stFl0 = flEng.suitTelemetry();
        auto sbFl0 = flEng.sideBets(R_NONE, 0.25);
        checkNear(stFl0.pFlush3, 0.0, 1e-12,
                  "Exact without-replacement pFlush3 == 0.0 for {AS,AS,KH,KH} (fixes old avgP1^3=0.25 bug)");
        checkNear(stFl0.pFlush3, sbFl0.p21Flush + sbFl0.p21StraightFlush + sbFl0.p21SuitedTrips, 1e-12,
                  "suitTelemetry().pFlush3 matches exact 21+3 flush sum to 1e-12");

        // Partial exact 4-suit 8D shoe: pFlush3 matches exact 21+3 flush sum identically
        CdEngine fl8(Rules::infinitePreset());
        for (int k = 0; k < 8; ++k) {
            fl8.recordCard(R_7, SuitObs::Clubs);
            fl8.recordCard(R_8, SuitObs::Hearts);
            fl8.recordCard(R_9, SuitObs::Diamonds);
        }
        auto stFl8 = fl8.suitTelemetry();
        auto sbFl8 = fl8.sideBets(R_NONE, 0.25);
        checkNear(stFl8.pFlush3, sbFl8.p21Flush + sbFl8.p21StraightFlush + sbFl8.p21SuitedTrips, 1e-12,
                  "8D exact 4-suit pFlush3 matches 21+3 Flush+SF+ST identically to 1e-12");
    }

    // -----------------------------------------------------------------------
    // 24. Exact Discrete Log-Utility / CRRA Kelly, Live 6x6 Covariance Matrix
    //     & Joint Multi-Bet Discrete Side-Bet Portfolio Optimizer
    // -----------------------------------------------------------------------
    {
        // A. Live Exact 6x6 Covariance Matrix on Fresh 8D Infinite (verified vs 600k MC!)
        CdEngine freshInf(Rules::infinitePreset());
        BettingConfig stdCfg{5000.0, 0.25, 5.0, 100.0, 0.50, 1, 0,
                             BettingMode::Kelly, SkipPolicy::PlayAll, 1.0, -1.0, 0};
        auto sbFresh = freshInf.sideBets(R_NONE, stdCfg);
        std::cout << std::fixed << std::setprecision(4)
                  << "  [Sec24] Fresh 8D Inf Covs: Main-Bust=" << sbFresh.bustIt.covWithMain
                  << " (rho=" << sbFresh.bustIt.corrWithMain << ")"
                  << " | Pair-21+3=" << sbFresh.covPair21Plus3
                  << " | Hot3-21+3=" << sbFresh.covHot321Plus3
                  << " | Pair-Hot3=" << sbFresh.covPairHot3
                  << " | Main-AP=" << sbFresh.anyPair.covWithMain
                  << " | Main-H3=" << sbFresh.hot3.covWithMain
                  << " | Main-21+3=" << sbFresh.twentyOnePlus3.covWithMain << "\n";

        check(sbFresh.bustIt.covWithMain > 0.80 && sbFresh.bustIt.covWithMain < 0.98,
              "Live exact Cov(Main, BustIt) on fresh 8D Infinite matches MC ~0.883");
        check(sbFresh.bustIt.corrWithMain > 0.22 && sbFresh.bustIt.corrWithMain < 0.28,
              "Live exact Corr(Main, BustIt) on fresh 8D Infinite matches MC ~0.25");
        check(sbFresh.covPair21Plus3 > 2.20 && sbFresh.covPair21Plus3 < 2.38,
              "Live exact Cov(AnyPair, 21+3) matches analytical ~2.286");
        check(sbFresh.covHot321Plus3 > 1.80 && sbFresh.covHot321Plus3 < 1.98,
              "Live exact Cov(Hot3, 21+3) matches analytical ~1.891");
        check(sbFresh.covPairHot3 > 0.18 && sbFresh.covPairHot3 < 0.26,
              "Live exact Cov(AnyPair, Hot3) matches analytical ~0.217");
        check(sbFresh.anyPair.covWithMain > 0.08 && sbFresh.anyPair.covWithMain < 0.18,
              "Live exact Cov(Main, AnyPair) matches MC ~0.122");
        check(sbFresh.hot3.covWithMain > 0.05 && sbFresh.hot3.covWithMain < 0.15,
              "Live exact Cov(Main, Hot3) matches MC ~0.091");
        check(sbFresh.twentyOnePlus3.covWithMain > 0.04 && sbFresh.twentyOnePlus3.covWithMain < 0.15,
              "Live exact Cov(Main, 21+3) matches MC ~0.087");

        // Fresh 8D: all side bets SKIP with recommendedBet == 0 and positive live minEdgeToBet
        check(!sbFresh.anyRecommended && sbFresh.totalRecommendedBet == 0.0,
              "Fresh 8D Infinite recommends €0 side bets");
        check(sbFresh.bustIt.signal == "SKIP" && sbFresh.bustIt.minEdgeToBet > 0.0,
              "Fresh 8D Bust It signal is SKIP with positive live minEdgeToBet hurdle");

        // B. Brute-force 1e-12 exactness of pairwise covariances on a 12-card exact 4-suit deck
        Rules rSmall = Rules::infinitePreset();
        rSmall.decks = 1;
        CdEngine smallEng(rSmall);
        struct Crd { Rank r; int s; };
        std::vector<Crd> keep = {
            {R_7, 0}, {R_7, 0}, // wait: 1D has max 1 per suit, pick 12 distinct 1D cards!
        };
        keep = {
            {R_ACE, 0}, {R_ACE, 1}, {R_7, 0}, {R_7, 1}, {R_7, 2},
            {R_8, 0},   {R_9, 0},   {R_10, 0}, {R_10, 2}, {R_J, 0}, {R_Q, 0}, {R_K, 3}
        };
        for (int r = R_ACE; r < R_COUNT; ++r) {
            for (int s = 0; s < 4; ++s) {
                bool inKeep = false;
                for (const auto& c : keep) if (c.r == r && c.s == s) { inKeep = true; break; }
                if (!inKeep) smallEng.recordCard(static_cast<Rank>(r),
                                                 static_cast<SuitObs>(static_cast<int>(SuitObs::Spades) + s));
            }
        }
        auto sbSmall = smallEng.sideBets(R_NONE, stdCfg);
        auto isStr3 = [](Rank a, Rank b, Rank c) {
            int r[3] = {static_cast<int>(a), static_cast<int>(b), static_cast<int>(c)};
            std::sort(r, r + 3);
            if (r[0] == 1 && r[1] == 12 && r[2] == 13) return true;
            return (r[1] == r[0] + 1) && (r[2] == r[1] + 1);
        };
        double sAp = 0, sH3 = 0, s21 = 0, sAp21 = 0, sH321 = 0, sApH3 = 0;
        int nDeals = 0;
        // Enumerate all ordered (P1, P2, U) with P1 < P2 index
        for (size_t i = 0; i < keep.size(); ++i) {
            for (size_t j = i + 1; j < keep.size(); ++j) {
                for (size_t k = 0; k < keep.size(); ++k) {
                    if (k == i || k == j) continue;
                    ++nDeals;
                    const auto& P1 = keep[i]; const auto& P2 = keep[j]; const auto& U = keep[k];
                    double xAp = -1.0;
                    if (P1.r == P2.r) xAp = (P1.s == P2.s) ? 25.0 : 8.0;
                    bool fl = (P1.s == P2.s && P2.s == U.s);
                    bool tr = (P1.r == P2.r && P2.r == U.r);
                    bool st = (!tr && P1.r != P2.r && P2.r != U.r && P1.r != U.r && isStr3(P1.r, P2.r, U.r));
                    double x21 = -1.0;
                    if (tr) x21 = fl ? 100.0 : 30.0;
                    else if (st) x21 = fl ? 40.0 : 10.0;
                    else if (fl) x21 = 5.0;
                    double xH3 = -1.0;
                    if (P1.r == R_7 && P2.r == R_7 && U.r == R_7) xH3 = 100.0;
                    else {
                        int tot = handTotal({P1.r, P2.r, U.r}).total;
                        if (tot == 21) xH3 = fl ? 20.0 : 4.0;
                        else if (tot == 20) xH3 = 2.0;
                        else if (tot == 19) xH3 = 1.0;
                    }
                    sAp += xAp; sH3 += xH3; s21 += x21;
                    sAp21 += xAp * x21; sH321 += xH3 * x21; sApH3 += xAp * xH3;
                }
            }
        }
        sAp /= nDeals; sH3 /= nDeals; s21 /= nDeals;
        checkNear(sbSmall.covPair21Plus3, sAp21 / nDeals - sAp * s21, 1e-12,
                  "Exact Cov(AnyPair, 21+3) matches brute-force ordered deals to 1e-12");
        checkNear(sbSmall.covHot321Plus3, sH321 / nDeals - sH3 * s21, 1e-12,
                  "Exact Cov(Hot3, 21+3) matches brute-force ordered deals to 1e-12");
        checkNear(sbSmall.covPairHot3, sApH3 / nDeals - sAp * sH3, 1e-12,
                  "Exact Cov(AnyPair, Hot3) matches brute-force ordered deals to 1e-12");

        // C. Exact Discrete Log-Utility Full Kelly Verification (G'(f*) == 0 to 1e-10 & > 1.5x Quad Kelly on Bust It)
        CdEngine bustHigh(Rules::infinitePreset());
        for (Rank r : {R_ACE, R_7, R_8, R_9}) {
            for (int k = 0; k < 28; ++k) bustHigh.recordCard(r);
        }
        auto sbBH = bustHigh.sideBets(R_NONE, stdCfg);
        check(sbBH.bustIt.profitable && sbBH.bustIt.exactFullKelly > 0.0,
              "High Bust It shoe has positive exactFullKelly");
        check(sbBH.bustIt.exactFullKelly > 1.5 * sbBH.bustIt.quadFullKelly,
              "Exact discrete log-utility Kelly > 1.5x quadratic EV/Var on skewed 250:1 Bust It");
        {
            double f = sbBH.bustIt.exactFullKelly;
            double pLoss = 1.0 - sbBH.bustProbPush - sbBH.bustProb3c - sbBH.bustProb4c -
                           sbBH.bustProb5c - sbBH.bustProb6c - sbBH.bustProb7c - sbBH.bustProb8Plus;
            double g1 = pLoss * (-1.0 / (1.0 - f))
                      + sbBH.bustProb3c * (1.0 / (1.0 + 1.0 * f))
                      + sbBH.bustProb4c * (2.0 / (1.0 + 2.0 * f))
                      + sbBH.bustProb5c * (9.0 / (1.0 + 9.0 * f))
                      + sbBH.bustProb6c * (50.0 / (1.0 + 50.0 * f))
                      + sbBH.bustProb7c * (100.0 / (1.0 + 100.0 * f))
                      + sbBH.bustProb8Plus * (250.0 / (1.0 + 250.0 * f));
            checkNear(g1, 0.0, 1e-10, "Bust It exactFullKelly satisfies G'(f*) == 0 to 1e-10");
        }

        // D. HOLD vs BET, custom sideBetMin / sideBetMax, maxSafeBet & Betting/SideBet panel agreement
        BettingConfig holdCfg{100.0, 0.25, 5.0, 25.0, 0.50, 1, 0,
                              BettingMode::Kelly, SkipPolicy::PlayAll, 1.0, -1.0, 0};
        holdCfg.sideBetMin = 5.0;  // €5 min chip on €100 BR (Quarter Kelly) -> overbets growth ceiling!
        holdCfg.sideBetMax = 25.0;
        auto sbHold = bustHigh.sideBets(R_NONE, holdCfg);
        check(sbHold.bustIt.profitable && sbHold.bustIt.signal == "HOLD" &&
              sbHold.bustIt.recommendedBet == 0.0 && sbHold.bustIt.ev < sbHold.bustIt.minEdgeToBet,
              "€5 min side-bet chip on €100 Quarter-Kelly BR triggers HOLD (ev < minEdgeToBet)");

        BettingConfig betCfg{5000.0, 0.50, 5.0, 100.0, 0.50, 1, 0,
                             BettingMode::Kelly, SkipPolicy::PlayAll, 1.0, -1.0, 0};
        betCfg.combineBustIt = true;
        betCfg.sideBetMin = 1.0;
        betCfg.sideBetMax = 25.0;
        auto pmAgree = bustHigh.preRoundMetrics(betCfg);
        auto sbAgree = bustHigh.sideBets(R_NONE, betCfg, &pmAgree);
        check(sbAgree.bustIt.signal == "BET" && sbAgree.bustIt.recommendedBet >= 1.0 &&
              sbAgree.bustIt.recommendedBet <= 25.0 &&
              sbAgree.bustIt.recommendedBet < sbAgree.bustIt.maxSafeBet &&
              sbAgree.bustIt.logGrowthGain > 0.0,
              "Well-funded shoe produces BET within [sideBetMin, sideBetMax] and < maxSafeBet");
        checkNear(pmAgree.bustItRecBet, sbAgree.bustIt.recommendedBet, 1e-9,
                  "preRoundMetrics().bustItRecBet matches sideBets().bustIt.recommendedBet identically");

        // E. Simultaneous Multi-Side-Bet Joint Portfolio & Cross-Bet Correlation Trimming (AnyPair + 21+3 + Hot3)
        CdEngine multiSb(Rules::infinitePreset());
        // Heavy Spade + 7/A concentration: deal C, H, D of non-7/A ranks to make BOTH 21+3 & Hot 3 (and AnyPair) +EV!
        for (Rank r : {R_2, R_3, R_4, R_5, R_6, R_8, R_9, R_J, R_Q, R_K}) {
            for (int k = 0; k < 7; ++k) {
                multiSb.recordCard(r, SuitObs::Clubs);
                multiSb.recordCard(r, SuitObs::Hearts);
                multiSb.recordCard(r, SuitObs::Diamonds);
            }
        }
        // Also deal C/H/D of 7s & Aces so remaining 7s & Aces are Spade-rich!
        for (int k = 0; k < 5; ++k) {
            multiSb.recordCard(R_7, SuitObs::Clubs);
            multiSb.recordCard(R_7, SuitObs::Hearts);
            multiSb.recordCard(R_7, SuitObs::Diamonds);
            multiSb.recordCard(R_ACE, SuitObs::Clubs);
            multiSb.recordCard(R_ACE, SuitObs::Hearts);
            multiSb.recordCard(R_ACE, SuitObs::Diamonds);
        }
        BettingConfig multiCfg{5000.0, 0.25, 5.0, 200.0, 0.50, 1, 0,
                               BettingMode::Kelly, SkipPolicy::PlayAll, 1.0, -1.0, 0};
        auto sbMulti = multiSb.sideBets(R_NONE, multiCfg);
        int nRec = (sbMulti.anyPair.recommendedBet > 0 ? 1 : 0) +
                   (sbMulti.hot3.recommendedBet > 0 ? 1 : 0) +
                   (sbMulti.twentyOnePlus3.recommendedBet > 0 ? 1 : 0) +
                   (sbMulti.bustIt.recommendedBet > 0 ? 1 : 0);
        std::cout << std::fixed << std::setprecision(2)
                  << "  [Sec24] Multi-SB Portfolio: AP=" << sbMulti.anyPair.ev * 100 << "% (€" << sbMulti.anyPair.recommendedBet << ")"
                  << " | H3=" << sbMulti.hot3.ev * 100 << "% (€" << sbMulti.hot3.recommendedBet << ")"
                  << " | 21+3=" << sbMulti.twentyOnePlus3.ev * 100 << "% (€" << sbMulti.twentyOnePlus3.recommendedBet << ")"
                  << " | TotalSB=€" << sbMulti.totalRecommendedBet
                  << " | NetEV=€" << sbMulti.combinedRoundEv << " | SD=€" << sbMulti.combinedRoundSd << "\n";
        check(nRec >= 2 && sbMulti.anyRecommended,
              "Simultaneous multi-+EV shoe recommends >= 2 side bets in joint CRRA portfolio");
        checkNear(sbMulti.totalRecommendedBet,
                  sbMulti.anyPair.recommendedBet + sbMulti.hot3.recommendedBet +
                  sbMulti.twentyOnePlus3.recommendedBet + sbMulti.bustIt.recommendedBet, 1e-9,
                  "totalRecommendedBet equals exact sum of recommended side-bet stakes");
        check(sbMulti.jointLogGrowthGain > 0.0 && sbMulti.combinedRoundSd > 0.0,
              "Joint multi-bet portfolio reports positive jointLogGrowthGain and combinedRoundSd");

        // Verify 21+3 exactFullKelly root G'(f*) == 0 to 1e-10
        {
            double f = sbMulti.twentyOnePlus3.exactFullKelly;
            check(f > 0.0, "21+3 exactFullKelly > 0 on Spade-enriched shoe");
            double pL = 1.0 - sbMulti.twentyOnePlus3.winProb;
            double g1 = pL * (-1.0 / (1.0 - f))
                      + sbMulti.p21Flush * (5.0 / (1.0 + 5.0 * f))
                      + sbMulti.p21Straight * (10.0 / (1.0 + 10.0 * f))
                      + sbMulti.p21Trips * (30.0 / (1.0 + 30.0 * f))
                      + sbMulti.p21StraightFlush * (40.0 / (1.0 + 40.0 * f))
                      + sbMulti.p21SuitedTrips * (100.0 / (1.0 + 100.0 * f));
            checkNear(g1, 0.0, 1e-10, "21+3 exactFullKelly satisfies G'(f*) == 0 to 1e-10");
        }

        // F. Exact SKIP HAND Snipe Criterion: rejects snipe when €5 main drag > side-bet gain,
        //    accepts snipe when €1 main + side-bet is net +EV AND positive CRRA growth!
        // Use bustHigh (main edge is strongly -EV ~ -2.8%, Bust It EV ~ +8-10%)
        BettingConfig dragSkip{200.0, 0.25, 25.0, 100.0, 0.50, 1, 0,
                               BettingMode::Kelly, SkipPolicy::OneInTwo, 1.0, -1.0, 0};
        dragSkip.sideBetMin = 1.0;
        dragSkip.sideBetMax = 5.0; // capped at €5 SB vs €25 -EV main drag -> net -EV!
        auto sbNoSnipe = bustHigh.sideBets(R_NONE, dragSkip);
        check(!sbNoSnipe.overrideSkip && !sbNoSnipe.anyRecommended && sbNoSnipe.bustIt.signal == "HOLD",
              "Exact snipe rejects SKIP override when €25 -EV main drag exceeds capped €5 side-bet gain");

        BettingConfig goodSnipe{300.0, 0.50, 1.0, 25.0, 0.50, 1, 0,
                                BettingMode::Kelly, SkipPolicy::OneInTwo, 1.0, -1.0, 0};
        goodSnipe.sideBetMin = 1.0;
        goodSnipe.sideBetMax = 10.0;
        auto sbDoSnipe = bustHigh.sideBets(R_NONE, goodSnipe);
        check(sbDoSnipe.overrideSkip && sbDoSnipe.anyRecommended &&
              sbDoSnipe.bustIt.signal == "SNIPE" &&
              sbDoSnipe.combinedRoundEv > 0.0 && sbDoSnipe.jointLogGrowthGain > 0.0,
              "Exact snipe accepts SKIP override when €1 main + Bust It yields net +EV and positive CRRA growth");
    }

    // =========================================================================
    // 25. Evolution Power Blackjack (44-card 8D, 2x/3x/4x incl. DAS, CD Deviations)
    // =========================================================================
    {
        std::cout << "\n[25] Evolution Power Blackjack (8D No 9s/10s, 2x/3x/4x & CD Deviations)\n";
        CdEngine pwr(Rules::powerPreset());
        BettingConfig cfg{5000.0, 0.25, 5.0, 100.0, 0.50, 1, 0};

        // A. 44-card deck structure, 0-sum balanced count, and R_9/R_10 rejection
        check(pwr.deck().totalRemaining() == 352, "Power BJ fresh 8D shoe has 352 cards (44/deck)");
        check(pwr.deck().remaining[R_9] == 0 && pwr.deck().remaining[R_10] == 0,
              "Power BJ fresh shoe has zero 9s and zero 10s");
        check(pwr.deck().remaining[R_J] == 32 && pwr.deck().remaining[R_Q] == 32 &&
              pwr.deck().remaining[R_K] == 32,
              "Power BJ retains 32 Jacks, 32 Queens, and 32 Kings (96 ten-value cards)");
        check(!pwr.recordCard(R_9) && !pwr.recordCard(R_10),
              "Power BJ rejects recording R_9 and R_10");
        check(pwr.runningCount() == 0 && std::abs(pwr.decksRemaining() - 8.0) < 1e-9,
              "Power BJ fresh shoe has RC == 0 and decksRemaining == 8.0 (44c/deck)");
        {
            int sumTag = 0;
            for (int r = R_ACE; r < R_COUNT; ++r) {
                sumTag += pwr.deck().remaining[r] * hiLoTag(static_cast<Rank>(r), true);
            }
            check(sumTag == 0, "Power BJ 44-card Hi-Lo tags (with 8 = -1) are strictly 0-sum balanced");
        }

        // B. Published Evolution Power Blackjack fresh-shoe RTP (~98.80%, edge ~ -1.20%)
        auto pmPwr = pwr.preRoundMetrics(cfg);
        std::cout << std::fixed << std::setprecision(4)
                  << "  [Sec25] Power BJ Fresh 8D Base Edge: " << pmPwr.edge * 100.0
                  << "% (RTP " << (1.0 + pmPwr.edge) * 100.0 << "%)\n";
        check(pmPwr.edge > -0.0130 && pmPwr.edge < -0.0110,
              "Power BJ fresh 8D optimal edge matches published ~ -1.20% (98.80% RTP)");

        // B2. Published Evolution Power Blackjack 44-card side-bet RTPs (lowered paytables prevent +EV default!)
        {
            auto sbPwr = pwr.sideBets(R_NONE, 0.25);
            check(!sbPwr.anySideBetProfitable && !sbPwr.anyPair.profitable &&
                  !sbPwr.twentyOnePlus3.profitable && !sbPwr.hot3.profitable && !sbPwr.bustIt.profitable,
                  "Power BJ fresh 8D shoe has zero +EV side bets using Evolution's adjusted 44-card paytables");
            checkNear(sbPwr.anyPair.ev,        -0.034188, 0.0005, "Power BJ Any Pair (20:1 / 7:1) EV = -3.42% (96.58% RTP)");
            checkNear(sbPwr.twentyOnePlus3.ev, -0.039072, 0.0005, "Power BJ 21+3 (100/35/25/8/5) EV = -3.91% (96.09% RTP)");
            checkNear(sbPwr.hot3.ev,           -0.037944, 0.0005, "Power BJ Hot 3 (100/20/4/2/1) EV = -3.79% (96.21% RTP)");
            checkNear(sbPwr.bustIt.ev,         -0.052893, 0.0005, "Power BJ Bust It (250/100/25/8/2/1 w/ Push) EV = -5.29% (94.71% RTP)");
        }

        // C. Exact 2x / 3x / 4x EV & Variance scaling on positive-EV 1-card draw (Hard 11 vs 6)
        auto ev11v6 = pwr.evaluate({R_6, R_5}, R_6);
        check(ev11v6.dbl > 0.0 && ev11v6.best == Action::Quadruple,
              "Hard 11 vs 6 in Power BJ selects Quadruple (4x) under EV-maximization");
        checkNear(ev11v6.triple, 1.5 * ev11v6.dbl, 1e-10,
                  "Power BJ Triple EV == 1.5 * Double EV (3 * mu_1)");
        checkNear(ev11v6.quadruple, 2.0 * ev11v6.dbl, 1e-10,
                  "Power BJ Quadruple EV == 2.0 * Double EV (4 * mu_1)");
        checkNear(ev11v6.tripleVar, 2.25 * ev11v6.dblVar, 1e-10,
                  "Power BJ Triple Variance == (3/2)^2 * Double Variance (9 * v_1)");
        checkNear(ev11v6.quadrupleVar, 4.0 * ev11v6.dblVar, 1e-10,
                  "Power BJ Quadruple Variance == 4 * Double Variance (16 * v_1)");

        // D. Negative 1-card draw (mu_1 < 0): exact ordering 0 > mu_1 >= 2x > 3x > 4x and Hit >= mu_1 > 2x
        {
            auto evNeg = pwr.evaluate({R_8, R_4}, R_K); // Hard 12 vs K: mu_1 < 0
            double mu1Neg = 0.5 * evNeg.dbl;
            check(mu1Neg < 0.0 && evNeg.dbl > evNeg.triple && evNeg.triple > evNeg.quadruple,
                  "Negative 1-card EV (mu_1 < 0) strictly orders Double (2x) > Triple (3x) > Quadruple (4x)");
            check(evNeg.hit >= mu1Neg - 1e-12 && evNeg.hit > evNeg.dbl && evNeg.best == Action::Hit,
                  "Since Hit >= mu_1 > 2*mu_1 whenever mu_1 < 0, EV-max selects Hit over 2x/3x/4x");
        }

        // E. Risk-Averse smooth step-down from 4x -> 3x -> 2x as riskBetFraction increases
        {
            auto evBase = pwr.evaluate({R_6, R_5}, R_6); // Hard 11 vs 6: mu_1 > 0, Hit == 1-card Stand
            double mu1 = 0.5 * evBase.dbl;
            double v1  = 0.25 * evBase.dblVar;
            check(mu1 > 0.0 && evBase.best == Action::Quadruple, "Hard 11 vs 6 has mu1 > 0 and EV-max 4x");
            // Continuous peak M* = mu1 / (r * v1):
            //   r = mu1/(3*v1) -> CE(3)=1.5*mu1 > CE(4)=CE(2)=1.333*mu1 > CE(Hit)=0.833*mu1
            //   r = mu1/(2*v1) -> CE(2)=1.0*mu1 > CE(3)=CE(Hit)=0.75*mu1 > CE(4)=0
            HandOptions ra3{};
            ra3.riskAverse = true;
            ra3.riskBetFraction = mu1 / (3.0 * v1);
            auto evRa3 = pwr.evaluate({R_6, R_5}, R_6, ra3);
            check(evRa3.best == Action::Triple && evRa3.evMaxBest == Action::Quadruple && evRa3.isRiskAverseDeviation,
                  "Risk-Averse Power BJ smoothly steps down from 4x Quadruple to 3x Triple at M* = 3");

            HandOptions ra2{};
            ra2.riskAverse = true;
            ra2.riskBetFraction = mu1 / (2.0 * v1);
            auto evRa2 = pwr.evaluate({R_6, R_5}, R_6, ra2);
            check(evRa2.best == Action::Double && evRa2.evMaxBest == Action::Quadruple && evRa2.isRiskAverseDeviation,
                  "Risk-Averse Power BJ smoothly steps down from 4x Quadruple to 2x Double at M* = 2");
        }

        // F. Post-split 4x Quadruple (DAS) & Strategy Grid impossible-9 cells + live CD Deviations
        {
            Rules noMult = Rules::powerPreset();
            noMult.tripleQuadruple = false;
            CdEngine pwr2xOnly(noMult);
            auto sp4x = pwr.evaluate({R_8, R_8}, R_6);
            auto sp2x = pwr2xOnly.evaluate({R_8, R_8}, R_6);
            check(sp4x.split > sp2x.split + 0.05,
                  "Post-split 4x Quadruple (DAS) strictly boosts 8,8 vs 6 Split EV over 2x-only DAS");

            auto gridFresh = pwr.strategyGrid(false, 0.01, true);
            // On a fresh 8D Power BJ shoe, Total-Dependent Basic Strategy for Hard 10 vs 8 is Hit (H),
            // while canonical 6+4 vs 8 (removing two low cards 6 & 4 and zero 8s) is a genuine fresh-shoe
            // Composition-Dependent 4x play (+0.14% EV) with CD Split 8+2 -> H; all other 299 cells == 0 devs!
            check(gridFresh.deviationCount == 1 &&
                  gridFresh.activeDeviations.size() == 1 &&
                  gridFresh.activeDeviations[0].hand == "10" &&
                  gridFresh.activeDeviations[0].dealer == "8" &&
                  gridFresh.activeDeviations[0].basicCode == "H" &&
                  gridFresh.activeDeviations[0].cdCode == "4x",
                  "Fresh Power BJ Pre-Deal grid matches TD Basic Strategy on 299/300 cells and detects exact 6+4 vs 8+2 CD split on 10 vs 8");
            // Column index 7 is dealer '9'; pair row "9,9" and soft row "A,9" must be "—"
            check(gridFresh.hard[0].cells[7].code == "—", "Power BJ Strategy Grid marks dealer 9 column as '—'");
            bool checkedA9 = false, checked99 = false;
            for (const auto& row : gridFresh.soft) {
                if (row.label == "A,9") {
                    checkedA9 = true;
                    check(row.cells[0].code == "—", "Power BJ Strategy Grid marks impossible A,9 row as '—'");
                } else if (row.label == "A,8") {
                    check(row.cells[0].code != "—", "Power BJ Strategy Grid evaluates valid A,8 row");
                }
            }
            for (const auto& row : gridFresh.pairs) {
                if (row.label == "9,9") {
                    checked99 = true;
                    check(row.cells[0].code == "—", "Power BJ Strategy Grid marks impossible 9,9 row as '—'");
                }
            }
            check(checkedA9 && checked99, "Found A,9 and 9,9 rows in Power BJ Strategy Grid");

            // Verify Post-Deal grid matches evaluate() 100% across all valid Power BJ cells
            {
                auto gPost = pwr.strategyGrid(false, 0.01, false);
                static const Rank colsP[10] = {R_2, R_3, R_4, R_5, R_6, R_7, R_8, R_9, R_K, R_ACE};
                static const std::pair<Rank, Rank> hDefs[12] = {
                    {R_2, R_5}, {R_6, R_2}, {R_7, R_2}, {R_6, R_4},
                    {R_6, R_5}, {R_K, R_2}, {R_K, R_3}, {R_K, R_4},
                    {R_K, R_5}, {R_K, R_6}, {R_K, R_7}, {R_K, R_8}
                };
                int mism = 0;
                for (int i = 0; i < 12; ++i) {
                    for (int c = 0; c < 10; ++c) {
                        if (c == 7) continue; // dealer 9 impossible
                        if (pwr.evaluate({hDefs[i].first, hDefs[i].second}, colsP[c]).best != gPost.hard[i].cells[c].best) ++mism;
                    }
                }
                check(mism == 0, "Power BJ Post-Deal Strategy Grid matches evaluate() 100%");
            }

            // High-count Power BJ shoe triggers live 4x / Stand / Insurance CD deviations
            CdEngine pwrHot(Rules::powerPreset());
            for (Rank low : {R_2, R_3, R_4, R_5, R_6}) {
                for (int k = 0; k < 22; ++k) pwrHot.recordCard(low);
            }
            auto pmHot = pwrHot.preRoundMetrics(cfg);
            auto gridHot = pwrHot.strategyGrid(false, 0.01, false);
            check(pwrHot.runningCount() == 110 && pmHot.edge > 0.02,
                  "High-count Power BJ shoe achieves strong +EV player edge (> +2%)");
            check(gridHot.deviationCount > 5 && gridHot.takeInsurance,
                  "High-count Power BJ shoe triggers live CD strategy deviations and +EV Insurance");
        }
    }

    // =========================================================================
    // 26. Evolution & Vegas Free Bet Blackjack (Push 22, Free Dbl/Split, Free-Hand CD)
    // =========================================================================
    {
        std::cout << "\n[26] Evolution & Vegas Free Bet Blackjack (Push 22, Free Dbl/Split & Free-Hand CD)\n";
        CdEngine fbEvo(Rules::freeBetPreset(true));   // Evolution: 8D, S17, Push 22, 6CC, Free Dbl 9-11 only, Free Split A-9 only
        CdEngine fbVeg(Rules::freeBetPreset(false));  // Vegas Geoff Hall: 8D, H17, Push 22, no 6CC, Paid Dbl others, Paid Split 10s
        BettingConfig cfg{5000.0, 0.25, 5.0, 100.0, 0.50, 1, 0};

        // A. Published fresh-shoe RTPs: Evolution S17 (~98.45%, edge ~ -1.55%) & Vegas H17 (~98.96%, edge ~ -1.04%)
        auto pmEvo = fbEvo.preRoundMetrics(cfg);
        auto pmVeg = fbVeg.preRoundMetrics(cfg);
        std::cout << std::fixed << std::setprecision(4)
                  << "  [Sec26] Free Bet Evo S17 Edge: " << pmEvo.edge * 100.0 << "% (RTP " << (1.0 + pmEvo.edge) * 100.0 << "%)"
                  << " | Vegas H17 Edge: " << pmVeg.edge * 100.0 << "% (RTP " << (1.0 + pmVeg.edge) * 100.0 << "%)\n";
        check(pmEvo.edge > -0.0170 && pmEvo.edge < -0.0140,
              "Evolution Free Bet Blackjack fresh 8D edge matches published ~ -1.55% (98.45% RTP)");
        check(pmVeg.edge > -0.0115 && pmVeg.edge < -0.0095,
              "Vegas H17 Free Bet Blackjack fresh 8D edge matches Geoff Hall published ~ -1.04% (98.96% RTP)");

        // B. Exact Push 22 behavior: standing 20 pushes dealer 22 (lower EV than non-Push-22), while 6CC auto-wins 1:1
        {
            CdEngine infStd(Rules::infinitePreset());
            auto st20Fb  = fbEvo.evaluate({R_K, R_Q}, R_6);
            auto st20Std = infStd.evaluate({R_K, R_Q}, R_6);
            check(st20Fb.stand < st20Std.stand - 0.05,
                  "Dealer 22 Push lowers Stand 20 vs 6 EV by exact P(dealer = 22 | up = 6)");

            auto charlie6 = fbEvo.evaluate({R_2, R_2, R_3, R_3, R_4, R_5}, R_K);
            checkNear(charlie6.bestEv, 1.0, 1e-12,
                      "6-Card Charlie in Evolution Free Bet Blackjack still auto-wins +1.0 unaffected by Push 22");
        }

        // C. Free Double (+2 / 0 / -1 on Real Hand, +2 / 0 / 0 on Free Hand) & Evolution paid-double restriction
        {
            auto fd9v7 = fbEvo.evaluate({R_5, R_4}, R_7);
            check(fd9v7.isFreeDouble && fd9v7.best == Action::Double,
                  "Free Bet BJ: Hard 9 vs 7 is a Free Double and optimal (unlike standard BJ Hit)");

            HandOptions freeOpt{};
            freeOpt.isSplitHand = true;
            freeOpt.isFreeHand = true;
            freeOpt.splitOriginRank = R_5;
            freeOpt.splitsUsed = 1;
            auto fdFreeEvo = fbEvo.evaluate({R_5, R_4}, R_K, freeOpt);
            auto fdFreeVeg = fbVeg.evaluate({R_5, R_4}, R_K, freeOpt);
            check(!std::isfinite(fdFreeEvo.dbl),
                  "Evolution Free Bet (NDAS) disables doubling after split");
            check(fdFreeVeg.isFreeHand && fdFreeVeg.isFreeDouble && fdFreeVeg.dbl >= 0.0 &&
                  fdFreeVeg.best == Action::Double,
                  "Vegas Free Bet (DAS) Post-Free-Split Free Hand on Hard 9 vs 10 gets Free Double (+2/0/0)");

            // Soft 18 (A,7) vs 6: doubling blocked on Evolution strict preset, allowed as Paid Double on Vegas preset
            auto s18Evo = fbEvo.evaluate({R_ACE, R_7}, R_6);
            auto s18Veg = fbVeg.evaluate({R_ACE, R_7}, R_6);
            check(!std::isfinite(s18Evo.dbl) && !s18Evo.isFreeDouble,
                  "Evolution Free Bet restricts doubling on Soft 18 (only Hard 9/10/11 can double)");
            check(std::isfinite(s18Veg.dbl) && !s18Veg.isFreeDouble && s18Veg.best == Action::Double,
                  "Vegas Free Bet allows Paid Double on Soft 18 vs 6");
        }

        // D. Free Split (1 Real + 1 Free hand, non-10 pairs) & 10,10 restriction vs Vegas Paid Split
        {
            auto sp55 = fbEvo.evaluate({R_5, R_5}, R_6);
            // Note: on 5,5 vs 6, Free Double on Hard 10 vs Free Split on 5,5 are both evaluated; Free Double wins!
            check(sp55.isFreeDouble && sp55.isFreeSplit && sp55.best == Action::Double && sp55.dbl > sp55.split,
                  "Free Bet 5,5 vs 6 evaluates BOTH Free Double and Free Split and chooses Free Double");

            auto sp99v7 = fbEvo.evaluate({R_9, R_9}, R_7);
            check(sp99v7.isFreeSplit && sp99v7.best == Action::Split,
                  "Free Bet 9,9 vs 7 chooses Free Split (unlike standard BJ Stand on 18)");

            auto spTT_Evo = fbEvo.evaluate({R_K, R_K}, R_6);
            auto spTT_Veg = fbVeg.evaluate({R_K, R_K}, R_6);
            check(!std::isfinite(spTT_Evo.split), "Evolution Free Bet blocks splitting 10,10");
            check(std::isfinite(spTT_Veg.split) && !spTT_Veg.isFreeSplit && spTT_Veg.best == Action::Stand,
                  "Vegas Free Bet evaluates 10,10 as Paid Split (and Stands on fresh shoe)");
        }

        // E. Post-Free-Split Free-Hand Strategy (0 loss on bust!) & Live Free-Hand Strategy Grid + Deviations
        {
            HandOptions realSplitOpt{};
            realSplitOpt.isSplitHand = true;
            realSplitOpt.isFreeHand = false;
            realSplitOpt.splitOriginRank = R_8;
            realSplitOpt.splitsUsed = 1;

            HandOptions freeSplitOpt = realSplitOpt;
            freeSplitOpt.isFreeHand = true;

            // Push-22 Real-Hand shift vs Standard BJ, plus Free-Hand (0 loss on bust!) vs Real-Hand shifts:
            //   - Hard 12 (8+4) vs 4 & Hard 14 (8+6) vs 2: Push 22 shifts even Real Hand to Hit (vs Stand in standard BJ)
            //   - Hard 17 (K+7) vs Dealer 8: Real hand Stands (-0.44), Free hand Hits (+0.205 > +0.185; 0 bust penalty)!
            //   - Soft 18 (A+7) vs Dealer 8: Real hand Stands (+0.046), Free hand Hits (+0.393 > +0.313)!
            CdEngine infStd2(Rules::infinitePreset());
            check(infStd2.evaluate({R_8, R_4}, R_4).best == Action::Stand &&
                  fbEvo.evaluate({R_8, R_4}, R_4).best == Action::Hit,
                  "Dealer 22 Push shifts Real-Hand Basic Strategy on Hard 12 vs 4 from Stand to Hit");

            auto real17v8 = fbEvo.evaluate({R_K, R_7}, R_8, realSplitOpt);
            auto free17v8 = fbEvo.evaluate({R_K, R_7}, R_8, freeSplitOpt);
            check(real17v8.best == Action::Stand && free17v8.best == Action::Hit &&
                  free17v8.hit > free17v8.stand && free17v8.stand > 0.0,
                  "Post-Free-Split Free Hand hits Hard 17 vs 8 (0 bust penalty; 18..21 needed to beat pat dealer)");

            auto realS18v8 = fbEvo.evaluate({R_ACE, R_7}, R_8, realSplitOpt);
            auto freeS18v8 = fbEvo.evaluate({R_ACE, R_7}, R_8, freeSplitOpt);
            check(realS18v8.best == Action::Stand && freeS18v8.best == Action::Hit,
                  "Post-Free-Split Free Hand hits Soft 18 vs 8 while Real Hand stands");

            auto gridFbFresh = fbEvo.strategyGrid(false, 0.01, true);
            check(gridFbFresh.freeHandDeviationCount == 0,
                  "Fresh Free Bet BJ Pre-Deal shoe has 0 false deviations on the Free-Hand strategy grid");
            check(gridFbFresh.deviationCount == gridFbFresh.cdSplitDeviationCount + 1,
                  "Fresh Free Bet BJ Pre-Deal grid only flags genuine Push-22 2-card CD splits (13v3, 14v2, 12v5)");
            check(!gridFbFresh.freeHand.empty(),
                  "Free Bet BJ populates dedicated Post-Free-Split Free-Hand strategy grid");

            // Deplete low cards to trigger live Real-Hand AND Free-Hand CD deviations!
            CdEngine fbHot(Rules::freeBetPreset(true));
            for (Rank low : {R_2, R_3, R_4, R_5, R_6}) {
                for (int k = 0; k < 24; ++k) fbHot.recordCard(low);
            }
            auto gridFbHot = fbHot.strategyGrid(false, 0.01, false);
            bool hasFreeDev = false;
            for (const auto& d : gridFbHot.activeDeviations) {
                if (d.category == "free_hand") { hasFreeDev = true; break; }
            }
            check(gridFbHot.deviationCount > 5 && gridFbHot.freeHandDeviationCount > 0 && hasFreeDev,
                  "High-count Free Bet shoe surfaces both Real-Hand and Free-Hand live CD deviations");
        }
    }

    // -----------------------------------------------------------------------
    // 27. Unlimited Dealt-Cards History in Telemetry (No 20-Card Cap)
    // -----------------------------------------------------------------------
    {
        CdEngine histEng(Rules::infinitePreset());
        const Rank pattern[5] = {R_2, R_7, R_10, R_ACE, R_5};
        for (int i = 0; i < 35; ++i) {
            histEng.recordCard(pattern[i % 5], (i == 0) ? SuitObs::Spades : SuitObs::Unknown);
        }
        auto tAll = histEng.telemetry({}, R_NONE, 0.25);
        check(tAll.recentCards.size() == 35,
              "Telemetry recentCards has no 20-card cap and includes all 35 dealt cards");
        check(!tAll.recentCards.empty() && tAll.recentCards.front() == "2\xE2\x99\xA0" &&
              tAll.recentCards.back() == "5",
              "Telemetry recentCards preserves full chronological order and suit glyphs");
        histEng.undoCard();
        auto tUndo = histEng.telemetry({}, R_NONE, 0.25);
        check(tUndo.recentCards.size() == 34,
              "Undo updates unlimited recentCards count to 34");
        histEng.resetDeck();
        auto tReset = histEng.telemetry({}, R_NONE, 0.25);
        check(tReset.recentCards.empty(),
              "Reset shoe clears recentCards history");
    }

    // -----------------------------------------------------------------------
    // 28. Initial Deal Estimator (Infinite, Power BJ, Free Bet & Edge Cases)
    // -----------------------------------------------------------------------
    {
        // A. Fresh 8D Infinite shoe (416 cards)
        CdEngine inf(Rules::infinitePreset());
        auto fInf = inf.initialDealForecast();
        check(fInf.applicable && fInf.valid && fInf.hasTwoCard && fInf.uniform &&
              fInf.hottest.empty() && fInf.coldest.empty() && fInf.ranks.size() == 13,
              "Fresh Infinite 8D initialDealForecast is applicable, valid, uniform with 13 ranks");
        checkNear(fInf.drawLow.prob + fInf.drawMid.prob + fInf.drawHigh.prob, 1.0, 1e-12,
                  "Fresh Infinite Hi-Lo next-card draw probabilities sum to 1.0");
        checkNear(fInf.dealerWeak2_6.prob + fInf.dealerMid7_9.prob + fInf.dealerTen.prob + fInf.dealerAce.prob,
                  1.0, 1e-12, "Fresh Infinite Dealer up-card partition sums to 1.0");
        const double pSumInf = fInf.playerBj.prob + fInf.playerHard20.prob + fInf.playerPat17_19.prob +
                               fInf.playerDouble9_11.prob + fInf.playerStiff12_16.prob +
                               fInf.playerLow4_8.prob + fInf.playerSoft12_20.prob;
        checkNear(pSumInf, 1.0, 1e-12, "Fresh Infinite Player 2-card disjoint partition sums to 1.0");
        checkNear(fInf.playerBj.prob, (2.0 * 32.0 * 128.0) / (416.0 * 415.0), 1e-12,
                  "Fresh Infinite exact Player Natural BJ probability matches 2*32*128 / (416*415)");
        checkNear(fInf.dealerBj.prob, fInf.playerBj.prob, 1e-12,
                  "Fresh Infinite exact Dealer 2-card BJ probability matches Player BJ");
        checkNear(fInf.playerHard20.prob, (128.0 * 127.0) / (416.0 * 415.0), 1e-12,
                  "Fresh Infinite exact Hard 20 probability matches 128*127 / (416*415)");
        checkNear(fInf.playerRankPair.prob, (13.0 * 32.0 * 31.0) / (416.0 * 415.0), 1e-12,
                  "Fresh Infinite exact Rank Pair probability matches 13*32*31 / (416*415)");

        // B. Depleted Infinite shoe (remove low cards + extra 5s -> high-card rich)
        for (int k = 0; k < 20; ++k) inf.recordCard(R_5);
        for (int k = 0; k < 12; ++k) { inf.recordCard(R_2); inf.recordCard(R_3); inf.recordCard(R_4); inf.recordCard(R_6); }
        auto fHot = inf.initialDealForecast();
        check(!fHot.uniform && !fHot.hottest.empty() && !fHot.coldest.empty() &&
              fHot.coldest.front().rank == R_5,
              "Depleted Infinite identifies rank 5 as coldest rank");
        check(fHot.playerBj.delta > 0.0 && fHot.playerHard20.delta > 0.0 &&
              fHot.dealerStrong10A.delta > 0.0 && fHot.dealerWeak2_6.delta < 0.0 &&
              fHot.drawHigh.delta > 0.0 && fHot.drawLow.delta < 0.0,
              "Depleted Infinite reflects exact positive high-card / BJ / strong-upcard shifts");
        const double pSumHot = fHot.playerBj.prob + fHot.playerHard20.prob + fHot.playerPat17_19.prob +
                               fHot.playerDouble9_11.prob + fHot.playerStiff12_16.prob +
                               fHot.playerLow4_8.prob + fHot.playerSoft12_20.prob;
        checkNear(pSumHot, 1.0, 1e-12, "Depleted Infinite Player 2-card partition still sums to 1.0");

        // C. Power BJ 8D (44-card decks: no 9s & 10s, 8 is Hi-Lo -1)
        CdEngine pwr(Rules::powerPreset());
        auto fPwr = pwr.initialDealForecast();
        check(fPwr.applicable && fPwr.valid && fPwr.uniform,
              "Fresh Power BJ 8D forecast is applicable and uniform against 44-card baseline");
        check(!fPwr.ranks[8].enabled && !fPwr.ranks[9].enabled && fPwr.ranks[7].hiLo == -1,
              "Power BJ disables 9 & 10 ranks and tags 8 as Hi-Lo -1");
        checkNear(fPwr.drawLow.prob, 5.0 / 11.0, 1e-12, "Power BJ fresh Hi-Lo +1 draw = 5/11");
        checkNear(fPwr.drawMid.prob, 1.0 / 11.0, 1e-12, "Power BJ fresh Hi-Lo 0 draw = 1/11 (7 only)");
        checkNear(fPwr.drawHigh.prob, 5.0 / 11.0, 1e-12, "Power BJ fresh Hi-Lo -1 draw = 5/11 (8,J,Q,K,A)");
        checkNear(fPwr.playerBj.prob, (2.0 * 32.0 * 96.0) / (352.0 * 351.0), 1e-12,
                  "Power BJ fresh Player BJ probability matches 2*32*96 / (352*351)");
        for (int k = 0; k < 10; ++k) pwr.recordCard(R_2);
        auto fPwrDep = pwr.initialDealForecast();
        bool disabledInCold = false;
        for (const auto& rf : fPwrDep.coldest) {
            if (rf.rank == R_9 || rf.rank == R_10) disabledInCold = true;
        }
        check(!disabledInCold && !fPwrDep.coldest.empty() && fPwrDep.coldest.front().rank == R_2,
              "Power BJ excludes disabled 9 & 10 from coldest ranks");

        // D. Free Bet BJ 8D & Classic 8D applicability
        CdEngine fb(Rules::freeBetPreset(true));
        auto fFb = fb.initialDealForecast();
        check(fFb.applicable, "Free Bet 8D forecast is applicable");
        checkNear(fFb.playerFreeSplitPair.prob, (9.0 * 32.0 * 31.0) / (416.0 * 415.0), 1e-12,
                  "Free Bet exact Free-Split (A..9 pairs) probability matches 9*32*31 / (416*415)");
        CdEngine cls(Rules::classicPreset(false, 1));
        check(!cls.initialDealForecast().applicable,
              "Classic 8D marks initialDealForecast applicable=false");

        // E. Edge cases: 1 card left and 0 cards left (no NaN)
        Rules r1 = Rules::infinitePreset();
        r1.decks = 1;
        CdEngine edgeEng(r1);
        for (int r = R_ACE; r < R_COUNT; ++r) {
            int toRemove = (r == R_ACE) ? 3 : 4;
            for (int k = 0; k < toRemove; ++k) edgeEng.recordCard(static_cast<Rank>(r));
        }
        auto fOne = edgeEng.initialDealForecast();
        check(fOne.valid && !fOne.hasTwoCard && fOne.totalRemaining == 1,
              "1-card-remaining shoe reports valid=true, hasTwoCard=false");
        checkNear(fOne.ranks[0].prob, 1.0, 1e-12, "Last remaining Ace has 100% 1-card draw probability");
        check(std::isfinite(fOne.playerBj.prob) && fOne.playerBj.prob == 0.0,
              "1-card-remaining shoe returns finite 0.0 for 2-card buckets");
        edgeEng.recordCard(R_ACE);
        auto fZero = edgeEng.initialDealForecast();
        check(!fZero.valid && !fZero.hasTwoCard && fZero.totalRemaining == 0 &&
              std::isfinite(fZero.drawHigh.prob),
              "0-card-remaining shoe reports valid=false with finite 0.0 values");
    }

    // -----------------------------------------------------------------------
    // 29. Dealer Hidden Card (D2 / Hole) Predictions Across All 5 Modes
    // -----------------------------------------------------------------------
    std::cout << "\n[29] Dealer Hidden Card (D2 / Hole) Predictions\n";
    {
        // A. Fresh 8D Infinite Post-Deal & Pre-Deal
        CdEngine inf(Rules::infinitePreset());
        auto dhPost = inf.dealerHoleForecast(R_ACE, false);
        auto dhPre = inf.dealerHoleForecast(R_ACE, true);
        check(dhPost.valid && !dhPost.preDealMode && dhPost.americanPeek && !dhPost.h17 && !dhPost.dealerPush22 &&
              dhPost.activeUpCol == 9,
              "Fresh Infinite Dealer Hole Forecast sets metadata and activeUpCol=9 for Ace");
        check(dhPre.valid && dhPre.preDealMode && dhPre.activeUpCol == 9,
              "Pre-Deal Dealer Hole Forecast sets preDealMode=true");

        // Unconditional ("Any")
        const auto& u = dhPost.unconditional;
        check(u.valid && u.uniform && u.hottest.empty() && u.coldest.empty(),
              "Fresh unconditional hole view is valid and uniform");
        checkNear(u.holeLow2_6.prob + u.holeMid7_9.prob + u.holeTen.prob + u.holeAce.prob, 1.0, 1e-12,
                  "Unconditional hidden-card value buckets sum to 1.0");
        checkNear(u.bjRisk.prob + u.startPat17_20.prob + u.startStiff12_16.prob + u.startLowDraw.prob, 1.0, 1e-12,
                  "Unconditional 2-card dealer starting states (+BJ) sum to 1.0");
        checkNear(u.finalBust.prob + u.final17_19.prob + u.final20_21.prob, 1.0, 1e-12,
                  "Unconditional dealer final outcomes sum to 1.0");

        // American Peek vs Ace (col 9): Post-Deal vs Pre-Deal
        const auto& acePost = dhPost.byUpCard[9];
        const auto& acePre = dhPre.byUpCard[9];
        check(acePost.valid && acePost.peekActive && acePost.unseenDenom == 416 && acePost.validHoleDenom == 288,
              "Post-Deal vs Ace under American Peek excludes 128 Tens (288 valid of 416)");
        checkNear(acePost.holeTen.prob, 0.0, 1e-12, "Post-Peek vs Ace has 0.0% hidden Ten probability");
        checkNear(acePost.bjRisk.prob, 128.0 / 416.0, 1e-12, "Post-Deal pre-peek BJ risk vs Ace = 128/416");
        checkNear(acePost.holeLow2_6.prob, 160.0 / 288.0, 1e-12, "Post-Peek vs Ace renormalizes Low(2-6) to 160/288");
        checkNear(acePost.holeMid7_9.prob, 96.0 / 288.0, 1e-12, "Post-Peek vs Ace renormalizes Mid(7-9) to 96/288");
        checkNear(acePost.holeAce.prob, 32.0 / 288.0, 1e-12, "Post-Peek vs Ace renormalizes Ace to 32/288");
        checkNear(acePost.startPat17_20.prob + acePost.startStiff12_16.prob + acePost.startLowDraw.prob, 1.0, 1e-12,
                  "Post-Peek vs Ace 2-card starting states sum to 1.0");
        checkNear(acePost.finalBust.prob + acePost.final17_19.prob + acePost.final20_21.prob, 1.0, 1e-12,
                  "Post-Peek vs Ace final outcomes sum to 1.0");

        auto gridPre = inf.strategyGrid(false, 0.01, true);
        check(acePre.unseenDenom == 415 && acePre.validHoleDenom == 287,
              "Pre-Deal vs Ace removes Dealer Ace first (415 unseen, 287 valid post-peek)");
        checkNear(acePre.bjRisk.prob, gridPre.dealerBjProb, 1e-12,
                  "Pre-Deal Dealer Hole BJ risk vs Ace matches StrategyGrid Insurance dealerBjProb exactly");
        checkNear(acePre.holeLow2_6.prob, 160.0 / 287.0, 1e-12, "Pre-Deal Post-Peek vs Ace Low(2-6) = 160/287");

        // American Peek vs Ten (col 8): excludes Aces
        const auto& tenPost = dhPost.byUpCard[8];
        const auto& tenPre = dhPre.byUpCard[8];
        check(tenPost.peekActive && tenPost.validHoleDenom == 384 && tenPre.validHoleDenom == 383,
              "American Peek vs Ten excludes 32 Aces (384 Post-Deal, 383 Pre-Deal)");
        checkNear(tenPost.holeAce.prob, 0.0, 1e-12, "Post-Peek vs Ten has 0.0% hidden Ace probability");
        checkNear(tenPost.bjRisk.prob, 32.0 / 416.0, 1e-12, "Post-Deal pre-peek BJ risk vs Ten = 32/416");
        checkNear(tenPre.holeTen.prob, 127.0 / 383.0, 1e-12, "Pre-Deal Post-Peek vs Ten hidden Ten = 127/383");
        checkNear(tenPost.finalBust.prob + tenPost.final17_19.prob + tenPost.final20_21.prob, 1.0, 1e-12,
                  "Post-Peek vs Ten final outcomes sum to 1.0");

        // B. ENHC vs Ace (no peek exclusion!)
        CdEngine enhcEng(Rules::classicPreset(true, 1));
        auto dhEnhc = enhcEng.dealerHoleForecast(R_ACE, false);
        const auto& aceEnhc = dhEnhc.byUpCard[9];
        check(!dhEnhc.americanPeek && !aceEnhc.peekActive && aceEnhc.validHoleDenom == 416,
              "ENHC vs Ace keeps all 416 hole cards valid (no peek exclusion)");
        checkNear(aceEnhc.holeTen.prob, 128.0 / 416.0, 1e-12, "ENHC vs Ace hidden Ten remains 128/416");
        checkNear(aceEnhc.bjRisk.prob + aceEnhc.startPat17_20.prob + aceEnhc.startStiff12_16.prob + aceEnhc.startLowDraw.prob,
                  1.0, 1e-12, "ENHC vs Ace 2-card starting states + BJ sum to 1.0");
        checkNear(aceEnhc.finalBust.prob + aceEnhc.final17_19.prob + aceEnhc.final20_21.prob, 1.0, 1e-12,
                  "ENHC vs Ace final outcomes (incl. Dealer BJ) sum to 1.0");

        // C. S17 vs H17 check on A+6 (Soft 17)
        Rules rH17 = Rules::classicPreset(false, 1);
        rH17.dealerHitsSoft17 = true;
        CdEngine h17Eng(rH17);
        auto dhS17 = inf.dealerHoleForecast(R_ACE, false);
        auto dhH17 = h17Eng.dealerHoleForecast(R_ACE, false);
        checkNear(dhS17.byUpCard[9].startPat17_20.prob - dhH17.byUpCard[9].startPat17_20.prob,
                  32.0 / 288.0, 1e-12, "H17 shifts A+6 (32/288) from 2-card Pat 17-20 into Draw vs S17");
        checkNear(dhH17.byUpCard[9].startLowDraw.prob - dhS17.byUpCard[9].startLowDraw.prob,
                  32.0 / 288.0, 1e-12, "H17 increases 2-card Low/Soft Draw vs Ace by exact P(hole=6)=32/288");

        // D. Free Bet Push 22 split
        CdEngine fb(Rules::freeBetPreset(true));
        auto dhFb = fb.dealerHoleForecast(R_6, false);
        check(dhFb.dealerPush22 && dhFb.byUpCard[4].finalBust22.prob > 0.05,
              "Free Bet Dealer Hole Forecast tracks exact Push 22 probability");
        checkNear(dhFb.byUpCard[4].finalBust22.prob + dhFb.byUpCard[4].finalBust23Plus.prob,
                  dhFb.byUpCard[4].finalBust.prob, 1e-12,
                  "Free Bet finalBust22 + finalBust23Plus == finalBust exactly");

        // E. Power BJ disabled Dealer 9 & peek-excluded ranks absent from hottest/coldest
        CdEngine pwr(Rules::powerPreset());
        for (int k = 0; k < 20; ++k) pwr.recordCard(R_5);
        auto dhPwr = pwr.dealerHoleForecast(R_ACE, false);
        check(!dhPwr.byUpCard[7].enabled, "Power BJ disables Dealer 9 in DealerHoleForecast");
        bool badRank = false;
        for (const auto& rf : dhPwr.byUpCard[9].hottest) {
            if (rf.rank == R_9 || rf.rank == R_10 || cardVal(rf.rank) == 10) badRank = true;
        }
        check(!badRank && !dhPwr.byUpCard[9].coldest.empty() && dhPwr.byUpCard[9].coldest.front().rank == R_5,
              "Power BJ Post-Peek vs Ace excludes 9s and 10-values from hottest and identifies 5 as coldest");

        // F. Depleted Infinite shoe shifts hidden-card odds in exact direction
        for (int k = 0; k < 24; ++k) { inf.recordCard(R_5); inf.recordCard(R_6); }
        auto dhDep = inf.dealerHoleForecast(R_6, false);
        check(dhDep.byUpCard[4].holeTen.delta > 0.02 && dhDep.byUpCard[4].holeLow2_6.delta < -0.02 &&
              dhDep.byUpCard[4].startStiff12_16.delta > 0.0 && dhDep.byUpCard[4].finalBust.delta > 0.0,
              "High-card-rich depleted shoe increases Dealer 6 hidden-Ten, stiff-16, and bust probabilities");

        // G. 1-card & 0-card edge cases (finite, no NaN)
        Rules r1 = Rules::infinitePreset();
        r1.decks = 1;
        CdEngine eHole(r1);
        for (int r = R_ACE; r < R_COUNT; ++r) {
            int remCnt = (r == R_K) ? 3 : 4;
            for (int k = 0; k < remCnt; ++k) eHole.recordCard(static_cast<Rank>(r));
        }
        auto dh1 = eHole.dealerHoleForecast(R_ACE, false);
        check(dh1.valid && !dh1.byUpCard[9].valid && dh1.byUpCard[4].valid &&
              std::isfinite(dh1.byUpCard[9].holeTen.prob) && std::isfinite(dh1.unconditional.finalBust.prob),
              "1-card King remaining: Post-Peek vs Ace has 0 valid hole cards (finite) while vs 6 is valid");
        eHole.recordCard(R_K);
        auto dh0 = eHole.dealerHoleForecast(R_NONE, false);
        check(!dh0.valid && std::isfinite(dh0.unconditional.holeTen.prob),
              "0-card remaining shoe produces valid=false with finite hole-card metrics");
    }

    // -----------------------------------------------------------------------
    // 30. Next-Card Prediction Sensitivity & Grid/Evaluate Exactness Across ALL 4 Infinite Modes
    // -----------------------------------------------------------------------
    std::cout << "\n[30] Next-Card Deviations Across All 4 Infinite Modes (Infinite, Power, FreeBet, FunFun21)\n";
    {
        // A. Exact live next-card bust/pat & dealer-hole driver values in evaluate() & strategyGrid()
        CdEngine eInf(Rules::infinitePreset());
        // Remove all 32x7, 32x8, 32x9 -> strictly RC = 0, TC = 0.00!
        // Remaining: 160 low (2..6), 0 mid (7..9), 128 tens, 32 aces = 320 cards.
        for (int k = 0; k < 32; ++k) {
            eInf.recordCard(R_7);
            eInf.recordCard(R_8);
            eInf.recordCard(R_9);
        }
        check(eInf.runningCount() == 0 && std::fabs(eInf.trueCount()) < 1e-12,
              "Neutral-card removal (7/8/9) produces strictly RC=0, TC=0.00");

        // On Hard 16 vs 10 (Post-Deal, American Peek excludes 32 Aces from Dealer hole):
        // Remaining 320 cards: 32 A, 128 safe (2..5), 160 bust (6, 10/J/Q/K).
        // Conditioned on hole != A (288 valid holes):
        //   P(next busts | hole != A) = (160/288)*(159/319) + (128/288)*(160/319) = 45920/91872.
        auto ev16 = eInf.evaluate({R_10, R_6}, R_10);
        const double exactPeekBust16 = (160.0 * 159.0 + 128.0 * 160.0) / (288.0 * 319.0);
        checkNear(ev16.nextBustProb, exactPeekBust16, 1e-9,
                  "TC=0 no-7/8/9 shoe computes exact Bayesian peek-conditioned nextBustProb on Hard 16 vs 10");
        auto ev16v6 = eInf.evaluate({R_10, R_6}, R_6);
        checkNear(ev16v6.nextBustProb, 160.0 / 320.0, 1e-9,
                  "TC=0 no-7/8/9 shoe computes exact unpeeked nextBustProb=50.0% on Hard 16 vs 6");
        check(ev16.nextBustDelta < -0.10 && ev16.nextPatDelta > 0.08,
              "TC=0 no-7/8/9 shoe shows large negative nextBustDelta and positive nextPatDelta");
        check(ev16.dealerHolePatProb > 0.40 && ev16.dealerBustProb > 0.0,
              "evaluate() populates live dealerHolePatProb and dealerBustProb");

        // Verify ALL 4 Infinite modes trigger genuine exact deviations at TC = 0 (proving next-card sensitivity!)
        // 1) Infinite (TC = 0, no 7/8/9)
        auto gInfTc0 = eInf.strategyGrid(false, 0.01, false);
        check(gInfTc0.deviationCount > 0 && !gInfTc0.activeDeviations.empty(),
              "Infinite mode triggers live exact next-card deviations even at TC = 0.00");

        // 2) Power BJ (TC = 0: remove 24x2 and 24x8 -> +24 - 24 = 0, plus 24x7 -> 0!)
        CdEngine ePwr(Rules::powerPreset());
        for (int k = 0; k < 28; ++k) {
            ePwr.recordCard(R_2);
            ePwr.recordCard(R_8);
            ePwr.recordCard(R_7);
        }
        check(ePwr.runningCount() == 0, "Power BJ skewed shoe has strictly RC=0, TC=0.00");
        auto gPwrTc0 = ePwr.strategyGrid(false, 0.01, false);
        check(gPwrTc0.deviationCount > 0 && !gPwrTc0.activeDeviations.empty(),
              "Power BJ triggers live exact next-card deviations even at TC = 0.00");

        // 3) Free Bet BJ (TC = 0: remove 32x7, 32x8, 32x9 -> strictly RC = 0!)
        CdEngine eFb(Rules::freeBetPreset(true));
        for (int k = 0; k < 32; ++k) {
            eFb.recordCard(R_7);
            eFb.recordCard(R_8);
            eFb.recordCard(R_9);
        }
        check(eFb.runningCount() == 0, "Free Bet skewed shoe has strictly RC=0, TC=0.00");
        auto gFbTc0 = eFb.strategyGrid(false, 0.01, false);
        check(gFbTc0.deviationCount > 0 && gFbTc0.freeHand.size() >= 14,
              "Free Bet BJ triggers live exact next-card deviations at TC = 0.00 (incl. Free 18 row)");

        // 4) Fun Fun 21 (TC = 0: remove 32x7, 32x8, 32x9 -> strictly RC = 0!)
        CdEngine eFf(Rules::funFun21Preset());
        for (int k = 0; k < 32; ++k) {
            eFf.recordCard(R_7);
            eFf.recordCard(R_8);
            eFf.recordCard(R_9);
        }
        check(eFf.runningCount() == 0, "Fun Fun 21 skewed shoe has strictly RC=0, TC=0.00");
        auto gFfTc0 = eFf.strategyGrid(false, 0.01, false);
        check(gFfTc0.deviationCount > 0 && !gFfTc0.bonus21.empty(),
              "Fun Fun 21 triggers live exact next-card deviations even at TC = 0.00");

        // Verify ActiveDeviations carry non-trivial live next-card / dealer-hole drivers
        bool hasDriver = false;
        for (const auto& d : gInfTc0.activeDeviations) {
            if (d.dealerBustProb > 0.0 && (d.nextBustProb > 0.0 || d.nextPatProb > 0.0)) hasDriver = true;
        }
        check(hasDriver, "ActiveDeviations expose live next-card & dealer-hole probability drivers");

        // B. 100% Exact Grid vs evaluate() Agreement Audit Across ALL 4 Infinite Modes on a Depleted Shoe!
        auto verifyGridMatchesEvaluate = [&](const char* modeName, const Rules& r) {
            CdEngine eng(r);
            // Skew shoe: remove 20x5, 20x6, 16x7, 10x3 (deep rich/skewed shoe)
            for (int k = 0; k < 20; ++k) { eng.recordCard(R_5); eng.recordCard(R_6); }
            for (int k = 0; k < 16; ++k) eng.recordCard(R_7);
            for (int k = 0; k < 10; ++k) eng.recordCard(R_3);

            auto g = eng.strategyGrid(false, 0.01, false);
            static const std::array<Rank, 10> kUp = {R_2, R_3, R_4, R_5, R_6, R_7, R_8, R_9, R_10, R_ACE};
            static const std::array<Hand, 12> kHardHands = {{
                {R_3, R_4}, {R_3, R_5}, {R_4, R_5}, {R_4, R_6}, {R_5, R_6}, {R_10, R_2},
                {R_10, R_3}, {R_10, R_4}, {R_10, R_5}, {R_10, R_6}, {R_10, R_7}, {R_10, R_8}
            }};
            static const std::array<Hand, 8> kSoftHands = {{
                {R_ACE, R_2}, {R_ACE, R_3}, {R_ACE, R_4}, {R_ACE, R_5},
                {R_ACE, R_6}, {R_ACE, R_7}, {R_ACE, R_8}, {R_ACE, R_9}
            }};
            static const std::array<Hand, 10> kPairHands = {{
                {R_2, R_2}, {R_3, R_3}, {R_4, R_4}, {R_5, R_5}, {R_6, R_6},
                {R_7, R_7}, {R_8, R_8}, {R_9, R_9}, {R_10, R_10}, {R_ACE, R_ACE}
            }};

            int mismatches = 0;
            auto checkRows = [&](const std::vector<GridRow>& rows, const auto& hands, const HandOptions& opts) {
                for (size_t i = 0; i < hands.size() && i < rows.size(); ++i) {
                    for (size_t col = 0; col < 10; ++col) {
                        if (rows[i].cells[col].code == "—") continue;
                        auto ev = eng.evaluate(hands[i], kUp[col], opts);
                        if (rows[i].cells[col].best != ev.best &&
                            std::fabs(rows[i].cells[col].bestEv - ev.bestEv) > 1e-4) {
                            ++mismatches;
                            std::cerr << "  [MISMATCH " << modeName << "] " << rows[i].label
                                      << " vs " << rankLabel(kUp[col]) << ": grid=" << actionName(rows[i].cells[col].best)
                                      << " eval=" << actionName(ev.best) << "\n";
                        }
                    }
                }
            };
            HandOptions defOpts{};
            checkRows(g.hard, kHardHands, defOpts);
            checkRows(g.soft, kSoftHands, defOpts);
            checkRows(g.pairs, kPairHands, defOpts);

            check(mismatches == 0, std::string(modeName) + " StrategyGrid matches exact evaluate() across all valid Hard/Soft/Pair cells");
        };

        verifyGridMatchesEvaluate("Infinite", Rules::infinitePreset());
        verifyGridMatchesEvaluate("PowerBJ", Rules::powerPreset());
        verifyGridMatchesEvaluate("FreeBet", Rules::freeBetPreset(true));
        verifyGridMatchesEvaluate("FunFun21", Rules::funFun21Preset());
    }

    // -----------------------------------------------------------------------
    // 31. Evolution Infinite Fun Fun 21 Blackjack (48c, Bonus 21, Super Bonus, Match, Grid)
    // -----------------------------------------------------------------------
    std::cout << "\n[31] Evolution Infinite Fun Fun 21 Blackjack (8D 48-Card, Bonus 21 & Match)\n";
    {
        Rules rFf = Rules::funFun21Preset();
        CdEngine ff(rFf);

        // A. 48-card deck structure & Walker balanced Hi-Lo (A = -2)
        check(ff.deck().totalRemaining() == 384 && ff.deck().remaining[R_10] == 0 &&
              ff.deck().remaining[R_9] == 32 && ff.deck().remaining[R_J] == 32 &&
              ff.rules().cardsPerDeck() == 48 && ff.rules().ranksPerSuit() == 12,
              "Fun Fun 21 initializes 8D x 48-card shoe (384 cards, 0 tens, 32 nines, 96 face cards)");
        check(!ff.recordCard(R_10), "Fun Fun 21 rejects R_10 card input");
        check(hiLoTag(R_ACE, false, true) == -2 && hiLoTag(R_K, false, true) == -1 &&
              hiLoTag(R_9, false, true) == 0 && hiLoTag(R_5, false, true) == +1 &&
              hiLoTag(R_10, false, true) == 0,
              "Fun Fun 21 uses Walker balanced 48-card Hi-Lo tags (A=-2, J/Q/K=-1, 7-9=0, 2-6=+1)");
        {
            CdEngine bal(rFf);
            for (int r = R_ACE; r < R_COUNT; ++r) {
                if (r == R_10) continue;
                for (int s = 0; s < 4; ++s) bal.recordCard(static_cast<Rank>(r));
            }
            check(bal.runningCount() == 0, "Removing one full 48-card Fun Fun 21 deck yields strictly RC=0");
        }

        // B. Fresh 8D Main Game RTP & ALL 4 Side Bet exact RTPs
        auto prFf = ff.preRoundMetrics(0.25);
        std::cout << "  [Sec31] Fun Fun 21 Fresh 8D Main Edge: " << std::fixed << std::setprecision(4)
                  << (prFf.edge * 100.0) << "% (RTP " << ((1.0 + prFf.edge) * 100.0) << "%)\n";
        check(prFf.edge > -0.0075 && prFf.edge < -0.0050,
              "Fun Fun 21 fresh 8D Main Game RTP matches published ~99.37% (within [-0.75%, -0.50%] edge)");

        auto sbFf = ff.sideBets(R_NONE, 0.25);
        std::cout << "  [Sec31] Fun Fun 21 Side Bets RTP: Match=" << ((1.0 + sbFf.matchDealer.ev) * 100.0)
                  << "% | BustIt=" << ((1.0 + sbFf.bustIt.ev) * 100.0)
                  << "% | 21+3=" << ((1.0 + sbFf.twentyOnePlus3.ev) * 100.0)
                  << "% | Hot3=" << ((1.0 + sbFf.hot3.ev) * 100.0) << "%\n";
        check(sbFf.matchDealer.applicable && !sbFf.anyPair.applicable && !sbFf.perfectPairs.applicable &&
              sbFf.bustIt.applicable && sbFf.twentyOnePlus3.applicable && sbFf.hot3.applicable,
              "Fun Fun 21 enables Match, Bust It, 21+3, Hot 3 and disables Any Pair & Perfect Pairs");
        checkNear(1.0 + sbFf.matchDealer.ev, 0.970145, 0.0005, "Fun Fun 21 Match RTP matches exact 97.01%");
        checkNear(1.0 + sbFf.bustIt.ev, 0.9815, 0.0010, "Fun Fun 21 Bust It (H17 1/2/6/50/100/250) RTP matches 98.15%");
        checkNear(1.0 + sbFf.twentyOnePlus3.ev, 0.975339, 0.0005, "Fun Fun 21 21+3 (48c) RTP matches exact 97.53%");
        checkNear(1.0 + sbFf.hot3.ev, 0.971358, 0.0005, "Fun Fun 21 Hot 3 (48c) RTP matches exact 97.14%");
        check(!sbFf.anySideBetProfitable, "Zero Fun Fun 21 side bets are +EV on a fresh shoe");
        checkNear(sbFf.matchProbDblSuited + sbFf.matchProbSuitedNon + sbFf.matchProbSuited +
                  sbFf.matchProbDblNon + sbFf.matchProbNonSuited, sbFf.matchDealer.winProb, 1e-12,
                  "Match the Dealer 5-tier probabilities sum exactly to matchDealer.winProb");

        // C. Player 21 / Natural BJ always beats Dealer 21 / BJ (no Even Money needed!)
        auto evNatBj = ff.evaluate({R_ACE, R_K}, R_ACE);
        checkNear(evNatBj.stand, 1.5, 1e-9, "Fun Fun 21 Player Natural BJ vs Dealer Ace pays full +1.50 (beats Dealer BJ!)");
        check(!evNatBj.evenMoneyAvailable && !evNatBj.takeEvenMoney,
              "Fun Fun 21 suppresses Even Money because Player BJ already beats Dealer BJ");
        auto ev3c21 = ff.evaluate({R_7, R_5, R_9}, R_ACE);
        checkNear(ev3c21.stand, 1.0, 1e-9, "Fun Fun 21 Player 3-card 21 vs Dealer Ace pays full +1.00 (beats Dealer 21)");

        // D. Double Down on ANY number of cards (>= 2) including post-split (DAS)
        auto ev3c11 = ff.evaluate({R_3, R_4, R_4}, R_6);
        check(std::isfinite(ev3c11.dbl) && ev3c11.best == Action::Double,
              "Fun Fun 21 allows and selects Double Down on 3-card Hard 11 vs 6");
        HandOptions splitOpt{};
        splitOpt.isSplitHand = true;
        splitOpt.splitsUsed = 1;
        auto ev3c11Split = ff.evaluate({R_3, R_4, R_4}, R_6, splitOpt);
        check(std::isfinite(ev3c11Split.dbl) && ev3c11Split.best == Action::Double,
              "Fun Fun 21 allows post-split 3-card Double Down (DAS)");

        // E. Exact Bonus 21 & 50:1 Super Bonus 21 payouts
        auto ev5c21 = ff.evaluate({R_2, R_3, R_4, R_5, R_7}, R_K);
        checkNear(ev5c21.stand, 2.0, 1e-9, "Fun Fun 21 5-card 21 pays exact 2:1 (+2.0)");
        auto ev6c21 = ff.evaluate({R_2, R_2, R_3, R_4, R_5, R_5}, R_K);
        checkNear(ev6c21.stand, 3.0, 1e-9, "Fun Fun 21 6-card 21 pays exact 3:1 (+3.0)");
        auto ev7c21 = ff.evaluate({R_2, R_2, R_2, R_3, R_3, R_4, R_5}, R_K);
        checkNear(ev7c21.stand, 4.0, 1e-9, "Fun Fun 21 7-card 21 pays exact 4:1 (+4.0)");
        auto ev678 = ff.evaluate({R_6, R_7, R_8}, R_K);
        checkNear(ev678.stand, 133.0 / 64.0, 1e-9,
                  "Fun Fun 21 6-7-8 pays exact mixed/suited/spades Bonus (133/64 = 2.078125:1)");
        auto ev777 = ff.evaluate({R_7, R_7, R_7}, R_K);
        checkNear(ev777.stand, 15160.0 / 4960.0, 1e-9,
                  "Fun Fun 21 7-7-7 vs non-7 pays exact mixed/suited/spades Bonus (15160/4960 = 3.05645:1)");
        auto evSuper = ff.evaluate({R_7, R_7, R_7}, R_7);
        checkNear(evSuper.stand, 50.0, 1e-9,
                  "Fun Fun 21 unsplit 7-7-7 vs Dealer 7 pays exact 50:1 Super Bonus!");
        auto evSuperSplit = ff.evaluate({R_7, R_7, R_7}, R_7, splitOpt);
        checkNear(evSuperSplit.stand, 15160.0 / 4960.0, 1e-9,
                  "Fun Fun 21 split 7-7-7 vs Dealer 7 voids 50:1 Super Bonus and pays regular Bonus (3.05645:1)");
        auto ev77vs7 = ff.evaluate({R_7, R_7}, R_7);
        check(ev77vs7.best == Action::Hit && ev77vs7.hit > ev77vs7.split + 2.0 &&
              ev77vs7.hit > ev77vs7.dbl + 2.0 && ev77vs7.bonus21Active,
              "Fun Fun 21 7,7 vs 7 hits to chase 50:1 Super Bonus (beating both Split and Bonus-voiding Double!)");

        // F. Fresh Strategy Grid (including Bonus 21 grid & zero false deviations)
        auto gFfFresh = ff.strategyGrid(false, 0.01, true);
        check(!gFfFresh.bonus21.empty() && gFfFresh.charlie.empty() && gFfFresh.freeHand.empty(),
              "Fun Fun 21 StrategyGrid includes live Bonus 21 / Multi-Card Double table");
        check(gFfFresh.bonus21DeviationCount == 0,
              "Fun Fun 21 fresh Pre-Deal Bonus 21 grid has 0 false deviations");
        check(gFfFresh.pairs[5].cells[5].best == Action::Hit && gFfFresh.pairs[5].cells[5].code == "H",
              "Fun Fun 21 Pairs grid plays 7,7 vs 7 as Hit (H) for 50:1 Super Bonus");

        // G. Depleted Fun Fun 21 shoe: positive count & Match the Dealer +EV detection
        CdEngine ffHot(rFf);
        for (int k = 0; k < 28; ++k) {
            ffHot.recordCard(R_2);
            ffHot.recordCard(R_3);
            ffHot.recordCard(R_4);
            ffHot.recordCard(R_5);
            ffHot.recordCard(R_6);
        }
        auto prHot = ffHot.preRoundMetrics(0.25);
        auto gFfHot = ffHot.strategyGrid(false, 0.01, false);
        check(ffHot.runningCount() == 140 && prHot.edge > 0.01 && gFfHot.deviationCount > 0,
              "Fun Fun 21 high-card-rich shoe reaches strong +EV edge and triggers live CD deviations");

        // Concentrate remaining cards into 4 ranks (remove 8 of 12 active ranks) -> Match goes strongly +EV!
        CdEngine ffMatch(rFf);
        const std::array<Rank, 8> rmMatch = {R_2, R_3, R_4, R_5, R_6, R_7, R_8, R_9};
        for (Rank rr : rmMatch) {
            for (int k = 0; k < 30; ++k) ffMatch.recordCard(rr);
        }
        auto sbMatchHot = ffMatch.sideBets(R_NONE, 0.25);
        check(sbMatchHot.matchDealer.ev > 0.20 && sbMatchHot.matchDealer.profitable,
              "Rank-concentrated Fun Fun 21 shoe turns Match the Dealer strongly +EV");
    }

    std::cout << "All " << g_passed << " verification checks passed!\n";
    return 0;
}
