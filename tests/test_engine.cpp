// test_engine.cpp — Automated mathematical & behavioral verification suite
// for CdEngine.

#include <cassert>
#include <cmath>
#include <iomanip>
#include <iostream>

#include "engine.h"

namespace {

int g_passed = 0;

void check(bool cond, const char* name) {
    if (!cond) {
        std::cerr << "[FAIL] " << name << "\n";
        std::exit(1);
    }
    ++g_passed;
}

void checkNear(double actual, double expected, double tol, const char* name) {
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

}  // namespace

int main() {
    using namespace bj;

    // 1. HandTotal soft-flag check
    {
        auto ht1 = handTotal({R_ACE, R_6});
        check(ht1.total == 17 && ht1.isSoft, "A+6 is Soft 17");

        auto ht2 = handTotal({R_ACE, R_10, R_5});
        check(ht2.total == 16 && !ht2.isSoft, "A+10+5 is Hard 16 (not soft)");

        auto ht3 = handTotal({R_ACE, R_ACE, R_9});
        check(ht3.total == 21 && ht3.isSoft, "A+A+9 is Soft 21");
    }

    // 2. Double 2x payout fix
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
        CdEngine eng(Rules::infinitePreset());
        Hand h{R_6, R_4};
        recordRemoved(eng, h, R_5);
        EvResult ev = eng.evaluate(h, R_5);
        check(ev.best == Action::Double, "10 vs 5 must recommend Double");
    }

    // 3. American Peek vs ENHC
    {
        // 11 vs 10: Double in Peek, Hit in ENHC
        CdEngine peekEng(Rules::classicPreset(false, 1));
        Hand h11{R_6, R_5};
        recordRemoved(peekEng, h11, R_10);
        EvResult evPeek = peekEng.evaluate(h11, R_10);
        check(evPeek.best == Action::Double, "11 vs 10 Peek -> Double");

        CdEngine enhcEng(Rules::classicPreset(true, 3));
        recordRemoved(enhcEng, h11, R_10);
        EvResult evEnhc = enhcEng.evaluate(h11, R_10);
        check(evEnhc.best == Action::Hit, "11 vs 10 ENHC -> Hit (avoid -2 vs dealer BJ)");

        // 8,8 vs 10 and vs A: Split in Peek, Hit in ENHC
        CdEngine peek88(Rules::classicPreset(false, 1));
        Hand h88{R_8, R_8};
        recordRemoved(peek88, h88, R_10);
        check(peek88.evaluate(h88, R_10).best == Action::Split, "8,8 vs 10 Peek -> Split");

        CdEngine enhc88(Rules::classicPreset(true, 3));
        recordRemoved(enhc88, h88, R_10);
        check(enhc88.evaluate(h88, R_10).best == Action::Hit, "8,8 vs 10 ENHC -> Hit");

        CdEngine enhc88A(Rules::classicPreset(true, 3));
        recordRemoved(enhc88A, h88, R_ACE);
        check(enhc88A.evaluate(h88, R_ACE).best == Action::Hit, "8,8 vs A ENHC -> Hit");

        // A,A vs 10 in ENHC -> Split!
        CdEngine enhcAA(Rules::classicPreset(true, 3));
        Hand hAA{R_ACE, R_ACE};
        recordRemoved(enhcAA, hAA, R_10);
        check(enhcAA.evaluate(hAA, R_10).best == Action::Split, "A,A vs 10 ENHC -> Split");
    }

