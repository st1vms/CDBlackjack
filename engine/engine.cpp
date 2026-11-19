// engine.cpp — Composition-Dependent (CD) Blackjack engine implementation.
//
// Exact Combinatorial EV & Variance via dynamic programming and recursive
// probability trees with composition-exact memoization.

#include "engine.h"

#include <algorithm>
#include <cmath>
#include <limits>
#include <utility>

namespace bj {

namespace {

using Counts = std::array<int, 11>;  // indices 1..10 (1=Ace, 10=10/J/Q/K)

struct EvVar {
    double ev = 0.0;
    double ex2 = 0.0;  // E[X^2] for exact variance = ex2 - ev^2
};

struct DealerDist {
    double probBlackjack = 0.0;
    std::array<double, 22> stand{};        // totals 17..21 (or <17 if deck empties)
    std::array<double, 9> bustByCards{};   // indices 3..8 (8 = 8+ cards)
    double probBust = 0.0;
};

inline Counts toValueCounts(const DeckState& d) {
    Counts c{};
    for (int r = R_ACE; r <= R_9; ++r) c[r] = d.remaining[r];
    c[10] = d.remaining[R_10] + d.remaining[R_J] + d.remaining[R_Q] + d.remaining[R_K];
    return c;
}

inline int addCardTotal(int total, bool& isSoft, int val) {
    if (val == 1) {
        if (total + 11 <= 21) {
            isSoft = true;
            return total + 11;
        }
        return total + 1;
    }
    int nt = total + val;
    if (nt > 21 && isSoft) {
        nt -= 10;
        isSoft = false;
    }
    return nt;
}

// Fast open-addressed hash table keyed by uint64_t (power-of-two capacity).
template <typename V>
struct FastMap {
    struct Entry {
        uint64_t key = 0;
        V val{};
        bool used = false;
    };
    std::vector<Entry> tab;
    size_t count = 0;

    explicit FastMap(size_t cap = 1024) : tab(cap) {}

    static inline uint64_t mix(uint64_t k) {
        k ^= k >> 33;
        k *= 0xff51afd7ed558ccdULL;
        k ^= k >> 33;
        k *= 0xc4ceb9fe1a85ec53ULL;
        return k ^ (k >> 33);
    }

    void rehash() {
        std::vector<Entry> old = std::move(tab);
        tab.assign(old.size() * 2, Entry{});
        count = 0;
        for (const auto& e : old) {
            if (e.used) insert(e.key, e.val);
        }
    }

    V* find(uint64_t k) {
        size_t mask = tab.size() - 1;
        size_t idx = mix(k) & mask;
        while (tab[idx].used) {
            if (tab[idx].key == k) return &tab[idx].val;
            idx = (idx + 1) & mask;
        }
        return nullptr;
    }

