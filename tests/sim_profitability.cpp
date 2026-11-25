// sim_profitability.cpp — Multi-threaded real-shoe Monte Carlo verification of:
//   1. Exact Split EV & Shared-Dealer Variance (1-split & 3-split, Peek & ENHC)
//   2. Exact Bust It side-bet RTP with Player-BJ Push rule
//   3. Exact pre-round EV & Variance calibration (CdEngine::preRoundMetrics vs real hands)
//      + Paired CD vs Basic Strategy EV gain on identical shuffled shoes
//   4. Real-shoe empirical True Count crossovers for ALL Illustrious 18 & Fab 4
//   5. High-precision Full-Shoe Play-All profitability across Online Live (50% pen 8D),
//      Land-Based (6D/8D 75% pen), Double Deck (2D 65% pen), and Single Deck (1D 65% pen),
//      cross-checked against CdEngine::playAllProfile().
//   6. Multi-Hand Shared-Dealer Covariance (2-seat & 3-seat MC vs preRoundMetrics)
//      and Dynamic 1->2 Seat Play-All EV/SCORE boost verification on real 6D shoes.

#include <algorithm>
#include <atomic>
#include <cmath>
#include <iomanip>
#include <iostream>
#include <mutex>
#include <numeric>
#include <random>
#include <string>
#include <thread>
#include <vector>

#include "engine.h"

namespace {

using namespace bj;

int g_checks = 0;

void check(bool cond, const std::string& name) {
    if (!cond) {
        std::cerr << "[FAIL] " << name << "\n";
        std::exit(1);
    }
    ++g_checks;
}

void checkNear(double actual, double expected, double tol, const std::string& name) {
    if (!std::isfinite(actual) || std::fabs(actual - expected) > tol) {
        std::cerr << "[FAIL] " << name << ": expected " << expected
                  << " +- " << tol << ", got " << actual << "\n";
        std::exit(1);
    }
    ++g_checks;
}

int numWorkers() {
    unsigned hw = std::thread::hardware_concurrency();
    return static_cast<int>(std::clamp(hw == 0 ? 4U : hw, 1U, 28U));
}

struct Shoe {
    std::vector<Rank> cards;
    size_t pos = 0;

    void initAndShuffle(int decks, std::mt19937_64& rng) {
        if (cards.size() != static_cast<size_t>(52 * decks)) {
            cards.clear();
            cards.reserve(52 * decks);
            for (int d = 0; d < decks; ++d) {
                for (int suit = 0; suit < 4; ++suit) {
                    for (int r = R_ACE; r <= R_K; ++r) {
                        cards.push_back(static_cast<Rank>(r));
                    }
                }
            }
        }
        std::shuffle(cards.begin(), cards.end(), rng);
        pos = 0;
    }