    // 4. Split Aces (1 card only, no 3:2 BJ post-split)
    {
        CdEngine eng(Rules::infinitePreset());
        Hand hAA{R_ACE, R_ACE};
        recordRemoved(eng, hAA, R_6);
        EvResult ev = eng.evaluate(hAA, R_6);
        check(ev.best == Action::Split, "A,A vs 6 -> Split");
        checkNear(ev.split, 0.678, 0.02, "A,A vs 6 exact EV ~ +0.678 (not +1.28)");

        // Post-split Ace + 4 vs 6 cannot hit/double
        CdEngine eng2(Rules::infinitePreset());
        Hand postA4{R_ACE, R_4};
        recordRemoved(eng2, postA4, R_6);
        HandOptions opts;
        opts.isSplitHand = true;
        opts.splitOriginRank = R_ACE;
        EvResult evPost = eng2.evaluate(postA4, R_6, opts);
        check(evPost.best == Action::Stand, "Split Ace + 4 cannot hit -> Stand");
        check(!std::isfinite(evPost.hit), "Split Ace hit is illegal");

        // Post-split Ace + 10 vs 6 pays 1:1 (EV < 1.0, never 1.5!)
        CdEngine eng3(Rules::infinitePreset());
        Hand postAT{R_ACE, R_10};
        recordRemoved(eng3, postAT, R_6);
        EvResult evPost21 = eng3.evaluate(postAT, R_6, opts);
        check(evPost21.best == Action::Stand, "Post-split A+10 -> Stand");
        check(evPost21.stand < 1.0 && evPost21.stand > 0.5, "Post-split A+10 pays 1:1 not 3:2");
    }

    // 5. Six-Card Charlie logic
    {
        Rules rInf = Rules::infinitePreset();
        CdEngine engChar(rInf);
        Hand h6{R_2, R_2, R_3, R_3, R_4, R_5};  // 6 cards = 19
        recordRemoved(engChar, h6, R_10);
        EvResult ev6 = engChar.evaluate(h6, R_10);
        checkNear(ev6.stand, 1.0, 1e-9, "6-Card Charlie auto-wins +1.0");

        // 5-card 17 (2+2+3+4+6) vs 10: Hit with 6CC, Stand without 6CC!
        Hand h5{R_2, R_2, R_3, R_4, R_6};
        CdEngine eng5Inf(Rules::infinitePreset());
        recordRemoved(eng5Inf, h5, R_10);
        check(eng5Inf.evaluate(h5, R_10).best == Action::Hit,
              "5-card 17 vs 10 with 6CC -> Hit for Charlie");

        CdEngine eng5Cls(Rules::classicPreset(false, 1));
        recordRemoved(eng5Cls, h5, R_10);
        check(eng5Cls.evaluate(h5, R_10).best == Action::Stand,
              "5-card 17 vs 10 without 6CC -> Stand");
    }

    // 6. Dealer BJ detection for J, Q, K + Insurance + CD deviation (16 vs 10)
    {
        CdEngine eng(Rules::infinitePreset());
        Hand h16{R_10, R_6};
        recordRemoved(eng, h16, R_10);
        EvResult evFresh = eng.evaluate(h16, R_10);
        check(evFresh.best == Action::Hit, "16 vs 10 on fresh 8D -> Hit");

        // Remove lots of 2..6 low cards -> TC positive -> 16 vs 10 flips to Stand!
        for (int i = 0; i < 12; ++i) {
            eng.recordCard(R_2);
            eng.recordCard(R_3);
            eng.recordCard(R_4);
            eng.recordCard(R_5);
            eng.recordCard(R_6);
        }
        EvResult evRich = eng.evaluate(h16, R_10);
        check(evRich.best == Action::Stand, "16 vs 10 at high count -> Stand");
        check(evRich.isDeviation, "16 vs 10 Stand flagged as CD deviation vs Basic");

        // Insurance check against Ace
        CdEngine insEng(Rules::infinitePreset());
        Hand h12{R_9, R_3};
        recordRemoved(insEng, h12, R_ACE);
        EvResult evInsLow = insEng.evaluate(h12, R_ACE);
        check(evInsLow.insuranceAvailable && !evInsLow.takeInsurance,
              "Fresh shoe: do not take Insurance");
        checkNear(evInsLow.insuranceEv, 3.0 * (128.0 / 413.0) - 1.0, 1e-4,
                  "Exact Insurance EV on fresh shoe");

        // Deplete non-tens to push P(10) > 1/3
        for (int i = 0; i < 16; ++i) {
            insEng.recordCard(R_2);
            insEng.recordCard(R_3);
            insEng.recordCard(R_4);
            insEng.recordCard(R_5);
            insEng.recordCard(R_6);
        }
        EvResult evInsHigh = insEng.evaluate(h12, R_ACE);
        check(evInsHigh.takeInsurance && evInsHigh.insuranceEv > 0.0,
              "High 10-density shoe: take Insurance (+EV)");
    }