    void insert(uint64_t k, const V& v) {
        if ((count + 1) * 2 >= tab.size()) rehash();
        size_t mask = tab.size() - 1;
        size_t idx = mix(k) & mask;
        while (tab[idx].used) {
            if (tab[idx].key == k) {
                tab[idx].val = v;
                return;
            }
            idx = (idx + 1) & mask;
        }
        tab[idx] = {k, v, true};
        ++count;
    }
};

// Compute exact dealer outcome distribution given upVal (1..10) and remaining
// shoe `c` (with player cards and `upVal` already removed).
// When `noDealerBj` is true (American Peek after peek confirmed no BJ),
// hole cards that complete a natural Blackjack are excluded and renormalized.
DealerDist exactDealerDist(int upVal, Counts& c, int totalCards,
                           bool h17, bool noDealerBj, bool trackBustCards) {
    DealerDist out{};
    if (upVal < 1 || upVal > 10) return out;

    int upTotal = (upVal == 1) ? 11 : upVal;
    if (totalCards <= 0) {
        out.stand[upTotal] = 1.0;
        return out;
    }

    int validHoleCards = totalCards;
    if (noDealerBj) {
        if (upVal == 1) validHoleCards -= c[10];
        else if (upVal == 10) validHoleCards -= c[1];
    }
    if (validHoleCards <= 0) {
        out.stand[upTotal] = 1.0;
        return out;
    }

    FastMap<DealerDist> memo(1024);
    std::array<int, 11> drawn{};

    auto packKey = [&](int t, bool s, int nc) -> uint64_t {
        uint64_t k = 0;
        for (int v = 1; v <= 10; ++v) {
            k |= (static_cast<uint64_t>(drawn[v] & 0xF) << ((v - 1) * 4));
        }
        k |= (static_cast<uint64_t>(t & 0x1F) << 40);
        k |= (static_cast<uint64_t>(s ? 1 : 0) << 45);
        if (trackBustCards) {
            k |= (static_cast<uint64_t>(std::min(nc, 8) & 0xF) << 46);
        }
        return k;
    };

    auto drawRec = [&](auto& self, int t, bool s, int nc, int rem) -> DealerDist {
        if (t > 21) {
            DealerDist d{};
            d.probBust = 1.0;
            if (trackBustCards) d.bustByCards[std::min(nc, 8)] = 1.0;
            return d;
        }
        if (t >= 18 || (t == 17 && (!s || !h17))) {
            DealerDist d{};
            d.stand[t] = 1.0;
            return d;
        }
        if (rem <= 0) {
            DealerDist d{};
            d.stand[t] = 1.0;
            return d;
        }

        uint64_t k = packKey(t, s, nc);
        if (auto* cached = memo.find(k)) return *cached;

        DealerDist res{};
        for (int v = 1; v <= 10; ++v) {
            int n = c[v];
            if (n <= 0) continue;
            double p = static_cast<double>(n) / rem;

            c[v]--;
            drawn[v]++;
            bool ns = s;
            int nt = addCardTotal(t, ns, v);
            DealerDist sub = self(self, nt, ns, nc + 1, rem - 1);
            drawn[v]--;
            c[v]++;

            res.probBust += p * sub.probBust;
            if (trackBustCards) {
                for (int kc = 3; kc <= 8; ++kc) {
                    res.bustByCards[kc] += p * sub.bustByCards[kc];
                }
            }
            for (int st = 4; st <= 21; ++st) {
                res.stand[st] += p * sub.stand[st];
            }
        }
        memo.insert(k, res);
        return res;
    };

    bool upSoft = (upVal == 1);
    for (int h = 1; h <= 10; ++h) {
        if (noDealerBj && ((upVal == 1 && h == 10) || (upVal == 10 && h == 1))) {
            continue;
        }
        int n = c[h];
        if (n <= 0) continue;
        double ph = static_cast<double>(n) / validHoleCards;

        if ((upVal == 1 && h == 10) || (upVal == 10 && h == 1)) {
            out.probBlackjack += ph;
            continue;
        }

        c[h]--;
        drawn[h]++;
        bool ns = upSoft;
        int nt = addCardTotal(upTotal, ns, h);
        DealerDist sub = drawRec(drawRec, nt, ns, 2, totalCards - 1);
        drawn[h]--;
        c[h]++;

        out.probBust += ph * sub.probBust;
        if (trackBustCards) {
            for (int kc = 3; kc <= 8; ++kc) {
                out.bustByCards[kc] += ph * sub.bustByCards[kc];
            }
        }
        for (int st = 4; st <= 21; ++st) {
            out.stand[st] += ph * sub.stand[st];
        }
    }
    return out;
}

// EV and E[X^2] of standing on (pTotal, pCards, isNaturalBj) vs DealerDist.
EvVar standEvVar(int pTotal, int pCards, bool isNaturalBj,
                 const DealerDist& d, const Rules& r) {
    if (pTotal > 21) return {-1.0, 1.0};
    if (r.sixCardCharlie && pCards >= 6) {
        return {1.0, 1.0};
    }

    EvVar res{};
    if (d.probBlackjack > 0.0) {
        double pay = isNaturalBj ? 0.0 : -1.0;
        res.ev += d.probBlackjack * pay;
        res.ex2 += d.probBlackjack * pay * pay;
    }
    if (isNaturalBj) {
        double pWin = 1.0 - d.probBlackjack;
        res.ev += pWin * r.blackjackPayout;
        res.ex2 += pWin * r.blackjackPayout * r.blackjackPayout;
        return res;
    }

    res.ev += d.probBust * 1.0;
    res.ex2 += d.probBust * 1.0;
    for (int t = 4; t <= 21; ++t) {
        if (d.stand[t] == 0.0) continue;
        if (pTotal > t) {
            res.ev += d.stand[t];
            res.ex2 += d.stand[t];
        } else if (pTotal < t) {
            res.ev -= d.stand[t];
            res.ex2 += d.stand[t];
        }
    }
    return res;
}

inline uint64_t packDrawnKey(const std::array<int, 11>& drawn) {
    uint64_t k = 0;
    for (int v = 1; v <= 10; ++v) {
        k |= (static_cast<uint64_t>(drawn[v] & 0xF) << ((v - 1) * 4));
    }
    return k;
}

// Recursive exact hit EV & E[X^2].
// When `exactDealerAtNodes` is true, DealerDist is recomputed on the exact
// depleted shoe at each decision node (with caching across shared drawn states).
EvVar hitEvVar(int pTotal, bool pSoft, int pCards, int upVal, Counts& c, int rem,
               const Rules& r, bool noDealerBj, bool exactDealerAtNodes,
               const DealerDist* fallbackDealer,
               FastMap<EvVar>& hitMemo,
               FastMap<DealerDist>& dealerByDrawn,
               std::array<int, 11>& drawn) {
    uint64_t key = packDrawnKey(drawn);
    if (auto* cached = hitMemo.find(key)) return *cached;

    auto getDealer = [&]() -> DealerDist {
        if (!exactDealerAtNodes) return *fallbackDealer;
        if (auto* dc = dealerByDrawn.find(key)) return *dc;
        DealerDist d = exactDealerDist(upVal, c, rem, r.dealerHitsSoft17, noDealerBj, false);
        dealerByDrawn.insert(key, d);
        return d;
    };

    if (rem <= 0) {
        DealerDist d = getDealer();
        EvVar s = standEvVar(pTotal, pCards, false, d, r);
        hitMemo.insert(key, s);
        return s;
    }

    EvVar res{};
    for (int v = 1; v <= 10; ++v) {
        int n = c[v];
        if (n <= 0) continue;
        double p = static_cast<double>(n) / rem;

        bool ns = pSoft;
        int nt = addCardTotal(pTotal, ns, v);
        int nc = pCards + 1;
        EvVar sub{};

        if (nt > 21) {
            sub = {-1.0, 1.0};
        } else if (r.sixCardCharlie && nc >= 6) {
            sub = {1.0, 1.0};
        } else if (nt == 21) {
            c[v]--;
            drawn[v]++;
            uint64_t subKey = packDrawnKey(drawn);
            DealerDist d;
            if (!exactDealerAtNodes) {
                d = *fallbackDealer;
            } else if (auto* dc = dealerByDrawn.find(subKey)) {
                d = *dc;
            } else {
                d = exactDealerDist(upVal, c, rem - 1, r.dealerHitsSoft17, noDealerBj, false);
                dealerByDrawn.insert(subKey, d);
            }
            sub = standEvVar(21, nc, false, d, r);
            drawn[v]--;
            c[v]++;
        } else {
            c[v]--;
            drawn[v]++;
            uint64_t subKey = packDrawnKey(drawn);
            DealerDist d;
            if (!exactDealerAtNodes) {
                d = *fallbackDealer;
            } else if (auto* dc = dealerByDrawn.find(subKey)) {
                d = *dc;
            } else {
                d = exactDealerDist(upVal, c, rem - 1, r.dealerHitsSoft17, noDealerBj, false);
                dealerByDrawn.insert(subKey, d);
            }
            EvVar sEv = standEvVar(nt, nc, false, d, r);
            EvVar hEv = (nc >= 12)
                ? sEv
                : hitEvVar(nt, ns, nc, upVal, c, rem - 1, r, noDealerBj,
                           exactDealerAtNodes, fallbackDealer, hitMemo, dealerByDrawn, drawn);
            sub = (hEv.ev > sEv.ev) ? hEv : sEv;
            drawn[v]--;
            c[v]++;
        }

        res.ev += p * sub.ev;
        res.ex2 += p * sub.ex2;
    }

    hitMemo.insert(key, res);
    return res;
}

EvVar doubleEvVar(int pTotal, bool pSoft, int pCards, int upVal, Counts& c, int rem,
                  const Rules& r, bool noDealerBj, bool exactDealerAtNodes,
                  const DealerDist* fallbackDealer,
                  FastMap<DealerDist>& dealerByDrawn,
                  std::array<int, 11>& drawn) {
    if (rem <= 0) {
        DealerDist d = exactDealerAtNodes
            ? exactDealerDist(upVal, c, rem, r.dealerHitsSoft17, noDealerBj, false)
            : *fallbackDealer;
        EvVar s = standEvVar(pTotal, pCards, false, d, r);
        return {2.0 * s.ev, 4.0 * s.ex2};
    }

    EvVar res{};
    for (int v = 1; v <= 10; ++v) {
        int n = c[v];
        if (n <= 0) continue;
        double p = static_cast<double>(n) / rem;

        bool ns = pSoft;
        int nt = addCardTotal(pTotal, ns, v);
        int nc = pCards + 1;

        EvVar s{};
        if (nt > 21) {
            s = {-1.0, 1.0};
        } else if (r.sixCardCharlie && nc >= 6) {
            s = {1.0, 1.0};
        } else {
            c[v]--;
            drawn[v]++;
            uint64_t subKey = packDrawnKey(drawn);
            DealerDist d;
            if (!exactDealerAtNodes) {
                d = *fallbackDealer;
            } else if (auto* dc = dealerByDrawn.find(subKey)) {
                d = *dc;
            } else {
                d = exactDealerDist(upVal, c, rem - 1, r.dealerHitsSoft17, noDealerBj, false);
                dealerByDrawn.insert(subKey, d);
            }
            s = standEvVar(nt, nc, false, d, r);
            drawn[v]--;
            c[v]++;
        }

        res.ev += p * (2.0 * s.ev);
        res.ex2 += p * (4.0 * s.ex2);
    }
    return res;
}

// Evaluate a single post-split 2-card hand {pairVal, cCard} with NO further splits
// and NO 3:2 natural Blackjack.
EvVar playPostSplitSingle(int pairVal, int cCard, int upVal, Counts& c, int rem,
                          const Rules& r, bool noDealerBj, const DealerDist& dBase) {
    bool soft = false;
    int t = 0;
    t = addCardTotal(t, soft, pairVal);
    t = addCardTotal(t, soft, cCard);

    // Aces split: 1 card per Ace unless hitSplitAces is enabled.
    EvVar best = standEvVar(t, 2, false, dBase, r);
    if (pairVal == 1 && !r.hitSplitAces) {
        return best;
    }

    if (t < 21) {
        FastMap<EvVar> hm(1024);
        FastMap<DealerDist> dummyDealer(16);
        std::array<int, 11> drawn{};
        EvVar h = hitEvVar(t, soft, 2, upVal, c, rem, r, noDealerBj,
                           false, &dBase, hm, dummyDealer, drawn);
        if (h.ev > best.ev) best = h;

        if (r.doubleAfterSplit && pairVal != 1) {
            EvVar db = doubleEvVar(t, soft, 2, upVal, c, rem, r, noDealerBj,
                                   false, &dBase, dummyDealer, drawn);
            if (db.ev > best.ev) best = db;
        }
    }
    return best;
}

// Evaluate splitting a pair of `pairVal` with remaining split budget `splitsAllowed`
// (for initial split, `splitsAllowed = r.maxSplits - opts.splitsUsed`).
EvVar splitEvVar(int pairVal, int upVal, Counts& c, int rem, const Rules& r,
                 bool noDealerBj, int splitsAllowed, bool exactTwoHand) {
    if (rem < 2 || splitsAllowed <= 0) {
        return {-std::numeric_limits<double>::infinity(), 0.0};
    }

    int extraResplits = splitsAllowed - 1;
    if (pairVal == 1 && !r.resplitAces) {
        extraResplits = 0;
    }

    // For 1-split (no resplitting) in interactive evaluate(), compute exact (c1, c2) pairs
    // with both c1 and c2 removed from the shoe.
    if (exactTwoHand && extraResplits == 0) {
        EvVar total{};
        for (int c1 = 1; c1 <= 10; ++c1) {
            int n1 = c[c1];
            if (n1 <= 0) continue;
            double p1 = static_cast<double>(n1) / rem;
            c[c1]--;
            DealerDist d1 = exactDealerDist(upVal, c, rem - 1, r.dealerHitsSoft17, noDealerBj, false);
            EvVar ev1 = playPostSplitSingle(pairVal, c1, upVal, c, rem - 1, r, noDealerBj, d1);

            EvVar ev2{};
            if (rem - 1 > 0) {
                for (int c2 = 1; c2 <= 10; ++c2) {
                    int n2 = c[c2];
                    if (n2 <= 0) continue;
                    double p2 = static_cast<double>(n2) / (rem - 1);
                    c[c2]--;
                    DealerDist d2 = exactDealerDist(upVal, c, rem - 2, r.dealerHitsSoft17, noDealerBj, false);
                    EvVar s2 = playPostSplitSingle(pairVal, c2, upVal, c, rem - 2, r, noDealerBj, d2);
                    c[c2]++;
                    ev2.ev += p2 * s2.ev;
                    ev2.ex2 += p2 * s2.ex2;
                }
            }
            c[c1]++;
            total.ev += p1 * (ev1.ev + ev2.ev);
            total.ex2 += p1 * (ev1.ex2 + ev2.ex2 + 2.0 * ev1.ev * ev2.ev);
        }
        return total;
    }

    // Precompute single-hand outcomes for c1 in 1..10 for fast multi-split / pre-round.
    EvVar oneCard[11]{};
    for (int c1 = 1; c1 <= 10; ++c1) {
        if (c[c1] <= 0) continue;
        c[c1]--;
        DealerDist d1 = exactDealerDist(upVal, c, rem - 1, r.dealerHitsSoft17, noDealerBj, false);
        oneCard[c1] = playPostSplitSingle(pairVal, c1, upVal, c, rem - 1, r, noDealerBj, d1);
        c[c1]++;
    }

    int origNonV = rem - c[pairVal];
    EvVar avgNonV{};
    if (origNonV > 0) {
        for (int c1 = 1; c1 <= 10; ++c1) {
            if (c1 == pairVal || c[c1] <= 0) continue;
            double q = static_cast<double>(c[c1]) / origNonV;
            avgNonV.ev += q * oneCard[c1].ev;
            avgNonV.ex2 += q * oneCard[c1].ex2;
        }
    }

    int origV = c[pairVal];
    auto recPending = [&](auto& self, int pending, int splitsLeft, int nonVDrawn) -> EvVar {
        int vDrawn = origV - c[pairVal];
        int curRem = rem - vDrawn - nonVDrawn;
        if (pending <= 0 || curRem <= 0) return {0.0, 0.0};

        int nv = c[pairVal];
        int remNonV = origNonV - nonVDrawn;
        double pv = (nv > 0) ? static_cast<double>(nv) / curRem : 0.0;
        double pNonV = (remNonV > 0) ? static_cast<double>(remNonV) / curRem : 0.0;

        if (splitsLeft == 0 || (pairVal == 1 && !r.resplitAces)) {
            EvVar one{
                pv * oneCard[pairVal].ev + pNonV * avgNonV.ev,
                pv * oneCard[pairVal].ex2 + pNonV * avgNonV.ex2
            };
            return {
                pending * one.ev,
                pending * one.ex2 + pending * (pending - 1) * one.ev * one.ev
            };
        }

        EvVar res{};
        if (pNonV > 0.0) {
            EvVar remAfterNonV = self(self, pending - 1, splitsLeft, nonVDrawn + 1);
            res.ev += pNonV * (avgNonV.ev + remAfterNonV.ev);
            res.ex2 += pNonV * (avgNonV.ex2 + remAfterNonV.ex2 + 2.0 * avgNonV.ev * remAfterNonV.ev);
        }
        if (pv > 0.0) {
            c[pairVal]--;
            EvVar remNo = self(self, pending - 1, splitsLeft, nonVDrawn);
            EvVar optNo{
                oneCard[pairVal].ev + remNo.ev,
                oneCard[pairVal].ex2 + remNo.ex2 + 2.0 * oneCard[pairVal].ev * remNo.ev
            };
            EvVar optYes = self(self, pending + 1, splitsLeft - 1, nonVDrawn);
            c[pairVal]++;
            EvVar chosen = (optYes.ev > optNo.ev) ? optYes : optNo;
            res.ev += pv * chosen.ev;
            res.ex2 += pv * chosen.ex2;
        }
        return res;
    };

    return recPending(recPending, 2, extraResplits, 0);
}

inline double comb2(int n) { return (n >= 2) ? 0.5 * n * (n - 1) : 0.0; }
inline double comb3(int n) { return (n >= 3) ? (1.0 / 6.0) * n * (n - 1) * (n - 2) : 0.0; }

inline bool isStraightRanks(int a, int b, int c) {
    if (a + 1 == b && b + 1 == c) return true;
    if (a == 1 && b == 12 && c == 13) return true;  // Q-K-A
    return false;
}

inline int bestThreeCardTotal(int a, int b, int c) {
    auto fv = [](int r) { return r == 1 ? 1 : (r >= 10 ? 10 : r); };
    int aces = (a == 1) + (b == 1) + (c == 1);
    int sum = fv(a) + fv(b) + fv(c);
    if (aces > 0 && sum + 10 <= 21) sum += 10;
    return sum;
}

// Lookup if a deviation corresponds to an Illustrious 18 or Fab 4 benchmark.
std::string illustriousNote(int total, bool isSoft, bool isPairHand, int pairVal,
                            int upVal, Action cdAction, Action basicAction) {
    if (isPairHand && pairVal == 10 && upVal == 5 && cdAction == Action::Split) {
        return "I18 #4: Split 10s vs 5 (TC >= +5)";
    }
    if (isPairHand && pairVal == 10 && upVal == 6 && cdAction == Action::Split) {
        return "I18 #5: Split 10s vs 6 (TC >= +4)";
    }
    if (cdAction == Action::Surrender && !isSoft) {
        if (total == 14 && upVal == 10) return "Fab 4 #1: Surrender 14 vs 10 (TC >= +3)";
        if (total == 15 && upVal == 9) return "Fab 4 #2: Surrender 15 vs 9 (TC >= +2)";
        if (total == 15 && upVal == 10) return "Fab 4 #3: Surrender 15 vs 10 (TC >= 0)";
        if (total == 15 && upVal == 1) return "Fab 4 #4: Surrender 15 vs A";
    }
    if (!isSoft) {
        if (total == 16 && upVal == 10 && cdAction == Action::Stand) return "I18 #2: Stand 16 vs 10 (TC >= 0)";
        if (total == 15 && upVal == 10 && cdAction == Action::Stand) return "I18 #3: Stand 15 vs 10 (TC >= +4)";
        if (total == 10 && upVal == 10 && cdAction == Action::Double) return "I18 #6: Double 10 vs 10 (TC >= +4)";
        if (total == 12 && upVal == 3 && cdAction == Action::Stand) return "I18 #7: Stand 12 vs 3 (TC >= +2)";
        if (total == 12 && upVal == 2 && cdAction == Action::Stand) return "I18 #8: Stand 12 vs 2 (TC >= +3)";
        if (total == 11 && upVal == 1 && cdAction == Action::Double) return "I18 #9: Double 11 vs A (TC >= +1)";
        if (total == 9 && upVal == 2 && cdAction == Action::Double) return "I18 #10: Double 9 vs 2 (TC >= +1)";
        if (total == 10 && upVal == 1 && cdAction == Action::Double) return "I18 #11: Double 10 vs A (TC >= +4)";
        if (total == 9 && upVal == 7 && cdAction == Action::Double) return "I18 #12: Double 9 vs 7 (TC >= +3)";
        if (total == 16 && upVal == 9 && cdAction == Action::Stand) return "I18 #13: Stand 16 vs 9 (TC >= +5)";
        if (total == 13 && upVal == 2 && cdAction != basicAction) return "I18 #14: 13 vs 2 (TC >= -1)";
        if (total == 12 && upVal == 4 && cdAction != basicAction) return "I18 #15: 12 vs 4 (TC >= 0)";
        if (total == 12 && upVal == 5 && cdAction != basicAction) return "I18 #16: 12 vs 5 (TC >= -2)";
        if (total == 12 && upVal == 6 && cdAction != basicAction) return "I18 #17: 12 vs 6 (TC >= -1)";
        if (total == 13 && upVal == 3 && cdAction != basicAction) return "I18 #18: 13 vs 3 (TC >= -2)";
    }
    return std::string("CD Deviation vs Basic (") + actionName(basicAction) + ")";
}

}  // namespace

// ---------------------------------------------------------------------------
// CdEngine lifecycle & deck state
// ---------------------------------------------------------------------------
CdEngine::CdEngine(Rules rules) : rules_(std::move(rules)) {
    deck_.reset(rules_.decks);
}

bool CdEngine::setRules(const Rules& r, bool forceReset) {
    bool resetNeeded = forceReset || (r.decks != rules_.decks);
    rules_ = r;
    if (resetNeeded) {
        deck_.reset(rules_.decks);
        cardHistory_.clear();
    }
    bumpVersion();
    return resetNeeded;
}

void CdEngine::resetDeck() {
    deck_.reset(rules_.decks);
    cardHistory_.clear();
    bumpVersion();
}

bool CdEngine::recordCard(Rank r) {
    if (!deck_.canRemove(r)) return false;
    deck_.remove(r);
    cardHistory_.push_back(r);
    bumpVersion();
    return true;
}

bool CdEngine::restoreCard(Rank r) {
    if (!deck_.restore(r, 4 * rules_.decks)) return false;
    // Remove the most recent occurrence of `r` from cardHistory_ so Recent Cards stays accurate.
    for (auto it = cardHistory_.rbegin(); it != cardHistory_.rend(); ++it) {
        if (*it == r) {
            cardHistory_.erase(std::next(it).base());
            break;
        }
    }
    bumpVersion();
    return true;
}

bool CdEngine::undoCard() {
    if (cardHistory_.empty()) return false;
    Rank r = cardHistory_.back();
    cardHistory_.pop_back();
    deck_.restore(r, 4 * rules_.decks);
    bumpVersion();
    return true;
}

int CdEngine::runningCount() const {
    int rc = 0;
    const int fresh = 4 * rules_.decks;
    for (int r = R_ACE; r < R_COUNT; ++r) {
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
    if (dr <= 0.0) return 0.0;
    if (dr < 1.0 / 52.0) dr = 1.0 / 52.0;
    return runningCount() / dr;
}

int CdEngine::flooredTrueCount() const {
    return static_cast<int>(std::floor(trueCount()));
}

// ---------------------------------------------------------------------------
// Static Total-Dependent Basic Strategy (multi-deck S17/H17, DAS/NDAS, Peek/ENHC, LS)
// ---------------------------------------------------------------------------
Action CdEngine::basicStrategyAction(const Hand& playerHand, Rank dealerUp,
                                     const HandOptions& opts) const {
    if (playerHand.size() < 2 || dealerUp == R_NONE) return Action::None;
    auto ht = handTotal(playerHand);
    if (ht.total > 21) return Action::None;
    if (rules_.sixCardCharlie && playerHand.size() >= 6) return Action::Stand;
    if (!opts.isSplitHand && playerHand.size() == 2 && ht.total == 21) return Action::Stand;
    if (opts.isSplitHand && opts.splitOriginRank == R_ACE && !rules_.hitSplitAces) {
        return Action::Stand;
    }

    const int up = cardVal(dealerUp);  // 1..10 (1 = Ace)
    const bool firstTwo = (playerHand.size() == 2);
    const bool canDouble = firstTwo && (!opts.isSplitHand || (rules_.doubleAfterSplit && opts.splitOriginRank != R_ACE));
    const bool canSplit = isPair(playerHand) && (opts.splitsUsed < rules_.maxSplits) &&
                          (!opts.isSplitHand || cardVal(playerHand[0]) != 1 || rules_.resplitAces);
    const bool canSurrender = !opts.isSplitHand && firstTwo && rules_.lateSurrender &&
                              (!rules_.europeanNoHoleCard || dealerUp != R_ACE);

    // 1. Late Surrender (8,8 splits rather than surrenders in Peek, except vs A in H17)
    const bool isPairEights = isPair(playerHand) && cardVal(playerHand[0]) == 8;
    if (canSurrender && !ht.isSoft && (!isPairEights || rules_.europeanNoHoleCard || (rules_.dealerHitsSoft17 && up == 1))) {
        if (ht.total == 16 && (up == 9 || up == 10 || up == 1)) return Action::Surrender;
        if (ht.total == 15 && (up == 10 || (rules_.dealerHitsSoft17 && up == 1))) return Action::Surrender;
        if (rules_.dealerHitsSoft17 && ht.total == 17 && up == 1) return Action::Surrender;
    }

    // 2. Pair Splitting
    if (canSplit) {
        int pv = cardVal(playerHand[0]);
        bool split = false;
        switch (pv) {
            case 1:
                split = !(rules_.europeanNoHoleCard && up == 1);  // Split A,A vs 2..10 (stand/hit vs A in ENHC? Usually split A,A vs 2..10, or vs A in Peek)
                if (!rules_.europeanNoHoleCard) split = true;
                break;
            case 8:
                split = !(rules_.europeanNoHoleCard && (up == 10 || up == 1));
                break;
            case 9:
                split = (up >= 2 && up <= 6) || up == 8 || up == 9;
                break;
            case 7:
                split = (up >= 2 && up <= 7);
                break;
            case 6:
                split = (up >= (rules_.doubleAfterSplit ? 2 : 3) && up <= 6);
                break;
            case 4:
                split = rules_.doubleAfterSplit && (up == 5 || up == 6);
                break;
            case 3:
            case 2:
                split = (up >= (rules_.doubleAfterSplit ? 2 : 4) && up <= 7);
                break;
            default:
                split = false;
                break;
        }
        if (split) return Action::Split;
    }

    // 3. Soft totals
    if (ht.isSoft) {
        int t = ht.total;
        if (t >= 20) return Action::Stand;
        if (t == 19) {
            if (rules_.dealerHitsSoft17 && up == 6 && canDouble) return Action::Double;
            return Action::Stand;
        }
        if (t == 18) {
            if (up >= (rules_.dealerHitsSoft17 ? 2 : 3) && up <= 6) {
                return canDouble ? Action::Double : Action::Stand;
            }
            if (up == 2 || up == 7 || up == 8) return Action::Stand;
            return Action::Hit;
        }
        if (t == 17) {
            if (up >= 3 && up <= 6 && canDouble) return Action::Double;
            return Action::Hit;
        }
        if (t == 16 || t == 15) {
            if (up >= 4 && up <= 6 && canDouble) return Action::Double;
            return Action::Hit;
        }
        if (t == 14 || t == 13) {
            if ((up == 5 || up == 6) && canDouble) return Action::Double;
            return Action::Hit;
        }
        return Action::Hit;
    }

    // 4. Hard totals
    int t = ht.total;
    if (t >= 17) return Action::Stand;
    if (t >= 13 && t <= 16) return (up >= 2 && up <= 6) ? Action::Stand : Action::Hit;
    if (t == 12) return (up >= 4 && up <= 6) ? Action::Stand : Action::Hit;
    if (t == 11) {
        if (rules_.europeanNoHoleCard && (up == 10 || up == 1)) return Action::Hit;
        if (!rules_.dealerHitsSoft17 && up == 1 && rules_.decks >= 4) return Action::Hit;
        return canDouble ? Action::Double : Action::Hit;
    }
    if (t == 10) {
        if (up >= 2 && up <= 9) return canDouble ? Action::Double : Action::Hit;
        return Action::Hit;
    }
    if (t == 9) {
        if (up >= 3 && up <= 6) return canDouble ? Action::Double : Action::Hit;
        return Action::Hit;
    }
    return Action::Hit;
}

// ---------------------------------------------------------------------------
// Top-level exact Composition-Dependent evaluate()
// ---------------------------------------------------------------------------
EvResult CdEngine::evaluate(const Hand& playerHand, Rank dealerUp, const HandOptions& opts) const {
    EvResult res{};
    Counts c = toValueCounts(deck_);
    int rem = deck_.totalRemaining();

    // Insurance evaluation whenever dealer shows Ace (even if 1 or 2 cards dealt).
    if (dealerUp == R_ACE && rem > 0) {
        res.insuranceAvailable = true;
        res.dealerBjProb = static_cast<double>(c[10]) / rem;
        res.insuranceEv = 3.0 * res.dealerBjProb - 1.0;
        res.takeInsurance = (res.insuranceEv > 0.0);
    }

    if (playerHand.size() < 2 || dealerUp == R_NONE) {
        res.best = Action::None;
        res.bestEv = 0.0;
        return res;
    }

    auto ht = handTotal(playerHand);
    if (ht.total > 21) {
        res.best = Action::None;
        res.bestEv = -1.0;
        res.evMaxBest = Action::None;
        res.evMaxBestEv = -1.0;
        return res;
    }

    int upVal = cardVal(dealerUp);
    bool isCharlie = (rules_.sixCardCharlie && playerHand.size() >= 6);
    bool isNaturalBj = (!opts.isSplitHand && playerHand.size() == 2 && ht.total == 21);

    if (isCharlie) {
        res.stand = 1.0;
        res.best = Action::Stand;
        res.bestEv = 1.0;
        res.evMaxBest = Action::Stand;
        res.evMaxBestEv = 1.0;
        res.basicStrategy = Action::Stand;
        return res;
    }

    if (isNaturalBj) {
        DealerDist dFull = exactDealerDist(upVal, c, rem, rules_.dealerHitsSoft17, false, false);
        EvVar sEv = standEvVar(21, 2, true, dFull, rules_);
        res.stand = sEv.ev;
        res.best = Action::Stand;
        res.bestEv = sEv.ev;
        res.evMaxBest = Action::Stand;
        res.evMaxBestEv = sEv.ev;
        res.basicStrategy = Action::Stand;
        if (dealerUp == R_ACE && rules_.blackjackPayout >= 1.49) {
            res.evenMoneyAvailable = true;
            res.takeEvenMoney = (res.insuranceEv > 0.0);  // +1.0 > (1 - P10) * 1.5 iff P10 > 1/3
        }
        return res;
    }

    // For normal in-round decisions (player total < 21 or non-BJ 21):
    // In American Peek, dealer already peeked and does NOT have Blackjack.
    bool noDealerBj = !rules_.europeanNoHoleCard;
    DealerDist dRoot = exactDealerDist(upVal, c, rem, rules_.dealerHitsSoft17, noDealerBj, false);

    // Track exact EvVar for each legal action so Risk-Averse mode can compare variance.
    EvVar evVarStand = standEvVar(ht.total, static_cast<int>(playerHand.size()), false, dRoot, rules_);
    res.stand = evVarStand.ev;

    EvVar evVarHit{-std::numeric_limits<double>::infinity(), 0.0};
    EvVar evVarDouble{-std::numeric_limits<double>::infinity(), 0.0};
    EvVar evVarSplit{-std::numeric_limits<double>::infinity(), 0.0};
    EvVar evVarSurr{-std::numeric_limits<double>::infinity(), 0.0};

    bool splitAcesNoHit = (opts.isSplitHand && opts.splitOriginRank == R_ACE && !rules_.hitSplitAces);

    if (!splitAcesNoHit && ht.total < 21) {
        FastMap<EvVar> hitMemo(2048);
        FastMap<DealerDist> dealerByDrawn(2048);
        std::array<int, 11> drawn{};
        dealerByDrawn.insert(0ULL, dRoot);

        evVarHit = hitEvVar(ht.total, ht.isSoft, static_cast<int>(playerHand.size()),
                            upVal, c, rem, rules_, noDealerBj, true, &dRoot,
                            hitMemo, dealerByDrawn, drawn);
        res.hit = evVarHit.ev;

        bool canDouble = (playerHand.size() == 2) &&
                         (!opts.isSplitHand || (rules_.doubleAfterSplit && opts.splitOriginRank != R_ACE));
        if (canDouble) {
            evVarDouble = doubleEvVar(ht.total, ht.isSoft, static_cast<int>(playerHand.size()),
                                      upVal, c, rem, rules_, noDealerBj, true, &dRoot,
                                      dealerByDrawn, drawn);
            res.dbl = evVarDouble.ev;
        }
    }

    bool canSplit = isPair(playerHand) && (opts.splitsUsed < rules_.maxSplits) &&
                    (!opts.isSplitHand || cardVal(playerHand[0]) != 1 || rules_.resplitAces);
    if (canSplit) {
        int splitsRemaining = rules_.maxSplits - opts.splitsUsed;
        evVarSplit = splitEvVar(cardVal(playerHand[0]), upVal, c, rem, rules_,
                                noDealerBj, splitsRemaining, true);
        res.split = evVarSplit.ev;
    }

    bool canSurrender = !opts.isSplitHand && (playerHand.size() == 2) && rules_.lateSurrender &&
                        (!rules_.europeanNoHoleCard || dealerUp != R_ACE);
    if (canSurrender) {
        if (rules_.europeanNoHoleCard && upVal == 10 && rem > 0) {
            double pDealerBj = static_cast<double>(c[1]) / rem;
            evVarSurr.ev = -0.5 - 0.5 * pDealerBj;
            evVarSurr.ex2 = 0.25 + 0.75 * pDealerBj;
        } else {
            evVarSurr.ev = -0.5;
            evVarSurr.ex2 = 0.25;
        }
        res.surrender = evVarSurr.ev;
    }

    // Pick EV-maximizing action AND (if enabled) Risk-Averse action.
    struct Cand { Action a; EvVar v; };
    Cand cands[5] = {
        {Action::Stand, evVarStand},
        {Action::Hit, evVarHit},
        {Action::Double, evVarDouble},
        {Action::Split, evVarSplit},
        {Action::Surrender, evVarSurr}
    };

    double bestCe = -std::numeric_limits<double>::infinity();
    const double riskFrac = std::clamp(opts.riskBetFraction, 0.0025, 0.25);

    for (const auto& cand : cands) {
        if (!std::isfinite(cand.v.ev)) continue;
        if (cand.v.ev > res.evMaxBestEv) {
            res.evMaxBestEv = cand.v.ev;
            res.evMaxBest = cand.a;
        }
        double var = std::max(0.0, cand.v.ex2 - cand.v.ev * cand.v.ev);
        double ce = opts.riskAverse ? (cand.v.ev - 0.5 * riskFrac * var) : cand.v.ev;
        if (ce > bestCe) {
            bestCe = ce;
            res.best = cand.a;
            res.bestEv = cand.v.ev;
        }
    }

    // Compare against static Total-Dependent Basic Strategy.
    res.basicStrategy = basicStrategyAction(playerHand, dealerUp, opts);
    if (res.best != Action::None && res.basicStrategy != Action::None && res.best != res.basicStrategy) {
        double basicEv = -std::numeric_limits<double>::infinity();
        for (const auto& cand : cands) {
            if (cand.a == res.basicStrategy) { basicEv = cand.v.ev; break; }
        }
        if (std::isfinite(basicEv) && res.bestEv > basicEv + 1e-9) {
            res.isDeviation = true;
            res.deviationGain = res.bestEv - basicEv;
            res.deviationNote = illustriousNote(ht.total, ht.isSoft, isPair(playerHand),
                                                isPair(playerHand) ? cardVal(playerHand[0]) : 0,
                                                upVal, res.best, res.basicStrategy);
        } else if (opts.riskAverse && res.best != res.evMaxBest) {
            res.deviationNote = std::string("Risk-Averse vs EV-Max (") + actionName(res.evMaxBest) + ")";
        }
    } else if (opts.riskAverse && res.best != res.evMaxBest) {
        res.deviationNote = std::string("Risk-Averse vs EV-Max (") + actionName(res.evMaxBest) + ")";
    }

    return res;
}

// ---------------------------------------------------------------------------
// Pre-round shoe advantage (exact CD over all 550 initial hands + Insurance)
// ---------------------------------------------------------------------------
PreRoundMetrics CdEngine::preRoundMetrics(double kellyFrac) const {
    PreRoundMetrics pm{};
    int total = deck_.totalRemaining();
    if (total < 12) {
        pm.betSignal = "SHOE EMPTY";
        return pm;
    }

    if (cachedPreRoundVersion_ != stateVersion_) {
        Counts c = toValueCounts(deck_);
        EvVar res{};

        for (int up = 1; up <= 10; ++up) {
            if (c[up] <= 0) continue;
            double pUp = static_cast<double>(c[up]) / total;
            c[up]--;
            int rem1 = total - 1;

            for (int p1 = 1; p1 <= 10; ++p1) {
                if (c[p1] <= 0) continue;
                double pp1 = static_cast<double>(c[p1]) / rem1;
                c[p1]--;
                int rem2 = rem1 - 1;

                for (int p2 = p1; p2 <= 10; ++p2) {
                    if (c[p2] <= 0) continue;
                    double pp2 = static_cast<double>(c[p2]) / rem2;
                    double weight = pUp * pp1 * pp2 * ((p1 == p2) ? 1.0 : 2.0);
                    c[p2]--;
                    int rem3 = rem2 - 1;

                    bool soft = false;
                    int t = addCardTotal(addCardTotal(0, soft, p1), soft, p2);
                    bool pBj = (t == 21);

                    DealerDist dFull = exactDealerDist(up, c, rem3, rules_.dealerHitsSoft17, false, false);
                    DealerDist dPeek = (!rules_.europeanNoHoleCard && (up == 1 || up == 10))
                        ? exactDealerDist(up, c, rem3, rules_.dealerHitsSoft17, true, false)
                        : dFull;

                    double pDealerBj = 0.0;
                    if (!rules_.europeanNoHoleCard) {
                        if (up == 1) pDealerBj = static_cast<double>(c[10]) / rem3;
                        else if (up == 10) pDealerBj = static_cast<double>(c[1]) / rem3;
                    }

                    EvVar handEv{};
                    if (pBj) {
                        handEv = standEvVar(21, 2, true, dFull, rules_);
                    } else {
                        const DealerDist& dUse = rules_.europeanNoHoleCard ? dFull : dPeek;
                        bool noBj = !rules_.europeanNoHoleCard;
                        EvVar best = standEvVar(t, 2, false, dUse, rules_);

                        FastMap<EvVar> hm(512);
                        FastMap<DealerDist> dummy(16);
                        std::array<int, 11> dr{};
                        EvVar hEv = hitEvVar(t, soft, 2, up, c, rem3, rules_, noBj,
                                             false, &dUse, hm, dummy, dr);
                        if (hEv.ev > best.ev) best = hEv;

                        EvVar dbEv = doubleEvVar(t, soft, 2, up, c, rem3, rules_, noBj,
                                                 false, &dUse, dummy, dr);
                        if (dbEv.ev > best.ev) best = dbEv;

                        if (p1 == p2 && rules_.maxSplits >= 1) {
                            EvVar spEv = splitEvVar(p1, up, c, rem3, rules_, noBj,
                                                    rules_.maxSplits, false);
                            if (spEv.ev > best.ev) best = spEv;
                        }

                        if (rules_.lateSurrender && (!rules_.europeanNoHoleCard || up != 1)) {
                            double sEv = -0.5;
                            double sEx2 = 0.25;
                            if (rules_.europeanNoHoleCard && up == 10) {
                                double pDbj10 = static_cast<double>(c[1]) / rem3;
                                sEv = -0.5 - 0.5 * pDbj10;
                                sEx2 = 0.25 + 0.75 * pDbj10;
                            }
                            if (sEv > best.ev) best = {sEv, sEx2};
                        }

                        if (!rules_.europeanNoHoleCard && (up == 1 || up == 10)) {
                            handEv.ev = pDealerBj * (-1.0) + (1.0 - pDealerBj) * best.ev;
                            handEv.ex2 = pDealerBj * 1.0 + (1.0 - pDealerBj) * best.ex2;
                        } else {
                            handEv = best;
                        }
                    }

                    // Optimal Insurance EV contribution (bet = 0.5 units when P(10) > 1/3).
                    if (up == 1 && rem3 > 0) {
                        double p10 = static_cast<double>(c[10]) / rem3;
                        double insEv = 3.0 * p10 - 1.0;
                        if (insEv > 0.0) {
                            handEv.ev += 0.5 * insEv;
                            // Insurance variance contribution: 0.25 * (p10*9 - (3*p10)^2)... small positive covariance
                        }
                    }

                    res.ev += weight * handEv.ev;
                    res.ex2 += weight * handEv.ex2;
                    c[p2]++;
                }
                c[p1]++;
            }
            c[up]++;
        }

        cachedPreRoundVersion_ = stateVersion_;
        cachedPreRoundEv_ = res.ev;
        cachedPreRoundVar_ = std::max(0.5, res.ex2 - res.ev * res.ev);
    }

    pm.edge = cachedPreRoundEv_;
    pm.variance = cachedPreRoundVar_;
    pm.stdDev = std::sqrt(pm.variance);
    pm.wongIn = (pm.edge > 0.0);
    pm.betSignal = pm.wongIn ? "BET +EV" : "WONG OUT / MIN";
    pm.kellyBetUnits = kellyFraction(pm.edge, pm.variance, kellyFrac);
    if (pm.edge > 1e-6) {
        pm.n0 = pm.variance / (pm.edge * pm.edge);
        pm.score = 100.0 * (pm.edge * pm.edge) / pm.variance;
    } else {
        pm.n0 = std::numeric_limits<double>::infinity();
        pm.score = 0.0;
    }
    return pm;
}

double CdEngine::kellyFraction(double edge, double variance, double fraction) {
    if (variance <= 0.0 || edge <= 0.0 || fraction <= 0.0) return 0.0;
    return (edge / variance) * fraction;
}

// ---------------------------------------------------------------------------
// Pre-round Side Bets (Any Pair, Perfect Pairs, Bust It, Hot 3, 21+3)
// ---------------------------------------------------------------------------
double CdEngine::dealerBustProb(Rank dealerUp) const {
    if (dealerUp == R_NONE) return 0.0;
    Counts c = toValueCounts(deck_);
    int rem = deck_.totalRemaining();
    DealerDist d = exactDealerDist(cardVal(dealerUp), c, rem,
                                   rules_.dealerHitsSoft17, false, true);
    return d.probBust;
}

SideBetResults CdEngine::sideBets(Rank dealerUp, double kellyFrac) const {
    if (cachedSideBetVersion_ == stateVersion_ && cachedSideBetDealer_ == dealerUp) {
        // Recompute only kellyUnits for updated kellyFrac without redoing combinatorics.
        SideBetResults sb = cachedSideBets_;
        auto updateKelly = [&](SideBetMetrics& m) {
            m.kellyUnits = kellyFraction(m.ev, m.variance, kellyFrac);
        };
        updateKelly(sb.anyPair);
        updateKelly(sb.perfectPairs);
        updateKelly(sb.bustIt);
        updateKelly(sb.hot3);
        updateKelly(sb.twentyOnePlus3);
        if (sb.bestSideBetId == "anyPair") sb.bestSideBetKelly = sb.anyPair.kellyUnits;
        else if (sb.bestSideBetId == "perfectPairs") sb.bestSideBetKelly = sb.perfectPairs.kellyUnits;
        else if (sb.bestSideBetId == "bustIt") sb.bestSideBetKelly = sb.bustIt.kellyUnits;
        else if (sb.bestSideBetId == "hot3") sb.bestSideBetKelly = sb.hot3.kellyUnits;
        else if (sb.bestSideBetId == "twentyOnePlus3") sb.bestSideBetKelly = sb.twentyOnePlus3.kellyUnits;
        return sb;
    }

    SideBetResults sb{};
    const bool isInfinite = (rules_.preset == TablePreset::Infinite);
    const int N = deck_.totalRemaining();
    const int D = std::max(1, rules_.decks);

    // Exact Bayesian suit probabilities given unobserved suits in D decks.
    const double p2SameSuit = (4 * D > 1) ? static_cast<double>(D - 1) / (4 * D - 1) : 0.0;
    const double p2SameColor = (4 * D > 1) ? static_cast<double>(D) / (4 * D - 1) : 0.0;
    const double p2Mixed = (4 * D > 1) ? static_cast<double>(2 * D) / (4 * D - 1) : 1.0;
    const double p3SameSuit = (4 * D > 2)
        ? static_cast<double>(D - 1) * (D - 2) / ((4 * D - 1) * (4 * D - 2))
        : 0.0;
    const double p2SameAnd3rd = p2SameSuit * 0.25;
    const double p3DistinctSuit = 1.0 / 16.0;

    // 1. Any Pair (25:1 suited, 8:1 unsuited) & Perfect Pairs (25:1, 12:1, 6:1)
    sb.anyPair.id = "anyPair";
    sb.anyPair.name = "Any Pair";
    sb.anyPair.applicable = isInfinite;

    sb.perfectPairs.id = "perfectPairs";
    sb.perfectPairs.name = "Perfect Pairs";
    sb.perfectPairs.applicable = !isInfinite;

    if (N >= 2) {
        double totalPairs = comb2(N);
        double retAP = 0.0, ret2AP = 0.0;
        double retPP = 0.0, ret2PP = 0.0;
        double pWin = 0.0;
        for (int r = R_ACE; r < R_COUNT; ++r) {
            double w = comb2(deck_.remaining[r]) / totalPairs;
            if (w <= 0.0) continue;
            pWin += w;
            retAP += w * (p2SameSuit * 26.0 + (1.0 - p2SameSuit) * 9.0);
            ret2AP += w * (p2SameSuit * 26.0 * 26.0 + (1.0 - p2SameSuit) * 9.0 * 9.0);

            retPP += w * (p2SameSuit * 26.0 + p2SameColor * 13.0 + p2Mixed * 7.0);
            ret2PP += w * (p2SameSuit * 26.0 * 26.0 + p2SameColor * 13.0 * 13.0 + p2Mixed * 7.0 * 7.0);
        }
        sb.anyPair.winProb = pWin;
        sb.anyPair.ev = retAP - 1.0;
        sb.anyPair.variance = std::max(0.01, ret2AP - retAP * retAP);
        sb.anyPair.profitable = (sb.anyPair.ev > 0.0);
        sb.anyPair.kellyUnits = kellyFraction(sb.anyPair.ev, sb.anyPair.variance, kellyFrac);

        sb.perfectPairs.winProb = pWin;
        sb.perfectPairs.ev = retPP - 1.0;
        sb.perfectPairs.variance = std::max(0.01, ret2PP - retPP * retPP);
        sb.perfectPairs.profitable = (sb.perfectPairs.ev > 0.0);
        sb.perfectPairs.kellyUnits = kellyFraction(sb.perfectPairs.ev, sb.perfectPairs.variance, kellyFrac);
    }

    // 2. 21+3 (100/40/30/10/5) & Hot 3 (100/20/4/2/1)
    sb.twentyOnePlus3.id = "twentyOnePlus3";
    sb.twentyOnePlus3.name = "21+3";
    sb.twentyOnePlus3.applicable = true;

    sb.hot3.id = "hot3";
    sb.hot3.name = "Hot 3";
    sb.hot3.applicable = isInfinite;

    if (N >= 3) {
        double total3 = comb3(N);
        double ret21 = 0.0, ret2_21 = 0.0, win21 = 0.0;
        double retH3 = 0.0, ret2_H3 = 0.0, winH3 = 0.0;

        for (int a = R_ACE; a < R_COUNT; ++a) {
            if (deck_.remaining[a] == 0) continue;
            for (int b = a; b < R_COUNT; ++b) {
                if (deck_.remaining[b] == 0) continue;
                for (int c = b; c < R_COUNT; ++c) {
                    if (deck_.remaining[c] == 0) continue;
                    double ways = 0.0;
                    double pFlush = 0.0;
                    if (a == b && b == c) {
                        ways = comb3(deck_.remaining[a]);
                        pFlush = p3SameSuit;
                    } else if (a == b) {
                        ways = comb2(deck_.remaining[a]) * deck_.remaining[c];
                        pFlush = p2SameAnd3rd;
                    } else if (b == c) {
                        ways = deck_.remaining[a] * comb2(deck_.remaining[b]);
                        pFlush = p2SameAnd3rd;
                    } else {
                        ways = static_cast<double>(deck_.remaining[a]) * deck_.remaining[b] * deck_.remaining[c];
                        pFlush = p3DistinctSuit;
                    }
                    if (ways <= 0.0) continue;
                    double p = ways / total3;

                    // 21+3
                    if (a == b && b == c) {
                        win21 += p;
                        ret21 += p * (pFlush * 101.0 + (1.0 - pFlush) * 31.0);
                        ret2_21 += p * (pFlush * 101.0 * 101.0 + (1.0 - pFlush) * 31.0 * 31.0);
                    } else if (a < b && b < c && isStraightRanks(a, b, c)) {
                        win21 += p;
                        ret21 += p * (pFlush * 41.0 + (1.0 - pFlush) * 11.0);
                        ret2_21 += p * (pFlush * 41.0 * 41.0 + (1.0 - pFlush) * 11.0 * 11.0);
                    } else if (pFlush > 0.0) {
                        win21 += p * pFlush;
                        ret21 += p * pFlush * 6.0;
                        ret2_21 += p * pFlush * 36.0;
                    }

                    // Hot 3
                    if (a == R_7 && b == R_7 && c == R_7) {
                        winH3 += p;
                        retH3 += p * 101.0;
                        ret2_H3 += p * 101.0 * 101.0;
                    } else {
                        int tot = bestThreeCardTotal(a, b, c);
                        if (tot == 21) {
                            winH3 += p;
                            retH3 += p * (pFlush * 21.0 + (1.0 - pFlush) * 5.0);
                            ret2_H3 += p * (pFlush * 21.0 * 21.0 + (1.0 - pFlush) * 5.0 * 5.0);
                        } else if (tot == 20) {
                            winH3 += p;
                            retH3 += p * 3.0;
                            ret2_H3 += p * 9.0;
                        } else if (tot == 19) {
                            winH3 += p;
                            retH3 += p * 2.0;
                            ret2_H3 += p * 4.0;
                        }
                    }
                }
            }
        }
        sb.twentyOnePlus3.winProb = win21;
        sb.twentyOnePlus3.ev = ret21 - 1.0;
        sb.twentyOnePlus3.variance = std::max(0.01, ret2_21 - ret21 * ret21);
        sb.twentyOnePlus3.profitable = (sb.twentyOnePlus3.ev > 0.0);
        sb.twentyOnePlus3.kellyUnits = kellyFraction(sb.twentyOnePlus3.ev, sb.twentyOnePlus3.variance, kellyFrac);

        sb.hot3.winProb = winH3;
        sb.hot3.ev = retH3 - 1.0;
        sb.hot3.variance = std::max(0.01, ret2_H3 - retH3 * retH3);
        sb.hot3.profitable = (sb.hot3.ev > 0.0);
        sb.hot3.kellyUnits = kellyFraction(sb.hot3.ev, sb.hot3.variance, kellyFrac);
    }

    // 3. Bust It (Evolution Infinite BJ: 3c 1:1, 4c 2:1, 5c 9:1, 6c 50:1, 7c 100:1, 8+ 250:1)
    static constexpr double BUST_RETURN[9] = {0, 0, 0, 2.0, 3.0, 10.0, 51.0, 101.0, 251.0};
    sb.bustIt.id = "bustIt";
    sb.bustIt.name = "Bust It";
    sb.bustIt.applicable = isInfinite;

    if (N >= 3) {
        Counts c = toValueCounts(deck_);
        double retBust = 0.0, ret2Bust = 0.0, winBust = 0.0;
        for (int up = 1; up <= 10; ++up) {
            if (c[up] <= 0) continue;
            double pUp = static_cast<double>(c[up]) / N;
            c[up]--;
            DealerDist d = exactDealerDist(up, c, N - 1, rules_.dealerHitsSoft17, false, true);
            c[up]++;
            winBust += pUp * d.probBust;
            for (int kc = 3; kc <= 8; ++kc) {
                retBust += pUp * d.bustByCards[kc] * BUST_RETURN[kc];
                ret2Bust += pUp * d.bustByCards[kc] * BUST_RETURN[kc] * BUST_RETURN[kc];
            }
        }
        sb.bustIt.winProb = winBust;
        sb.bustIt.ev = retBust - 1.0;
        sb.bustIt.variance = std::max(0.01, ret2Bust - retBust * retBust);
        sb.bustIt.profitable = (sb.bustIt.ev > 0.0);
        sb.bustIt.kellyUnits = kellyFraction(sb.bustIt.ev, sb.bustIt.variance, kellyFrac);
    }

    // Informational live Bust It given dealer up-card once dealt
    if (dealerUp != R_NONE && N >= 2) {
        Counts c = toValueCounts(deck_);
        DealerDist d = exactDealerDist(cardVal(dealerUp), c, N, rules_.dealerHitsSoft17, false, true);
        sb.liveDealerBustProb = d.probBust;
        double liveRet = 0.0;
        for (int kc = 3; kc <= 8; ++kc) liveRet += d.bustByCards[kc] * BUST_RETURN[kc];
        sb.liveBustItEv = liveRet - 1.0;
    }

    // Determine best active side bet
    const SideBetMetrics* candidates[5] = {
        &sb.anyPair, &sb.perfectPairs, &sb.bustIt, &sb.hot3, &sb.twentyOnePlus3
    };
    const SideBetMetrics* bestSb = nullptr;
    for (const auto* m : candidates) {
        if (!m->applicable) continue;
        if (!bestSb || m->ev > bestSb->ev) bestSb = m;
    }
    if (bestSb) {
        sb.bestSideBetId = bestSb->id;
        sb.bestSideBetName = bestSb->name;
        sb.bestSideBetEv = bestSb->ev;
        sb.bestSideBetKelly = bestSb->kellyUnits;
        sb.anySideBetProfitable = (bestSb->ev > 0.0);
    }

    cachedSideBetVersion_ = stateVersion_;
    cachedSideBetDealer_ = dealerUp;
    cachedSideBets_ = sb;
    return sb;
}

// ---------------------------------------------------------------------------
// Live 30x10 Composition-Dependent Strategy Grid
// ---------------------------------------------------------------------------
StrategyGrid CdEngine::strategyGrid(bool riskAverse, double riskBetFraction) const {
    if (cachedGridVersion_ == stateVersion_ && cachedGridRiskAverse_ == riskAverse) {
        return cachedGrid_;
    }

    StrategyGrid grid{};
    Counts c = toValueCounts(deck_);
    int rem = deck_.totalRemaining();

    if (rem > 0) {
        grid.dealerBjProb = static_cast<double>(c[10]) / rem;
        grid.insuranceEv = 3.0 * grid.dealerBjProb - 1.0;
        grid.takeInsurance = (grid.insuranceEv > 0.0);
    }

    static constexpr std::array<Rank, 10> kDealerCols = {
        R_2, R_3, R_4, R_5, R_6, R_7, R_8, R_9, R_10, R_ACE
    };

    const bool noDealerBj = !rules_.europeanNoHoleCard;
    std::array<DealerDist, 10> dByCol{};
    std::array<std::array<DealerDist, 11>, 10> dColAfter1{};
    for (size_t col = 0; col < 10; ++col) {
        int upVal = cardVal(kDealerCols[col]);
        dByCol[col] = exactDealerDist(upVal, c, rem,
                                      rules_.dealerHitsSoft17, noDealerBj, false);
        if (rem > 1) {
            for (int v = 1; v <= 10; ++v) {
                if (c[v] <= 0) continue;
                c[v]--;
                dColAfter1[col][v] = exactDealerDist(upVal, c, rem - 1,
                                                     rules_.dealerHitsSoft17, noDealerBj, false);
                c[v]++;
            }
        }
    }

    const double riskFrac = std::clamp(riskBetFraction, 0.0025, 0.25);

    auto evalCell = [&](const Hand& h, size_t col) -> GridCell {
        GridCell cell{};
        Rank upRank = kDealerCols[col];
        int upVal = cardVal(upRank);
        const DealerDist& dCol = dByCol[col];
        auto ht = handTotal(h);

        EvVar evStand = standEvVar(ht.total, 2, false, dCol, rules_);
        FastMap<EvVar> hm(512);
        FastMap<DealerDist> dummy(16);
        std::array<int, 11> drawn{};
        EvVar evHit = hitEvVar(ht.total, ht.isSoft, 2, upVal, c, rem, rules_, noDealerBj,
                               false, &dCol, hm, dummy, drawn);

        EvVar evDbl{};
        if (rem <= 1) {
            evDbl = doubleEvVar(ht.total, ht.isSoft, 2, upVal, c, rem, rules_, noDealerBj,
                                false, &dCol, dummy, drawn);
        } else {
            for (int v = 1; v <= 10; ++v) {
                int n = c[v];
                if (n <= 0) continue;
                double p = static_cast<double>(n) / rem;
                bool ns = ht.isSoft;
                int nt = addCardTotal(ht.total, ns, v);
                EvVar s = (nt > 21)
                    ? EvVar{-1.0, 1.0}
                    : standEvVar(nt, 3, false, dColAfter1[col][v], rules_);
                evDbl.ev += p * (2.0 * s.ev);
                evDbl.ex2 += p * (4.0 * s.ex2);
            }
        }

        EvVar evSplit{-std::numeric_limits<double>::infinity(), 0.0};
        if (isPair(h) && rules_.maxSplits >= 1) {
            evSplit = splitEvVar(cardVal(h[0]), upVal, c, rem, rules_, noDealerBj,
                                 rules_.maxSplits, false);
        }

        EvVar evSurr{-std::numeric_limits<double>::infinity(), 0.0};
        if (rules_.lateSurrender && (!rules_.europeanNoHoleCard || upRank != R_ACE)) {
            if (rules_.europeanNoHoleCard && upVal == 10 && rem > 0) {
                double pDbj = static_cast<double>(c[1]) / rem;
                evSurr.ev = -0.5 - 0.5 * pDbj;
                evSurr.ex2 = 0.25 + 0.75 * pDbj;
            } else {
                evSurr.ev = -0.5;
                evSurr.ex2 = 0.25;
            }
        }

        struct Cand { Action a; EvVar v; };
        Cand cands[5] = {
            {Action::Stand, evStand},
            {Action::Hit, evHit},
            {Action::Double, evDbl},
            {Action::Split, evSplit},
            {Action::Surrender, evSurr}
        };

        double bestCe = -std::numeric_limits<double>::infinity();
        for (const auto& cand : cands) {
            if (!std::isfinite(cand.v.ev)) continue;
            double var = std::max(0.0, cand.v.ex2 - cand.v.ev * cand.v.ev);
            double ce = riskAverse ? (cand.v.ev - 0.5 * riskFrac * var) : cand.v.ev;
            if (ce > bestCe) {
                bestCe = ce;
                cell.best = cand.a;
                cell.bestEv = cand.v.ev;
            }
        }

        // Format compact strategy code including 3+ card / non-surrender fallback
        if (cell.best == Action::Double) {
            cell.code = (evStand.ev > evHit.ev) ? "Ds" : "D";
        } else if (cell.best == Action::Surrender) {
            Action fb = Action::Hit;
            double fbVal = evHit.ev;
            if (evStand.ev > fbVal) { fb = Action::Stand; fbVal = evStand.ev; }
            if (std::isfinite(evSplit.ev) && evSplit.ev > fbVal) { fb = Action::Split; }
            cell.code = (fb == Action::Split) ? "Rp" : (fb == Action::Stand ? "Rs" : "Rh");
        } else if (cell.best == Action::Split) {
            cell.code = "P";
        } else if (cell.best == Action::Stand) {
            cell.code = "S";
        } else {
            cell.code = "H";
        }

        cell.basic = basicStrategyAction(h, upRank);
        if (cell.best != Action::None && cell.basic != Action::None && cell.best != cell.basic) {
            double basicEv = -std::numeric_limits<double>::infinity();
            for (const auto& cand : cands) {
                if (cand.a == cell.basic) { basicEv = cand.v.ev; break; }
            }
            if (std::isfinite(basicEv) && cell.bestEv > basicEv + 1e-6) {
                cell.isDeviation = true;
                cell.evGain = cell.bestEv - basicEv;
                ++grid.deviationCount;
            }
        }
        return cell;
    };

    struct RowDef { const char* label; Rank r1; Rank r2; };
    static const RowDef kHardRows[12] = {
        {"<=7", R_2, R_5}, {"8", R_6, R_2}, {"9", R_7, R_2}, {"10", R_6, R_4},
        {"11", R_6, R_5}, {"12", R_10, R_2}, {"13", R_10, R_3}, {"14", R_10, R_4},
        {"15", R_10, R_5}, {"16", R_10, R_6}, {"17", R_10, R_7}, {"18+", R_10, R_8}
    };
    static const RowDef kSoftRows[8] = {
        {"A,2", R_ACE, R_2}, {"A,3", R_ACE, R_3}, {"A,4", R_ACE, R_4}, {"A,5", R_ACE, R_5},
        {"A,6", R_ACE, R_6}, {"A,7", R_ACE, R_7}, {"A,8", R_ACE, R_8}, {"A,9", R_ACE, R_9}
    };
    static const RowDef kPairRows[10] = {
        {"2,2", R_2, R_2}, {"3,3", R_3, R_3}, {"4,4", R_4, R_4}, {"5,5", R_5, R_5},
        {"6,6", R_6, R_6}, {"7,7", R_7, R_7}, {"8,8", R_8, R_8}, {"9,9", R_9, R_9},
        {"10,10", R_10, R_10}, {"A,A", R_ACE, R_ACE}
    };

    auto buildGroup = [&](const RowDef* defs, size_t count, std::vector<GridRow>& out) {
        out.reserve(count);
        for (size_t i = 0; i < count; ++i) {
            GridRow row;
            row.label = defs[i].label;
            Hand h{defs[i].r1, defs[i].r2};
            for (size_t col = 0; col < 10; ++col) {
                row.cells[col] = evalCell(h, col);
            }
            out.push_back(std::move(row));
        }
    };

    buildGroup(kHardRows, 12, grid.hard);
    buildGroup(kSoftRows, 8, grid.soft);
    buildGroup(kPairRows, 10, grid.pairs);

    cachedGridVersion_ = stateVersion_;
    cachedGridRiskAverse_ = riskAverse;
    cachedGrid_ = grid;
    return grid;
}

// ---------------------------------------------------------------------------
// Telemetry snapshot
// ---------------------------------------------------------------------------
Telemetry CdEngine::telemetry(const Hand& playerHand, Rank dealerUp,
                                  double kellyFrac, const HandOptions& opts) const {
    Telemetry t{};
    t.runningCount = runningCount();
    t.trueCount = trueCount();
    t.flooredTrueCount = flooredTrueCount();
    t.decksRemaining = decksRemaining();
    t.deck = deck_.remaining;
    t.totalRemaining = deck_.totalRemaining();
    t.kellyFraction = kellyFrac;
    t.riskAverse = opts.riskAverse;

    if (t.totalRemaining > 0) {
        int tens = deck_.remaining[R_10] + deck_.remaining[R_J] + deck_.remaining[R_Q] + deck_.remaining[R_K];
        t.tenDensity = static_cast<double>(tens) / t.totalRemaining;
        t.aceDensity = static_cast<double>(deck_.remaining[R_ACE]) / t.totalRemaining;
    }

    t.preRound = preRoundMetrics(kellyFrac);
    HandOptions effOpts = opts;
    if (effOpts.riskBetFraction <= 0.0) {
        effOpts.riskBetFraction = std::max(0.01, t.preRound.kellyBetUnits);
    }
    t.ev = evaluate(playerHand, dealerUp, effOpts);
    t.sideBets = sideBets(dealerUp, kellyFrac);

    auto ht = handTotal(playerHand);
    t.handTotal = ht.total;
    t.handSoft = ht.isSoft;
    t.charlie = rules_.sixCardCharlie && playerHand.size() >= 6 && ht.total <= 21;

    std::string ph;
    for (Rank r : playerHand) {
        if (!ph.empty()) ph += "+";
        ph += rankLabel(r);
    }
    t.playerHand = ph;
    t.dealerUp = rankLabel(dealerUp);
    t.optimalMove = actionName(t.ev.best);

    int n = static_cast<int>(cardHistory_.size());
    int start = std::max(0, n - 20);
    for (int i = start; i < n; ++i) {
        t.recentCards.push_back(rankLabel(cardHistory_[i]));
    }
    return t;
}

}  // namespace bj