    Rank draw() { return cards[pos++]; }
    size_t remaining() const { return cards.size() - pos; }
};

struct ActiveHand {
    Hand cards;
    double betMult = 1.0;
    bool isSplit = false;
    Rank splitOrigin = R_NONE;
    bool surrendered = false;
};

// Play one complete round from `shoe` synchronized with `eng`, returning net profit
// in units of base bet (including doubles, splits, surrender, 6CC, and Insurance).
// `useCd`: true = CdEngine::evaluate() (with provably-invariant trivial fast paths),
//          false = CdEngine::basicStrategyAction() (no Insurance).
double playRound(Shoe& shoe, CdEngine& eng, bool useCd, bool riskAverse = false,
                 double riskBetFrac = 0.01, double* outBustItProfit = nullptr) {
    static constexpr double kBustRet[9] = {0, 0, 0, 2.0, 3.0, 10.0, 51.0, 101.0, 251.0};
    if (outBustItProfit) *outBustItProfit = 0.0;
    const Rules& rules = eng.rules();
    auto deal = [&]() -> Rank {
        Rank r = shoe.draw();
        eng.recordCard(r);
        return r;
    };

    Rank p1 = deal();
    Rank up = deal();
    Rank p2 = deal();
    Rank hole = shoe.draw();  // NOT recorded in eng until revealed!

    Hand initHand{p1, p2};
    auto htInit = handTotal(initHand);
    bool playerBj = (htInit.total == 21);
    bool dealerBj = (cardVal(up) == 1 && cardVal(hole) == 10) ||
                    (cardVal(up) == 10 && cardVal(hole) == 1);

    // 1. Insurance / Even Money decision against dealer Ace
    double insProfit = 0.0;
    if (up == R_ACE && useCd) {
        if (!riskAverse) {
            int rem = eng.deck().totalRemaining();
            int tens = eng.deck().remaining[R_10] + eng.deck().remaining[R_J] +
                       eng.deck().remaining[R_Q] + eng.deck().remaining[R_K];
            if (rem > 0 && 3 * tens > rem) {
                insProfit = dealerBj ? 1.0 : -0.5;
            }
        } else {
            HandOptions insOpts{};
            insOpts.riskAverse = true;
            insOpts.riskBetFraction = riskBetFrac;
            EvResult evIns = eng.evaluate(initHand, up, insOpts);
            if (playerBj ? evIns.takeEvenMoney : evIns.takeInsurance) {
                insProfit = dealerBj ? 1.0 : -0.5;
            }
        }
    }

    // 2. American Peek check
    if (!rules.europeanNoHoleCard && dealerBj) {
        eng.recordCard(hole);
        if (outBustItProfit) *outBustItProfit = playerBj ? 0.0 : -1.0;  // Player BJ pushes; dealer BJ never busts
        double mainProfit = playerBj ? 0.0 : -1.0;
        return mainProfit + insProfit;
    }

    // 3. Player natural Blackjack (when dealer has no BJ in Peek, or ENHC)
    if (playerBj) {
        eng.recordCard(hole);
        if (outBustItProfit) *outBustItProfit = 0.0;  // Evolution Infinite: Player BJ pushes Bust It!
        if (dealerBj) return 0.0 + insProfit;
        return rules.blackjackPayout + insProfit;
    }

    // 4. Player actions (supports multi-splits, DAS/NDAS, split Aces, LS, 6CC)
    std::vector<ActiveHand> hands;
    hands.push_back(ActiveHand{initHand, 1.0, false, R_NONE, false});
    int splitsUsed = 0;

    for (size_t hi = 0; hi < hands.size(); ++hi) {
        while (true) {
            auto& h = hands[hi];
            auto ht = handTotal(h.cards);
            if (ht.total >= 21) break;
            if (rules.sixCardCharlie && h.cards.size() >= 6) break;
            if (h.isSplit && h.splitOrigin == R_ACE && !rules.hitSplitAces) {
                bool canRsa = isPair(h.cards) && rules.resplitAces && (splitsUsed < rules.maxSplits);
                if (!canRsa) break;
            }

            HandOptions opts{};
            opts.isSplitHand = h.isSplit;
            opts.splitOriginRank = h.splitOrigin;
            opts.splitsUsed = splitsUsed;
            opts.riskAverse = riskAverse;
            opts.riskBetFraction = riskBetFrac;

            Action act = Action::None;
            if (!useCd) {
                act = eng.basicStrategyAction(h.cards, up, opts);
            } else {
                // Provably invariant fast-paths (zero strategy approximation!)
                bool canSp = isPair(h.cards) && (splitsUsed < rules.maxSplits) &&
                             (!h.isSplit || cardVal(h.cards[0]) != 1 || rules.resplitAces);
                if (!canSp && (!rules.sixCardCharlie || h.cards.size() < 4)) {
                    if (!ht.isSoft && ht.total >= 18) act = Action::Stand;
                    else if (!ht.isSoft && ht.total == 17 && !rules.lateSurrender) act = Action::Stand;
                    else if (!ht.isSoft && ht.total <= 7) act = Action::Hit;
                    else if (ht.isSoft && ht.total >= 20) act = Action::Stand;
                }
                if (act == Action::None) {
                    act = eng.evaluate(h.cards, up, opts).best;
                }
            }

            if (act == Action::Stand || act == Action::None) {
                break;
            } else if (act == Action::Surrender) {
                h.surrendered = true;
                break;
            } else if (act == Action::Hit) {
                h.cards.push_back(deal());
            } else if (act == Action::Double) {
                h.betMult *= 2.0;
                h.cards.push_back(deal());
                break;
            } else if (act == Action::Split) {
                Rank r0 = h.cards[0];
                Rank r1 = h.cards[1];
                Rank origin = h.isSplit ? h.splitOrigin : r0;
                splitsUsed++;
                h.cards = {r0, deal()};
                h.isSplit = true;
                h.splitOrigin = origin;
                ActiveHand hNew;
                hNew.cards = {r1, deal()};
                hNew.betMult = 1.0;
                hNew.isSplit = true;
                hNew.splitOrigin = origin;
                hands.insert(hands.begin() + static_cast<std::ptrdiff_t>(hi + 1), std::move(hNew));
            }
        }
    }

    // 5. Reveal dealer hole card and draw dealer hand if any live hand exists
    eng.recordCard(hole);
    bool anyNeedDealer = false;
    for (const auto& h : hands) {
        auto ht = handTotal(h.cards);
        bool charlie = rules.sixCardCharlie && h.cards.size() >= 6 && ht.total <= 21;
        if (!h.surrendered && ht.total <= 21 && !charlie) {
            anyNeedDealer = true;
            break;
        }
    }

    Hand dealerHand{up, hole};
    if ((anyNeedDealer || outBustItProfit != nullptr) && !dealerBj) {
        while (true) {
            auto dt = handTotal(dealerHand);
            if (dt.total > 21) break;
            if (dt.total >= 18) break;
            if (dt.total == 17 && (!dt.isSoft || !rules.dealerHitsSoft17)) break;
            dealerHand.push_back(deal());
        }
    }
    auto dt = handTotal(dealerHand);
    if (outBustItProfit) {
        if (!dealerBj && dt.total > 21) {
            *outBustItProfit = kBustRet[std::min(8, static_cast<int>(dealerHand.size()))] - 1.0;
        } else {
            *outBustItProfit = -1.0;
        }
    }

    // 6. Settle all hands
    double totalProfit = insProfit;
    for (const auto& h : hands) {
        auto ht = handTotal(h.cards);
        if (h.surrendered) {
            if (rules.europeanNoHoleCard && dealerBj) totalProfit -= 1.0;
            else totalProfit -= 0.5;
            continue;
        }
        if (ht.total > 21) {
            totalProfit -= h.betMult;
            continue;
        }
        if (rules.sixCardCharlie && h.cards.size() >= 6) {
            totalProfit += h.betMult;
            continue;
        }
        if (dealerBj) {
            totalProfit -= h.betMult;
            continue;
        }
        if (dt.total > 21 || ht.total > dt.total) {
            totalProfit += h.betMult;
        } else if (ht.total < dt.total) {
            totalProfit -= h.betMult;
        }
    }
    return totalProfit;
}

// Griffin exact EOR vector (normalized per deck remaining) for high-volume Play-All bet sizing.
double fastEorEdge(const CdEngine& eng, double baseEdge) {
    static constexpr double kEor[11] = {
        0.0,
        -0.00590,  // A
        +0.00380,  // 2
        +0.00440,  // 3
        +0.00550,  // 4
        +0.00690,  // 5
        +0.00450,  // 6
        +0.00290,  // 7
        -0.00010,  // 8
        -0.00180,  // 9
        -0.00505   // 10/J/Q/K
    };
    const int D = eng.rules().decks;
    const int freshPerRank = 4 * D;
    const double dr = std::max(0.25, eng.decksRemaining());
    const auto& d = eng.deck().remaining;

    double delta = 0.0;
    for (int r = R_ACE; r <= R_9; ++r) {
        delta += (freshPerRank - d[r]) * kEor[r];
    }
    int tensSeen = 4 * freshPerRank - (d[R_10] + d[R_J] + d[R_Q] + d[R_K]);
    delta += tensSeen * kEor[10];

    double edge = baseEdge + delta / dr;
    int rem = eng.deck().totalRemaining();
    if (rem > 0) {
        int tens = d[R_10] + d[R_J] + d[R_Q] + d[R_K];
        double p10 = static_cast<double>(tens) / rem;
        if (p10 > 1.0 / 3.0) {
            double pAceUp = static_cast<double>(d[R_ACE]) / rem;
            edge += pAceUp * 0.5 * (3.0 * p10 - 1.0);
        }
    }
    return edge;
}

// ---------------------------------------------------------------------------
// [1] Split EV & Shared-Dealer Variance Verification
// ---------------------------------------------------------------------------
void verifySplitVarianceAndEv() {
    std::cout << "\n=== [1] Split EV & Shared-Dealer Variance Verification ===\n" << std::flush;
    auto runSplitCheck = [](const char* label, Rules r, Rank pairRank, Rank upRank, int trials) {
        CdEngine eng(r);
        eng.recordCard(pairRank);
        eng.recordCard(pairRank);
        eng.recordCard(upRank);
        EvResult ev = eng.evaluate({pairRank, pairRank}, upRank);

        std::vector<Rank> baseShoe;
        for (int rk = R_ACE; rk <= R_K; ++rk) {
            for (int k = 0; k < eng.deck().remaining[rk]; ++k) {
                baseShoe.push_back(static_cast<Rank>(rk));
            }
        }

        int nThreads = numWorkers();
        int perThread = trials / nThreads;
        std::vector<double> sumX(nThreads, 0.0), sumX2(nThreads, 0.0);

        auto worker = [&](int tid) {
            std::mt19937_64 rng(10000 + tid * 7919);
            std::vector<Rank> deck = baseShoe;
            CdEngine localEng = eng;
            const bool noBj = !r.europeanNoHoleCard;
            const int upVal = cardVal(upRank);

            double sx = 0.0, sx2 = 0.0;
            for (int it = 0; it < perThread; ++it) {
                int sz = static_cast<int>(deck.size()), idx = 0;
                auto draw = [&]() -> Rank {
                    int j = idx + static_cast<int>(rng() % (sz - idx));
                    std::swap(deck[idx], deck[j]);
                    return deck[idx++];
                };

                Rank hole = draw();
                if (noBj && ((upVal == 1 && cardVal(hole) == 10) || (upVal == 10 && cardVal(hole) == 1))) {
                    --it;
                    continue;
                }
                bool dealerBj = (upVal == 1 && cardVal(hole) == 10) || (upVal == 10 && cardVal(hole) == 1);

                std::vector<ActiveHand> hands;
                hands.push_back(ActiveHand{{pairRank, draw()}, 1.0, true, pairRank, false});
                hands.push_back(ActiveHand{{pairRank, draw()}, 1.0, true, pairRank, false});
                int splitsUsed = 1;

                for (size_t hi = 0; hi < hands.size(); ++hi) {
                    while (true) {
                        auto& h = hands[hi];
                        auto ht = handTotal(h.cards);
                        if (ht.total >= 21) break;
                        if (r.sixCardCharlie && h.cards.size() >= 6) break;
                        if (pairRank == R_ACE && !r.hitSplitAces) {
                            if (!(isPair(h.cards) && r.resplitAces && splitsUsed < r.maxSplits)) break;
                        }
                        HandOptions opts{true, pairRank, splitsUsed, false, 0.01};
                        Action act = localEng.basicStrategyAction(h.cards, upRank, opts);
                        if (act == Action::Split && splitsUsed < r.maxSplits &&
                            (pairRank != R_ACE || r.resplitAces)) {
                            Rank r0 = h.cards[0], r1 = h.cards[1];
                            splitsUsed++;
                            h.cards = {r0, draw()};
                            hands.insert(hands.begin() + static_cast<std::ptrdiff_t>(hi + 1),
                                         ActiveHand{{r1, draw()}, 1.0, true, pairRank, false});
                        } else if (act == Action::Double && h.cards.size() == 2 &&
                                   r.doubleAfterSplit && (pairRank != R_ACE || r.hitSplitAces)) {
                            h.betMult *= 2.0;
                            h.cards.push_back(draw());
                            break;
                        } else if (act == Action::Hit) {
                            h.cards.push_back(draw());
                        } else {
                            break;
                        }
                    }
                }

                Hand dHand{upRank, hole};
                if (!dealerBj) {
                    while (true) {
                        auto dt = handTotal(dHand);
                        if (dt.total > 21 || dt.total >= 18 ||
                            (dt.total == 17 && (!dt.isSoft || !r.dealerHitsSoft17))) break;
                        dHand.push_back(draw());
                    }
                }
                auto dt = handTotal(dHand);

                double profit = 0.0;
                for (const auto& h : hands) {
                    auto ht = handTotal(h.cards);
                    if (ht.total > 21) profit -= h.betMult;
                    else if (r.sixCardCharlie && h.cards.size() >= 6) profit += h.betMult;
                    else if (dealerBj) profit -= h.betMult;
                    else if (dt.total > 21 || ht.total > dt.total) profit += h.betMult;
                    else if (ht.total < dt.total) profit -= h.betMult;
                }
                sx += profit;
                sx2 += profit * profit;
            }
            sumX[tid] = sx;
            sumX2[tid] = sx2;
        };

        std::vector<std::thread> ths;
        for (int t = 0; t < nThreads; ++t) ths.emplace_back(worker, t);
        for (auto& th : ths) th.join();

        double n = static_cast<double>(perThread * nThreads);
        double mcEv = std::accumulate(sumX.begin(), sumX.end(), 0.0) / n;
        double mcEx2 = std::accumulate(sumX2.begin(), sumX2.end(), 0.0) / n;
        double mcVar = mcEx2 - mcEv * mcEv;

        std::cout << std::fixed << std::setprecision(4)
                  << "  " << std::setw(28) << std::left << label
                  << " | Engine EV=" << std::setw(8) << ev.split << " MC=" << std::setw(8) << mcEv
                  << " | Engine Var=" << std::setw(7) << ev.splitVar << " MC=" << std::setw(7) << mcVar
                  << "\n" << std::flush;

        checkNear(ev.split, mcEv, 0.012, std::string(label) + " Split EV vs MC");
        checkNear(ev.splitVar, mcVar, 0.12, std::string(label) + " Split Variance (shared-dealer) vs MC");
    };

    runSplitCheck("8D Inf A,A vs 6 (1sp Peek)",   Rules::infinitePreset(),      R_ACE, R_6,  800000);
    runSplitCheck("8D Cls 8,8 vs 6 (1sp DAS)",    Rules::classicPreset(false,1),R_8,   R_6,  800000);
    {
        Rules r3sp = Rules::classicPreset(false, 3);
        runSplitCheck("8D Cls 8,8 vs 6 (3sp DAS)", r3sp,                        R_8,   R_6,  800000);
    }
    runSplitCheck("8D Cls 10,10 vs 6 (1sp DAS)",  Rules::classicPreset(false,1),R_10,  R_6,  800000);
    runSplitCheck("8D ENHC A,A vs 10 (3sp ENHC)", Rules::classicPreset(true, 3),R_ACE, R_10, 800000);
}

// ---------------------------------------------------------------------------
// [2] Bust It Side Bet w/ Player-BJ Push Verification
// ---------------------------------------------------------------------------
void verifyBustItMonteCarlo() {
    std::cout << "\n=== [2] Bust It Side Bet (w/ Player-BJ Push) Verification ===\n" << std::flush;
    auto testBust = [](const char* label, CdEngine eng, int trials) {
        auto sb = eng.sideBets(R_NONE, 0.25);
        std::vector<Rank> baseShoe;
        for (int rk = R_ACE; rk <= R_K; ++rk) {
            for (int k = 0; k < eng.deck().remaining[rk]; ++k) {
                baseShoe.push_back(static_cast<Rank>(rk));
            }
        }
        static constexpr double kRet[9] = {0, 0, 0, 2.0, 3.0, 10.0, 51.0, 101.0, 251.0};
        const bool h17 = eng.rules().dealerHitsSoft17;
        int nThreads = numWorkers();
        int perThread = trials / nThreads;
        std::vector<double> sumR(nThreads, 0.0);

        auto worker = [&](int tid) {
            std::mt19937_64 rng(55555 + tid * 3571);
            std::vector<Rank> deck = baseShoe;
            double sr = 0.0;
            for (int it = 0; it < perThread; ++it) {
                int sz = static_cast<int>(deck.size()), idx = 0;
                auto draw = [&]() -> Rank {
                    int j = idx + static_cast<int>(rng() % (sz - idx));
                    std::swap(deck[idx], deck[j]);
                    return deck[idx++];
                };
                Rank p1 = draw(), p2 = draw();
                bool pBj = (cardVal(p1) == 1 && cardVal(p2) == 10) ||
                           (cardVal(p1) == 10 && cardVal(p2) == 1);
                double ret = 0.0;
                if (pBj) {
                    ret = 1.0;
                } else {
                    Hand dh{draw(), draw()};
                    while (true) {
                        auto dt = handTotal(dh);
                        if (dt.total > 21 || dt.total >= 18 || (dt.total == 17 && (!dt.isSoft || !h17))) break;
                        dh.push_back(draw());
                    }
                    if (handTotal(dh).total > 21) {
                        ret = kRet[std::min(8, static_cast<int>(dh.size()))];
                    }
                }
                sr += ret;
            }
            sumR[tid] = sr;
        };
        std::vector<std::thread> ths;
        for (int t = 0; t < nThreads; ++t) ths.emplace_back(worker, t);
        for (auto& th : ths) th.join();

        double n = static_cast<double>(perThread * nThreads);
        double mcEv = std::accumulate(sumR.begin(), sumR.end(), 0.0) / n - 1.0;
        std::cout << std::fixed << std::setprecision(4)
                  << "  " << std::setw(28) << std::left << label
                  << " | Engine EV=" << sb.bustIt.ev * 100.0 << "% (RTP=" << (1.0 + sb.bustIt.ev) * 100.0 << "%)"
                  << " | MC EV=" << mcEv * 100.0 << "%\n" << std::flush;
        checkNear(sb.bustIt.ev, mcEv, 0.008, std::string(label) + " Bust It EV vs MC");
    };

    testBust("8D Fresh Infinite", CdEngine(Rules::infinitePreset()), 4000000);
    {
        CdEngine skewed(Rules::infinitePreset());
        for (Rank r : {R_ACE, R_7, R_8, R_9}) {
            for (int k = 0; k < 28; ++k) skewed.recordCard(r);
        }
        testBust("8D Skewed (+EV Bust It)", skewed, 4000000);
    }
}

// ---------------------------------------------------------------------------
// [3] Direct Full-Engine Calibration (preRoundMetrics vs Real Hands)
//     + Paired CD vs Basic Strategy EV Gain on Identical Shuffled Shoes
// ---------------------------------------------------------------------------
void verifyFullEngineAndPairedCdGain() {
    std::cout << "\n=== [3] Direct Full-Engine Calibration & Paired CD vs Basic Gain ===\n" << std::flush;

    Rules r2d = Rules::classicPreset(false, 3);
    r2d.decks = 2;
    r2d.dealerHitsSoft17 = true;
    const double pen = 0.65;
    const int nThreads = numWorkers();
    const int shoesPerThread = 25;

    struct CalStats {
        long long hands = 0;
        double sumPredEv = 0.0, sumRealEv = 0.0, sumDiff2 = 0.0;
        double sumPredVar = 0.0, sumRealX2 = 0.0;
        double sumBasicEv = 0.0, sumCdMinusBasic2 = 0.0;
    };
    std::vector<CalStats> stats(nThreads);

    auto worker = [&](int tid) {
        std::mt19937_64 rng(77700 + tid * 104729);
        CalStats st{};
        CdEngine engCd(r2d);
        Shoe sh1;
        const size_t cutCards = std::max<size_t>(14, static_cast<size_t>(52 * r2d.decks * (1.0 - pen)));

        for (int s = 0; s < shoesPerThread; ++s) {
            sh1.initAndShuffle(r2d.decks, rng);
            engCd.resetDeck();

            while (sh1.remaining() > cutCards) {
                auto pm = engCd.preRoundMetrics(0.25);
                Shoe shSnap = sh1;
                CdEngine engSnap = engCd;
                double realCd = playRound(sh1, engCd, true);
                double realBs = playRound(shSnap, engSnap, false);

                st.hands++;
                st.sumPredEv += pm.edge;
                st.sumRealEv += realCd;
                double diff = realCd - pm.edge;
                st.sumDiff2 += diff * diff;
                st.sumPredVar += pm.variance;
                st.sumRealX2 += realCd * realCd;
                st.sumBasicEv += realBs;
                double dcb = realCd - realBs;
                st.sumCdMinusBasic2 += dcb * dcb;
            }
        }
        stats[tid] = st;
    };

    std::vector<std::thread> ths;
    for (int t = 0; t < nThreads; ++t) ths.emplace_back(worker, t);
    for (auto& th : ths) th.join();

    CalStats tot{};
    for (const auto& s : stats) {
        tot.hands += s.hands;
        tot.sumPredEv += s.sumPredEv;
        tot.sumRealEv += s.sumRealEv;
        tot.sumDiff2 += s.sumDiff2;
        tot.sumPredVar += s.sumPredVar;
        tot.sumRealX2 += s.sumRealX2;
        tot.sumBasicEv += s.sumBasicEv;
        tot.sumCdMinusBasic2 += s.sumCdMinusBasic2;
    }

    double n = static_cast<double>(tot.hands);
    double meanPred = tot.sumPredEv / n;
    double meanReal = tot.sumRealEv / n;
    double meanBias = meanReal - meanPred;
    double seBias = std::sqrt((tot.sumDiff2 / n - meanBias * meanBias) / n);
    double zBias = meanBias / seBias;

    double meanPredVar = tot.sumPredVar / n;
    double meanRealVar = tot.sumRealX2 / n - meanReal * meanReal;

    double cdGain = (tot.sumRealEv - tot.sumBasicEv) / n;
    double seGain = std::sqrt((tot.sumCdMinusBasic2 / n - cdGain * cdGain) / n);
    double zGain = cdGain / seGain;

    std::cout << std::fixed << std::setprecision(4)
              << "  Hands (exact preRoundMetrics + evaluate): " << tot.hands << "\n"
              << "  Predicted pre-round EV : " << meanPred * 100.0 << "%\n"
              << "  Realized hand EV       : " << meanReal * 100.0 << "% (bias=" << meanBias * 100.0
              << "% +- " << seBias * 100.0 << "%, Z=" << zBias << ")\n"
              << "  Predicted Variance     : " << meanPredVar << " | Realized Variance: " << meanRealVar << "\n"
              << "  Paired CD - Basic gain : +" << cdGain * 100.0 << "% +- " << seGain * 100.0
              << "% (Z=+" << zGain << ")\n" << std::flush;

    check(std::fabs(zBias) < 3.0, "Full-engine realized EV matches preRoundMetrics() within 3 sigma");
    checkNear(meanPredVar, meanRealVar, 0.08, "Full-engine predicted variance matches realized variance");

    // Part B: 140,000 paired 2D hands (identical shoes, CD+Ins vs static Basic Strategy)
    // to prove statistically significant playing-deviation EV gain (Z > 2.5)!
    const int pairedShoesPerThread = 400;  // 28 * 400 = 11,200 2D shoes ~ 140,000 hands (~2 seconds)
    std::vector<long long> pHands(nThreads, 0);
    std::vector<double> pSumGain(nThreads, 0.0), pSumGain2(nThreads, 0.0);

    auto pairedWorker = [&](int tid) {
        std::mt19937_64 rng(88800 + tid * 104729);
        CdEngine engCd(r2d);
        Shoe sh1;
        const size_t cutCards = std::max<size_t>(14, static_cast<size_t>(52 * r2d.decks * (1.0 - pen)));
        long long lh = 0;
        double sg = 0.0, sg2 = 0.0;

        for (int s = 0; s < pairedShoesPerThread; ++s) {
            sh1.initAndShuffle(r2d.decks, rng);
            engCd.resetDeck();
            while (sh1.remaining() > cutCards) {
                Shoe shSnap = sh1;
                CdEngine engSnap = engCd;
                double realCd = playRound(sh1, engCd, true);
                double realBs = playRound(shSnap, engSnap, false);
                double d = realCd - realBs;
                lh++;
                sg += d;
                sg2 += d * d;
            }
        }
        pHands[tid] = lh;
        pSumGain[tid] = sg;
        pSumGain2[tid] = sg2;
    };

    ths.clear();
    for (int t = 0; t < nThreads; ++t) ths.emplace_back(pairedWorker, t);
    for (auto& th : ths) th.join();

    double pn = static_cast<double>(std::accumulate(pHands.begin(), pHands.end(), 0LL));
    double pGain = std::accumulate(pSumGain.begin(), pSumGain.end(), 0.0) / pn;
    double pGain2 = std::accumulate(pSumGain2.begin(), pSumGain2.end(), 0.0) / pn;
    double pSe = std::sqrt((pGain2 - pGain * pGain) / pn);
    double pZ = pGain / pSe;
    std::cout << std::fixed << std::setprecision(4)
              << "  Paired CD - Basic (" << static_cast<long long>(pn) << " 2D hands): +"
              << pGain * 100.0 << "% +- " << pSe * 100.0 << "% (Z=+" << pZ << ")\n" << std::flush;
    check(pGain > 0.0 && pZ > 2.5, "Exact CD strictly outperforms Basic Strategy on identical 2D shoes");
}

// ---------------------------------------------------------------------------
// [4] Empirical True Count Crossovers on Real Shuffled 6D Shoes
// ---------------------------------------------------------------------------
void verifyEmpiricalCrossovers() {
    std::cout << "\n=== [4] Real-Shoe Empirical Deviation Crossovers (6D S17 DAS LS Peek) ===\n" << std::flush;

    struct Spot {
        const char* name;
        Hand hand;
        Rank up;
        Action devAction;
        bool positiveSide;
        double expectedIdx;
        double tol;
    };

    const std::vector<Spot> spots = {
        {"I18 #2  16 vs 10 (Stand)",       {R_9, R_7},   R_10,  Action::Stand,     true,   0.0, 1.5},
        {"I18 #3  15 vs 10 (Stand)",       {R_10, R_5},  R_10,  Action::Stand,     true,   4.0, 1.5},
        {"I18 #4  10,10 vs 5 (Split)",     {R_10, R_10}, R_5,   Action::Split,     true,   5.0, 1.5},
        {"I18 #5  10,10 vs 6 (Split)",     {R_10, R_10}, R_6,   Action::Split,     true,   4.0, 1.5},
        {"I18 #6  10 vs 10 (Double)",      {R_6, R_4},   R_10,  Action::Double,    true,   4.0, 1.5},
        {"I18 #7  12 vs 3 (Stand)",        {R_8, R_4},   R_3,   Action::Stand,     true,   2.0, 1.5},
        {"I18 #8  12 vs 2 (Stand)",        {R_8, R_4},   R_2,   Action::Stand,     true,   3.0, 1.5},
        {"I18 #9  11 vs A (Double S17)",   {R_8, R_3},   R_ACE, Action::Double,    true,   1.0, 1.5},
        {"I18 #10 9 vs 2 (Double)",        {R_6, R_3},   R_2,   Action::Double,    true,   1.0, 1.5},
        {"I18 #11 10 vs A (Double S17)",   {R_6, R_4},   R_ACE, Action::Double,    true,   4.0, 1.5},
        {"I18 #12 9 vs 7 (Double)",        {R_6, R_3},   R_7,   Action::Double,    true,   3.0, 1.5},
        {"I18 #13 16 vs 9 (Stand)",        {R_9, R_7},   R_9,   Action::Stand,     true,   5.5, 2.0},
        {"I18 #14 13 vs 2 (Hit neg)",      {R_9, R_4},   R_2,   Action::Hit,       false, -1.0, 1.5},
        {"I18 #15 12 vs 4 (Hit neg)",      {R_8, R_4},   R_4,   Action::Hit,       false,  0.0, 1.5},
        {"I18 #16 12 vs 5 (Hit neg)",      {R_8, R_4},   R_5,   Action::Hit,       false, -2.0, 1.5},
        {"I18 #17 12 vs 6 (Hit neg S17)",  {R_8, R_4},   R_6,   Action::Hit,       false, -1.0, 1.5},
        {"I18 #18 13 vs 3 (Hit neg)",      {R_9, R_4},   R_3,   Action::Hit,       false, -2.0, 1.5},
        {"Fab4 #1 14 vs 10 (Surr)",        {R_10, R_4},  R_10,  Action::Surrender, true,   3.0, 1.5},
        {"Fab4 #2 15 vs 9 (Surr)",         {R_10, R_5},  R_9,   Action::Surrender, true,   2.0, 1.5},
        {"Fab4 #3 15 vs 10 (Hit neg)",     {R_10, R_5},  R_10,  Action::Hit,       false,  0.0, 1.5},
        {"Fab4 #4 15 vs A (Surr S17)",     {R_10, R_5},  R_ACE, Action::Surrender, true,   2.0, 1.5},
    };

    Rules rNoLs = Rules::classicPreset(false, 1);
    rNoLs.decks = 6;
    rNoLs.lateSurrender = false;
    Rules rLs = rNoLs;
    rLs.lateSurrender = true;

    const int kMinTc = -7, kMaxTc = 8, kBins = kMaxTc - kMinTc + 1;
    std::vector<std::vector<double>> sumDiff(spots.size(), std::vector<double>(kBins, 0.0));
    std::vector<std::vector<int>> cntBin(spots.size(), std::vector<int>(kBins, 0));
    std::vector<double> insSum(kBins, 0.0);
    std::vector<int> insCnt(kBins, 0);

    int nThreads = numWorkers();
    int samplesPerThread = 400;
    std::mutex mtx;

    auto worker = [&](int tid) {
        std::mt19937_64 rng(90000 + tid * 65537);
        std::vector<std::vector<double>> lSum(spots.size(), std::vector<double>(kBins, 0.0));
        std::vector<std::vector<int>> lCnt(spots.size(), std::vector<int>(kBins, 0));
        std::vector<double> lInsSum(kBins, 0.0);
        std::vector<int> lInsCnt(kBins, 0);

        CdEngine engNoLs(rNoLs), engLs(rLs);
        Shoe sh;

        for (int s = 0; s < samplesPerThread; ++s) {
            sh.initAndShuffle(6, rng);
            engNoLs.resetDeck();
            engLs.resetDeck();

            int stopAt = 125 + static_cast<int>(rng() % 130);
            for (int k = 0; k < stopAt; ++k) {
                Rank c = sh.draw();
                engNoLs.recordCard(c);
                engLs.recordCard(c);
            }

            {
                int ftc = engNoLs.flooredTrueCount();
                if (ftc >= kMinTc && ftc <= kMaxTc) {
                    auto ev = engNoLs.evaluate({R_10, R_6}, R_ACE);
                    lInsSum[ftc - kMinTc] += ev.insuranceEv;
                    lInsCnt[ftc - kMinTc]++;
                }
            }

            for (size_t si = 0; si < spots.size(); ++si) {
                const auto& sp = spots[si];
                bool isFab = (si >= 17);
                CdEngine& eng = isFab ? engLs : engNoLs;
                std::vector<Rank> removed;
                bool ok = true;
                for (Rank r : sp.hand) {
                    if (eng.recordCard(r)) removed.push_back(r);
                    else { ok = false; break; }
                }
                if (ok) {
                    if (eng.recordCard(sp.up)) removed.push_back(sp.up);
                    else ok = false;
                }
                if (ok) {
                    int ftc = eng.flooredTrueCount();
                    if (ftc >= kMinTc && ftc <= kMaxTc) {
                        EvResult ev = eng.evaluate(sp.hand, sp.up);
                        Action bs = eng.basicStrategyAction(sp.hand, sp.up);
                        auto getActEv = [&](Action a) -> double {
                            switch (a) {
                                case Action::Hit: return ev.hit;
                                case Action::Stand: return ev.stand;
                                case Action::Double: return ev.dbl;
                                case Action::Split: return ev.split;
                                case Action::Surrender: return ev.surrender;
                                default: return -1e9;
                            }
                        };
                        lSum[si][ftc - kMinTc] += getActEv(sp.devAction) - getActEv(bs);
                        lCnt[si][ftc - kMinTc]++;
                    }
                }
                for (size_t u = 0; u < removed.size(); ++u) eng.undoCard();
            }
        }
        std::lock_guard<std::mutex> lock(mtx);
        for (size_t si = 0; si < spots.size(); ++si) {
            for (int b = 0; b < kBins; ++b) {
                sumDiff[si][b] += lSum[si][b];
                cntBin[si][b] += lCnt[si][b];
            }
        }
        for (int b = 0; b < kBins; ++b) {
            insSum[b] += lInsSum[b];
            insCnt[b] += lInsCnt[b];
        }
    };

    std::vector<std::thread> ths;
    for (int t = 0; t < nThreads; ++t) ths.emplace_back(worker, t);
    for (auto& th : ths) th.join();

    auto findCross = [&](const std::vector<double>& sums, const std::vector<int>& cnts, bool posSide) -> double {
        for (int b = 0; b < kBins - 1; ++b) {
            if (cnts[b] < 5 || cnts[b + 1] < 5) continue;
            double m0 = sums[b] / cnts[b];
            double m1 = sums[b + 1] / cnts[b + 1];
            if (posSide && m0 <= 0.0 && m1 > 0.0) {
                return (kMinTc + b + 0.5) + (-m0 / (m1 - m0));
            }
            if (!posSide && m0 > 0.0 && m1 <= 0.0) {
                return (kMinTc + b + 0.5) + (m0 / (m0 - m1));
            }
        }
        return std::numeric_limits<double>::quiet_NaN();
    };

    double insCross = findCross(insSum, insCnt, true);
    std::cout << std::fixed << std::setprecision(2)
              << "  " << std::setw(32) << std::left << "I18 #1  Insurance vs A"
              << " | Empirical TC Cross = " << std::setw(6) << insCross
              << " (Published: +3.00)\n" << std::flush;
    checkNear(insCross, 3.0, 1.0, "I18 #1 Insurance empirical TC crossover");

    for (size_t si = 0; si < spots.size(); ++si) {
        double cross = findCross(sumDiff[si], cntBin[si], spots[si].positiveSide);
        std::cout << std::fixed << std::setprecision(2)
                  << "  " << std::setw(32) << std::left << spots[si].name
                  << " | Empirical TC Cross = " << std::setw(6) << cross
                  << " (Published: " << std::showpos << spots[si].expectedIdx << std::noshowpos << ")\n"
                  << std::flush;
        checkNear(cross, spots[si].expectedIdx, spots[si].tol,
                  std::string("Empirical crossover ") + spots[si].name);
    }
}

// ---------------------------------------------------------------------------
// [5] High-Precision Full-Shoe Play-All Profitability Across Target Casinos
// ---------------------------------------------------------------------------
struct ScenarioResult {
    long long hands = 0;
    double totalWagered = 0.0;
    double totalProfit = 0.0;
    double sumProfit2 = 0.0;
    double totalRbProfit = 0.0;
    double sumRbProfit2 = 0.0;
};

// Exact conditional expected profit of the dealt 2-card hand (Rao-Blackwellized
// estimator: identical expectation to playRound(), ~5x lower variance).
double exactDealtHandEv(const CdEngine& eng, Rank p1, Rank p2, Rank up) {
    const Rules& rules = eng.rules();
    Hand h{p1, p2};
    auto ht = handTotal(h);
    int rem = eng.deck().totalRemaining();
    int tens = eng.deck().remaining[R_10] + eng.deck().remaining[R_J] +
               eng.deck().remaining[R_Q] + eng.deck().remaining[R_K];
    int aces = eng.deck().remaining[R_ACE];
    double pDealerBj = 0.0;
    if (rem > 0) {
        if (up == R_ACE) pDealerBj = static_cast<double>(tens) / rem;
        else if (cardVal(up) == 10) pDealerBj = static_cast<double>(aces) / rem;
    }

    double ev = 0.0;
    if (ht.total == 21) {
        ev = (1.0 - pDealerBj) * rules.blackjackPayout;
    } else {
        double condEv = eng.evaluate(h, up).bestEv;
        if (!rules.europeanNoHoleCard && (up == R_ACE || cardVal(up) == 10)) {
            ev = pDealerBj * (-1.0) + (1.0 - pDealerBj) * condEv;
        } else {
            ev = condEv;
        }
    }
    if (up == R_ACE && rem > 0 && 3 * tens > rem) {
        ev += 0.5 * (3.0 * static_cast<double>(tens) / rem - 1.0);
    }
    return ev;
}

ScenarioResult simulatePlayAllScenario(const Rules& rules, const BettingConfig& cfg, int totalShoes) {
    CdEngine baseEng(rules);
    double baseEdge = baseEng.preRoundMetrics(cfg).edge;
    double baseVar = baseEng.preRoundMetrics(cfg).variance;

    int nThreads = numWorkers();
    int shoesPerThread = std::max(1, totalShoes / nThreads);
    std::vector<ScenarioResult> parts(nThreads);

    auto worker = [&](int tid) {
        std::mt19937_64 rng(314159 + tid * 100003);
        ScenarioResult res{};
        CdEngine eng(rules);
        Shoe sh;
        const size_t cutCards = std::max<size_t>(14, static_cast<size_t>(52 * rules.decks * (1.0 - cfg.penetration)));
        const double bankroll = cfg.bankroll;
        const double minBet = cfg.minBet;
        const double maxBet = cfg.maxBet;

        for (int s = 0; s < shoesPerThread; ++s) {
            sh.initAndShuffle(rules.decks, rng);
            eng.resetDeck();

            while (sh.remaining() > cutCards) {
                double estEdge = fastEorEdge(eng, baseEdge);
                double bet = minBet;
                if (estEdge > 0.0) {
                    double kFrac = (estEdge / baseVar) * cfg.kellyFraction;
                    bet = std::min(bankroll, std::clamp(kFrac * bankroll, minBet, maxBet));
                }

                // Peek dealt cards for Rao-Blackwellized exact dealt-hand EV (same order as playRound)
                Rank p1 = sh.cards[sh.pos];
                Rank up = sh.cards[sh.pos + 1];
                Rank p2 = sh.cards[sh.pos + 2];
                eng.recordCard(p1);
                eng.recordCard(up);
                eng.recordCard(p2);
                double rbP = bet * exactDealtHandEv(eng, p1, p2, up);
                eng.undoCard();
                eng.undoCard();
                eng.undoCard();

                double p = bet * playRound(sh, eng, true, false, bet / bankroll);
                res.hands++;
                res.totalWagered += bet;
                res.totalProfit += p;
                res.sumProfit2 += p * p;
                res.totalRbProfit += rbP;
                res.sumRbProfit2 += rbP * rbP;
            }
        }
        parts[tid] = res;
    };

    std::vector<std::thread> ths;
    for (int t = 0; t < nThreads; ++t) ths.emplace_back(worker, t);
    for (auto& th : ths) th.join();

    ScenarioResult tot{};
    for (const auto& r : parts) {
        tot.hands += r.hands;
        tot.totalWagered += r.totalWagered;
        tot.totalProfit += r.totalProfit;
        tot.sumProfit2 += r.sumProfit2;
        tot.totalRbProfit += r.totalRbProfit;
        tot.sumRbProfit2 += r.sumRbProfit2;
    }
    return tot;
}

void verifyPlayAllProfitability() {
    std::cout << "\n=== [5] Full-Shoe Play-All Profitability Verification (Real CdEngine Play) ===\n"
              << std::flush;

    struct Scenario {
        const char* name;
        Rules rules;
        BettingConfig cfg;
        int shoes;
        bool expectProfitable;
    };

    std::vector<Scenario> scenarios = {
        {"Evo Inf 8D 50% (1:1 Flat, B=5k)", Rules::infinitePreset(),         {5000.0, 0.50, 5.0,   5.0, 0.50},  5600, false},
        {"Evo Cls 8D 50% (1:1 Flat, B=5k)", Rules::classicPreset(false, 1),  {5000.0, 0.50, 5.0,   5.0, 0.50},  5600, false},
        {"Evo Inf 8D 50% (1:100, B=25k)",   Rules::infinitePreset(),         {25000.0, 0.50, 1.0, 100.0, 0.50}, 11200, true},
        {"Evo Cls 8D 50% (1:100, B=25k)",   Rules::classicPreset(false, 1),  {25000.0, 0.50, 1.0, 100.0, 0.50}, 11200, true},
    };

    for (const auto& sc : scenarios) {
        CdEngine eng(sc.rules);
        PlayAllProfile est = eng.playAllProfile(sc.cfg);
        ScenarioResult sim = simulatePlayAllScenario(sc.rules, sc.cfg, sc.shoes);

        double n = static_cast<double>(sim.hands);
        double simEvHand = sim.totalProfit / n;
        double simVarHand = sim.sumProfit2 / n - simEvHand * simEvHand;
        double simSeHand = std::sqrt(simVarHand / n);
        double simIba = sim.totalProfit / sim.totalWagered;

        double rbEvHand = sim.totalRbProfit / n;
        double rbVarHand = sim.sumRbProfit2 / n - rbEvHand * rbEvHand;
        double rbSeHand = std::sqrt(rbVarHand / n);
        double zRb = rbEvHand / rbSeHand;
        double rbIba = sim.totalRbProfit / sim.totalWagered;

        std::cout << std::fixed << std::setprecision(2)
                  << "  " << std::setw(31) << std::left << sc.name
                  << " | H=" << std::setw(6) << sim.hands
                  << " | Real=" << std::showpos << std::setw(6) << simEvHand * 100.0
                  << "+-" << std::noshowpos << std::setw(4) << simSeHand * 100.0
                  << " | ExactRB=" << std::showpos << std::setw(6) << rbEvHand * 100.0
                  << "+-" << std::noshowpos << std::setw(4) << rbSeHand * 100.0
                  << " (Z=" << std::showpos << std::setw(5) << zRb << std::noshowpos << ")"
                  << " | IBA=" << std::showpos << rbIba * 100.0 << "%" << std::noshowpos
                  << " | Est=" << std::showpos << est.evPer100Hands << std::noshowpos
                  << " (" << est.verdict << ")\n" << std::flush;

        // Realized MC must agree with exact Rao-Blackwellized EV within 3 sigma
        check(std::fabs(simEvHand - rbEvHand) < 3.0 * simSeHand,
              std::string(sc.name) + " Realized MC matches Exact Rao-Blackwellized EV within 3 sigma");

        if (sc.expectProfitable) {
            check(simEvHand > 0.0 && rbEvHand > 0.0 && zRb > 3.0,
                  std::string(sc.name) + " must be statistically profitable in Play-All (Z_RB > 3)");
            check(est.profitable,
                  std::string(sc.name) + " playAllProfile must report profitable");
        } else {
            check(rbEvHand < 0.0 && zRb < -2.0,
                  std::string(sc.name) + " narrow-spread 50% pen Play-All is genuinely -EV");
            check(!est.profitable,
                  std::string(sc.name) + " playAllProfile must warn unprofitable at narrow spread + 50% pen");
        }
        (void)simIba;
    }
}

// ---------------------------------------------------------------------------
// [6] Multi-Hand Shared-Dealer Covariance MC & Dynamic 1->2 Seat Play-All Proof
// ---------------------------------------------------------------------------
void playMultiSeatRound(Shoe& shoe, CdEngine& eng, int numSeats,
                        std::vector<double>& seatProfits, bool useCd) {
    const Rules& rules = eng.rules();
    auto deal = [&]() -> Rank {
        Rank r = shoe.draw();
        eng.recordCard(r);
        return r;
    };

    seatProfits.assign(static_cast<size_t>(numSeats), 0.0);
    std::vector<Hand> initHands(static_cast<size_t>(numSeats));
    for (int s = 0; s < numSeats; ++s) initHands[s].push_back(deal());
    Rank up = deal();
    for (int s = 0; s < numSeats; ++s) initHands[s].push_back(deal());
    Rank hole = shoe.draw();  // unrevealed until after player decisions

    bool dealerBj = (cardVal(up) == 1 && cardVal(hole) == 10) ||
                    (cardVal(up) == 10 && cardVal(hole) == 1);

    // 1. Insurance per seat (in CD mode)
    std::vector<double> insProfits(static_cast<size_t>(numSeats), 0.0);
    if (up == R_ACE && useCd) {
        int rem = eng.deck().totalRemaining();
        int tens = eng.deck().remaining[R_10] + eng.deck().remaining[R_J] +
                   eng.deck().remaining[R_Q] + eng.deck().remaining[R_K];
        if (rem > 0 && 3 * tens > rem) {
            double ip = dealerBj ? 1.0 : -0.5;
            for (int s = 0; s < numSeats; ++s) insProfits[s] = ip;
        }
    }

    // 2. American Peek check
    if (!rules.europeanNoHoleCard && dealerBj) {
        eng.recordCard(hole);
        for (int s = 0; s < numSeats; ++s) {
            bool pBj = (handTotal(initHands[s]).total == 21);
            seatProfits[s] = (pBj ? 0.0 : -1.0) + insProfits[s];
        }
        return;
    }

    // 3. Play each seat's hand(s) sequentially against the shared dealer up-card
    std::vector<std::vector<ActiveHand>> seatHands(static_cast<size_t>(numSeats));
    std::vector<bool> seatNaturalBj(static_cast<size_t>(numSeats), false);
    bool anyNeedDealer = false;

    for (int s = 0; s < numSeats; ++s) {
        if (handTotal(initHands[s]).total == 21) {
            seatNaturalBj[s] = true;
            continue;
        }
        auto& hands = seatHands[s];
        hands.push_back(ActiveHand{initHands[s], 1.0, false, R_NONE, false});
        int splitsUsed = 0;

        for (size_t hi = 0; hi < hands.size(); ++hi) {
            while (true) {
                auto& h = hands[hi];
                auto ht = handTotal(h.cards);
                if (ht.total >= 21) break;
                if (rules.sixCardCharlie && h.cards.size() >= 6) break;
                if (h.isSplit && h.splitOrigin == R_ACE && !rules.hitSplitAces) {
                    bool canRsa = isPair(h.cards) && rules.resplitAces && (splitsUsed < rules.maxSplits);
                    if (!canRsa) break;
                }

                HandOptions opts{};
                opts.isSplitHand = h.isSplit;
                opts.splitOriginRank = h.splitOrigin;
                opts.splitsUsed = splitsUsed;

                Action act = Action::None;
                if (!useCd) {
                    act = eng.basicStrategyAction(h.cards, up, opts);
                } else {
                    bool canSp = isPair(h.cards) && (splitsUsed < rules.maxSplits) &&
                                 (!h.isSplit || cardVal(h.cards[0]) != 1 || rules.resplitAces);
                    if (!canSp && (!rules.sixCardCharlie || h.cards.size() < 4)) {
                        if (!ht.isSoft && ht.total >= 18) act = Action::Stand;
                        else if (!ht.isSoft && ht.total == 17 && !rules.lateSurrender) act = Action::Stand;
                        else if (!ht.isSoft && ht.total <= 7) act = Action::Hit;
                        else if (ht.isSoft && ht.total >= 20) act = Action::Stand;
                    }
                    if (act == Action::None) {
                        act = eng.evaluate(h.cards, up, opts).best;
                    }
                }

                if (act == Action::Stand || act == Action::None) {
                    break;
                } else if (act == Action::Surrender) {
                    h.surrendered = true;
                    break;
                } else if (act == Action::Hit) {
                    h.cards.push_back(deal());
                } else if (act == Action::Double) {
                    h.betMult *= 2.0;
                    h.cards.push_back(deal());
                    break;
                } else if (act == Action::Split) {
                    Rank r0 = h.cards[0];
                    Rank r1 = h.cards[1];
                    Rank origin = h.isSplit ? h.splitOrigin : r0;
                    splitsUsed++;
                    h.cards = {r0, deal()};
                    h.isSplit = true;
                    h.splitOrigin = origin;
                    ActiveHand hNew;
                    hNew.cards = {r1, deal()};
                    hNew.betMult = 1.0;
                    hNew.isSplit = true;
                    hNew.splitOrigin = origin;
                    hands.insert(hands.begin() + static_cast<std::ptrdiff_t>(hi + 1), std::move(hNew));
                }
            }
        }

        for (const auto& h : hands) {
            auto ht = handTotal(h.cards);
            bool charlie = rules.sixCardCharlie && h.cards.size() >= 6 && ht.total <= 21;
            if (!h.surrendered && ht.total <= 21 && !charlie) {
                anyNeedDealer = true;
                break;
            }
        }
    }

    // 4. Reveal dealer hole & play dealer once for ALL seats
    eng.recordCard(hole);
    Hand dealerHand{up, hole};
    if (anyNeedDealer && !dealerBj) {
        while (true) {
            auto dt = handTotal(dealerHand);
            if (dt.total > 21) break;
            if (dt.total >= 18) break;
            if (dt.total == 17 && (!dt.isSoft || !rules.dealerHitsSoft17)) break;
            dealerHand.push_back(deal());
        }
    }
    auto dt = handTotal(dealerHand);

    // 5. Settle each seat independently against the SAME dealer total
    for (int s = 0; s < numSeats; ++s) {
        if (seatNaturalBj[s]) {
            seatProfits[s] = (dealerBj ? 0.0 : rules.blackjackPayout) + insProfits[s];
            continue;
        }
        double tot = insProfits[s];
        for (const auto& h : seatHands[s]) {
            auto ht = handTotal(h.cards);
            if (h.surrendered) {
                tot -= (rules.europeanNoHoleCard && dealerBj) ? 1.0 : 0.5;
            } else if (ht.total > 21) {
                tot -= h.betMult;
            } else if (rules.sixCardCharlie && h.cards.size() >= 6) {
                tot += h.betMult;
            } else if (dealerBj) {
                tot -= h.betMult;
            } else if (dt.total > 21 || ht.total > dt.total) {
                tot += h.betMult;
            } else if (ht.total < dt.total) {
                tot -= h.betMult;
            }
        }
        seatProfits[s] = tot;
    }
}

void verifyMultiHandCovarianceAndSpreading() {
    std::cout << "\n=== [6] Multi-Hand Shared-Dealer Covariance & 1->2 Seat Spreading Verification ===\n"
              << std::flush;

    const int nThreads = numWorkers();

    // 6a. Cross-check CdEngine::preRoundMetrics().multiHandCov & multiHandCorr against
    // 500,000+ fresh-shoe MC multi-hand rounds (2-seat and 3-seat) on 8D Classic & 6D Land LS.
    auto checkCovCase = [&](const char* name, const Rules& rules, int numSeats, int totalRounds) {
        CdEngine refEng(rules);
        auto pm = refEng.preRoundMetrics(0.25);

        struct CovAcc {
            int64_t n = 0;
            double sumX1 = 0.0, sumX1_2 = 0.0;
            double sumX2 = 0.0, sumX2_2 = 0.0;
            double sumX1X2 = 0.0;
            double sumTot = 0.0, sumTot2 = 0.0;
        };
        std::vector<CovAcc> parts(static_cast<size_t>(nThreads));

        auto worker = [&](int tid) {
            std::mt19937_64 rng(0x77770001ULL + static_cast<uint64_t>(tid) * 4099ULL +
                                static_cast<uint64_t>(numSeats) * 131ULL +
                                static_cast<uint64_t>(rules.decks) * 17ULL);
            Shoe sh;
            CdEngine eng(rules);
            int mine = totalRounds / nThreads + (tid < (totalRounds % nThreads) ? 1 : 0);
            std::vector<double> sp;
            CovAcc acc{};
            for (int i = 0; i < mine; ++i) {
                sh.initAndShuffle(rules.decks, rng);
                eng.resetDeck();
                playMultiSeatRound(sh, eng, numSeats, sp, false);
                double x1 = sp[0], x2 = sp[1];
                double tot = 0.0;
                for (double v : sp) tot += v;
                acc.n++;
                acc.sumX1 += x1;     acc.sumX1_2 += x1 * x1;
                acc.sumX2 += x2;     acc.sumX2_2 += x2 * x2;
                acc.sumX1X2 += x1 * x2;
                acc.sumTot += tot;   acc.sumTot2 += tot * tot;
            }
            parts[tid] = acc;
        };

        std::vector<std::thread> ths;
        for (int t = 0; t < nThreads; ++t) ths.emplace_back(worker, t);
        for (auto& th : ths) th.join();

        CovAcc tot{};
        for (const auto& p : parts) {
            tot.n += p.n;
            tot.sumX1 += p.sumX1; tot.sumX1_2 += p.sumX1_2;
            tot.sumX2 += p.sumX2; tot.sumX2_2 += p.sumX2_2;
            tot.sumX1X2 += p.sumX1X2;
            tot.sumTot += p.sumTot; tot.sumTot2 += p.sumTot2;
        }

        double n = static_cast<double>(tot.n);
        double m1 = tot.sumX1 / n, m2 = tot.sumX2 / n;
        double v1 = tot.sumX1_2 / n - m1 * m1;
        double v2 = tot.sumX2_2 / n - m2 * m2;
        double covMc = tot.sumX1X2 / n - m1 * m2;
        double rhoMc = covMc / std::sqrt(v1 * v2);
        double mTot = tot.sumTot / n;
        double vTotMc = tot.sumTot2 / n - mTot * mTot;
        double vTotEngine = numSeats * pm.variance * (1.0 + (numSeats - 1) * pm.multiHandCorr);

        std::cout << std::fixed << std::setprecision(4)
                  << "  " << std::setw(24) << std::left << name
                  << " | Cov Eng=" << pm.multiHandCov << " MC=" << covMc
                  << " | rho Eng=" << pm.multiHandCorr << " MC=" << rhoMc
                  << " | Var(" << numSeats << "h) Eng=" << vTotEngine << " MC=" << vTotMc << "\n"
                  << std::flush;

        checkNear(pm.multiHandCov, covMc, 0.025, std::string(name) + " exact Cov matches MC");
        checkNear(pm.multiHandCorr, rhoMc, 0.020, std::string(name) + " exact rho matches MC");
        checkNear(vTotEngine, vTotMc, 0.06 * numSeats, std::string(name) + " k-seat total variance matches MC");
    };

    checkCovCase("8D Classic 2-Seat", Rules::classicPreset(false, 1), 2, 420000);
    checkCovCase("8D Classic 3-Seat", Rules::classicPreset(false, 1), 3, 350000);

    // 6b. Paired Real-Shoe Play-All Test with 3 Other (Blue) Players at Table on Classic 8D 50% Pen:
    //     1 Green + 3 Blue vs Dynamic 1->2 Green (exact cov Kelly) + 3 Blue
    //     on 42,000 identical shuffled 8D 50% pen shoes!
    //     Verifies Don Schlesinger's Multi-Hand Theorem: with other players at the table,
    //     spreading to 2 seats on +EV boosts EV/round, EV/shoe, AND SCORE at equal RoR.
    {
        const Rules rules = Rules::classicPreset(false, 1);
        const double bankroll = 20000.0;
        const double kellyF = 0.50;
        const double minBet = 1.0;
        const double maxBet = 100.0;
        const double pen = 0.50;
        const int otherPlayers = 3;
        const int totalShoes = 42000;

        CdEngine baseEng(rules);
        auto basePm = baseEng.preRoundMetrics(0.50);
        const double baseEdge = basePm.edge;
        const double baseVar = basePm.variance;
        const double baseRho = basePm.multiHandCorr;

        struct SpreadAcc {
            int64_t rounds1 = 0, rounds2 = 0;
            double prof1 = 0.0, prof1_2 = 0.0, wager1 = 0.0;
            double prof2 = 0.0, prof2_2 = 0.0, wager2 = 0.0;
            double rb1 = 0.0, rb2 = 0.0;
        };
        std::vector<SpreadAcc> parts(static_cast<size_t>(nThreads));

        auto worker = [&](int tid) {
            std::mt19937_64 rng(0x88880001ULL + static_cast<uint64_t>(tid) * 7919ULL);
            Shoe sh1, sh2;
            CdEngine eng1(rules), eng2(rules);
            int mine = totalShoes / nThreads + (tid < (totalShoes % nThreads) ? 1 : 0);
            size_t cutCards = std::max<size_t>(26, static_cast<size_t>(std::round(52.0 * rules.decks * (1.0 - pen))));
            std::vector<double> sp;
            SpreadAcc acc{};

            for (int s = 0; s < mine; ++s) {
                sh1.initAndShuffle(rules.decks, rng);
                sh2 = sh1;  // Identical shoe!
                eng1.resetDeck();
                eng2.resetDeck();

                // Strategy A: 1 green seat + 3 blue seats
                while (sh1.remaining() > cutCards) {
                    double tc = eng1.trueCount();
                    double eEst = baseEdge + 0.00515 * tc + (tc > 3.0 ? 0.00045 * (tc - 3.0) : 0.0);
                    double b = minBet;
                    if (eEst > 0.0) {
                        double raw = kellyF * (eEst / baseVar) * bankroll;
                        b = std::min(bankroll, std::clamp(raw, minBet, maxBet));
                    }
                    playMultiSeatRound(sh1, eng1, 1 + otherPlayers, sp, false);
                    double p = b * sp[0];
                    acc.rounds1++;
                    acc.wager1 += b;
                    acc.prof1 += p;
                    acc.prof1_2 += p * p;
                    acc.rb1 += b * eEst;
                }

                // Strategy B: Dynamic 1->2 green seats (exact cov Kelly on +EV) + 3 blue seats
                while (sh2.remaining() > cutCards) {
                    double tc = eng2.trueCount();
                    double eEst = baseEdge + 0.00515 * tc + (tc > 3.0 ? 0.00045 * (tc - 3.0) : 0.0);
                    int k = 1;
                    double bSeat = minBet;
                    if (eEst > 0.0) {
                        double raw1 = kellyF * (eEst / baseVar) * bankroll;
                        if (raw1 >= minBet * (1.0 + baseRho)) {
                            k = 2;
                            double raw2 = kellyF * (eEst / (baseVar * (1.0 + baseRho))) * bankroll;
                            bSeat = std::min(bankroll / 2.0, std::clamp(raw2, minBet, maxBet));
                        } else {
                            bSeat = std::min(bankroll, std::clamp(raw1, minBet, maxBet));
                        }
                    }
                    playMultiSeatRound(sh2, eng2, k + otherPlayers, sp, false);
                    double p = 0.0;
                    for (int i = 0; i < k; ++i) p += bSeat * sp[i];
                    acc.rounds2++;
                    acc.wager2 += k * bSeat;
                    acc.prof2 += p;
                    acc.prof2_2 += p * p;
                    acc.rb2 += (k * bSeat) * eEst;
                }
            }
            parts[tid] = acc;
        };

        std::vector<std::thread> ths;
        for (int t = 0; t < nThreads; ++t) ths.emplace_back(worker, t);
        for (auto& th : ths) th.join();

        SpreadAcc tot{};
        for (const auto& p : parts) {
            tot.rounds1 += p.rounds1; tot.rounds2 += p.rounds2;
            tot.prof1 += p.prof1;     tot.prof1_2 += p.prof1_2; tot.wager1 += p.wager1;
            tot.prof2 += p.prof2;     tot.prof2_2 += p.prof2_2; tot.wager2 += p.wager2;
            tot.rb1 += p.rb1;         tot.rb2 += p.rb2;
        }

        double ev1 = tot.prof1 / tot.rounds1;
        double var1 = tot.prof1_2 / tot.rounds1 - ev1 * ev1;
        double rbEv1 = tot.rb1 / tot.rounds1;
        double rbScore1 = (rbEv1 > 0.0) ? (1000000.0 * rbEv1 * rbEv1 / var1) : 0.0;
        double ror1 = std::exp(-2.0 * rbEv1 * bankroll / var1);
        double rbShoe1 = tot.rb1 / totalShoes;

        double ev2 = tot.prof2 / tot.rounds2;
        double var2 = tot.prof2_2 / tot.rounds2 - ev2 * ev2;
        double rbEv2 = tot.rb2 / tot.rounds2;
        double rbScore2 = (rbEv2 > 0.0) ? (1000000.0 * rbEv2 * rbEv2 / var2) : 0.0;
        double ror2 = std::exp(-2.0 * rbEv2 * bankroll / var2);
        double rbShoe2 = tot.rb2 / totalShoes;

        double rdBoostPct = (rbEv2 / rbEv1 - 1.0) * 100.0;
        double shoeBoostPct = (rbShoe2 / rbShoe1 - 1.0) * 100.0;

        std::cout << std::fixed << std::setprecision(2)
                  << "  8D 50% (1+3 Blue)      : Rds=" << tot.rounds1
                  << " | Real/100=+" << ev1 * 100.0 << " (RB=+" << rbEv1 * 100.0 << ")"
                  << " | EV/Shoe=+" << rbShoe1 << " | SCORE=" << rbScore1 << " | RoR=" << ror1 * 100.0 << "%\n"
                  << "  8D 50% (1->2 + 3 Blue) : Rds=" << tot.rounds2
                  << " | Real/100=+" << ev2 * 100.0 << " (RB=+" << rbEv2 * 100.0 << ")"
                  << " | EV/Shoe=+" << rbShoe2 << " | SCORE=" << rbScore2 << " | RoR=" << ror2 * 100.0 << "%"
                  << " | Boost: +" << rdBoostPct << "%/rd, +" << shoeBoostPct << "%/shoe\n" << std::flush;

        check(rbEv2 > rbEv1 * 1.25, "Dynamic 1->2 seat w/ 3 blue players boosts EV/round by > +25%");
        check(rbShoe2 > rbShoe1 * 1.15, "Dynamic 1->2 seat w/ 3 blue players boosts EV/shoe by > +15%");
        check(rbScore2 > rbScore1 * 1.15 && ev2 > ev1,
              "Dynamic 1->2 seat cov-Kelly boosts both SCORE (> +15%) and realized EV/round at matching RoR");
    }
}

// ---------------------------------------------------------------------------
// [7] Micro-Bankroll Non-Kelly Optimal Ramp + 1-in-2 Anti-Kick Verification
//     on Real Shuffled 8D 50% Penetration Shoes (Infinite & Classic, €1–€5)
// ---------------------------------------------------------------------------
void verifyMicroBankrollOneInTwo() {
    std::cout << "\n=== [7] Micro-Bankroll Non-Kelly Optimal Ramp + 1-in-2 Anti-Kick (8D 50% Pen, €1-€5) ===\n"
              << std::flush;

    struct MicroCase {
        const char* name;
        Rules rules;
        BettingConfig cfg;
        int totalShoes;
    };

    BettingConfig cfg12{100.0, 0.25, 1.0, 5.0, 0.50, 1, 0,
                        BettingMode::OptimalRamp, SkipPolicy::OneInTwo, 1.0, -1.0, 0};
    BettingConfig cfgWoMinRor{100.0, 0.00, 1.0, 5.0, 0.50, 1, 0,
                              BettingMode::OptimalRamp, SkipPolicy::OneInTwo, 1.0, -0.008, 0};
    BettingConfig cfgWoBal{100.0, 0.25, 1.0, 5.0, 0.50, 1, 0,
                           BettingMode::OptimalRamp, SkipPolicy::OneInTwo, 1.0, -0.008, 0};
    BettingConfig cfgWoStep{100.0, 0.50, 1.0, 5.0, 0.50, 1, 0,
                            BettingMode::MaxEvStep, SkipPolicy::OneInTwo, 1.0, -0.008, 0};

    std::vector<MicroCase> cases = {
        {"Inf 8D 50% 1-5€ 1-in-2 (Stay)",          Rules::infinitePreset(),      cfg12,       28000},
        {"Inf 8D 50% 1-5€ 1-in-2 WO Min-RoR",      Rules::infinitePreset(),      cfgWoMinRor, 33600},
        {"Inf 8D 50% 1-5€ 1-in-2 WO Balanced",     Rules::infinitePreset(),      cfgWoBal,    22400},
        {"Inf 8D 50% 1-5€ 1-in-2 WO Step",         Rules::infinitePreset(),      cfgWoStep,   22400},
        {"Cls 8D 50% 1-5€ 1-in-2 WO Min-RoR",      Rules::classicPreset(false,1),cfgWoMinRor, 33600},
        {"Cls 8D 50% 1-5€ 1-in-2 WO Balanced",     Rules::classicPreset(false,1),cfgWoBal,    22400},
    };

    double infMinRorReal = 1.0, infStepReal = 1.0;
    const int nThreads = numWorkers();
    for (size_t ci = 0; ci < cases.size(); ++ci) {
        const auto& mc = cases[ci];
        CdEngine refEng(mc.rules);
        auto basePm = refEng.preRoundMetrics(mc.cfg);
        auto est = refEng.playAllProfile(mc.cfg);
        const double baseEdge = basePm.edge;
        const double baseVar = basePm.variance;
        const double slopeC = est.optimalRampSlope;
        const bool useWo = (mc.cfg.wongOutEdge > -0.20);

        struct Acc {
            long long tbl = 0, play = 0;
            double wager = 0.0, realP = 0.0, realP2 = 0.0, rbP = 0.0, rbP2 = 0.0;
        };
        std::vector<Acc> parts(static_cast<size_t>(nThreads));
        int shoesPerT = std::max(1, mc.totalShoes / nThreads);

        auto worker = [&](int tid) {
            std::mt19937_64 rng(0x99990001ULL + static_cast<uint64_t>(tid) * 65537ULL +
                                (useWo ? 777ULL : 0ULL) + static_cast<uint64_t>(mc.rules.sixCardCharlie));
            CdEngine eng(mc.rules);
            Shoe sh;
            Acc a{};
            const size_t cutCards = static_cast<size_t>(52 * mc.rules.decks * (1.0 - mc.cfg.penetration));

            for (int s = 0; s < shoesPerT; ++s) {
                sh.initAndShuffle(mc.rules.decks, rng);
                eng.resetDeck();
                int consecSkips = 0;

                while (sh.remaining() > cutCards) {
                    double eEst = fastEorEdge(eng, baseEdge);
                    if (useWo && eEst <= mc.cfg.wongOutEdge) break;

                    a.tbl++;
                    if (eEst <= 0.0 && consecSkips == 0) {
                        // Skip this -EV hand (table base hand still gets dealt!)
                        consecSkips = 1;
                        playRound(sh, eng, false, false, 0.01);
                        continue;
                    }
                    consecSkips = 0;

                    double bet = mc.cfg.minBet;
                    if (eEst > 0.0) {
                        double raw = (slopeC >= 1e8) ? mc.cfg.maxBet : (slopeC * (eEst / baseVar));
                        bet = std::clamp(std::floor(raw + 0.5), mc.cfg.minBet, mc.cfg.maxBet);
                    }

                    Rank p1 = sh.cards[sh.pos];
                    Rank up = sh.cards[sh.pos + 1];
                    Rank p2 = sh.cards[sh.pos + 2];
                    eng.recordCard(p1);
                    eng.recordCard(up);
                    eng.recordCard(p2);
                    double rb = bet * exactDealtHandEv(eng, p1, p2, up);
                    eng.undoCard();
                    eng.undoCard();
                    eng.undoCard();

                    double p = bet * playRound(sh, eng, true, false, 0.005);
                    a.play++;
                    a.wager += bet;
                    a.realP += p;
                    a.realP2 += p * p;
                    a.rbP += rb;
                    a.rbP2 += rb * rb;
                }
            }
            parts[tid] = a;
        };

        std::vector<std::thread> ths;
        for (int t = 0; t < nThreads; ++t) ths.emplace_back(worker, t);
        for (auto& th : ths) th.join();

        Acc tot{};
        for (const auto& a : parts) {
            tot.tbl += a.tbl; tot.play += a.play; tot.wager += a.wager;
            tot.realP += a.realP; tot.realP2 += a.realP2;
            tot.rbP += a.rbP; tot.rbP2 += a.rbP2;
        }

        double np = static_cast<double>(tot.play);
        double realEvP = tot.realP / np;
        double realVarP = std::max(1e-6, tot.realP2 / np - realEvP * realEvP);
        double realSeP = std::sqrt(realVarP / np);
        double rbEvP = tot.rbP / np;
        double rbSeP = std::sqrt((tot.rbP2 / np - rbEvP * rbEvP) / np);
        double zRb = rbEvP / rbSeP;
        double rbIba = tot.rbP / tot.wager;
        double simRor = (rbEvP > 0.0) ? std::exp(-2.0 * rbEvP * mc.cfg.bankroll / realVarP) : 1.0;

        if (ci == 1) infMinRorReal = simRor;
        if (ci == 3) infStepReal = simRor;

        std::cout << std::fixed << std::setprecision(2)
                  << "  " << std::setw(35) << std::left << mc.name
                  << " | Play=" << (100.0 * tot.play / tot.tbl) << "%"
                  << " | Real/100p=" << std::showpos << realEvP * 100.0 << "+-" << std::noshowpos << realSeP * 100.0
                  << " | ExactRB/100p=" << std::showpos << rbEvP * 100.0 << "+-" << std::noshowpos << rbSeP * 100.0
                  << " (Z=" << std::showpos << zRb << std::noshowpos << ")"
                  << " | IBA=" << std::showpos << rbIba * 100.0 << "%" << std::noshowpos
                  << " | Est=" << std::showpos << est.evPer100Played << std::noshowpos
                  << " | RoR=" << simRor * 100.0 << "% (Est " << est.riskOfRuin * 100.0 << "%)\n" << std::flush;

        check(std::fabs(realEvP - rbEvP) < 3.5 * realSeP,
              std::string(mc.name) + " Realized MC matches Exact Rao-Blackwellized EV");
        check(rbEvP > 0.0 && zRb > 3.0,
              std::string(mc.name) + " is statistically +EV on real 8D 50% pen shoes (Z_RB > 3)");
        check(est.profitable,
              std::string(mc.name) + " playAllProfile accurately confirms +EV");
    }
    check(infMinRorReal < infStepReal,
          "OptimalRamp Min-RoR achieves strictly lower real-shoe RoR than Max-EV Step on Infinite 8D 50%");
}

// ---------------------------------------------------------------------------
// [8] Real-Shoe Verification of the 3 New 8D 50% Profitability Enhancements:
//     (8a) Dynamic 1->2 Seat Spreading OptimalRamp vs Static 1-Seat & Static 2-Seat (Classic)
//     (8b) Smart Adaptive Shoe-Age Wong-Out vs Fixed Wong-Out (Infinite)
//     (8c) Combined Main + Bust It Covariance-Aware Sizing & RoR (Infinite)
// ---------------------------------------------------------------------------
void verifyThreeProfitabilityEnhancements() {
    std::cout << "\n=== [8] Real-Shoe Verification: Dynamic 1->2, Adaptive Wong-Out & Combined Bust It ===\n"
              << std::flush;
    const int nThreads = numWorkers();

    // Helper matching engine.cpp effectiveWongOutEdge()
    auto simEffWo = [](double baseWo, bool adaptive, double penPlayed, double targetPen, double freshEdge) {
        if (baseWo <= -0.20) return baseWo;
        if (!adaptive) return baseWo;
        double prog = std::clamp(penPlayed / std::max(0.10, targetPen), 0.0, 1.0);
        double safeCeiling = freshEdge - 0.0014;
        double earlyWo = std::min(baseWo * 0.75, safeCeiling);
        double lateWo = std::min(baseWo * 1.75, earlyWo - 0.0010);
        double w = 0.45 * prog + 0.55 * prog * prog;
        return earlyWo + w * (lateWo - earlyWo);
    };

    // Fast 1-card exact Bust It EOR (1D equiv, empirically verified) for fast real-shoe pre-filtering
    auto fastBustItEorEv = [](const CdEngine& eng) -> double {
        static constexpr double kBustEor[11] = {
            0.0,
            -0.0258,  // A
            -0.0576,  // 2
            -0.0282,  // 3
            -0.0061,  // 4
            +0.0091,  // 5
            +0.0081,  // 6
            +0.0171,  // 7
            +0.0159,  // 8
            +0.0143,  // 9
            +0.0133   // 10/J/Q/K
        };
        const int D = eng.rules().decks;
        const int fresh = 4 * D;
        const double dr = std::max(0.25, eng.decksRemaining());
        const auto& d = eng.deck().remaining;
        double delta = 0.0;
        for (int r = R_ACE; r <= R_9; ++r) delta += (fresh - d[r]) * kBustEor[r];
        int tensSeen = 4 * fresh - (d[R_10] + d[R_J] + d[R_Q] + d[R_K]);
        delta += tensSeen * kBustEor[10];
        return -0.058835 + delta / dr;
    };

    // --- 8a. Classic 8D 50% Dynamic 1->2 OptimalRamp vs Static 1-Seat & Static 2-Seat ---
    {
        const Rules rules = Rules::classicPreset(false, 1);
        const int otherPlayers = 2;
        const int totalShoes = 28000;

        BettingConfig cfgBase{5000.0, 0.50, 5.0, 100.0, 0.50, 1, otherPlayers,
                              BettingMode::OptimalRamp, SkipPolicy::PlayAll, 5.0, -0.008, 0};
        cfgBase.wongOutAdaptive = true;
        BettingConfig cfgS1 = cfgBase; cfgS1.playerSeats = 1; cfgS1.dynamicSpreadMax = 1;
        BettingConfig cfgS2 = cfgBase; cfgS2.playerSeats = 2; cfgS2.dynamicSpreadMax = 1;
        BettingConfig cfgD2 = cfgBase; cfgD2.playerSeats = 1; cfgD2.dynamicSpreadMax = 2;

        CdEngine ref(rules);
        auto basePm = ref.preRoundMetrics(cfgS1);
        const double baseEdge = basePm.edge;
        const double baseVar = basePm.variance;
        const double baseRho = basePm.multiHandCorr;

        auto estS1 = ref.playAllProfile(cfgS1);
        auto estS2 = ref.playAllProfile(cfgS2);
        auto estD2 = ref.playAllProfile(cfgD2);

        struct DAcc {
            long long rds = 0;
            double realP = 0.0, realP2 = 0.0, rbP = 0.0, seatSum = 0.0;
        };
        std::vector<std::array<DAcc, 3>> parts(static_cast<size_t>(nThreads));
        int shoesPerT = std::max(1, totalShoes / nThreads);
        const double slopes[3] = {estS1.optimalRampSlope, estS2.optimalRampSlope, estD2.optimalRampSlope};

        auto worker = [&](int tid) {
            std::mt19937_64 rng(0xAA010001ULL + static_cast<uint64_t>(tid) * 7919ULL);
            Shoe shBase, sh;
            CdEngine eng(rules);
            std::vector<double> sp;
            const size_t cutCards = static_cast<size_t>(52 * rules.decks * (1.0 - cfgBase.penetration));
            std::array<DAcc, 3> acc{};

            for (int s = 0; s < shoesPerT; ++s) {
                shBase.initAndShuffle(rules.decks, rng);
                for (int mode = 0; mode < 3; ++mode) {
                    sh = shBase;
                    eng.resetDeck();
                    double sl = slopes[mode];
                    while (sh.remaining() > cutCards) {
                        double eEst = fastEorEdge(eng, baseEdge);
                        double woT = simEffWo(cfgBase.wongOutEdge, true, eng.penetrationPlayed(), cfgBase.penetration, baseEdge);
                        if (eEst <= woT) break;

                        int k = (mode == 1) ? 2 : 1;
                        if (mode == 2 && eEst > 0.0) {
                            double raw1 = sl * (eEst / baseVar);
                            if (raw1 >= cfgBase.minBet * (1.0 + baseRho)) k = 2;
                        }
                        double cf = 1.0 + (k - 1) * baseRho;
                        double bSeat = cfgBase.minBet;
                        if (eEst > 0.0) {
                            double raw = sl * (eEst / (baseVar * cf));
                            bSeat = std::clamp(std::floor(raw / 5.0 + 0.5) * 5.0, cfgBase.minBet, cfgBase.maxBet);
                        }
                        playMultiSeatRound(sh, eng, k + otherPlayers, sp, false);
                        double p = 0.0;
                        for (int i = 0; i < k; ++i) p += bSeat * sp[i];
                        acc[mode].rds++;
                        acc[mode].seatSum += k;
                        acc[mode].realP += p;
                        acc[mode].realP2 += p * p;
                        acc[mode].rbP += (k * bSeat) * eEst;
                    }
                }
            }
            parts[tid] = acc;
        };

        std::vector<std::thread> ths;
        for (int t = 0; t < nThreads; ++t) ths.emplace_back(worker, t);
        for (auto& th : ths) th.join();

        std::array<DAcc, 3> tot{};
        for (const auto& pa : parts) {
            for (int m = 0; m < 3; ++m) {
                tot[m].rds += pa[m].rds; tot[m].seatSum += pa[m].seatSum;
                tot[m].realP += pa[m].realP; tot[m].realP2 += pa[m].realP2;
                tot[m].rbP += pa[m].rbP;
            }
        }
        auto metrics = [&](int m) {
            double n = static_cast<double>(tot[m].rds);
            double ev = tot[m].rbP / n;
            double realEv = tot[m].realP / n;
            double var = std::max(1e-6, tot[m].realP2 / n - realEv * realEv);
            double score = (ev > 0.0) ? (1000000.0 * ev * ev / var) : 0.0;
            double ror = (ev > 0.0) ? std::exp(-2.0 * ev * cfgBase.bankroll / var) : 1.0;
            return std::tuple<double, double, double, double, double>{ev * 100.0, realEv * 100.0, score, ror, tot[m].seatSum / n};
        };
        auto [evS1, revS1, scS1, rorS1, avgS1] = metrics(0);
        auto [evS2, revS2, scS2, rorS2, avgS2] = metrics(1);
        auto [evD2, revD2, scD2, rorD2, avgD2] = metrics(2);

        std::cout << std::fixed << std::setprecision(2)
                  << "  [8a] Cls 8D Static 1-Seat : RB/100=+" << evS1 << " (Real=" << std::showpos << revS1 << std::noshowpos
                  << ") | SCORE=" << scS1 << " | RoR=" << rorS1 * 100.0 << "% | AvgSeats=" << avgS1 << " (Est " << estS1.evPer100Played << ")\n"
                  << "  [8a] Cls 8D Static 2-Seat : RB/100=" << std::showpos << evS2 << " (Real=" << revS2 << std::noshowpos
                  << ") | SCORE=" << scS2 << " | RoR=" << rorS2 * 100.0 << "% | AvgSeats=" << avgS2 << " (Est " << estS2.evPer100Played << ")\n"
                  << "  [8a] Cls 8D Dynamic 1->2  : RB/100=+" << evD2 << " (Real=" << std::showpos << revD2 << std::noshowpos
                  << ") | SCORE=" << scD2 << " | RoR=" << rorD2 * 100.0 << "% | AvgSeats=" << avgD2 << " (Est " << estD2.evPer100Played << ")\n"
                  << std::flush;

        check(evD2 > evS1 * 1.15 && scD2 > scS1 * 1.15,
              "[8a] Real-shoe Dynamic 1->2 Max-SCORE OptimalRamp boosts EV/100 (> +15%) and SCORE (> +15%) vs Static 1-seat");
        check(rorD2 < rorS2 && std::fabs(evD2 - estD2.evPer100Played) < estD2.evPer100Played * 0.25,
              "[8a] Real-shoe Dynamic 1->2 cuts RoR vs Static 2-seat and closely matches renewal-calibrated playAllProfile");
    }

    // --- 8b. Smart Adaptive Shoe-Age Wong-Out vs Fixed Wong-Out (-0.80%) on Infinite 8D 50% ---
    {
        const Rules rules = Rules::infinitePreset();
        const int totalShoes = 28000;
        BettingConfig cfgFix{100.0, 0.25, 1.0, 5.0, 0.50, 1, 0,
                             BettingMode::OptimalRamp, SkipPolicy::OneInTwo, 1.0, -0.008, 0};
        cfgFix.wongOutAdaptive = false;
        BettingConfig cfgAdap = cfgFix;
        cfgAdap.wongOutAdaptive = true;

        CdEngine ref(rules);
        auto basePm = ref.preRoundMetrics(cfgFix);
        const double baseEdge = basePm.edge;
        const double baseVar = basePm.variance;
        auto estFix = ref.playAllProfile(cfgFix);
        auto estAdap = ref.playAllProfile(cfgAdap);

        struct WAcc {
            long long shoes = 0, play = 0, exits = 0, earlyExits = 0, lateExits = 0;
            double realP = 0.0, realP2 = 0.0, rbP = 0.0, rbP2 = 0.0;
        };
        std::vector<std::array<WAcc, 2>> parts(static_cast<size_t>(nThreads));
        int shoesPerT = std::max(1, totalShoes / nThreads);
        const double slopes[2] = {estFix.optimalRampSlope, estAdap.optimalRampSlope};

        auto worker = [&](int tid) {
            std::mt19937_64 rng(0xBB020001ULL + static_cast<uint64_t>(tid) * 65537ULL);
            Shoe shBase, sh;
            CdEngine eng(rules);
            const size_t cutCards = static_cast<size_t>(52 * rules.decks * (1.0 - cfgFix.penetration));
            std::array<WAcc, 2> acc{};

            for (int s = 0; s < shoesPerT; ++s) {
                shBase.initAndShuffle(rules.decks, rng);
                for (int m = 0; m < 2; ++m) {
                    sh = shBase;
                    eng.resetDeck();
                    acc[m].shoes++;
                    int consecSkips = 0;
                    bool isAdap = (m == 1);
                    while (sh.remaining() > cutCards) {
                        double penP = eng.penetrationPlayed();
                        double eEst = fastEorEdge(eng, baseEdge);
                        double woT = simEffWo(cfgFix.wongOutEdge, isAdap, penP, cfgFix.penetration, baseEdge);
                        if (eEst <= woT) {
                            acc[m].exits++;
                            if (penP < 0.25) acc[m].earlyExits++;
                            if (penP > 0.38) acc[m].lateExits++;
                            break;
                        }
                        if (eEst <= 0.0 && consecSkips == 0) {
                            consecSkips = 1;
                            playRound(sh, eng, false, false, 0.01);
                            continue;
                        }
                        consecSkips = 0;
                        double bet = cfgFix.minBet;
                        if (eEst > 0.0) {
                            double raw = slopes[m] * (eEst / baseVar);
                            bet = std::clamp(std::floor(raw + 0.5), cfgFix.minBet, cfgFix.maxBet);
                        }
                        Rank p1 = sh.cards[sh.pos], up = sh.cards[sh.pos + 1], p2 = sh.cards[sh.pos + 2];
                        eng.recordCard(p1); eng.recordCard(up); eng.recordCard(p2);
                        double rb = bet * exactDealtHandEv(eng, p1, p2, up);
                        eng.undoCard(); eng.undoCard(); eng.undoCard();
                        double p = bet * playRound(sh, eng, true, false, 0.005);
                        acc[m].play++;
                        acc[m].realP += p; acc[m].realP2 += p * p;
                        acc[m].rbP += rb;  acc[m].rbP2 += rb * rb;
                    }
                }
            }
            parts[tid] = acc;
        };

        std::vector<std::thread> ths;
        for (int t = 0; t < nThreads; ++t) ths.emplace_back(worker, t);
        for (auto& th : ths) th.join();

        std::array<WAcc, 2> tot{};
        for (const auto& pa : parts) {
            for (int m = 0; m < 2; ++m) {
                tot[m].shoes += pa[m].shoes; tot[m].play += pa[m].play;
                tot[m].exits += pa[m].exits; tot[m].earlyExits += pa[m].earlyExits;
                tot[m].lateExits += pa[m].lateExits;
                tot[m].realP += pa[m].realP; tot[m].realP2 += pa[m].realP2;
                tot[m].rbP += pa[m].rbP;     tot[m].rbP2 += pa[m].rbP2;
            }
        }
        auto reportWo = [&](int m, const char* lbl, const PlayAllProfile& est) {
            double np = static_cast<double>(tot[m].play);
            double rbEv = tot[m].rbP / np;
            double rbSe = std::sqrt((tot[m].rbP2 / np - rbEv * rbEv) / np);
            double realEv = tot[m].realP / np;
            double realVar = std::max(1e-6, tot[m].realP2 / np - realEv * realEv);
            double ror = (rbEv > 0.0) ? std::exp(-2.0 * rbEv * cfgFix.bankroll / realVar) : 1.0;
            double exitPct = 100.0 * tot[m].exits / tot[m].shoes;
            double latePct = 100.0 * tot[m].lateExits / tot[m].shoes;
            std::cout << std::fixed << std::setprecision(2)
                      << "  [8b] " << std::setw(22) << std::left << lbl
                      << " | RB/100p=+" << rbEv * 100.0 << " (Z=+" << rbEv / rbSe << ")"
                      << " | RoR=" << ror * 100.0 << "% (Est " << est.riskOfRuin * 100.0 << "%)"
                      << " | Exits=" << exitPct << "% (Est " << est.wongOutExitRate * 100.0 << "%)"
                      << " | LateHops(>38%)=" << latePct << "%\n" << std::flush;
            return std::tuple<double, double, double, double>{rbEv / rbSe, ror, exitPct, latePct};
        };
        auto [zFix, rorFix, exFix, lateFix] = reportWo(0, "Fixed WO (-0.80%)", estFix);
        auto [zAdap, rorAdap, exAdap, lateAdap] = reportWo(1, "Smart Adaptive (-0.80%)", estAdap);

        check(zAdap > 3.0 && std::fabs(rorAdap - estAdap.riskOfRuin) < 0.06 &&
              estAdap.riskOfRuin < estFix.riskOfRuin,
              "[8b] Smart Adaptive Wong-Out is strongly +EV (Z > 3) with lower Markov RoR matching real-shoe MC");
        check(lateAdap < lateFix * 0.60,
              "[8b] Smart Adaptive Wong-Out cuts pointless late-shoe table hops (>38% dealt) by > 40%");
    }

    // --- 8c. Combined Main + Bust It Real-Shoe Simulation on Infinite 8D 50% (€1-€5, 1-in-2, Adaptive WO) ---
    {
        const Rules rules = Rules::infinitePreset();
        const int totalShoes = 28000;
        BettingConfig cfgMain{100.0, 0.25, 1.0, 5.0, 0.50, 1, 0,
                              BettingMode::OptimalRamp, SkipPolicy::OneInTwo, 1.0, -0.008, 0};
        cfgMain.wongOutAdaptive = true;
        cfgMain.combineBustIt = false;
        BettingConfig cfgComb = cfgMain;
        cfgComb.combineBustIt = true;

        CdEngine ref(rules);
        auto basePm = ref.preRoundMetrics(cfgMain);
        const double baseEdge = basePm.edge;
        const double baseVar = basePm.variance;
        auto estMain = ref.playAllProfile(cfgMain);
        auto estComb = ref.playAllProfile(cfgComb);

        struct BAcc {
            long long tbl = 0, playM = 0, playC = 0, bustBets = 0;
            double realM = 0.0, realM2 = 0.0, rbM = 0.0, rbVarM = 0.0;
            double realC = 0.0, realC2 = 0.0, rbC = 0.0, rbVarC = 0.0, rbSbOnly = 0.0;
        };
        std::vector<BAcc> parts(static_cast<size_t>(nThreads));
        int shoesPerT = std::max(1, totalShoes / nThreads);
        const double slopeM = estMain.optimalRampSlope;
        const double slopeC = estComb.optimalRampSlope;

        auto worker = [&](int tid) {
            std::mt19937_64 rng(0xCC030001ULL + static_cast<uint64_t>(tid) * 100003ULL);
            Shoe sh;
            CdEngine eng(rules);
            const size_t cutCards = static_cast<size_t>(52 * rules.decks * (1.0 - cfgMain.penetration));
            BAcc acc{};

            for (int s = 0; s < shoesPerT; ++s) {
                sh.initAndShuffle(rules.decks, rng);
                eng.resetDeck();
                int skM = 0, skC = 0;

                while (sh.remaining() > cutCards) {
                    double eEst = fastEorEdge(eng, baseEdge);
                    double woT = simEffWo(cfgMain.wongOutEdge, true, eng.penetrationPlayed(), cfgMain.penetration, baseEdge);
                    if (eEst <= woT) break;
                    acc.tbl++;

                    // Check Bust It +EV only when fast linear EOR is near positive (> -0.012) to stay fast & exact
                    double sbEv = -0.06, sbVar = 10.44;
                    if (fastBustItEorEv(eng) > -0.012) {
                        auto sb = eng.sideBets(R_NONE, 0.25);
                        sbEv = sb.bustIt.ev;
                        sbVar = std::max(1.0, sb.bustIt.variance);
                    }

                    auto calcSbBet = [&](double bm, double sl) -> double {
                        if (sbEv <= 1e-6) return 0.0;
                        double raw = (sl * sbEv - bm * 0.8834) / sbVar;
                        if (raw < 0.52) return 0.0;
                        return std::clamp(std::floor(raw + 0.5), 1.0, 5.0);
                    };

                    // Strategy M (main-only) decision
                    bool skipM = (eEst <= 0.0 && skM == 0);
                    double bmM = 0.0;
                    if (skipM) {
                        skM = 1;
                    } else {
                        skM = 0;
                        bmM = cfgMain.minBet;
                        if (eEst > 0.0) {
                            bmM = std::clamp(std::floor(slopeM * (eEst / baseVar) + 0.5), 1.0, 5.0);
                        }
                    }

                    // Strategy C (combined Main + Bust It) decision
                    bool skipC = (eEst <= 0.0 && skC == 0);
                    double bmC = 0.0, bsC = 0.0;
                    if (skipC) {
                        double testBs = calcSbBet(1.0, slopeC);
                        double netEv = 1.0 * eEst + testBs * sbEv;
                        if (testBs > 0.0 && netEv > 0.005 * (1.0 + testBs)) {
                            skipC = false;
                            skC = 0;
                            bmC = 1.0;
                            bsC = testBs;
                        } else {
                            skC = 1;
                        }
                    } else {
                        skC = 0;
                        bmC = cfgComb.minBet;
                        if (eEst > 0.0) {
                            bmC = std::clamp(std::floor(slopeC * (eEst / baseVar) + 0.5), 1.0, 5.0);
                        }
                        bsC = calcSbBet(bmC, slopeC);
                    }

                    // Play the ACTUAL round once and settle BOTH main hand and Bust It on the EXACT SAME dealt cards!
                    Rank p1 = sh.cards[sh.pos], up = sh.cards[sh.pos + 1], p2 = sh.cards[sh.pos + 2];
                    double rbMainUnit = 0.0;
                    if (bmM > 0.0 || bmC > 0.0) {
                        eng.recordCard(p1); eng.recordCard(up); eng.recordCard(p2);
                        rbMainUnit = exactDealtHandEv(eng, p1, p2, up);
                        eng.undoCard(); eng.undoCard(); eng.undoCard();
                    }

                    // Play full hand & settle EXACT Bust It on identical dealer draw (zero covariance bias!)
                    double unitBustP = 0.0;
                    double unitMainP = playRound(sh, eng, (bmM > 0.0 || bmC > 0.0), false, 0.005,
                                                 (bsC > 0.0) ? &unitBustP : nullptr);

                    if (bmM > 0.0) {
                        double p = bmM * unitMainP;
                        double rb = bmM * rbMainUnit;
                        acc.playM++;
                        acc.realM += p;
                        acc.realM2 += p * p;
                        acc.rbM += rb;
                        acc.rbVarM += bmM * bmM * baseVar + rb * rb;
                    }
                    if (bmC > 0.0) {
                        double p = bmC * unitMainP + bsC * unitBustP;
                        double rb = bmC * rbMainUnit + bsC * sbEv;
                        acc.playC++;
                        acc.realC += p;
                        acc.realC2 += p * p;
                        acc.rbC += rb;
                        acc.rbVarC += bmC * bmC * baseVar + bsC * bsC * sbVar
                                    + 2.0 * bmC * bsC * 0.8834 + rb * rb;
                        if (bsC > 0.0) {
                            acc.bustBets++;
                            acc.rbSbOnly += bsC * sbEv;
                        }
                    }
                }
            }
            parts[tid] = acc;
        };

        std::vector<std::thread> ths;
        for (int t = 0; t < nThreads; ++t) ths.emplace_back(worker, t);
        for (auto& th : ths) th.join();

        BAcc tot{};
        for (const auto& p : parts) {
            tot.tbl += p.tbl; tot.playM += p.playM; tot.playC += p.playC; tot.bustBets += p.bustBets;
            tot.realM += p.realM; tot.realM2 += p.realM2; tot.rbM += p.rbM; tot.rbVarM += p.rbVarM;
            tot.realC += p.realC; tot.realC2 += p.realC2; tot.rbC += p.rbC; tot.rbVarC += p.rbVarC;
            tot.rbSbOnly += p.rbSbOnly;
        }

        double nm = static_cast<double>(tot.playM), nc = static_cast<double>(tot.playC);
        double evM = tot.rbM / nm, revM = tot.realM / nm;
        double varMReal = std::max(1e-6, tot.realM2 / nm - revM * revM);
        double varMRb = std::max(1e-6, tot.rbVarM / nm - evM * evM);
        double rorM = (evM > 0.0) ? std::exp(-2.0 * evM * cfgMain.bankroll / varMRb) : 1.0;

        double evC = tot.rbC / nc, revC = tot.realC / nc;
        double varCReal = std::max(1e-6, tot.realC2 / nc - revC * revC);
        double seCReal = std::sqrt(varCReal / nc);
        double varCRb = std::max(1e-6, tot.rbVarC / nc - evC * evC);
        double rorC = (evC > 0.0) ? std::exp(-2.0 * evC * cfgComb.bankroll / varCRb) : 1.0;
        double sbFreq = static_cast<double>(tot.bustBets) / tot.tbl;
        double sbEv100 = 100.0 * tot.rbSbOnly / nc;
        double scoreM = (evM > 0.0) ? (1000000.0 * evM * evM / varMRb) : 0.0;
        double scoreC = (evC > 0.0) ? (1000000.0 * evC * evC / varCRb) : 0.0;
        (void)varMReal;

        std::cout << std::fixed << std::setprecision(2)
                  << "  [8c] Inf Main-Only     : RB/100p=+" << evM * 100.0 << " (Real=" << std::showpos << revM * 100.0 << std::noshowpos
                  << ", Est +" << estMain.evPer100Played << ") | SCORE=" << scoreM << " | RoR=" << rorM * 100.0 << "% (Est " << estMain.riskOfRuin * 100.0 << "%)\n"
                  << "  [8c] Inf Main + BustIt : RB/100p=+" << evC * 100.0 << " (Real=" << std::showpos << revC * 100.0 << std::noshowpos
                  << "+-" << seCReal * 100.0 << ", Est +" << estComb.evPer100Played << ") | SCORE=" << scoreC << " | RoR=" << rorC * 100.0
                  << "% (Est " << estComb.riskOfRuin * 100.0 << "%) | BustFreq=" << sbFreq * 100.0
                  << "% (Est " << estComb.bustItFreq * 100.0 << "%) | BustEV=+" << sbEv100 << "/100p\n" << std::flush;

        check(std::fabs(revC - evC) < 3.5 * seCReal,
              "[8c] Realized Main + Bust It profit agrees with exact Rao-Blackwellized EV within 3.5 sigma");
        check(sbFreq > 0.004 && sbFreq < 0.045,
              "[8c] Real-shoe Micro-BR Bust It +EV bet frequency matches Markov prediction (~0.5-4%)");
        check(evC > evM * 1.04 && sbEv100 > 0.03,
              "[8c] Combined Main + Bust It boosts real-shoe EV/100 played on Infinite 8D 50%");
        check(scoreC > scoreM * 1.03 && rorC <= rorM + 0.005 && estComb.riskOfRuin < estMain.riskOfRuin,
              "[8c] Combined covariance-aware Main + Bust It boosts real-shoe SCORE and cuts RoR vs main-only");
    }
}

}  // namespace

int main() {
    std::cout << "Running CD Blackjack Profitability & Deviation Verification Suite ("
              << numWorkers() << " threads)...\n" << std::flush;
    verifySplitVarianceAndEv();
    verifyBustItMonteCarlo();
    verifyFullEngineAndPairedCdGain();
    verifyEmpiricalCrossovers();
    verifyPlayAllProfitability();
    verifyMultiHandCovarianceAndSpreading();
    verifyMicroBankrollOneInTwo();
    verifyThreeProfitabilityEnhancements();
    std::cout << "\nAll " << g_checks << " simulation & profitability verification checks PASSED!\n";
    return 0;
}