    // 7. Side Bets exact RTPs on fresh 8D + Positive EV detection
    {
        CdEngine infEng(Rules::infinitePreset());
        auto sbInf = infEng.sideBets(R_NONE, 0.25);
        checkNear(sbInf.anyPair.ev, -0.04096, 0.0005, "8D Any Pair EV = -4.10%");
        checkNear(sbInf.bustIt.ev, -0.06184, 0.0005, "8D Bust It EV = -6.18%");
        checkNear(sbInf.hot3.ev, -0.05405, 0.0005, "8D Hot 3 EV = -5.41%");
        checkNear(sbInf.twentyOnePlus3.ev, -0.03704, 0.0005, "8D 21+3 EV = -3.70%");
        check(!sbInf.anySideBetProfitable, "Fresh 8D Infinite has no +EV side bets");

        CdEngine clsEng(Rules::classicPreset(false, 1));
        auto sbCls = clsEng.sideBets(R_NONE, 0.25);
        checkNear(sbCls.perfectPairs.ev, -0.04096, 0.0005, "8D Perfect Pairs EV = -4.10%");
        checkNear(sbCls.twentyOnePlus3.ev, -0.03704, 0.0005, "8D Classic 21+3 EV = -3.70%");

        // Make a 1-deck shoe heavily saturated with 7s -> Hot 3 and 21+3 & Pairs go +EV!
        Rules r1 = Rules::infinitePreset();
        r1.decks = 1;
        CdEngine hotEng(r1);
        for (int r = R_ACE; r <= R_K; ++r) {
            if (r == R_7) continue;
            for (int k = 0; k < 3; ++k) hotEng.recordCard(static_cast<Rank>(r));
        }
        auto sbHot = hotEng.sideBets(R_NONE, 0.25);
        check(sbHot.anySideBetProfitable, "7-saturated shoe triggers +EV side bet");
        check(sbHot.hot3.profitable && sbHot.hot3.kellyUnits > 0.0, "Hot 3 +EV and positive Kelly");
        check(sbHot.twentyOnePlus3.profitable, "21+3 +EV on 7-rich shoe");
    }

    // 8. Pre-round EV, Wonging, and Kelly
    {
        CdEngine infEng(Rules::infinitePreset());
        auto pmFresh = infEng.preRoundMetrics(0.25);
        checkNear(pmFresh.edge, -0.00488, 0.0005, "8D Infinite pre-round edge ~ -0.49%");
        check(!pmFresh.wongIn && pmFresh.kellyBetUnits == 0.0, "Fresh 8D -> Wong Out / Kelly 0");

        // Deplete low cards -> positive shoe edge -> Wong In!
        for (int i = 0; i < 16; ++i) {
            infEng.recordCard(R_2);
            infEng.recordCard(R_3);
            infEng.recordCard(R_4);
            infEng.recordCard(R_5);
            infEng.recordCard(R_6);
        }
        auto pmRich = infEng.preRoundMetrics(0.25);
        check(pmRich.edge > 0.01 && pmRich.wongIn && pmRich.kellyBetUnits > 0.0,
              "High count shoe -> +EV Wong In & positive Kelly");
        check(std::isfinite(pmRich.n0) && pmRich.score > 0.0, "Positive N0 and SCORE");
    }

    // 9. Mode-safe restoreCard & flooredTrueCount
    {
        CdEngine eng(Rules::infinitePreset());
        eng.recordCard(R_5);  // RC +1
        eng.recordCard(R_ACE); // RC 0
        eng.recordCard(R_6);  // RC +1
        check(eng.runningCount() == 1, "RC == +1");
        check(eng.restoreCard(R_ACE), "restoreCard(R_ACE) succeeds");
        check(eng.runningCount() == 2, "RC == +2 after restoring Ace");
        check(eng.deck().remaining[R_ACE] == 32, "Ace count restored to 32");

        // Negative TC flooring check: TC = -0.5 -> flooredTC = -1
        CdEngine negEng(Rules::infinitePreset());
        negEng.recordCard(R_10); // RC = -1, dr ~ 7.98 -> TC ~ -0.125 -> floor = -1
        check(negEng.flooredTrueCount() == -1, "Negative TC -0.125 floors to -1");
    }

    // 10. Late Surrender check
    {
        Rules rLs = Rules::classicPreset(false, 1);
        rLs.lateSurrender = true;
        CdEngine eng(rLs);
        Hand h16{R_10, R_6};
        recordRemoved(eng, h16, R_10);
        EvResult ev = eng.evaluate(h16, R_10);
        check(ev.best == Action::Surrender, "16 vs 10 with LS -> Surrender (-0.50)");
        checkNear(ev.surrender, -0.5, 1e-9, "Surrender EV = -0.5");
    }

    // 11. Live 30x10 Strategy Grid check
    {
        CdEngine eng(Rules::infinitePreset());
        StrategyGrid g = eng.strategyGrid(false, 0.01);
        check(g.hard.size() == 12 && g.soft.size() == 8 && g.pairs.size() == 10,
              "Grid has 12 hard, 8 soft, 10 pair rows");
        // Hard 11 is row 4 (<=7,8,9,10,11), Dealer 6 is col 4 (2,3,4,5,6)
        check(g.hard[4].label == "11" && g.hard[4].cells[4].code == "D",
              "Grid 11 vs 6 -> D");
        // Hard 16 is row 9, Dealer 10 is col 8
        check(g.hard[9].label == "16" && g.hard[9].cells[8].code == "H",
              "Fresh Grid 16 vs 10 -> H");
        // Soft A,7 is soft[5], Dealer 4 is col 2 -> Ds
        check(g.soft[5].label == "A,7" && g.soft[5].cells[2].code == "Ds",
              "Grid A,7 vs 4 -> Ds");
        // Pair 8,8 is pairs[6], Dealer 10 is col 8 -> P in Peek
        check(g.pairs[6].label == "8,8" && g.pairs[6].cells[8].code == "P",
              "Grid 8,8 vs 10 Peek -> P");

        // Deplete low cards -> 16 vs 10 flips to S* (deviation) & Insurance goes +EV
        for (int i = 0; i < 16; ++i) {
            eng.recordCard(R_2);
            eng.recordCard(R_3);
            eng.recordCard(R_4);
            eng.recordCard(R_5);
            eng.recordCard(R_6);
        }
        StrategyGrid gRich = eng.strategyGrid(false, 0.01);
        check(gRich.hard[9].cells[8].code == "S" && gRich.hard[9].cells[8].isDeviation,
              "High-count Grid 16 vs 10 flips to S deviation");
        check(gRich.takeInsurance && gRich.insuranceEv > 0.0,
              "High-count Grid flags Insurance +EV");
        check(gRich.deviationCount > 0, "Grid tracks active CD deviation count");

        // ENHC Grid 8,8 vs 10 -> H
        CdEngine enhcEng(Rules::classicPreset(true, 3));
        StrategyGrid gEnhc = enhcEng.strategyGrid(false, 0.01);
        check(gEnhc.pairs[6].cells[8].code == "H", "Grid 8,8 vs 10 ENHC -> H");
    }

    // 12. 8-Deck Deviations, Insurance Boundary, and Skewed 8D Side Bets
    {
        // 6,6 NDAS Basic Strategy fix: 6,6 vs 2 = Hit, 6,6 vs 6 = Split (not a deviation!)
        CdEngine infEng(Rules::infinitePreset());
        StrategyGrid gInf = infEng.strategyGrid(false, 0.01);
        check(gInf.pairs[4].label == "6,6" && gInf.pairs[4].cells[4].code == "P" &&
                  !gInf.pairs[4].cells[4].isDeviation,
              "8D NDAS 6,6 vs 6 is Split in both CD and Basic Strategy");
        check(gInf.pairs[4].cells[0].code == "H" && !gInf.pairs[4].cells[0].isDeviation,
              "8D NDAS 6,6 vs 2 is Hit in both CD and Basic Strategy");

        // Illustrious 18 & Fab 4 crossovers in 8D
        auto checkFlips = [](const char* name, Rules r, Hand h, Rank up, int lowSets, Action exp) {
            CdEngine eng(r);
            recordRemoved(eng, h, up);
            for (int k = 0; k < lowSets; ++k) {
                for (Rank lr : {R_2, R_3, R_4, R_5, R_6}) eng.recordCard(lr);
            }
            EvResult ev = eng.evaluate(h, up);
            check(ev.best == exp && ev.isDeviation, name);
        };
        Rules rCls = Rules::classicPreset(false, 1);
        checkFlips("8D I18 15 vs 10 -> Stand", rCls, {R_10, R_5}, R_10, 8, Action::Stand);
        checkFlips("8D I18 10,10 vs 5 -> Split", rCls, {R_10, R_10}, R_5, 8, Action::Split);
        checkFlips("8D I18 10,10 vs 6 -> Split", rCls, {R_10, R_10}, R_6, 8, Action::Split);
        checkFlips("8D I18 10 vs 10 -> Double", rCls, {R_6, R_4}, R_10, 10, Action::Double);
        checkFlips("8D I18 12 vs 3 -> Stand", rCls, {R_10, R_2}, R_3, 5, Action::Stand);
        checkFlips("8D I18 12 vs 2 -> Stand", rCls, {R_10, R_2}, R_2, 11, Action::Stand);
        checkFlips("8D I18 11 vs A -> Double", rCls, {R_6, R_5}, R_ACE, 3, Action::Double);
        checkFlips("8D I18 9 vs 2 -> Double", rCls, {R_6, R_3}, R_2, 4, Action::Double);
        checkFlips("8D I18 10 vs A -> Double", rCls, {R_6, R_4}, R_ACE, 8, Action::Double);
        checkFlips("8D I18 9 vs 7 -> Double", rCls, {R_6, R_3}, R_7, 7, Action::Double);
        checkFlips("8D I18 16 vs 9 -> Stand", rCls, {R_10, R_6}, R_9, 7, Action::Stand);

        Rules rLs = Rules::classicPreset(false, 1);
        rLs.lateSurrender = true;
        checkFlips("8D Fab4 14 vs 10 -> Surrender", rLs, {R_10, R_4}, R_10, 7, Action::Surrender);
        checkFlips("8D Fab4 15 vs 9 -> Surrender", rLs, {R_10, R_5}, R_9, 4, Action::Surrender);

        // 8D Insurance exact 1/3 boundary (128/387 < 1/3 -> NO, 128/383 > 1/3 -> TAKE)
        CdEngine insEng(Rules::infinitePreset());
        const Rank nonTens[8] = {R_2, R_3, R_4, R_5, R_6, R_7, R_8, R_9};
        for (int i = 0; i < 29; ++i) insEng.recordCard(nonTens[i % 8]);
        auto gBelow = insEng.strategyGrid(false, 0.01);
        check(!gBelow.takeInsurance && gBelow.insuranceEv < 0.0, "8D Ins 128/387 < 1/3 -> NO");
        for (int i = 29; i < 33; ++i) insEng.recordCard(nonTens[i % 8]);
        auto gAbove = insEng.strategyGrid(false, 0.01);
        check(gAbove.takeInsurance && gAbove.insuranceEv > 0.0, "8D Ins 128/383 > 1/3 -> TAKE");

        // 8D Bust It +EV on depleted A,7,8,9 shoe (matches MC 2M ~ +0.129)
        CdEngine bustEng(Rules::infinitePreset());
        for (Rank r : {R_ACE, R_7, R_8, R_9}) {
            for (int k = 0; k < 28; ++k) bustEng.recordCard(r);
        }
        auto sbBust = bustEng.sideBets(R_NONE, 0.25);
        check(sbBust.bustIt.profitable && sbBust.bustIt.kellyUnits > 0.0,
              "8D Bust It detects +EV on A/7/8/9-depleted shoe");
        checkNear(sbBust.bustIt.ev, 0.12617, 0.002, "8D Bust It skewed EV = +12.62%");

        // 8D Any Pair / Perfect Pairs +EV on rank-concentrated 8D shoe
        CdEngine pairEng(Rules::classicPreset(false, 1));
        for (int r = R_ACE; r <= R_Q; ++r) {
            for (int k = 0; k < 28; ++k) pairEng.recordCard(static_cast<Rank>(r));
        }
        auto sbPair = pairEng.sideBets(R_NONE, 0.25);
        check(sbPair.perfectPairs.profitable && sbPair.perfectPairs.kellyUnits > 0.0,
              "8D Perfect Pairs detects +EV on rank-skewed shoe");
    }

    std::cout << "All " << g_passed << " verification checks passed!\n";
    return 0;
}
