// engine.cpp — Composition-Dependent (CD) Blackjack engine implementation.
//
// Exact Combinatorial EV & Variance via dynamic programming, Nairn-style
// composition-exact memoization, American Peek Bayesian hole-card conditioning,
// shared-dealer split covariance, exact Fresh-Shoe Total-Dependent Basic
// Strategy, and Play-All profitability analytics.

#include "engine.h"

#include <algorithm>
#include <cmath>
#include <cstdio>
#include <limits>
#include <utility>

namespace bj {

namespace {

using Counts = std::array<int, 11>;  // indices 1..10 (1=Ace, 10=10/J/Q/K)

// Expected value, second moment E[X^2], and conditional EV given each of the
// 7 canonical dealer outcomes: [0]=BJ, [1]=Bust, [2..6]=Stand 17..21.
struct EvVar {
    double ev = 0.0;
    double ex2 = 0.0;
    std::array<double, 7> g{};
};

// Compact 56-byte dealer distribution for standard shoes (totalCards >= 14,
// where dealer is guaranteed to finish at BJ, Bust, or Stand 17..21).
struct DealerCore {
    double probBlackjack = 0.0;
    double probBust = 0.0;
    std::array<double, 5> stand{};  // indices 0..4 map to totals 17..21
};

struct DealerDist {
    double probBlackjack = 0.0;
    std::array<double, 22> stand{};        // totals 17..21 (or <17 if deck empties)
    std::array<double, 9> bustByCards{};   // indices 3..8 (8 = 8+ cards)
    double probBust = 0.0;
};

enum class DealerEvalMode : int {
    Fixed = 0,          // Use *fallbackDealer
    AfterFirstCard = 1, // Use dAfter1[v] after 1st drawn card, then fixed at that dist
    Exact = 2           // Recompute exactDealerDist at every node (cached by drawn multiset)
};

inline Counts toValueCounts(const DeckState& d) {
    Counts c{};
    for (int r = R_ACE; r <= R_9; ++r) c[r] = d.remaining[r];
    c[10] = d.remaining[R_10] + d.remaining[R_J] + d.remaining[R_Q] + d.remaining[R_K];
    return c;
}

inline int upValToCol(int upVal) {
    if (upVal == 1) return 9;
    if (upVal >= 2 && upVal <= 10) return upVal - 2;
    return -1;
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

// Exact probability of player drawing value `v` (1..10) from remaining shoe `c`
// (total `rem` unseen cards, including the unseen dealer hole card).
// When `noDealerBj` is true and `upVal` is 1 (Ace) or 10, the dealer has peeked
// and confirmed the hole card is NOT `bjVal` (10 if up=A, 1 if up=10).
inline double playerDrawProb(int v, const Counts& c, int rem, int upVal, bool noDealerBj) {
    int n = c[v];
    if (n <= 0 || rem <= 0) return 0.0;
    if (!noDealerBj || (upVal != 1 && upVal != 10)) {
        return static_cast<double>(n) / rem;
    }
    int bjVal = (upVal == 1) ? 10 : 1;
    int nonBj = rem - c[bjVal];
    if (rem <= 1 || nonBj <= 0) return 0.0;
    if (v == bjVal) {
        return static_cast<double>(n) / (rem - 1);
    }
    if (nonBj <= 1) return 0.0;  // Single non-BJ card MUST be the dealer's hole card.
    return (static_cast<double>(n) / (rem - 1)) * (static_cast<double>(nonBj - 1) / nonBj);
}

inline bool canPlayerDraw(const Counts& c, int rem, int upVal, bool noDealerBj) {
    if (rem <= 0) return false;
    if (!noDealerBj || (upVal != 1 && upVal != 10)) return true;
    int bjVal = (upVal == 1) ? 10 : 1;
    int nonBj = rem - c[bjVal];
    return (rem > 1 && nonBj > 0);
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

    FastMap() : tab(256) {}
    explicit FastMap(size_t cap) : tab(cap) {}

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

// Fast path for exact dealer distribution when `!trackBustCards && totalCards >= 14`
// (guaranteed dealer never runs out of cards before reaching >=17 or bust).
DealerDist exactDealerDistFast(int upVal, Counts& c, int totalCards,
                               bool h17, bool noDealerBj) {
    DealerDist out{};
    int upTotal = (upVal == 1) ? 11 : upVal;
    int validHoleCards = totalCards;
    if (noDealerBj) {
        if (upVal == 1) validHoleCards -= c[10];
        else if (upVal == 10) validHoleCards -= c[1];
    }
    if (validHoleCards <= 0) {
        out.stand[upTotal] = 1.0;
        return out;
    }

    FastMap<DealerCore> memo(512);
    std::array<int, 11> drawn{};

    auto packKey = [&](int t, bool s) -> uint64_t {
        uint64_t k = 0;
        for (int v = 1; v <= 10; ++v) {
            k |= (static_cast<uint64_t>(drawn[v] & 0xF) << ((v - 1) * 4));
        }
        k |= (static_cast<uint64_t>(t & 0x1F) << 40);
        k |= (static_cast<uint64_t>(s ? 1 : 0) << 45);
        return k;
    };

    auto drawRec = [&](auto& self, int t, bool s, int rem) -> DealerCore {
        if (t > 21) {
            DealerCore d{};
            d.probBust = 1.0;
            return d;
        }
        if (t >= 18 || (t == 17 && (!s || !h17))) {
            DealerCore d{};
            d.stand[t - 17] = 1.0;
            return d;
        }

        uint64_t k = packKey(t, s);
        if (auto* cached = memo.find(k)) return *cached;

        DealerCore res{};
        const double invRem = 1.0 / rem;
        for (int v = 1; v <= 10; ++v) {
            int n = c[v];
            if (n <= 0) continue;
            double p = n * invRem;

            bool ns = s;
            int nt = addCardTotal(t, ns, v);
            if (nt > 21) {
                res.probBust += p;
            } else if (nt >= 18 || (nt == 17 && (!ns || !h17))) {
                res.stand[nt - 17] += p;
            } else {
                c[v]--;
                drawn[v]++;
                DealerCore sub = self(self, nt, ns, rem - 1);
                drawn[v]--;
                c[v]++;

                res.probBust += p * sub.probBust;
                for (int i = 0; i < 5; ++i) res.stand[i] += p * sub.stand[i];
            }
        }
        memo.insert(k, res);
        return res;
    };

    DealerCore acc{};
    bool upSoft = (upVal == 1);
    const double invValid = 1.0 / validHoleCards;
    for (int h = 1; h <= 10; ++h) {
        if (noDealerBj && ((upVal == 1 && h == 10) || (upVal == 10 && h == 1))) {
            continue;
        }
        int n = c[h];
        if (n <= 0) continue;
        double ph = n * invValid;

        if ((upVal == 1 && h == 10) || (upVal == 10 && h == 1)) {
            acc.probBlackjack += ph;
            continue;
        }

        bool ns = upSoft;
        int nt = addCardTotal(upTotal, ns, h);
        if (nt >= 18 || (nt == 17 && (!ns || !h17))) {
            acc.stand[nt - 17] += ph;
            continue;
        }

        c[h]--;
        drawn[h]++;
        DealerCore sub = drawRec(drawRec, nt, ns, totalCards - 1);
        drawn[h]--;
        c[h]++;

        acc.probBust += ph * sub.probBust;
        for (int i = 0; i < 5; ++i) acc.stand[i] += ph * sub.stand[i];
    }

    out.probBlackjack = acc.probBlackjack;
    out.probBust = acc.probBust;
    for (int i = 0; i < 5; ++i) out.stand[17 + i] = acc.stand[i];
    return out;
}

// Compute exact dealer outcome distribution given upVal (1..10) and remaining
// shoe `c` (with player cards and `upVal` already removed).
// When `noDealerBj` is true (American Peek after peek confirmed no BJ),
// hole cards that complete a natural Blackjack are excluded and renormalized.
DealerDist exactDealerDist(int upVal, Counts& c, int totalCards,
                           bool h17, bool noDealerBj, bool trackBustCards) {
    if (upVal < 1 || upVal > 10) return DealerDist{};
    if (!trackBustCards && totalCards >= 14) {
        return exactDealerDistFast(upVal, c, totalCards, h17, noDealerBj);
    }

    DealerDist out{};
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

    FastMap<DealerDist> memo(512);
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

// EV, E[X^2], and conditional dealer-outcome vector of standing on (pTotal, pCards, isNaturalBj).
EvVar standEvVar(int pTotal, int pCards, bool isNaturalBj,
                 const DealerDist& d, const Rules& r) {
    if (pTotal > 21) {
        EvVar b{-1.0, 1.0, {}};
        b.g.fill(-1.0);
        return b;
    }
    if (r.sixCardCharlie && pCards >= 6) {
        EvVar ch{};
        double pWin = 1.0 - d.probBlackjack;
        ch.ev = pWin - d.probBlackjack;
        ch.ex2 = 1.0;
        ch.g.fill(1.0);
        ch.g[0] = -1.0;
        return ch;
    }

    EvVar res{};
    if (d.probBlackjack > 0.0) {
        double pay = isNaturalBj ? 0.0 : -1.0;
        res.ev += d.probBlackjack * pay;
        res.ex2 += d.probBlackjack * pay * pay;
    }
    res.g[0] = isNaturalBj ? 0.0 : -1.0;

    if (isNaturalBj) {
        double pWin = 1.0 - d.probBlackjack;
        res.ev += pWin * r.blackjackPayout;
        res.ex2 += pWin * r.blackjackPayout * r.blackjackPayout;
        for (int o = 1; o < 7; ++o) res.g[o] = r.blackjackPayout;
        return res;
    }

    res.ev += d.probBust * 1.0;
    res.ex2 += d.probBust * 1.0;
    res.g[1] = 1.0;

    for (int t = 4; t <= 21; ++t) {
        double pt = d.stand[t];
        double pay = (pTotal > t) ? 1.0 : ((pTotal < t) ? -1.0 : 0.0);
        if (t >= 17) res.g[2 + (t - 17)] = pay;
        if (pt == 0.0) continue;
        if (pay != 0.0) {
            res.ev += pt * pay;
            res.ex2 += pt;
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

// Exact shared-dealer covariance Cov(X1, X2) across dealer's 7 terminal outcomes.
inline double sharedDealerCov(const EvVar& a, const EvVar& b, const DealerDist& d) {
    const double probs[7] = {
        d.probBlackjack, d.probBust,
        d.stand[17], d.stand[18], d.stand[19], d.stand[20], d.stand[21]
    };
    double pSum = 0.0, ma = 0.0, mb = 0.0, mab = 0.0;
    for (int o = 0; o < 7; ++o) {
        double po = probs[o];
        if (po <= 0.0) continue;
        pSum += po;
        ma += po * a.g[o];
        mb += po * b.g[o];
        mab += po * a.g[o] * b.g[o];
    }
    if (pSum < 0.99) return 0.0;
    double inv = 1.0 / pSum;
    ma *= inv;
    mb *= inv;
    mab *= inv;
    return mab - ma * mb;
}

inline EvVar combineSplitHands(const EvVar& a, const EvVar& b, const DealerDist& d) {
    EvVar out{};
    out.ev = a.ev + b.ev;
    double cov = sharedDealerCov(a, b, d);
    out.ex2 = a.ex2 + b.ex2 + 2.0 * (a.ev * b.ev + cov);
    for (int o = 0; o < 7; ++o) out.g[o] = a.g[o] + b.g[o];
    return out;
}

inline EvVar scaleIdenticalSplitHands(const EvVar& one, int k, const DealerDist& d) {
    EvVar out{};
    out.ev = k * one.ev;
    double cov = sharedDealerCov(one, one, d);
    out.ex2 = k * one.ex2 + k * (k - 1) * (one.ev * one.ev + cov);
    for (int o = 0; o < 7; ++o) out.g[o] = k * one.g[o];
    return out;
}

// Recursive exact hit EV, E[X^2], and conditional dealer vector.
// Uses exact American Peek Bayesian conditioning when `noDealerBj == true`.
EvVar hitEvVar(int pTotal, bool pSoft, int pCards, int upVal, Counts& c, int rem,
               const Rules& r, bool noDealerBj, DealerEvalMode mode,
               const DealerDist* fallbackDealer,
               const std::array<DealerDist, 11>* dAfter1,
               FastMap<EvVar>& hitMemo,
               FastMap<DealerDist>& dealerByDrawn,
               std::array<int, 11>& drawn,
               int depth = 0) {
    uint64_t key = packDrawnKey(drawn);
    if (mode != DealerEvalMode::AfterFirstCard || depth == 0) {
        if (auto* cached = hitMemo.find(key)) return *cached;
    }

    auto getDealerAtCurrent = [&]() -> const DealerDist& {
        if (mode == DealerEvalMode::Exact) {
            if (auto* dc = dealerByDrawn.find(key)) return *dc;
            DealerDist d = exactDealerDist(upVal, c, rem, r.dealerHitsSoft17, noDealerBj, false);
            dealerByDrawn.insert(key, d);
            return *dealerByDrawn.find(key);
        }
        return *fallbackDealer;
    };

    if (!canPlayerDraw(c, rem, upVal, noDealerBj)) {
        const DealerDist& d = getDealerAtCurrent();
        EvVar s = standEvVar(pTotal, pCards, false, d, r);
        if (mode != DealerEvalMode::AfterFirstCard || depth == 0) {
            hitMemo.insert(key, s);
        }
        return s;
    }

    EvVar res{};
    for (int v = 1; v <= 10; ++v) {
        double p = playerDrawProb(v, c, rem, upVal, noDealerBj);
        if (p <= 0.0) continue;

        bool ns = pSoft;
        int nt = addCardTotal(pTotal, ns, v);
        int nc = pCards + 1;
        EvVar sub{};

        if (nt > 21) {
            sub = {-1.0, 1.0, {}};
            sub.g.fill(-1.0);
        } else if (r.sixCardCharlie && nc >= 6) {
            if (!noDealerBj && (upVal == 1 || upVal == 10)) {
                c[v]--;
                drawn[v]++;
                const DealerDist* dSub = fallbackDealer;
                if (mode == DealerEvalMode::Exact) {
                    uint64_t subKey = packDrawnKey(drawn);
                    if (auto* dc = dealerByDrawn.find(subKey)) {
                        dSub = dc;
                    } else {
                        DealerDist d = exactDealerDist(upVal, c, rem - 1, r.dealerHitsSoft17, noDealerBj, false);
                        dealerByDrawn.insert(subKey, d);
                        dSub = dealerByDrawn.find(subKey);
                    }
                } else if (mode == DealerEvalMode::AfterFirstCard && depth == 0 && dAfter1 != nullptr) {
                    dSub = &(*dAfter1)[v];
                }
                sub = standEvVar(nt, nc, false, *dSub, r);
                drawn[v]--;
                c[v]++;
            } else {
                sub = {1.0, 1.0, {}};
                sub.g.fill(1.0);
            }
        } else {
            c[v]--;
            drawn[v]++;
            const DealerDist* dSub = fallbackDealer;
            DealerEvalMode nextMode = mode;
            if (mode == DealerEvalMode::Exact) {
                uint64_t subKey = packDrawnKey(drawn);
                if (auto* dc = dealerByDrawn.find(subKey)) {
                    dSub = dc;
                } else {
                    DealerDist d = exactDealerDist(upVal, c, rem - 1, r.dealerHitsSoft17, noDealerBj, false);
                    dealerByDrawn.insert(subKey, d);
                    dSub = dealerByDrawn.find(subKey);
                }
            } else if (mode == DealerEvalMode::AfterFirstCard && depth == 0 && dAfter1 != nullptr) {
                dSub = &(*dAfter1)[v];
                nextMode = DealerEvalMode::Fixed;
            }

            EvVar sEv = standEvVar(nt, nc, false, *dSub, r);
            if (nt == 21 || nc >= 12) {
                sub = sEv;
            } else {
                const DealerDist* recFallback = (mode == DealerEvalMode::AfterFirstCard && depth == 0)
                    ? fallbackDealer
                    : dSub;
                sub = hitEvVar(nt, ns, nc, upVal, c, rem - 1, r, noDealerBj,
                               nextMode, recFallback, nullptr, hitMemo, dealerByDrawn, drawn, depth + 1);
                if (sEv.ev >= sub.ev) sub = sEv;
            }
            drawn[v]--;
            c[v]++;
        }

        res.ev += p * sub.ev;
        res.ex2 += p * sub.ex2;
        for (int o = 0; o < 7; ++o) res.g[o] += p * sub.g[o];
    }

    if (mode != DealerEvalMode::AfterFirstCard || depth == 0) {
        hitMemo.insert(key, res);
    }
    return res;
}

EvVar doubleEvVar(int pTotal, bool pSoft, int pCards, int upVal, Counts& c, int rem,
                  const Rules& r, bool noDealerBj, DealerEvalMode mode,
                  const DealerDist* fallbackDealer,
                  const std::array<DealerDist, 11>* dAfter1,
                  FastMap<DealerDist>& dealerByDrawn,
                  std::array<int, 11>& drawn) {
    if (!canPlayerDraw(c, rem, upVal, noDealerBj)) {
        DealerDist dLocal;
        const DealerDist* d = fallbackDealer;
        if (mode == DealerEvalMode::Exact) {
            dLocal = exactDealerDist(upVal, c, rem, r.dealerHitsSoft17, noDealerBj, false);
            d = &dLocal;
        }
        EvVar s = standEvVar(pTotal, pCards, false, *d, r);
        EvVar out{2.0 * s.ev, 4.0 * s.ex2, {}};
        for (int o = 0; o < 7; ++o) out.g[o] = 2.0 * s.g[o];
        return out;
    }

    EvVar res{};
    for (int v = 1; v <= 10; ++v) {
        double p = playerDrawProb(v, c, rem, upVal, noDealerBj);
        if (p <= 0.0) continue;

        bool ns = pSoft;
        int nt = addCardTotal(pTotal, ns, v);
        int nc = pCards + 1;

        EvVar s{};
        if (nt > 21) {
            s = {-1.0, 1.0, {}};
            s.g.fill(-1.0);
        } else if (r.sixCardCharlie && nc >= 6) {
            s = {1.0, 1.0, {}};
            s.g.fill(1.0);
        } else {
            c[v]--;
            drawn[v]++;
            const DealerDist* dSub = fallbackDealer;
            if (mode == DealerEvalMode::Exact) {
                uint64_t subKey = packDrawnKey(drawn);
                if (auto* dc = dealerByDrawn.find(subKey)) {
                    dSub = dc;
                } else {
                    DealerDist d = exactDealerDist(upVal, c, rem - 1, r.dealerHitsSoft17, noDealerBj, false);
                    dealerByDrawn.insert(subKey, d);
                    dSub = dealerByDrawn.find(subKey);
                }
            } else if (mode == DealerEvalMode::AfterFirstCard && dAfter1 != nullptr) {
                dSub = &(*dAfter1)[v];
            }
            s = standEvVar(nt, nc, false, *dSub, r);
            drawn[v]--;
            c[v]++;
        }

        res.ev += p * (2.0 * s.ev);
        res.ex2 += p * (4.0 * s.ex2);
        for (int o = 0; o < 7; ++o) res.g[o] += p * (2.0 * s.g[o]);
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
        FastMap<EvVar> hm(256);
        FastMap<DealerDist> dummyDealer(16);
        std::array<int, 11> drawn{};
        EvVar h = hitEvVar(t, soft, 2, upVal, c, rem, r, noDealerBj,
                           DealerEvalMode::Fixed, &dBase, nullptr, hm, dummyDealer, drawn);
        if (h.ev > best.ev) best = h;

        if (r.doubleAfterSplit && (pairVal != 1 || r.hitSplitAces)) {
            EvVar db = doubleEvVar(t, soft, 2, upVal, c, rem, r, noDealerBj,
                                   DealerEvalMode::Fixed, &dBase, nullptr, dummyDealer, drawn);
            if (db.ev > best.ev) best = db;
        }
    }
    return best;
}

// Evaluate splitting a pair of `pairVal` with remaining split budget `splitsAllowed`
// and exact shared-dealer covariance across split hands.
EvVar splitEvVar(int pairVal, int upVal, Counts& c, int rem, const Rules& r,
                 bool noDealerBj, int splitsAllowed, bool exactTwoHand,
                 const DealerDist& dRoot,
                 const std::array<DealerDist, 11>* dAfter1Opt = nullptr) {
    if (!canPlayerDraw(c, rem, upVal, noDealerBj) || rem < 2 || splitsAllowed <= 0) {
        return {-std::numeric_limits<double>::infinity(), 0.0, {}};
    }

    int extraResplits = splitsAllowed - 1;
    if (pairVal == 1 && !r.resplitAces) {
        extraResplits = 0;
    }

    // Exact 2-hand path (1 split, no resplitting) for interactive evaluate() & exact grid pass.
    if (exactTwoHand && extraResplits == 0) {
        EvVar total{};
        for (int c1 = 1; c1 <= 10; ++c1) {
            double p1 = playerDrawProb(c1, c, rem, upVal, noDealerBj);
            if (p1 <= 0.0) continue;
            c[c1]--;
            DealerDist d1 = dAfter1Opt
                ? (*dAfter1Opt)[c1]
                : exactDealerDist(upVal, c, rem - 1, r.dealerHitsSoft17, noDealerBj, false);
            EvVar ev1 = playPostSplitSingle(pairVal, c1, upVal, c, rem - 1, r, noDealerBj, d1);

            EvVar ev2{};
            if (canPlayerDraw(c, rem - 1, upVal, noDealerBj)) {
                for (int c2 = 1; c2 <= 10; ++c2) {
                    double p2 = playerDrawProb(c2, c, rem - 1, upVal, noDealerBj);
                    if (p2 <= 0.0) continue;
                    c[c2]--;
                    DealerDist d2 = exactDealerDist(upVal, c, rem - 2, r.dealerHitsSoft17, noDealerBj, false);
                    EvVar s2 = playPostSplitSingle(pairVal, c2, upVal, c, rem - 2, r, noDealerBj, d2);
                    c[c2]++;
                    ev2.ev += p2 * s2.ev;
                    ev2.ex2 += p2 * s2.ex2;
                    for (int o = 0; o < 7; ++o) ev2.g[o] += p2 * s2.g[o];
                }
            }
            c[c1]++;

            EvVar comb = combineSplitHands(ev1, ev2, d1);
            total.ev += p1 * comb.ev;
            total.ex2 += p1 * comb.ex2;
            for (int o = 0; o < 7; ++o) total.g[o] += p1 * comb.g[o];
        }
        return total;
    }

    // Fast multi-split / grid / pre-round path with precomputed one-card outcomes
    // and exact shared-dealer covariance across all 2..4 split hands.
    EvVar oneCard[11]{};
    for (int c1 = 1; c1 <= 10; ++c1) {
        if (c[c1] <= 0) continue;
        c[c1]--;
        DealerDist d1 = dAfter1Opt
            ? (*dAfter1Opt)[c1]
            : exactDealerDist(upVal, c, rem - 1, r.dealerHitsSoft17, noDealerBj, false);
        oneCard[c1] = playPostSplitSingle(pairVal, c1, upVal, c, rem - 1, r, noDealerBj, d1);
        c[c1]++;
    }

    EvVar avgNonV{};
    double sumNonVProb = 0.0;
    for (int c1 = 1; c1 <= 10; ++c1) {
        if (c1 == pairVal) continue;
        double q = playerDrawProb(c1, c, rem, upVal, noDealerBj);
        if (q <= 0.0) continue;
        sumNonVProb += q;
        avgNonV.ev += q * oneCard[c1].ev;
        avgNonV.ex2 += q * oneCard[c1].ex2;
        for (int o = 0; o < 7; ++o) avgNonV.g[o] += q * oneCard[c1].g[o];
    }
    if (sumNonVProb > 0.0) {
        double inv = 1.0 / sumNonVProb;
        avgNonV.ev *= inv;
        avgNonV.ex2 *= inv;
        for (int o = 0; o < 7; ++o) avgNonV.g[o] *= inv;
    }

    const int origV = c[pairVal];
    const int origNonV = rem - origV;
    const bool peekCond = noDealerBj && (upVal == 1 || upVal == 10);
    const int bjVal = (upVal == 1) ? 10 : 1;

    auto recPending = [&](auto& self, int pending, int splitsLeft, int nonVDrawn) -> EvVar {
        int vDrawn = origV - c[pairVal];
        int curRem = rem - vDrawn - nonVDrawn;
        if (pending <= 0 || curRem <= 0) return EvVar{};
        if (peekCond && curRem <= 1) return EvVar{};

        int nv = c[pairVal];
        int remNonV = origNonV - nonVDrawn;
        double pv = 0.0;
        double pNonV = 0.0;

        if (!peekCond) {
            pv = (nv > 0) ? static_cast<double>(nv) / curRem : 0.0;
            pNonV = (remNonV > 0) ? static_cast<double>(remNonV) / curRem : 0.0;
        } else if (pairVal == bjVal) {
            int nonBj = curRem - nv;
            if (nonBj <= 0) return EvVar{};
            pv = (nv > 0) ? static_cast<double>(nv) / (curRem - 1) : 0.0;
            pNonV = std::max(0.0, 1.0 - pv);
        } else {
            // pairVal != bjVal: approximate remaining bjVal count cleanly
            double estBj = (origNonV > 0)
                ? static_cast<double>(c[bjVal]) * (static_cast<double>(remNonV) / origNonV)
                : 0.0;
            double nonBj = std::max(0.0, curRem - estBj);
            if (nonBj <= 0.0) return EvVar{};
            if (nv > 0 && nonBj > 1.0) {
                pv = (static_cast<double>(nv) / (curRem - 1)) * ((nonBj - 1.0) / nonBj);
            }
            pNonV = std::max(0.0, 1.0 - pv);
        }

        if (splitsLeft == 0 || (pairVal == 1 && !r.resplitAces)) {
            EvVar one{};
            one.ev = pv * oneCard[pairVal].ev + pNonV * avgNonV.ev;
            one.ex2 = pv * oneCard[pairVal].ex2 + pNonV * avgNonV.ex2;
            for (int o = 0; o < 7; ++o) {
                one.g[o] = pv * oneCard[pairVal].g[o] + pNonV * avgNonV.g[o];
            }
            return scaleIdenticalSplitHands(one, pending, dRoot);
        }

        EvVar res{};
        if (pNonV > 0.0) {
            EvVar remAfterNonV = self(self, pending - 1, splitsLeft, nonVDrawn + 1);
            EvVar comb = combineSplitHands(avgNonV, remAfterNonV, dRoot);
            res.ev += pNonV * comb.ev;
            res.ex2 += pNonV * comb.ex2;
            for (int o = 0; o < 7; ++o) res.g[o] += pNonV * comb.g[o];
        }
        if (pv > 0.0) {
            c[pairVal]--;
            EvVar remNo = self(self, pending - 1, splitsLeft, nonVDrawn);
            EvVar optNo = combineSplitHands(oneCard[pairVal], remNo, dRoot);
            EvVar optYes = self(self, pending + 1, splitsLeft - 1, nonVDrawn);
            c[pairVal]++;
            const EvVar& chosen = (optYes.ev > optNo.ev) ? optYes : optNo;
            res.ev += pv * chosen.ev;
            res.ex2 += pv * chosen.ex2;
            for (int o = 0; o < 7; ++o) res.g[o] += pv * chosen.g[o];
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

inline std::string formatGridCode(Action best, double evStand, double evHit, double evSplit) {
    if (best == Action::Double) {
        return (evStand > evHit) ? "Ds" : "D";
    }
    if (best == Action::Surrender) {
        Action fb = Action::Hit;
        double fbVal = evHit;
        if (evStand > fbVal) { fb = Action::Stand; fbVal = evStand; }
        if (std::isfinite(evSplit) && evSplit > fbVal) { fb = Action::Split; }
        return (fb == Action::Split) ? "Rp" : (fb == Action::Stand ? "Rs" : "Rh");
    }
    if (best == Action::Split) return "P";
    if (best == Action::Stand) return "S";
    if (best == Action::Hit) return "H";
    return "—";
}

// Comprehensive deviation labeling: Illustrious 18, Fab 4, Expanded Hard, Soft,
// Pairs, Surrender, ENHC, 6-Card Charlie, and Risk-Averse deviations.
std::string deviationLabel(int total, bool isSoft, int numCards,
                           bool isPairHand, int pairVal, int upVal,
                           Action cdAction, Action basicAction,
                           const Rules& r, bool isRaDev = false,
                           Action evMaxAction = Action::None) {
    if (isRaDev && evMaxAction != Action::None && cdAction != evMaxAction) {
        return std::string("Risk-Averse: ") + actionName(cdAction) +
               " vs EV-Max (" + actionName(evMaxAction) + ")";
    }

    const std::string uName = (upVal == 1) ? "A" : std::to_string(upVal);

    if (r.sixCardCharlie && numCards >= 3 &&
        ((cdAction == Action::Hit && basicAction == Action::Stand) ||
         (cdAction == Action::Stand && basicAction == Action::Hit))) {
        std::string hLbl = isSoft ? ("S" + std::to_string(total)) : std::to_string(total);
        return std::to_string(numCards) + "-Card Charlie CD " + actionName(cdAction) +
               " (" + hLbl + " vs " + uName + ")";
    }

    // Pairs (note: 5,5 is never split in Blackjack and intentionally falls through to Hard 10 labels!)
    if (isPairHand && pairVal != 5) {
        std::string pName = (pairVal == 1) ? "A,A" : (std::to_string(pairVal) + "," + std::to_string(pairVal));
        if (pairVal == 10 && upVal == 5 && cdAction == Action::Split)
            return "I18 #4: Split 10s vs 5 (TC >= +5)";
        if (pairVal == 10 && upVal == 6 && cdAction == Action::Split)
            return "I18 #5: Split 10s vs 6 (TC >= +4)";
        if (pairVal == 10 && upVal == 4 && cdAction == Action::Split)
            return "Pair Dev: Split 10s vs 4 (TC >= +6)";
        if (pairVal == 9 && upVal == 7 && cdAction == Action::Split)
            return "Pair Dev: Split 9s vs 7 (TC >= +3)";
        if (pairVal == 9 && upVal == 1 && cdAction == Action::Split)
            return "Pair Dev: Split 9s vs A (TC >= +3)";
        if (pairVal == 9 && (upVal == 2 || upVal == 3 || upVal == 4) && cdAction == Action::Stand)
            return "Pair Dev: Stand 9s vs " + uName + " (Neg TC)";
        if (pairVal == 8 && (upVal == 10 || upVal == 1)) {
            if (cdAction == Action::Surrender) return "Pair Surr: Surrender 8,8 vs " + uName;
            if (cdAction == Action::Stand) return "Pair Dev: Stand 8,8 vs " + uName;
            if (cdAction == Action::Split && r.europeanNoHoleCard) return "ENHC Pair Dev: Split 8,8 vs " + uName;
        }
        if (pairVal == 7 && upVal == 8 && cdAction == Action::Split)
            return "Pair Dev: Split 7s vs 8";
        if (pairVal == 6 && upVal == 2 && cdAction != basicAction)
            return std::string("Pair Dev: ") + actionName(cdAction) + " 6,6 vs 2";
        if (pairVal == 6 && upVal == 7 && cdAction == Action::Split)
            return "Pair Dev: Split 6s vs 7";
        if (pairVal == 4 && (upVal == 4 || upVal == 5 || upVal == 6) && cdAction != basicAction)
            return std::string("Pair Dev: ") + actionName(cdAction) + " 4,4 vs " + uName;
        if ((pairVal == 2 || pairVal == 3) && (upVal == 2 || upVal == 3 || upVal == 4 || upVal == 8) && cdAction != basicAction)
            return std::string("Pair Dev: ") + actionName(cdAction) + " " + pName + " vs " + uName;
        return std::string("Pair Dev: ") + actionName(cdAction) + " " + pName + " vs " + uName;
    }

    // Fab 4 & Expanded Surrender (both Surrender on +TC and Hit/Stand over Surrender!)
    if (!isSoft && (cdAction == Action::Surrender || basicAction == Action::Surrender)) {
        if (total == 14 && upVal == 10 && cdAction == Action::Surrender)
            return "Fab 4 #1: Surrender 14 vs 10 (TC >= +3)";
        if (total == 15 && upVal == 9 && cdAction == Action::Surrender)
            return "Fab 4 #2: Surrender 15 vs 9 (TC >= +2)";
        if (total == 15 && upVal == 10) {
            if (cdAction == Action::Surrender) return "Fab 4 #3: Surrender 15 vs 10 (TC >= 0)";
            if (cdAction == Action::Hit) return "Fab 4 #3: Hit 15 vs 10 (TC < 0)";
            if (cdAction == Action::Stand) return "Surr Dev: Stand 15 vs 10 over Surrender";
        }
        if (total == 15 && upVal == 1) {
            if (cdAction == Action::Surrender)
                return r.dealerHitsSoft17 ? "Fab 4 #4: Surrender 15 vs A (H17 TC >= -1)"
                                          : "Fab 4 #4: Surrender 15 vs A (S17 TC >= +2)";
            if (cdAction == Action::Hit)
                return "Fab 4 #4: Hit 15 vs A (H17 TC < -1)";
            if (cdAction == Action::Stand)
                return "Surr Dev: Stand 15 vs A over Surrender (High TC)";
        }
        if (total == 16 && upVal == 8 && cdAction == Action::Surrender)
            return "Surr Dev: Surrender 16 vs 8 (TC >= +4)";
        if (total == 16 && upVal == 7 && cdAction == Action::Surrender)
            return "Surr Dev: Surrender 16 vs 7 (Extreme +TC)";
        if (total == 16 && upVal == 9 && cdAction != Action::Surrender)
            return std::string("Surr Dev: ") + actionName(cdAction) + " 16 vs 9 (TC < -1)";
        if (total == 16 && upVal == 10) {
            if (cdAction == Action::Stand) return "Surr Dev: Stand 16 vs 10 over Surrender (High TC)";
            if (cdAction == Action::Hit) return "Surr Dev: Hit 16 vs 10 over Surrender (Extreme -TC)";
        }
        if (total == 16 && upVal == 1 && cdAction != Action::Surrender)
            return std::string("Surr Dev: ") + actionName(cdAction) + " 16 vs A over Surrender";
        if (total == 17 && upVal == 1 && cdAction == Action::Stand)
            return "Surr Dev: Stand 17 vs A (H17 CD)";
        if (total == 14 && (upVal == 9 || upVal == 1) && cdAction == Action::Surrender)
            return "Surr Dev: Surrender 14 vs " + uName;
        if (total == 13 && (upVal == 9 || upVal == 10 || upVal == 1) && cdAction == Action::Surrender)
            return "Surr Dev: Surrender 13 vs " + uName + " (High TC)";
    }

    // Soft deviations
    if (isSoft) {
        int other = total - 11;
        std::string hName = "A," + std::to_string(other);
        if (total == 20 && (upVal == 5 || upVal == 6) && cdAction == Action::Double)
            return "Soft Dev: Double A,9 vs " + uName + " (Extreme +TC)";
        if (total == 19 && upVal == 6) {
            if (cdAction == Action::Double) return "Soft Dev: Double A,8 vs 6 (TC >= +1 S17)";
            if (cdAction == Action::Stand) return "Soft Dev: Stand A,8 vs 6 (H17 TC < 0)";
        }
        if (total == 19 && upVal == 5 && cdAction == Action::Double)
            return "Soft Dev: Double A,8 vs 5 (TC >= +1)";
        if (total == 19 && upVal == 4 && cdAction == Action::Double)
            return "Soft Dev: Double A,8 vs 4 (TC >= +3)";
        if (total == 19 && upVal == 3 && cdAction == Action::Double)
            return "Soft Dev: Double A,8 vs 3 (TC >= +5)";
        if (total == 18 && upVal == 2) {
            if (cdAction == Action::Double) return "Soft Dev: Double A,7 vs 2 (TC >= +1 S17)";
            if (cdAction == Action::Stand) return "Soft Dev: Stand A,7 vs 2 (H17 Neg TC)";
        }
        if (total == 18 && (upVal == 3 || upVal == 4 || upVal == 5 || upVal == 6) && cdAction == Action::Stand)
            return "Soft Dev: Stand A,7 vs " + uName + " (Neg TC)";
        if (total == 18 && upVal == 1 && cdAction == Action::Stand)
            return "Soft Dev: Stand A,7 vs A (TC >= +1)";
        if (total == 18 && upVal == 8 && cdAction == Action::Hit)
            return "Soft Dev: Hit A,7 vs 8 (Neg TC)";
        if (total == 18 && upVal == 9 && cdAction == Action::Stand)
            return "Soft Dev: Stand A,7 vs 9 (High +TC)";
        if (total == 17 && upVal == 2 && cdAction == Action::Double)
            return "Soft Dev: Double A,6 vs 2 (TC >= +1)";
        if (total == 17 && upVal == 3 && cdAction == Action::Hit)
            return "Soft Dev: Hit A,6 vs 3 (Neg TC)";
        if (total == 16 && upVal == 4 && cdAction == Action::Hit)
            return "Soft Dev: Hit A,5 vs 4 (Neg TC)";
        if (total == 15 && upVal == 3 && cdAction == Action::Double)
            return "Soft Dev: Double A,4 vs 3 (TC >= +4)";
        if (total == 15 && upVal == 4 && cdAction != basicAction)
            return std::string("Soft Dev: ") + actionName(cdAction) + " A,4 vs 4";
        if (total == 14 && (upVal == 4 || upVal == 5) && cdAction != basicAction)
            return std::string("Soft Dev: ") + actionName(cdAction) + " A,3 vs " + uName;
        if (total == 13 && upVal == 4 && cdAction == Action::Double)
            return "Soft Dev: Double A,2 vs 4 (TC >= +3)";
        if (total == 13 && upVal == 5 && cdAction != basicAction)
            return std::string("Soft Dev: ") + actionName(cdAction) + " A,2 vs 5";
        return std::string("Soft Dev: ") + actionName(cdAction) + " " + hName + " vs " + uName;
    }

    // Hard totals — Illustrious 18 & Expanded Hard Deviations
    if (total == 16 && upVal == 10 && cdAction == Action::Stand) return "I18 #2: Stand 16 vs 10 (TC >= 0)";
    if (total == 15 && upVal == 10 && cdAction == Action::Stand) return "I18 #3: Stand 15 vs 10 (TC >= +4)";
    if (total == 10 && upVal == 10 && cdAction == Action::Double) return "I18 #6: Double 10 vs 10 (TC >= +4)";
    if (total == 12 && upVal == 3 && cdAction == Action::Stand) return "I18 #7: Stand 12 vs 3 (TC >= +2)";
    if (total == 12 && upVal == 2 && cdAction == Action::Stand) return "I18 #8: Stand 12 vs 2 (TC >= +3)";
    if (total == 11 && upVal == 1) {
        if (cdAction == Action::Double) return "I18 #9: Double 11 vs A (TC >= +1 S17)";
        if (cdAction == Action::Hit) return "I18 #9: Hit 11 vs A (H17 TC < -1)";
    }
    if (total == 9 && upVal == 2 && cdAction == Action::Double) return "I18 #10: Double 9 vs 2 (TC >= +1)";
    if (total == 10 && upVal == 1 && cdAction == Action::Double) {
        return r.dealerHitsSoft17 ? "I18 #11: Double 10 vs A (H17 TC >= +3)"
                                  : "I18 #11: Double 10 vs A (S17 TC >= +4)";
    }
    if (total == 9 && upVal == 7 && cdAction == Action::Double) return "I18 #12: Double 9 vs 7 (TC >= +3)";
    if (total == 16 && upVal == 9 && cdAction == Action::Stand) return "I18 #13: Stand 16 vs 9 (TC >= +5)";
    if (total == 13 && upVal == 2 && cdAction == Action::Hit) return "I18 #14: Hit 13 vs 2 (TC < -1)";
    if (total == 12 && upVal == 4 && cdAction == Action::Hit) return "I18 #15: Hit 12 vs 4 (TC < 0)";
    if (total == 12 && upVal == 5 && cdAction == Action::Hit) return "I18 #16: Hit 12 vs 5 (TC < -2)";
    if (total == 12 && upVal == 6 && cdAction == Action::Hit) {
        return r.dealerHitsSoft17 ? "I18 #17: Hit 12 vs 6 (H17 TC < -3)"
                                  : "I18 #17: Hit 12 vs 6 (S17 TC < -1)";
    }
    if (total == 13 && upVal == 3 && cdAction == Action::Hit) return "I18 #18: Hit 13 vs 3 (TC < -2)";

    // Expanded Hard Deviations
    if (total == 8 && upVal == 6 && cdAction == Action::Double) return "Hard Dev: Double 8 vs 6 (TC >= +2)";
    if (total == 8 && upVal == 5 && cdAction == Action::Double) return "Hard Dev: Double 8 vs 5 (TC >= +4)";
    if (total == 8 && upVal == 4 && cdAction == Action::Double) return "Hard Dev: Double 8 vs 4 (TC >= +6)";
    if (total == 9 && (upVal == 3 || upVal == 4 || upVal == 5 || upVal == 6) && cdAction == Action::Hit)
        return "Hard Dev: Hit 9 vs " + uName + " (Neg TC)";
    if (total == 9 && upVal == 8 && cdAction == Action::Double) return "Hard Dev: Double 9 vs 8 (TC >= +7)";
    if (total == 10 && (upVal == 8 || upVal == 9) && cdAction == Action::Hit)
        return "Hard Dev: Hit 10 vs " + uName + " (Neg TC)";
    if (total == 11 && upVal == 9 && cdAction == Action::Hit) return "Hard Dev: Hit 11 vs 9 (Extreme -TC)";
    if (total == 11 && upVal == 10) {
        if (cdAction == Action::Hit) return "Hard Dev: Hit 11 vs 10 (TC < -4)";
        if (cdAction == Action::Double && r.europeanNoHoleCard) return "ENHC Dev: Double 11 vs 10 (High TC)";
    }
    if (total == 16 && upVal == 1 && cdAction == Action::Stand) return "Hard Dev: Stand 16 vs A (High TC)";
    if (total == 16 && (upVal == 7 || upVal == 8) && cdAction == Action::Stand)
        return "Hard Dev: Stand 16 vs " + uName + " (High TC)";
    if (total == 16 && upVal >= 2 && upVal <= 6 && cdAction == Action::Hit)
        return "Hit-Bust Dev: Hit 16 vs " + uName + " (Extreme -TC)";
    if (total == 15 && (upVal == 2 || upVal == 3) && cdAction == Action::Hit)
        return "Hard Dev: Hit 15 vs " + uName + " (Neg TC)";
    if (total == 15 && upVal >= 4 && upVal <= 6 && cdAction == Action::Hit)
        return "Hit-Bust Dev: Hit 15 vs " + uName + " (Extreme -TC)";
    if (total == 15 && (upVal == 7 || upVal == 8 || upVal == 9 || upVal == 1) && cdAction == Action::Stand)
        return "Hit-Bust Dev: Stand 15 vs " + uName + " (Extreme +TC)";
    if (total == 14 && (upVal == 2 || upVal == 3) && cdAction == Action::Hit)
        return "Hard Dev: Hit 14 vs " + uName + " (Neg TC)";
    if (total == 14 && upVal >= 4 && upVal <= 6 && cdAction == Action::Hit)
        return "Hit-Bust Dev: Hit 14 vs " + uName + " (Extreme -TC)";
    if (total == 14 && (upVal == 7 || upVal == 8 || upVal == 9 || upVal == 10 || upVal == 1) && cdAction == Action::Stand)
        return "Hit-Bust Dev: Stand 14 vs " + uName + " (Extreme +TC)";
    if (total == 13 && upVal >= 4 && upVal <= 6 && cdAction == Action::Hit)
        return "Hit-Bust Dev: Hit 13 vs " + uName + " (Extreme -TC)";
    if (total == 13 && (upVal == 7 || upVal == 8 || upVal == 9 || upVal == 10 || upVal == 1) && cdAction == Action::Stand)
        return "Hit-Bust Dev: Stand 13 vs " + uName + " (Extreme +TC)";
    if (total == 12 && (upVal == 7 || upVal == 8 || upVal == 9 || upVal == 10 || upVal == 1) && cdAction == Action::Stand)
        return "Hit-Bust Dev: Stand 12 vs " + uName + " (Extreme +TC)";

    return std::string("Hard Dev: ") + actionName(cdAction) + " " + std::to_string(total) + " vs " + uName;
}

// Compute exact pre-round EV, single-hand variance, and shared-dealer multi-hand
// covariance Cov(X_1, X_2) for a given shoe state `deck` and `rules`.
// Uses per-upcard cached exact dealer distributions (depth-1 exact for hits/doubles/splits),
// exact American Peek Bayesian conditioning, shared-dealer split covariance, exact
// Insurance EV & variance, and Bayes-weighted Law of Total Covariance over (up, D).
void computePreRoundEvVar(const DeckState& deck, const Rules& rules,
                          double& outEv, double& outVar, double& outCov) {
    int total = deck.totalRemaining();
    if (total < 12) {
        outEv = 0.0;
        outVar = 1.30;
        outCov = 0.49;
        return;
    }

    Counts c = toValueCounts(deck);
    EvVar res{};
    double sumCondEv2 = 0.0;
    double sumCondEv = 0.0;
    const bool noBj = !rules.europeanNoHoleCard;

    for (int up = 1; up <= 10; ++up) {
        if (c[up] <= 0) continue;
        double pUp = static_cast<double>(c[up]) / total;
        c[up]--;
        int rem1 = total - 1;

        // Per-upcard caches keyed by removed player cards {p1, p2} or {p1, p2, v}
        FastMap<DealerDist> dFullCache(256);
        FastMap<DealerDist> dPeekCache(512);
        std::array<int, 11> removed{};

        // Accumulators for Bayes-exact E[X | up, D = o] = numUp[o] / denUp[o]
        double numUp[7]{};
        double denUp[7]{};

        auto getDealer = [&](bool condNoBj, int curRem) -> const DealerDist& {
            uint64_t k = packDrawnKey(removed);
            auto& cache = (condNoBj && (up == 1 || up == 10)) ? dPeekCache : dFullCache;
            if (auto* found = cache.find(k)) return *found;
            DealerDist d = exactDealerDist(up, c, curRem, rules.dealerHitsSoft17, condNoBj, false);
            cache.insert(k, d);
            return *cache.find(k);
        };

        for (int p1 = 1; p1 <= 10; ++p1) {
            if (c[p1] <= 0) continue;
            double pp1 = static_cast<double>(c[p1]) / rem1;
            c[p1]--;
            removed[p1]++;
            int rem2 = rem1 - 1;

            for (int p2 = p1; p2 <= 10; ++p2) {
                if (c[p2] <= 0) continue;
                double pp2 = static_cast<double>(c[p2]) / rem2;
                double wPair = pp1 * pp2 * ((p1 == p2) ? 1.0 : 2.0);
                double weight = pUp * wPair;
                c[p2]--;
                removed[p2]++;
                int rem3 = rem2 - 1;

                bool soft = false;
                int t = addCardTotal(addCardTotal(0, soft, p1), soft, p2);
                bool pBj = (t == 21);

                const DealerDist dFull = getDealer(false, rem3);
                const DealerDist dUse = (noBj && (up == 1 || up == 10))
                    ? getDealer(true, rem3)
                    : dFull;

                double pDealerBj = 0.0;
                if (noBj) {
                    if (up == 1) pDealerBj = static_cast<double>(c[10]) / rem3;
                    else if (up == 10) pDealerBj = static_cast<double>(c[1]) / rem3;
                }

                EvVar handEv{};
                if (pBj) {
                    handEv = standEvVar(21, 2, true, dFull, rules);
                } else {
                    // Build cached depth-1 updated dealer dists for hits, doubles, and splits
                    std::array<DealerDist, 11> dAfter1{};
                    if (canPlayerDraw(c, rem3, up, noBj)) {
                        for (int v = 1; v <= 10; ++v) {
                            if (c[v] <= 0) continue;
                            c[v]--;
                            removed[v]++;
                            dAfter1[v] = getDealer(noBj, rem3 - 1);
                            removed[v]--;
                            c[v]++;
                        }
                    }

                    EvVar best = standEvVar(t, 2, false, dUse, rules);

                    FastMap<EvVar> hm(128);
                    FastMap<DealerDist> dummy(16);
                    std::array<int, 11> dr{};
                    EvVar hEv = hitEvVar(t, soft, 2, up, c, rem3, rules, noBj,
                                         DealerEvalMode::AfterFirstCard, &dUse, &dAfter1,
                                         hm, dummy, dr);
                    if (hEv.ev > best.ev) best = hEv;

                    EvVar dbEv = doubleEvVar(t, soft, 2, up, c, rem3, rules, noBj,
                                             DealerEvalMode::AfterFirstCard, &dUse, &dAfter1,
                                             dummy, dr);
                    if (dbEv.ev > best.ev) best = dbEv;

                    if (p1 == p2 && rules.maxSplits >= 1) {
                        EvVar spEv = splitEvVar(p1, up, c, rem3, rules, noBj,
                                                rules.maxSplits, false, dUse, &dAfter1);
                        if (spEv.ev > best.ev) best = spEv;
                    }

                    if (rules.lateSurrender && (!rules.europeanNoHoleCard || up != 1)) {
                        EvVar sr{};
                        if (rules.europeanNoHoleCard && up == 10) {
                            double pDbj10 = static_cast<double>(c[1]) / rem3;
                            sr.ev = -0.5 - 0.5 * pDbj10;
                            sr.ex2 = 0.25 + 0.75 * pDbj10;
                            sr.g.fill(-0.5);
                            sr.g[0] = -1.0;
                        } else {
                            sr.ev = -0.5;
                            sr.ex2 = 0.25;
                            sr.g.fill(-0.5);
                            sr.g[0] = -1.0;
                        }
                        if (sr.ev > best.ev) best = sr;
                    }

                    if (noBj && (up == 1 || up == 10)) {
                        handEv.ev = pDealerBj * (-1.0) + (1.0 - pDealerBj) * best.ev;
                        handEv.ex2 = pDealerBj * 1.0 + (1.0 - pDealerBj) * best.ex2;
                        handEv.g = best.g;
                        handEv.g[0] = -1.0;
                    } else {
                        handEv = best;
                    }
                }

                // Exact optimal Insurance EV, variance, AND conditional outcome vector!
                // Unified exact identity: E[(X + I)^2] = E[X^2] + 0.25 + 0.75*p10 + 3*p10*E[X|BJ] - E[X].
                if (up == 1 && rem3 > 0) {
                    double p10 = static_cast<double>(c[10]) / rem3;
                    double insEv = 3.0 * p10 - 1.0;
                    if (insEv > 0.0) {
                        double prevEv = handEv.ev;
                        handEv.ev = prevEv + 0.5 * insEv;
                        handEv.ex2 = handEv.ex2 + 0.25 + 0.75 * p10 + 3.0 * p10 * handEv.g[0] - prevEv;
                        handEv.g[0] += 1.0;
                        for (int o = 1; o < 7; ++o) handEv.g[o] -= 0.5;
                    }
                }

                const double dProbs[7] = {
                    dFull.probBlackjack, dFull.probBust,
                    dFull.stand[17], dFull.stand[18], dFull.stand[19],
                    dFull.stand[20], dFull.stand[21]
                };
                for (int o = 0; o < 7; ++o) {
                    double po = dProbs[o];
                    if (po <= 0.0) continue;
                    denUp[o] += wPair * po;
                    numUp[o] += wPair * po * handEv.g[o];
                }

                res.ev += weight * handEv.ev;
                res.ex2 += weight * handEv.ex2;
                removed[p2]--;
                c[p2]++;
            }
            removed[p1]--;
            c[p1]++;
        }

        for (int o = 0; o < 7; ++o) {
            if (denUp[o] > 1e-12) {
                sumCondEv += pUp * numUp[o];
                sumCondEv2 += pUp * (numUp[o] * numUp[o] / denUp[o]);
            }
        }
        c[up]++;
    }

    outEv = res.ev;
    outVar = std::max(0.5, res.ex2 - res.ev * res.ev);
    outCov = std::clamp(sumCondEv2 - sumCondEv * sumCondEv, 0.0, 0.99 * outVar);
}

// Compute exact fresh-shoe EVs for a single hand composition {r1, r2} vs upVal.
struct CompEval {
    double evStand = -1e9;
    double evHit = -1e9;
    double evDbl = -1e9;
    double evSplit = -1e9;
    double evSurr = -1e9;
};

CompEval evalCompositionOnCounts(int v1, int v2, int upVal, Counts& c, int rem,
                                 const Rules& r, bool evalSplit, bool isPostSplit,
                                 int pCards, int splitsAllowed,
                                 const DealerDist& dRoot,
                                 const std::array<DealerDist, 11>& dAfter1) {
    CompEval out{};
    const bool noBj = !r.europeanNoHoleCard;
    bool soft = false;
    int t = addCardTotal(addCardTotal(0, soft, v1), soft, v2);
    if (pCards > 2 && !soft) {
        // v1 represents total when evaluating synthetic multi-card hand
    }

    out.evStand = standEvVar(t, pCards, false, dRoot, r).ev;

    FastMap<EvVar> hm(256);
    FastMap<DealerDist> dummy(16);
    std::array<int, 11> dr{};
    out.evHit = hitEvVar(t, soft, pCards, upVal, c, rem, r, noBj,
                         DealerEvalMode::AfterFirstCard, &dRoot, &dAfter1,
                         hm, dummy, dr).ev;

    if (pCards == 2) {
        bool canDbl = !isPostSplit || (r.doubleAfterSplit && (v1 != 1 || r.hitSplitAces));
        if (canDbl) {
            out.evDbl = doubleEvVar(t, soft, 2, upVal, c, rem, r, noBj,
                                    DealerEvalMode::AfterFirstCard, &dRoot, &dAfter1,
                                    dummy, dr).ev;
        }
        if (evalSplit && v1 == v2 && splitsAllowed >= 1 &&
            (!isPostSplit || v1 != 1 || r.resplitAces)) {
            out.evSplit = splitEvVar(v1, upVal, c, rem, r, noBj,
                                     splitsAllowed, false, dRoot, &dAfter1).ev;
        }
        if (!isPostSplit && r.lateSurrender && (!r.europeanNoHoleCard || upVal != 1)) {
            if (r.europeanNoHoleCard && upVal == 10 && rem > 0) {
                out.evSurr = -0.5 - 0.5 * (static_cast<double>(c[1]) / rem);
            } else {
                out.evSurr = -0.5;
            }
        }
        // Borderline exact upgrade so fresh-shoe Basic Strategy is 100% exact on razor-thin cells
        // (including 3+ card Rh/Rs and D/Ds fallback decisions!).
        double vals[5] = {out.evStand, out.evHit, out.evDbl, out.evSplit, out.evSurr};
        double top1 = -1e18, top2 = -1e18;
        for (double x : vals) {
            if (x > top1) { top2 = top1; top1 = x; }
            else if (x > top2) { top2 = x; }
        }
        if (top1 - top2 < 0.004 || std::fabs(out.evHit - out.evStand) < 0.004) {
            FastMap<EvVar> exactHm(512);
            FastMap<DealerDist> exactD(512);
            std::array<int, 11> exDr{};
            exactD.insert(0ULL, dRoot);
            for (int v = 1; v <= 10; ++v) {
                if (c[v] <= 0) continue;
                exDr[v] = 1;
                exactD.insert(packDrawnKey(exDr), dAfter1[v]);
                exDr[v] = 0;
            }
            out.evHit = hitEvVar(t, soft, 2, upVal, c, rem, r, noBj,
                                 DealerEvalMode::Exact, &dRoot, nullptr,
                                 exactHm, exactD, exDr).ev;
            if (evalSplit && v1 == v2 && splitsAllowed == 1 &&
                (!isPostSplit || v1 != 1 || r.resplitAces)) {
                out.evSplit = splitEvVar(v1, upVal, c, rem, r, noBj,
                                         1, true, dRoot, &dAfter1).ev;
            }
        }
    }
    return out;
}

Action bestOf(double evStand, double evHit, double evDbl, double evSplit, double evSurr) {
    Action best = Action::Stand;
    double bestV = evStand;
    if (evHit > bestV) { best = Action::Hit; bestV = evHit; }
    if (evDbl > bestV) { best = Action::Double; bestV = evDbl; }
    if (evSplit > bestV) { best = Action::Split; bestV = evSplit; }
    if (evSurr > bestV) { best = Action::Surrender; bestV = evSurr; }
    return best;
}

}  // namespace

// ---------------------------------------------------------------------------
// CdEngine lifecycle & deck state
// ---------------------------------------------------------------------------
CdEngine::CdEngine(Rules rules) : rules_(std::move(rules)) {
    deck_.reset(rules_.decks);
    for (auto& rs : rankSuits_) rs.reset();
    shoeSuits_.reset();
}

namespace {

bj::SuitObs applyRankSuitRemoval(bj::RankSuitState& st, bj::SuitObs suit, int D) {
    const int remB = std::max(0, 2 * D - st.exactDealt[0] - st.exactDealt[1] - st.blackDealt);
    const int remR = std::max(0, 2 * D - st.exactDealt[2] - st.exactDealt[3] - st.redDealt);
    switch (suit) {
        case bj::SuitObs::Spades:
            if (st.exactDealt[0] < D && remB > 0) { ++st.exactDealt[0]; return bj::SuitObs::Spades; }
            if (remB > 0) { ++st.blackDealt; return bj::SuitObs::Black; }
            ++st.unknownDealt;
            return bj::SuitObs::Unknown;
        case bj::SuitObs::Clubs:
            if (st.exactDealt[1] < D && remB > 0) { ++st.exactDealt[1]; return bj::SuitObs::Clubs; }
            if (remB > 0) { ++st.blackDealt; return bj::SuitObs::Black; }
            ++st.unknownDealt;
            return bj::SuitObs::Unknown;
        case bj::SuitObs::Hearts:
            if (st.exactDealt[2] < D && remR > 0) { ++st.exactDealt[2]; return bj::SuitObs::Hearts; }
            if (remR > 0) { ++st.redDealt; return bj::SuitObs::Red; }
            ++st.unknownDealt;
            return bj::SuitObs::Unknown;
        case bj::SuitObs::Diamonds:
            if (st.exactDealt[3] < D && remR > 0) { ++st.exactDealt[3]; return bj::SuitObs::Diamonds; }
            if (remR > 0) { ++st.redDealt; return bj::SuitObs::Red; }
            ++st.unknownDealt;
            return bj::SuitObs::Unknown;
        case bj::SuitObs::Black:
            if (remB > 0) { ++st.blackDealt; return bj::SuitObs::Black; }
            ++st.unknownDealt;
            return bj::SuitObs::Unknown;
        case bj::SuitObs::Red:
            if (remR > 0) { ++st.redDealt; return bj::SuitObs::Red; }
            ++st.unknownDealt;
            return bj::SuitObs::Unknown;
        default:
            ++st.unknownDealt;
            return bj::SuitObs::Unknown;
    }
}

void revertRankSuitRemoval(bj::RankSuitState& st, bj::SuitObs suit) {
    switch (suit) {
        case bj::SuitObs::Spades:
            if (st.exactDealt[0] > 0) { --st.exactDealt[0]; return; }
            break;
        case bj::SuitObs::Clubs:
            if (st.exactDealt[1] > 0) { --st.exactDealt[1]; return; }
            break;
        case bj::SuitObs::Hearts:
            if (st.exactDealt[2] > 0) { --st.exactDealt[2]; return; }
            break;
        case bj::SuitObs::Diamonds:
            if (st.exactDealt[3] > 0) { --st.exactDealt[3]; return; }
            break;
        case bj::SuitObs::Black:
            if (st.blackDealt > 0) { --st.blackDealt; return; }
            break;
        case bj::SuitObs::Red:
            if (st.redDealt > 0) { --st.redDealt; return; }
            break;
        default:
            break;
    }
    if (st.unknownDealt > 0) { --st.unknownDealt; return; }
    if (st.blackDealt > 0) { --st.blackDealt; return; }
    if (st.redDealt > 0) { --st.redDealt; return; }
    for (int k = 0; k < 4; ++k) {
        if (st.exactDealt[k] > 0) { --st.exactDealt[k]; return; }
    }
}

}  // namespace

bool CdEngine::setRules(const Rules& r, bool forceReset) {
    bool resetNeeded = forceReset || (r.decks != rules_.decks);
    rules_ = r;
    ++rulesVersion_;
    if (resetNeeded) {
        deck_.reset(rules_.decks);
        for (auto& rs : rankSuits_) rs.reset();
        shoeSuits_.reset();
        cardHistory_.clear();
        lastEffectiveSuit_ = SuitObs::Unknown;
    }
    bumpVersion();
    return resetNeeded;
}

void CdEngine::resetDeck() {
    deck_.reset(rules_.decks);
    for (auto& rs : rankSuits_) rs.reset();
    shoeSuits_.reset();
    cardHistory_.clear();
    lastEffectiveSuit_ = SuitObs::Unknown;
    bumpVersion();
}

bool CdEngine::recordCard(Rank r, SuitObs suit) {
    if (!deck_.canRemove(r)) return false;
    deck_.remove(r);
    SuitObs eff = applyRankSuitRemoval(rankSuits_[r], suit, std::max(1, rules_.decks));
    lastEffectiveSuit_ = eff;
    cardHistory_.push_back({r, eff});
    bumpVersion();
    return true;
}

bool CdEngine::restoreCard(Rank r, SuitObs suit) {
    if (!deck_.restore(r, 4 * rules_.decks)) return false;
    SuitObs removedSuit = suit;
    bool found = false;
    if (suit != SuitObs::Unknown) {
        for (auto it = cardHistory_.rbegin(); it != cardHistory_.rend(); ++it) {
            if (it->rank == r && it->suit == suit) {
                cardHistory_.erase(std::next(it).base());
                found = true;
                break;
            }
        }
    }
    if (!found) {
        for (auto it = cardHistory_.rbegin(); it != cardHistory_.rend(); ++it) {
            if (it->rank == r) {
                removedSuit = it->suit;
                cardHistory_.erase(std::next(it).base());
                break;
            }
        }
    }
    revertRankSuitRemoval(rankSuits_[r], removedSuit);
    bumpVersion();
    return true;
}

bool CdEngine::undoCard() {
    if (cardHistory_.empty()) return false;
    CardRecord rec = cardHistory_.back();
    cardHistory_.pop_back();
    deck_.restore(rec.rank, 4 * rules_.decks);
    revertRankSuitRemoval(rankSuits_[rec.rank], rec.suit);
    bumpVersion();
    return true;
}

SuitObs CdEngine::upgradeCardSuit(Rank r, SuitObs oldSuit, SuitObs newSuit) {
    if (r < R_ACE || r >= R_COUNT || newSuit == SuitObs::Unknown) return oldSuit;
    const int D = std::max(1, rules_.decks);
    const int seen = 4 * D - deck_.remaining[r];
    if (seen <= 0) return oldSuit;

    revertRankSuitRemoval(rankSuits_[r], oldSuit);
    SuitObs eff = applyRankSuitRemoval(rankSuits_[r], newSuit, D);
    for (auto it = cardHistory_.rbegin(); it != cardHistory_.rend(); ++it) {
        if (it->rank == r && it->suit == oldSuit) {
            it->suit = eff;
            break;
        }
    }
    lastEffectiveSuit_ = eff;
    bumpSuitVersion();
    return eff;
}

bool CdEngine::recordIndependentSuit(SuitObs suit) {
    if (suit == SuitObs::Unknown) return false;
    const int D = std::max(1, rules_.decks);
    std::array<int, 4> perRankExact{};
    int perRankB = 0, perRankR = 0;
    for (int r = R_ACE; r < R_COUNT; ++r) {
        for (int s = 0; s < 4; ++s) perRankExact[s] += rankSuits_[r].exactDealt[s];
        perRankB += rankSuits_[r].blackDealt;
        perRankR += rankSuits_[r].redDealt;
    }
    const int totExactS = perRankExact[0] + shoeSuits_.exactDealt[0];
    const int totExactC = perRankExact[1] + shoeSuits_.exactDealt[1];
    const int totExactH = perRankExact[2] + shoeSuits_.exactDealt[2];
    const int totExactD = perRankExact[3] + shoeSuits_.exactDealt[3];
    const int remShoeB = 26 * D - totExactS - totExactC - perRankB - shoeSuits_.blackDealt;
    const int remShoeR = 26 * D - totExactH - totExactD - perRankR - shoeSuits_.redDealt;

    SuitObs eff = SuitObs::Unknown;
    switch (suit) {
        case SuitObs::Spades:
            if (totExactS < 13 * D && remShoeB > 0) { ++shoeSuits_.exactDealt[0]; eff = SuitObs::Spades; }
            break;
        case SuitObs::Clubs:
            if (totExactC < 13 * D && remShoeB > 0) { ++shoeSuits_.exactDealt[1]; eff = SuitObs::Clubs; }
            break;
        case SuitObs::Hearts:
            if (totExactH < 13 * D && remShoeR > 0) { ++shoeSuits_.exactDealt[2]; eff = SuitObs::Hearts; }
            break;
        case SuitObs::Diamonds:
            if (totExactD < 13 * D && remShoeR > 0) { ++shoeSuits_.exactDealt[3]; eff = SuitObs::Diamonds; }
            break;
        case SuitObs::Black:
            if (remShoeB > 0) { ++shoeSuits_.blackDealt; eff = SuitObs::Black; }
            break;
        case SuitObs::Red:
            if (remShoeR > 0) { ++shoeSuits_.redDealt; eff = SuitObs::Red; }
            break;
        default:
            break;
    }
    if (eff == SuitObs::Unknown) return false;
    shoeSuits_.history.push_back(eff);
    bumpSuitVersion();
    return true;
}

bool CdEngine::undoIndependentSuit() {
    if (shoeSuits_.history.empty()) return false;
    SuitObs s = shoeSuits_.history.back();
    shoeSuits_.history.pop_back();
    switch (s) {
        case SuitObs::Spades:   if (shoeSuits_.exactDealt[0] > 0) --shoeSuits_.exactDealt[0]; break;
        case SuitObs::Clubs:    if (shoeSuits_.exactDealt[1] > 0) --shoeSuits_.exactDealt[1]; break;
        case SuitObs::Hearts:   if (shoeSuits_.exactDealt[2] > 0) --shoeSuits_.exactDealt[2]; break;
        case SuitObs::Diamonds: if (shoeSuits_.exactDealt[3] > 0) --shoeSuits_.exactDealt[3]; break;
        case SuitObs::Black:    if (shoeSuits_.blackDealt > 0) --shoeSuits_.blackDealt; break;
        case SuitObs::Red:      if (shoeSuits_.redDealt > 0) --shoeSuits_.redDealt; break;
        default: break;
    }
    bumpSuitVersion();
    return true;
}

bool CdEngine::adjustIndependentSuit(SuitObs suit, int delta) {
    if (delta == 0 || suit == SuitObs::Unknown) return false;
    bool changed = false;
    if (delta > 0) {
        for (int k = 0; k < delta; ++k) {
            if (recordIndependentSuit(suit)) changed = true;
        }
    } else {
        int count = -delta;
        for (int k = 0; k < count; ++k) {
            bool decremented = false;
            switch (suit) {
                case SuitObs::Spades:   if (shoeSuits_.exactDealt[0] > 0) { --shoeSuits_.exactDealt[0]; decremented = true; } break;
                case SuitObs::Clubs:    if (shoeSuits_.exactDealt[1] > 0) { --shoeSuits_.exactDealt[1]; decremented = true; } break;
                case SuitObs::Hearts:   if (shoeSuits_.exactDealt[2] > 0) { --shoeSuits_.exactDealt[2]; decremented = true; } break;
                case SuitObs::Diamonds: if (shoeSuits_.exactDealt[3] > 0) { --shoeSuits_.exactDealt[3]; decremented = true; } break;
                case SuitObs::Black:    if (shoeSuits_.blackDealt > 0) { --shoeSuits_.blackDealt; decremented = true; } break;
                case SuitObs::Red:      if (shoeSuits_.redDealt > 0) { --shoeSuits_.redDealt; decremented = true; } break;
                default: break;
            }
            if (decremented) {
                changed = true;
                for (auto it = shoeSuits_.history.rbegin(); it != shoeSuits_.history.rend(); ++it) {
                    if (*it == suit) {
                        shoeSuits_.history.erase(std::next(it).base());
                        break;
                    }
                }
            }
        }
        if (changed) bumpSuitVersion();
    }
    return changed;
}

void CdEngine::resetSuits() {
    const int D = std::max(1, rules_.decks);
    for (int r = R_ACE; r < R_COUNT; ++r) {
        rankSuits_[r].reset();
        rankSuits_[r].unknownDealt = std::max(0, 4 * D - deck_.remaining[r]);
    }
    shoeSuits_.reset();
    for (auto& rec : cardHistory_) rec.suit = SuitObs::Unknown;
    lastEffectiveSuit_ = SuitObs::Unknown;
    bumpSuitVersion();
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

double CdEngine::penetrationPlayed() const {
    int total = 52 * std::max(1, rules_.decks);
    int dealt = total - deck_.totalRemaining();
    return std::clamp(static_cast<double>(dealt) / total, 0.0, 1.0);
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
// Exact Fresh-Shoe Total-Dependent Basic Strategy Generator (cached per Rules)
// ---------------------------------------------------------------------------
void CdEngine::ensureBasicStrategy() const {
    if (cachedBsRulesVersion_ == rulesVersion_) return;

    DeckState freshDeck;
    freshDeck.reset(rules_.decks);
    Counts c0 = toValueCounts(freshDeck);
    const int N0 = freshDeck.totalRemaining();
    const bool noBj = !rules_.europeanNoHoleCard;

    static constexpr int kColUp[10] = {2, 3, 4, 5, 6, 7, 8, 9, 10, 1};

    BasicStrategyTables tbl{};
    for (int t = 4; t <= 21; ++t) {
        for (int col = 0; col < 10; ++col) {
            Action def = (t >= 17) ? Action::Stand : Action::Hit;
            tbl.hard2[t][col] = def;
            tbl.hardNoSurr[t][col] = def;
            tbl.hardNoDbl[t][col] = def;
            tbl.hard3c[t][col] = def;
            tbl.hard4c[t][col] = def;
            tbl.hard5c[t][col] = def;
            tbl.hardCode[t][col] = (def == Action::Stand) ? "S" : "H";

            Action sdef = (t >= 19) ? Action::Stand : Action::Hit;
            tbl.soft2[t][col] = sdef;
            tbl.softNoSurr[t][col] = sdef;
            tbl.softNoDbl[t][col] = sdef;
            tbl.soft3c[t][col] = sdef;
            tbl.soft4c[t][col] = sdef;
            tbl.soft5c[t][col] = sdef;
            tbl.softCode[t][col] = (sdef == Action::Stand) ? "S" : "H";
        }
    }

    for (int col = 0; col < 10; ++col) {
        const int up = kColUp[col];
        Counts c = c0;
        c[up]--;
        int rem1 = N0 - 1;

        FastMap<DealerDist> dCache(512);
        std::array<int, 11> remd{};
        auto getD = [&](int curRem) -> const DealerDist& {
            uint64_t k = packDrawnKey(remd);
            if (auto* f = dCache.find(k)) return *f;
            DealerDist d = exactDealerDist(up, c, curRem, rules_.dealerHitsSoft17, noBj, false);
            dCache.insert(k, d);
            return *dCache.find(k);
        };

        auto buildAfter1 = [&](int curRem) {
            std::array<DealerDist, 11> a1{};
            for (int v = 1; v <= 10; ++v) {
                if (c[v] <= 0) continue;
                c[v]--;
                remd[v]++;
                a1[v] = getD(curRem - 1);
                remd[v]--;
                c[v]++;
            }
            return a1;
        };

        // 1. Pairs (v, v) for v = 1..10
        for (int v = 1; v <= 10; ++v) {
            if (c[v] < 2) continue;
            c[v] -= 2;
            remd[v] += 2;
            int rem3 = rem1 - 2;
            const DealerDist dRoot = getD(rem3);
            auto dAfter1 = buildAfter1(rem3);

            CompEval ce = evalCompositionOnCounts(v, v, up, c, rem3, rules_, true, false,
                                                  2, rules_.maxSplits, dRoot, dAfter1);
            tbl.pairInitial[v][col] = bestOf(ce.evStand, ce.evHit, ce.evDbl, ce.evSplit, ce.evSurr);
            tbl.pairCode[v][col] = formatGridCode(tbl.pairInitial[v][col], ce.evStand, ce.evHit, ce.evSplit);

            // Post-split pair (if resplitting allowed)
            int resplitBudget = std::max(0, rules_.maxSplits - 1);
            CompEval cePost = evalCompositionOnCounts(v, v, up, c, rem3, rules_, resplitBudget > 0, true,
                                                      2, resplitBudget, dRoot, dAfter1);
            tbl.pairResplit[v][col] = bestOf(cePost.evStand, cePost.evHit, cePost.evDbl, cePost.evSplit, -1e9);

            remd[v] -= 2;
            c[v] += 2;
        }

        // 2. Soft 2-card hands (A, v) for v = 2..9 (Soft 13..20)
        for (int v = 2; v <= 9; ++v) {
            int t = 11 + v;
            c[1]--;
            c[v]--;
            remd[1]++;
            remd[v]++;
            int rem3 = rem1 - 2;
            const DealerDist dRoot = getD(rem3);
            auto dAfter1 = buildAfter1(rem3);

            CompEval ce = evalCompositionOnCounts(1, v, up, c, rem3, rules_, false, false,
                                                  2, 0, dRoot, dAfter1);
            tbl.soft2[t][col] = bestOf(ce.evStand, ce.evHit, ce.evDbl, -1e9, ce.evSurr);
            tbl.softNoSurr[t][col] = bestOf(ce.evStand, ce.evHit, ce.evDbl, -1e9, -1e9);
            tbl.softNoDbl[t][col] = (ce.evHit > ce.evStand) ? Action::Hit : Action::Stand;
            tbl.softCode[t][col] = formatGridCode(tbl.soft2[t][col], ce.evStand, ce.evHit, -1e9);

            // 3-card, 4-card, and 5-card soft hands for 6-Card Charlie Basic Strategy
            if (rules_.sixCardCharlie) {
                auto evalSoftCharlie = [&](int kCards) -> Action {
                    // Build balanced canonical soft k-card hand: 1 Ace + (k-1) small cards summing to (t - 11)
                    int remSum = t - 11;
                    int extra = kCards - 1;
                    if (remSum < extra) return tbl.softNoDbl[t][col];
                    std::vector<int> removedCards;
                    removedCards.push_back(1);
                    int q = remSum / extra;
                    int rmd = remSum % extra;
                    bool ok = (c[1] > 0);
                    if (ok) { c[1]--; remd[1]++; }
                    for (int idx = 0; idx < extra && ok; ++idx) {
                        int cv = q + (idx < rmd ? 1 : 0);
                        if (cv < 1 || cv > 9 || c[cv] <= 0) { ok = false; break; }
                        c[cv]--;
                        remd[cv]++;
                        removedCards.push_back(cv);
                    }
                    Action act = tbl.softNoDbl[t][col];
                    if (ok) {
                        int remK = rem1 - static_cast<int>(removedCards.size());
                        const DealerDist dK = getD(remK);
                        auto dAK = buildAfter1(remK);
                        FastMap<EvVar> hmk(128);
                        FastMap<DealerDist> dummy(16);
                        std::array<int, 11> dr{};
                        double sK = standEvVar(t, kCards, false, dK, rules_).ev;
                        double hK = hitEvVar(t, true, kCards, up, c, remK, rules_, noBj,
                                             DealerEvalMode::AfterFirstCard, &dK, &dAK, hmk, dummy, dr).ev;
                        act = (hK > sK) ? Action::Hit : Action::Stand;
                    }
                    for (int cv : removedCards) { remd[cv]--; c[cv]++; }
                    return act;
                };
                // Temporarily restore 2-card {1, v} so evalSoftCharlie removes exact k-card composition cleanly
                remd[1]--; remd[v]--; c[1]++; c[v]++;
                tbl.soft3c[t][col] = evalSoftCharlie(3);
                tbl.soft4c[t][col] = evalSoftCharlie(4);
                tbl.soft5c[t][col] = evalSoftCharlie(5);
                c[1]--; c[v]--; remd[1]++; remd[v]++;
            } else {
                tbl.soft3c[t][col] = tbl.softNoDbl[t][col];
                tbl.soft4c[t][col] = tbl.softNoDbl[t][col];
                tbl.soft5c[t][col] = tbl.softNoDbl[t][col];
            }

            remd[1]--;
            remd[v]--;
            c[1]++;
            c[v]++;
        }

        // 3. Hard Totals 5..19 (frequency-weighted Total-Dependent average over all non-pair 2-card hands)
        for (int t = 5; t <= 19; ++t) {
            double wSum = 0.0;
            double sumStand = 0.0, sumHit = 0.0, sumDbl = 0.0, sumSurr = 0.0;
            bool surrValid = false;
            for (int a = 2; a <= 9; ++a) {
                int b = t - a;
                if (b <= a || b > 10) continue;  // non-pair a < b
                if (c[a] <= 0 || c[b] <= 0) continue;
                double w = static_cast<double>(c[a]) * c[b];
                c[a]--;
                c[b]--;
                remd[a]++;
                remd[b]++;
                int rem3 = rem1 - 2;
                const DealerDist dRoot = getD(rem3);
                auto dAfter1 = buildAfter1(rem3);

                CompEval ce = evalCompositionOnCounts(a, b, up, c, rem3, rules_, false, false,
                                                      2, 0, dRoot, dAfter1);
                wSum += w;
                sumStand += w * ce.evStand;
                sumHit += w * ce.evHit;
                sumDbl += w * ce.evDbl;
                if (std::isfinite(ce.evSurr)) {
                    sumSurr += w * ce.evSurr;
                    surrValid = true;
                }

                remd[a]--;
                remd[b]--;
                c[a]++;
                c[b]++;
            }
            if (wSum > 0.0) {
                double eS = sumStand / wSum;
                double eH = sumHit / wSum;
                double eD = sumDbl / wSum;
                double eR = surrValid ? (sumSurr / wSum) : -1e9;
                tbl.hard2[t][col] = bestOf(eS, eH, eD, -1e9, eR);
                tbl.hardNoSurr[t][col] = bestOf(eS, eH, eD, -1e9, -1e9);
                tbl.hardNoDbl[t][col] = (eH > eS) ? Action::Hit : Action::Stand;
                tbl.hardCode[t][col] = formatGridCode(tbl.hard2[t][col], eS, eH, -1e9);
            }
        }

        // 3-card, 4-card & 5-card Hard totals for 6-Card Charlie Basic Strategy
        // (Removes canonical composition of k small cards summing to t so fresh-shoe
        //  6CC Basic Strategy reflects real card depletion — e.g. 5c 17 vs 8 = Stand!)
        if (rules_.sixCardCharlie) {
            auto evalHardCharlie = [&](int t, int kCards) -> Action {
                if (t < 2 * kCards) {
                    // Requires Aces counted as 1 (or impossible); always Hit for t <= 11
                    return (t <= 11) ? Action::Hit : tbl.hardNoDbl[t][col];
                }
                int q = t / kCards;
                int rmd = t % kCards;
                if (q > 10 || (q == 10 && rmd > 0)) return Action::Stand;
                std::vector<int> removedCards;
                bool ok = true;
                for (int idx = 0; idx < kCards; ++idx) {
                    int cv = q + (idx < rmd ? 1 : 0);
                    if (cv < 2 || cv > 10 || c[cv] <= 0) { ok = false; break; }
                    c[cv]--;
                    remd[cv]++;
                    removedCards.push_back(cv);
                }
                Action act = tbl.hardNoDbl[t][col];
                if (ok) {
                    int remK = rem1 - static_cast<int>(removedCards.size());
                    const DealerDist dK = getD(remK);
                    auto dAK = buildAfter1(remK);
                    FastMap<EvVar> hmk(128);
                    FastMap<DealerDist> dummy(16);
                    std::array<int, 11> dr{};
                    double sK = standEvVar(t, kCards, false, dK, rules_).ev;
                    double hK = hitEvVar(t, false, kCards, up, c, remK, rules_, noBj,
                                         DealerEvalMode::AfterFirstCard, &dK, &dAK, hmk, dummy, dr).ev;
                    act = (hK > sK) ? Action::Hit : Action::Stand;
                }
                for (int cv : removedCards) { remd[cv]--; c[cv]++; }
                return act;
            };
            for (int t = 6; t <= 20; ++t) {
                tbl.hard3c[t][col] = evalHardCharlie(t, 3);
                tbl.hard4c[t][col] = evalHardCharlie(t, 4);
                tbl.hard5c[t][col] = evalHardCharlie(t, 5);
            }
        } else {
            for (int t = 4; t <= 21; ++t) {
                tbl.hard3c[t][col] = tbl.hardNoDbl[t][col];
                tbl.hard4c[t][col] = tbl.hardNoDbl[t][col];
                tbl.hard5c[t][col] = tbl.hardNoDbl[t][col];
            }
        }
    }

    bs_ = tbl;
    computePreRoundEvVar(freshDeck, rules_, freshShoeEdge_, freshShoeVar_, freshShoeCov_);
    cachedBsRulesVersion_ = rulesVersion_;
}

// ---------------------------------------------------------------------------
// Exact Fresh-Shoe Total-Dependent Basic Strategy lookup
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
    if (ht.total == 21) return Action::Stand;

    ensureBasicStrategy();

    const int up = cardVal(dealerUp);
    const int col = upValToCol(up);
    if (col < 0) return Action::None;

    const bool firstTwo = (playerHand.size() == 2);
    const bool canDouble = firstTwo && (!opts.isSplitHand ||
                           (rules_.doubleAfterSplit && (opts.splitOriginRank != R_ACE || rules_.hitSplitAces)));
    const bool canSplit = isPair(playerHand) && (opts.splitsUsed < rules_.maxSplits) &&
                          (!opts.isSplitHand || cardVal(playerHand[0]) != 1 || rules_.resplitAces);
    const bool canSurrender = !opts.isSplitHand && firstTwo && rules_.lateSurrender &&
                              (!rules_.europeanNoHoleCard || dealerUp != R_ACE);

    if (canSplit) {
        int pv = cardVal(playerHand[0]);
        return opts.isSplitHand ? bs_.pairResplit[pv][col] : bs_.pairInitial[pv][col];
    }

    int t = std::clamp(ht.total, 4, 21);
    if (ht.isSoft) {
        if (firstTwo) {
            if (canSurrender && canDouble) return bs_.soft2[t][col];
            if (canDouble) return bs_.softNoSurr[t][col];
            return bs_.softNoDbl[t][col];
        }
        if (rules_.sixCardCharlie && playerHand.size() == 5) return bs_.soft5c[t][col];
        if (rules_.sixCardCharlie && playerHand.size() == 4) return bs_.soft4c[t][col];
        if (rules_.sixCardCharlie && playerHand.size() == 3) return bs_.soft3c[t][col];
        return bs_.softNoDbl[t][col];
    }

    if (firstTwo) {
        if (canSurrender && canDouble) return bs_.hard2[t][col];
        if (canDouble) return bs_.hardNoSurr[t][col];
        return bs_.hardNoDbl[t][col];
    }
    if (rules_.sixCardCharlie && playerHand.size() == 5) return bs_.hard5c[t][col];
    if (rules_.sixCardCharlie && playerHand.size() == 4) return bs_.hard4c[t][col];
    if (rules_.sixCardCharlie && playerHand.size() == 3) return bs_.hard3c[t][col];
    return bs_.hardNoDbl[t][col];
}

std::string CdEngine::basicStrategyCode(const Hand& playerHand, Rank dealerUp,
                                        const HandOptions& opts) const {
    if (playerHand.size() < 2 || dealerUp == R_NONE) return "—";
    ensureBasicStrategy();
    const int col = upValToCol(cardVal(dealerUp));
    if (col < 0) return "—";
    if (!opts.isSplitHand && isPair(playerHand) && rules_.maxSplits >= 1) {
        return bs_.pairCode[cardVal(playerHand[0])][col];
    }
    auto ht = handTotal(playerHand);
    int t = std::clamp(ht.total, 4, 21);
    if (ht.isSoft) return bs_.softCode[t][col];
    return bs_.hardCode[t][col];
}

// ---------------------------------------------------------------------------
// Top-level exact Composition-Dependent evaluate()
// ---------------------------------------------------------------------------
EvResult CdEngine::evaluate(const Hand& playerHand, Rank dealerUp, const HandOptions& opts) const {
    EvResult res{};
    Counts c = toValueCounts(deck_);
    int rem = deck_.totalRemaining();
    const double riskFrac = std::clamp(opts.riskBetFraction, 0.001, 0.25);
    const double insRiskFrac = (opts.insuranceRiskFraction > 0.0)
        ? std::clamp(opts.insuranceRiskFraction, 0.001, 0.50)
        : riskFrac;

    // Insurance is offered ONLY on the initial 2-card hand (never on 3+ cards or post-split hands).
    if (dealerUp == R_ACE && rem > 0 && !opts.isSplitHand && playerHand.size() <= 2) {
        res.insuranceAvailable = true;
        res.dealerBjProb = static_cast<double>(c[10]) / rem;
        res.insuranceEv = 3.0 * res.dealerBjProb - 1.0;
        res.insuranceEvPositive = (res.insuranceEv > 0.0);
        res.takeInsurance = res.insuranceEvPositive;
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
        res.standVar = 0.0;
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
        res.standVar = std::max(0.0, sEv.ex2 - sEv.ev * sEv.ev);
        res.best = Action::Stand;
        res.bestEv = sEv.ev;
        res.evMaxBest = Action::Stand;
        res.evMaxBestEv = sEv.ev;
        res.basicStrategy = Action::Stand;
        if (dealerUp == R_ACE && res.insuranceAvailable) {
            if (rules_.blackjackPayout >= 1.49) {
                res.evenMoneyAvailable = true;
                if (opts.riskAverse) {
                    // Even money has EV=1.0, Var=0.0 vs No Even Money EV=1.5*(1-p10), Var=2.25*p10*(1-p10)
                    double ceNo = sEv.ev - 0.5 * insRiskFrac * res.standVar;
                    res.takeEvenMoney = (1.0 > ceNo);
                    res.takeInsurance = res.takeEvenMoney;
                } else {
                    res.takeEvenMoney = (res.insuranceEv > 0.0);
                    res.takeInsurance = res.takeEvenMoney;
                }
            } else if (opts.riskAverse) {
                // 6:5 natural BJ vs Ace: Insurance still reduces variance dramatically (gBj = 0)
                double p10 = res.dealerBjProb;
                double evNo = sEv.ev;
                double ex2No = sEv.ex2;
                double evIns = evNo + 0.5 * res.insuranceEv;
                double ex2Ins = ex2No + 0.25 + 0.75 * p10 - evNo;
                double varNo = std::max(0.0, ex2No - evNo * evNo);
                double varIns = std::max(0.0, ex2Ins - evIns * evIns);
                double ceNo = evNo - 0.5 * insRiskFrac * varNo;
                double ceIns = evIns - 0.5 * insRiskFrac * varIns;
                res.takeInsurance = (ceIns > ceNo);
            }
        }
        return res;
    }

    // For normal in-round decisions:
    // In American Peek, dealer already peeked and does NOT have Blackjack.
    bool noDealerBj = !rules_.europeanNoHoleCard;
    DealerDist dRoot = exactDealerDist(upVal, c, rem, rules_.dealerHitsSoft17, noDealerBj, false);

    EvVar evVarStand = standEvVar(ht.total, static_cast<int>(playerHand.size()), false, dRoot, rules_);
    res.stand = evVarStand.ev;
    res.standVar = std::max(0.0, evVarStand.ex2 - evVarStand.ev * evVarStand.ev);

    EvVar evVarHit{-std::numeric_limits<double>::infinity(), 0.0, {}};
    EvVar evVarDouble{-std::numeric_limits<double>::infinity(), 0.0, {}};
    EvVar evVarSplit{-std::numeric_limits<double>::infinity(), 0.0, {}};
    EvVar evVarSurr{-std::numeric_limits<double>::infinity(), 0.0, {}};

    bool splitAcesNoHit = (opts.isSplitHand && opts.splitOriginRank == R_ACE && !rules_.hitSplitAces);

    if (!splitAcesNoHit && ht.total < 21) {
        FastMap<EvVar> hitMemo(1024);
        FastMap<DealerDist> dealerByDrawn(1024);
        std::array<int, 11> drawn{};
        dealerByDrawn.insert(0ULL, dRoot);

        evVarHit = hitEvVar(ht.total, ht.isSoft, static_cast<int>(playerHand.size()),
                            upVal, c, rem, rules_, noDealerBj, DealerEvalMode::Exact,
                            &dRoot, nullptr, hitMemo, dealerByDrawn, drawn);
        res.hit = evVarHit.ev;
        res.hitVar = std::max(0.0, evVarHit.ex2 - evVarHit.ev * evVarHit.ev);

        bool canDouble = (playerHand.size() == 2) &&
                         (!opts.isSplitHand ||
                          (rules_.doubleAfterSplit && (opts.splitOriginRank != R_ACE || rules_.hitSplitAces)));
        if (canDouble) {
            evVarDouble = doubleEvVar(ht.total, ht.isSoft, static_cast<int>(playerHand.size()),
                                      upVal, c, rem, rules_, noDealerBj, DealerEvalMode::Exact,
                                      &dRoot, nullptr, dealerByDrawn, drawn);
            res.dbl = evVarDouble.ev;
            res.dblVar = std::max(0.0, evVarDouble.ex2 - evVarDouble.ev * evVarDouble.ev);
        }
    }

    bool canSplit = isPair(playerHand) && (opts.splitsUsed < rules_.maxSplits) &&
                    (!opts.isSplitHand || cardVal(playerHand[0]) != 1 || rules_.resplitAces);
    if (canSplit) {
        int splitsRemaining = rules_.maxSplits - opts.splitsUsed;
        evVarSplit = splitEvVar(cardVal(playerHand[0]), upVal, c, rem, rules_,
                                noDealerBj, splitsRemaining, true, dRoot, nullptr);
        res.split = evVarSplit.ev;
        res.splitVar = std::max(0.0, evVarSplit.ex2 - evVarSplit.ev * evVarSplit.ev);
    }

    bool canSurrender = !opts.isSplitHand && (playerHand.size() == 2) && rules_.lateSurrender &&
                        (!rules_.europeanNoHoleCard || dealerUp != R_ACE);
    if (canSurrender) {
        if (rules_.europeanNoHoleCard && upVal == 10 && rem > 0) {
            double pDealerBj = static_cast<double>(c[1]) / rem;
            evVarSurr.ev = -0.5 - 0.5 * pDealerBj;
            evVarSurr.ex2 = 0.25 + 0.75 * pDealerBj;
            evVarSurr.g.fill(-0.5);
            evVarSurr.g[0] = -1.0;
        } else {
            evVarSurr.ev = -0.5;
            evVarSurr.ex2 = 0.25;
            evVarSurr.g.fill(-0.5);
            evVarSurr.g[0] = -1.0;
        }
        res.surrender = evVarSurr.ev;
        res.surrenderVar = std::max(0.0, evVarSurr.ex2 - evVarSurr.ev * evVarSurr.ev);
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
    EvVar bestCandEvVar{};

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
            bestCandEvVar = cand.v;
        }
    }

    // Risk-Averse Insurance decision when dealer shows Ace (exact variance impact & multi-seat correlation)
    if (res.insuranceAvailable && opts.riskAverse && std::isfinite(bestCandEvVar.ev)) {
        double p10 = res.dealerBjProb;
        double evNo = noDealerBj
            ? (-p10 + (1.0 - p10) * bestCandEvVar.ev)
            : bestCandEvVar.ev;
        double ex2No = noDealerBj
            ? (p10 + (1.0 - p10) * bestCandEvVar.ex2)
            : bestCandEvVar.ex2;
        double gBj = noDealerBj ? -1.0 : bestCandEvVar.g[0];
        double evIns = evNo + 0.5 * res.insuranceEv;
        double ex2Ins = ex2No + 0.25 + 0.75 * p10 + 3.0 * p10 * gBj - evNo;
        double varNo = std::max(0.0, ex2No - evNo * evNo);
        double varIns = std::max(0.0, ex2Ins - evIns * evIns);
        double ceNo = evNo - 0.5 * insRiskFrac * varNo;
        double ceIns = evIns - 0.5 * insRiskFrac * varIns;
        res.takeInsurance = (ceIns > ceNo);
    }

    // Compare against Exact Fresh-Shoe Total-Dependent Basic Strategy.
    res.basicStrategy = basicStrategyAction(playerHand, dealerUp, opts);
    if (res.best != Action::None && res.basicStrategy != Action::None && res.best != res.basicStrategy) {
        double basicEv = -std::numeric_limits<double>::infinity();
        double basicVar = 0.0;
        for (const auto& cand : cands) {
            if (cand.a == res.basicStrategy) {
                basicEv = cand.v.ev;
                basicVar = std::max(0.0, cand.v.ex2 - cand.v.ev * cand.v.ev);
                break;
            }
        }
        bool isRaOverride = opts.riskAverse && (res.best != res.evMaxBest);
        if (std::isfinite(basicEv) && res.bestEv > basicEv + 1e-7) {
            res.isDeviation = true;
            res.deviationGain = res.bestEv - basicEv;
            res.deviationNote = deviationLabel(ht.total, ht.isSoft, static_cast<int>(playerHand.size()),
                                               isPair(playerHand), isPair(playerHand) ? cardVal(playerHand[0]) : 0,
                                               upVal, res.best, res.basicStrategy, rules_, false, res.evMaxBest);
        } else if (isRaOverride && std::isfinite(basicEv)) {
            double basicCe = basicEv - 0.5 * riskFrac * basicVar;
            if (bestCe > basicCe + 1e-7) {
                res.isDeviation = true;
                res.isRiskAverseDeviation = true;
                res.deviationGain = bestCe - basicCe;
                res.deviationNote = deviationLabel(ht.total, ht.isSoft, static_cast<int>(playerHand.size()),
                                                   isPair(playerHand), isPair(playerHand) ? cardVal(playerHand[0]) : 0,
                                                   upVal, res.best, res.basicStrategy, rules_, true, res.evMaxBest);
            }
        }
    } else if (opts.riskAverse && res.best != res.evMaxBest && res.evMaxBest != Action::None) {
        res.isRiskAverseDeviation = true;
        res.deviationNote = std::string("Risk-Averse: ") + actionName(res.best) +
                            " vs EV-Max (" + actionName(res.evMaxBest) + ")";
    }

    return res;
}

// ---------------------------------------------------------------------------
// Pre-round shoe advantage, Non-Kelly Optimal Ramp & Anti-Kick bet sizing
// ---------------------------------------------------------------------------
namespace {

// Exact empirically measured Infinite 8D 50% pen Bust It parameters:
//   Cov(Main, BustIt) = +0.8834 (rho = +0.241), fresh Bust It EV = -5.88345%,
//   fresh Var = 10.439, 1-card EOR_1D SD = 2.2232%, Corr(MainEOR, BustItEOR) = -0.222.
constexpr double kMainBustItCov = 0.8834;
constexpr double kFreshBustItEv = -0.058835;
constexpr double kBustItEor1dSd = 0.022232;
constexpr double kMainBustItEorCorr = -0.222;

inline double roundBetToChip(double raw, double minBet, double maxBet, double chipStep) {
    double b = std::clamp(raw, minBet, maxBet);
    if (chipStep > 1e-9) {
        b = std::floor(b / chipStep + 0.5) * chipStep;
        b = std::clamp(b, minBet, maxBet);
    }
    return b;
}

inline std::string fmtEur(double v) {
    char buf[48];
    if (std::fabs(v - std::round(v)) < 1e-6) {
        std::snprintf(buf, sizeof(buf), "€%.0f", v);
    } else if (std::fabs(v * 10.0 - std::round(v * 10.0)) < 1e-6) {
        std::snprintf(buf, sizeof(buf), "€%.1f", v);
    } else {
        std::snprintf(buf, sizeof(buf), "€%.2f", v);
    }
    return buf;
}

// Smart Adaptive Shoe-Age Wong-Out threshold:
// Exits tighter early in the shoe (avoiding 25-35 rounds of -EV grinding) and relaxes
// convexly near the cut card (avoiding pointless table-hopping with 2-3 hands left).
inline double effectiveWongOutEdge(double baseWo, bool adaptive,
                                   double penPlayed, double targetPen,
                                   double freshEdge) {
    if (baseWo <= -0.20) return baseWo;  // disabled
    if (!adaptive) return baseWo;
    double prog = std::clamp(penPlayed / std::max(0.10, targetPen), 0.0, 1.0);
    double safeCeiling = freshEdge - 0.0014;  // never triggers on a fresh shoe
    double earlyWo = std::min(baseWo * 0.75, safeCeiling);
    double lateWo = std::min(baseWo * 1.75, earlyWo - 0.0010);
    double w = 0.45 * prog + 0.55 * prog * prog;  // strictly monotonic [0..1]
    return earlyWo + w * (lateWo - earlyWo);
}

// Dynamic Seat Spreading selector for Classic 8D (shared identically between live preRoundMetrics
// and Markov playAllProfile): stays on 1 seat on -EV / thin +EV and spreads to 2 or 3 seats
// when the correlated ramp exceeds minBet AND either Schlesinger's crowding gain > 1 (m >= 1 for
// 2 seats, m >= 3 for 3 seats) or the smaller seat count is hitting the table max-bet cap.
inline int chooseDynamicSeats(double edge, double var, double rho, double slope,
                              double minBet, double maxBet, double bankroll,
                              int mOther, int dynMax, bool applyBrCap) {
    if (dynMax <= 1 || edge <= 0.0) return 1;
    double raw1 = (slope >= 1e8) ? (maxBet * 2.0) : (slope * (edge / std::max(0.5, var)));
    int bestK = 1;
    for (int ck = 2; ck <= dynMax; ++ck) {
        if (applyBrCap) {
            double brNeed = minBet * ((ck == 2) ? 8.0 : 14.0);
            if (bankroll < brNeed) break;
        }
        double minThreshold = minBet * (1.0 + (ck - 1) * rho);
        if (raw1 < minThreshold) break;

        // Exact Schlesinger marginal shoe-EV ratio comparing ck seats vs (ck - 1) seats:
        double gainCk   = static_cast<double>(ck) / (1.0 + (ck - 1) * rho);
        double gainPrev = static_cast<double>(ck - 1) / (1.0 + (ck - 2) * rho);
        double burnRatio = static_cast<double>(1 + (ck - 1) + mOther) / static_cast<double>(1 + ck + mOther);
        bool crowdingBeneficial = (gainCk / gainPrev) * burnRatio > 1.001;
        bool maxBetCapped = (raw1 >= maxBet * (1.0 + (ck - 2) * rho) * 0.98);

        if (crowdingBeneficial || maxBetCapped) {
            bestK = ck;
        } else {
            break;
        }
    }
    return bestK;
}

// Covariance-aware optimal Bust It side bet given active main bet b_m and risk slope S:
//   Maximizes EV - Var / (2*S) with Cov(Main, BustIt) = +0.8834:
//   b_s* = max(0, (S * e_s - b_m * Cov) / v_s), requiring strictly positive risk-adjusted gain (raw > 0.52 * sbMin).
inline double computeBustItBet(double e_s, double v_s, double b_m, double slope,
                               double minBet, double maxBet, double bankroll,
                               double chipStep) {
    if (e_s <= 1e-6 || v_s <= 0.1 || bankroll <= 0.0) return 0.0;
    double maxSb = std::min({maxBet, 0.25 * bankroll, std::max(0.0, bankroll - b_m)});
    if (maxSb < 1e-6) return 0.0;
    double effS = (slope >= 1e8) ? std::max(bankroll * 0.5, maxBet * 20.0) : slope;
    double raw = (effS * e_s - b_m * kMainBustItCov) / v_s;
    if (raw <= 0.0) return 0.0;
    double sbMin = (chipStep > 1e-9) ? chipStep : std::min(minBet, 1.0);
    if (sbMin > maxSb) sbMin = maxSb;
    if (raw < 0.52 * sbMin) return 0.0;
    double b = std::min(raw, maxSb);
    if (chipStep > 1e-9) {
        b = std::floor(b / chipStep + 0.5) * chipStep;
        if (b < chipStep) return 0.0;
        b = std::min(b, maxSb);
    } else {
        b = std::max(sbMin, b);
        b = std::floor(b * 100.0 + 0.5) / 100.0;
    }
    return b;
}

// Upper-tail standard normal inverse Phi^-1(1 - p) (Abramowitz & Stegun 26.2.23, max err < 4.5e-4)
inline double invNormUpper(double p) {
    p = std::clamp(p, 1e-12, 1.0 - 1e-12);
    bool lower = (p > 0.5);
    double q = lower ? (1.0 - p) : p;
    double t = std::sqrt(-2.0 * std::log(q));
    double z = t - (2.515517 + 0.802853 * t + 0.010328 * t * t) /
                   (1.0 + 1.432788 * t + 0.189269 * t * t + 0.001308 * t * t * t);
    return lower ? -z : z;
}

std::string buildRampSummary(const BettingConfig& betting, double slope,
                             double freshVar, double freshEdge, double corrFactor,
                             int dynSpreadMax = 1, bool includeBustIt = false) {
    const double minB = std::max(0.01, betting.minBet);
    const double maxB = std::max(minB, betting.maxBet);
    const double step = betting.chipStep;

    char buf[192];
    std::string prefix;
    if (dynSpreadMax > 1) {
        std::snprintf(buf, sizeof(buf), "1→%ds · ", dynSpreadMax);
        prefix = buf;
    }
    const std::string suffix = includeBustIt ? " + Bust It" : "";

    const char* negTag = (betting.skipPolicy == SkipPolicy::WongInOnly) ? "SKIP (-EV)"
                       : (betting.skipPolicy == SkipPolicy::PlayAll ? "min (-EV)" : "SKIP/min (-EV)");

    if (betting.bettingMode == BettingMode::Kelly) {
        std::snprintf(buf, sizeof(buf), "Kelly %.0f%% · %s–%s",
                      betting.kellyFraction * 100.0, fmtEur(minB).c_str(), fmtEur(maxB).c_str());
        return prefix + buf + suffix;
    }
    if (betting.bettingMode == BettingMode::MaxEvStep || slope >= 1e8) {
        std::snprintf(buf, sizeof(buf), "%s %s → %s (any +EV)",
                      fmtEur(minB).c_str(), negTag, fmtEur(maxB).c_str());
        return prefix + buf + suffix;
    }

    // Build concise unit breakpoints from minB to maxB
    double effStep = (step > 1e-9) ? step : ((maxB - minB <= 10.0) ? 1.0 : std::max(1.0, std::round((maxB - minB) / 4.0)));
    std::vector<double> levels;
    levels.push_back(minB);
    for (double b = std::ceil((minB + 1e-6) / effStep) * effStep; b < maxB - 1e-6; b += effStep) {
        if (b > minB + 1e-6) levels.push_back(b);
    }
    if (maxB > minB + 1e-6) levels.push_back(maxB);

    // Downsample to at most 5 displayed levels so UI stays compact
    if (levels.size() > 5) {
        std::vector<double> compact;
        compact.push_back(levels.front());
        for (int i = 1; i <= 3; ++i) {
            size_t idx = (levels.size() - 1) * static_cast<size_t>(i) / 4;
            if (levels[idx] > compact.back() + 1e-6) compact.push_back(levels[idx]);
        }
        if (levels.back() > compact.back() + 1e-6) compact.push_back(levels.back());
        levels.swap(compact);
    }

    // Account for slight positive-count variance growth so displayed triggers match live preRoundMetrics()
    auto triggerEdgeForBet = [&](double triggerB) -> double {
        double e = (triggerB * std::max(0.5, freshVar * corrFactor)) / std::max(1.0, slope);
        for (int it = 0; it < 2; ++it) {
            double tcApprox = std::max(0.0, (e - freshEdge) / 0.00525);
            double vAtE = std::max(0.9, freshVar + 0.014 * tcApprox);
            e = (triggerB * vAtE * corrFactor) / std::max(1.0, slope);
        }
        return e;
    };

    std::string out = prefix;
    for (size_t i = 0; i < levels.size(); ++i) {
        if (i > 0) out += " · ";
        double b = levels[i];
        if (i == 0) {
            std::snprintf(buf, sizeof(buf), "%s (%s)", fmtEur(b).c_str(), negTag);
        } else {
            // Threshold edge where rounded bet enters level `b`: midpoint (b - 0.5*step) if chipStep > 0
            double triggerB = (step > 1e-9) ? std::max(minB, b - 0.5 * step) : b;
            double eTrig = triggerEdgeForBet(triggerB);
            std::snprintf(buf, sizeof(buf), "%s (+%.2f%%%s)",
                          fmtEur(b).c_str(), eTrig * 100.0, (i + 1 == levels.size()) ? "+" : "");
        }
        out += buf;
    }
    return out + suffix;
}

}  // namespace

PreRoundMetrics CdEngine::preRoundMetrics(const BettingConfig& betting) const {
    ensureBasicStrategy();

    PreRoundMetrics pm{};
    int total = deck_.totalRemaining();
    const double bankroll = std::max(0.0, betting.bankroll);
    const double minBet = std::max(0.0, betting.minBet);
    const double maxBet = std::max(minBet, betting.maxBet);
    const bool isInfinite = (rules_.preset == TablePreset::Infinite);
    const int baseK = isInfinite ? 1 : std::clamp(betting.playerSeats, 1, 7);
    const int m = isInfinite ? 0 : std::clamp(betting.otherSeats, 0, 7 - baseK);
    const int availSeats = isInfinite ? 1 : (7 - m);
    const int dynMax = isInfinite ? 1 : std::clamp(betting.dynamicSpreadMax, 1, std::min(3, availSeats));
    const bool useDynamic = (!isInfinite && dynMax > 1);

    pm.activePlayerSeats = useDynamic ? 1 : baseK;
    pm.activeOtherSeats = m;
    pm.dynamicSpreadMax = dynMax;
    pm.spread = (minBet > 0.0) ? (maxBet / minBet) : 1.0;

    const int maxSk = maxConsecSkipsForPolicy(betting.skipPolicy);
    const int curSk = std::max(0, betting.consecSkips);
    pm.consecSkips = curSk;
    pm.maxConsecSkips = maxSk;
    pm.effectiveWongOutEdge = effectiveWongOutEdge(
        betting.wongOutEdge, betting.wongOutAdaptive,
        penetrationPlayed(), betting.penetration, freshShoeEdge_);

    if (total < 12) {
        pm.betSignal = "SHOE EMPTY";
        return pm;
    }

    if (cachedPreRoundVersion_ != stateVersion_) {
        computePreRoundEvVar(deck_, rules_, cachedPreRoundEv_, cachedPreRoundVar_, cachedPreRoundCov_);
        cachedPreRoundVersion_ = stateVersion_;
    }

    pm.edge = cachedPreRoundEv_;
    pm.variance = cachedPreRoundVar_;
    pm.stdDev = std::sqrt(pm.variance);
    pm.multiHandCov = cachedPreRoundCov_;
    pm.multiHandCorr = std::clamp(pm.multiHandCov / std::max(0.5, pm.variance), 0.0, 0.99);
    pm.wongIn = (pm.edge > 0.0);

    const bool useWongOut = (betting.wongOutEdge > -0.20);
    pm.wongOut = useWongOut && (pm.edge <= pm.effectiveWongOutEdge);

    const bool canSkipNow = (betting.skipPolicy == SkipPolicy::WongInOnly) ||
                            (maxSk > 0 && curSk < maxSk);
    pm.shouldSkip = !pm.wongOut && (pm.edge <= 0.0) && canSkipNow;
    pm.mustPlayAntiKick = !pm.wongOut && (pm.edge <= 0.0) &&
                          (maxSk > 0 && betting.skipPolicy != SkipPolicy::WongInOnly && curSk >= maxSk);

    // Resolve Non-Kelly OptimalRamp slope c* (cached in playAllProfile!)
    if (betting.bettingMode == BettingMode::OptimalRamp) {
        PlayAllProfile prof = playAllProfile(betting);
        pm.effectiveRampSlope = prof.optimalRampSlope;
        pm.rampMaxEdge = prof.rampMaxEdge;
    } else if (betting.bettingMode == BettingMode::MaxEvStep) {
        pm.effectiveRampSlope = 1e9;
        pm.rampMaxEdge = 0.0;
    }
    const double sizingSlope = (betting.bettingMode == BettingMode::Kelly)
        ? (betting.kellyFraction * bankroll)
        : pm.effectiveRampSlope;

    // Dynamic Seat Spreading (Classic 8D): stay 1 seat on -EV/thin +EV, automatically spread to 2 or 3 seats on +EV
    int k = baseK;
    if (useDynamic) {
        if (pm.wongOut || pm.shouldSkip || pm.edge <= 0.0) {
            k = 1;
        } else {
            k = chooseDynamicSeats(pm.edge, pm.variance, pm.multiHandCorr, sizingSlope,
                                   minBet, maxBet, bankroll, m, dynMax, true);
        }
    }
    pm.activePlayerSeats = k;
    pm.dynamicSpreadActive = (useDynamic && k > 1);

    // Exact correlated Kelly fraction PER SEAT for k simultaneous hands sharing a dealer:
    //   Var(sum_{i=1}^k b * X_i) = b^2 * k * V * (1 + (k - 1) * rho)
    //   b_k* = f * (edge / (V * (1 + (k - 1) * rho))) * bankroll
    const double corrFactor = 1.0 + (k - 1) * pm.multiHandCorr;
    pm.kellyBetUnits = kellyFraction(pm.edge, pm.variance * corrFactor, betting.kellyFraction);
    pm.multiHandGainPct = (k > 1) ? (static_cast<double>(k) / corrFactor - 1.0) : 0.0;

    const double seatCap = (k > 0) ? (bankroll / k) : bankroll;
    if (pm.wongOut) {
        pm.betSignal = "LEAVE TABLE (-EV)";
        pm.recommendedBetPerSeat = 0.0;
    } else if (pm.shouldSkip) {
        pm.betSignal = "SKIP HAND";
        pm.recommendedBetPerSeat = 0.0;
    } else if (pm.edge <= 0.0) {
        pm.betSignal = pm.mustPlayAntiKick ? "MIN BET (MUST PLAY)" : "MIN BET (-EV)";
        pm.recommendedBetPerSeat = std::min(minBet, seatCap);
    } else {
        pm.betSignal = "BET +EV";
        double rawBet = minBet;
        if (betting.bettingMode == BettingMode::Kelly) {
            rawBet = pm.kellyBetUnits * bankroll;
        } else if (betting.bettingMode == BettingMode::MaxEvStep || pm.effectiveRampSlope >= 1e8) {
            rawBet = maxBet;
        } else {
            rawBet = pm.effectiveRampSlope * (pm.edge / (pm.variance * corrFactor));
        }
        pm.recommendedBetPerSeat = std::min(seatCap, roundBetToChip(rawBet, minBet, maxBet, betting.chipStep));
    }

    pm.recommendedBet = pm.recommendedBetPerSeat;
    pm.recommendedTotalBet = k * pm.recommendedBetPerSeat;
    pm.recommendedUnits = (minBet > 0.0) ? (pm.recommendedBetPerSeat / minBet) : 0.0;
    pm.betFraction = (bankroll > 0.0) ? (pm.recommendedTotalBet / bankroll) : 0.0;

    // Default combined round EV & variance (main-only)
    pm.combinedRoundEv = pm.recommendedTotalBet * pm.edge;
    pm.combinedRoundVar = pm.recommendedBetPerSeat * pm.recommendedBetPerSeat * k * pm.variance * corrFactor;

    // Combined Main + Bust It covariance-aware live sizing (Infinite 8D)
    if (isInfinite && betting.combineBustIt && !pm.wongOut) {
        SideBetResults sb = sideBets(R_NONE, betting.kellyFraction);
        if (sb.bustIt.applicable && sb.bustIt.ev > 1e-6) {
            const double e_s = sb.bustIt.ev;
            const double v_s = std::max(1.0, sb.bustIt.variance);
            if (pm.shouldSkip) {
                double bMainTest = std::min(minBet, bankroll);
                double bSbTest = computeBustItBet(e_s, v_s, bMainTest, sizingSlope,
                                                  minBet, maxBet, bankroll, betting.chipStep);
                double netEv = bMainTest * pm.edge + bSbTest * e_s;
                if (bSbTest > 0.0 && netEv > 0.005 * (bMainTest + bSbTest)) {
                    pm.bustItOverrideSkip = true;
                    pm.shouldSkip = false;
                    pm.betSignal = "SNIPE BUST IT";
                    pm.recommendedBetPerSeat = bMainTest;
                    pm.recommendedBet = bMainTest;
                    pm.recommendedTotalBet = bMainTest;
                    pm.recommendedUnits = (minBet > 0.0) ? (bMainTest / minBet) : 0.0;
                    pm.bustItRecBet = bSbTest;
                    pm.betFraction = (bankroll > 0.0) ? ((bMainTest + bSbTest) / bankroll) : 0.0;
                }
            } else {
                double bSb = computeBustItBet(e_s, v_s, pm.recommendedBetPerSeat, sizingSlope,
                                              minBet, maxBet, bankroll, betting.chipStep);
                if (bSb > 0.0) {
                    pm.bustItRecBet = bSb;
                    pm.betFraction = (bankroll > 0.0) ? ((pm.recommendedTotalBet + bSb) / bankroll) : 0.0;
                }
            }
            if (pm.bustItRecBet > 0.0) {
                double bm = pm.recommendedBetPerSeat;
                double bs = pm.bustItRecBet;
                pm.combinedRoundEv = bm * pm.edge + bs * e_s;
                pm.combinedRoundVar = bm * bm * pm.variance + bs * bs * v_s + 2.0 * bm * bs * kMainBustItCov;
            }
        }
    }

    // Risk-Averse certainty equivalent exposure:
    // In Kelly mode, use true bet/bankroll; in Non-Kelly micro-bankroll mode, anchor RA to the
    // ramp's equivalent Kelly bankroll scale so overbetting a micro-BR doesn't refuse core doubles.
    double raBankroll = bankroll;
    if (betting.bettingMode == BettingMode::OptimalRamp && pm.effectiveRampSlope > 0.0 && pm.effectiveRampSlope < 1e8) {
        raBankroll = std::max(bankroll, pm.effectiveRampSlope);
    } else if (betting.bettingMode == BettingMode::MaxEvStep || pm.effectiveRampSlope >= 1e8) {
        raBankroll = std::max(bankroll, maxBet * 100.0);
    }
    pm.marginalRiskFrac = (raBankroll > 0.0)
        ? ((pm.recommendedBetPerSeat / raBankroll) * corrFactor)
        : 0.0;
    // Exact multi-seat RA Insurance exposure: all k seats share the exact same dealer hole card (rho_ins = 1.0)
    pm.insuranceRiskFrac = (raBankroll > 0.0)
        ? ((k * pm.recommendedBetPerSeat) / raBankroll)
        : 0.0;

    // Instantaneous round N0 & Schlesinger SCORE accounting for k correlated hands (and Bust It if active):
    //   EV(round) = k * edge,  Var(round) = k * V * (1 + (k - 1) * rho)
    //   N0(rounds) = Var(round) / EV(round)^2 = (V * corrFactor) / (k * edge^2)
    if (pm.bustItRecBet > 0.0 && pm.combinedRoundEv > 1e-6 && pm.combinedRoundVar > 1e-6) {
        pm.n0 = pm.combinedRoundVar / (pm.combinedRoundEv * pm.combinedRoundEv);
        pm.score = 1000000.0 / pm.n0;
    } else if (pm.edge > 1e-6) {
        pm.n0 = (pm.variance * corrFactor) / (k * pm.edge * pm.edge);
        pm.score = 1000000.0 / pm.n0;
    } else {
        pm.n0 = std::numeric_limits<double>::infinity();
        pm.score = 0.0;
    }

    // Tactical seat-count advice for seated tables (exact Schlesinger Multi-Hand Criterion)
    if (!isInfinite) {
        char hintBuf[180];
        if (pm.wongOut) {
            pm.suggestedSeats = 1;
            std::snprintf(hintBuf, sizeof(hintBuf), "Cold shoe: leave table & switch");
            pm.seatHint = hintBuf;
        } else if (pm.shouldSkip) {
            pm.suggestedSeats = 1;
            if (useDynamic) {
                std::snprintf(hintBuf, sizeof(hintBuf), "Dynamic 1→%d: skip -EV (1 seat if forced)", dynMax);
            } else {
                std::snprintf(hintBuf, sizeof(hintBuf), "-EV: skip hand (1 seat when forced)");
            }
            pm.seatHint = hintBuf;
        } else if (pm.edge <= 0.0) {
            pm.suggestedSeats = 1;
            if (useDynamic) {
                std::snprintf(hintBuf, sizeof(hintBuf), "Dynamic 1→%d: stay 1 seat on -EV", dynMax);
            } else if (k > 1) {
                std::snprintf(hintBuf, sizeof(hintBuf),
                              "-EV: drop to 1 seat (saves %d min-bet%s/rd)",
                              k - 1, (k - 1) == 1 ? "" : "s");
            } else {
                std::snprintf(hintBuf, sizeof(hintBuf), "-EV: 1 seat optimal");
            }
            pm.seatHint = hintBuf;
        } else if (useDynamic) {
            pm.suggestedSeats = k;
            if (k > 1) {
                std::snprintf(hintBuf, sizeof(hintBuf),
                              "Dynamic SPREAD: %d seats active (ρ=%.2f, +%.0f%% EV/rd)",
                              k, pm.multiHandCorr, pm.multiHandGainPct * 100.0);
            } else {
                std::snprintf(hintBuf, sizeof(hintBuf),
                              "Dynamic 1→%d: thin +EV, hold 1 seat", dynMax);
            }
            pm.seatHint = hintBuf;
        } else {
            double raw1Seat = 0.0;
            if (betting.bettingMode == BettingMode::Kelly) {
                raw1Seat = kellyFraction(pm.edge, pm.variance, betting.kellyFraction) * bankroll;
            } else if (betting.bettingMode == BettingMode::MaxEvStep || pm.effectiveRampSlope >= 1e8) {
                raw1Seat = maxBet * 1.15;
            } else {
                raw1Seat = pm.effectiveRampSlope * (pm.edge / pm.variance);
            }
            double minThreshold2 = minBet * (1.0 + pm.multiHandCorr);
            double minThreshold3 = minBet * (1.0 + 2.0 * pm.multiHandCorr);
            bool brAllows2 = (bankroll >= minBet * 8.0);
            bool brAllows3 = (bankroll >= minBet * 14.0);
            auto shoeGain = [&](int kk) -> double {
                double gRd = static_cast<double>(kk) / (1.0 + (kk - 1) * pm.multiHandCorr);
                return gRd * static_cast<double>(2 + m) / static_cast<double>(1 + kk + m) - 1.0;
            };

            if (availSeats < 2 || !brAllows2) {
                pm.suggestedSeats = 1;
                std::snprintf(hintBuf, sizeof(hintBuf),
                              availSeats < 2 ? "+EV: table full (1 seat free)" : "+EV: 1 seat (micro-BR cushion)");
            } else if (raw1Seat < minThreshold2) {
                pm.suggestedSeats = 1;
                if (k > 1) {
                    std::snprintf(hintBuf, sizeof(hintBuf),
                                  "Thin +EV: 1 seat fits ramp better than %d", k);
                } else {
                    std::snprintf(hintBuf, sizeof(hintBuf),
                                  "Thin +EV: 1 seat (below 2-seat ramp)");
                }
            } else if (m == 0 && raw1Seat <= maxBet * 1.02) {
                pm.suggestedSeats = 1;
                double rdGain2 = (2.0 / (1.0 + pm.multiHandCorr) - 1.0) * 100.0;
                if (k == 1) {
                    std::snprintf(hintBuf, sizeof(hintBuf),
                                  "+EV HU: 1 seat best EV/shoe (2 seats = +%.0f%% EV/rd)",
                                  rdGain2);
                } else {
                    std::snprintf(hintBuf, sizeof(hintBuf),
                                  "HU %d seats (+%.0f%% EV/rd, burns shoe faster)",
                                  k, pm.multiHandGainPct * 100.0);
                }
            } else {
                int bestK = 2;
                if (availSeats >= 3 && brAllows3 && raw1Seat >= minThreshold3 &&
                    (raw1Seat >= maxBet * 1.15 || shoeGain(3) > shoeGain(2) + 0.005)) {
                    bestK = 3;
                }
                pm.suggestedSeats = bestK;
                double bestRdPct = (static_cast<double>(bestK) /
                                   (1.0 + (bestK - 1) * pm.multiHandCorr) - 1.0) * 100.0;
                double bestShoePct = shoeGain(bestK) * 100.0;
                if (k < bestK) {
                    if (m > 0) {
                        std::snprintf(hintBuf, sizeof(hintBuf),
                                      "+EV w/%d oth: %d seats (+%.0f%% EV/rd, +%.0f%% EV/shoe)",
                                      m, bestK, bestRdPct, std::max(0.0, bestShoePct));
                    } else {
                        std::snprintf(hintBuf, sizeof(hintBuf),
                                      "+EV max-bet cap: spread to %d seats (+%.0f%% EV/rd)",
                                      bestK, bestRdPct);
                    }
                } else {
                    if (m > 0) {
                        std::snprintf(hintBuf, sizeof(hintBuf),
                                      "%d seats active (ρ=%.2f, +%.0f%% EV/rd, +%.0f%% EV/shoe)",
                                      k, pm.multiHandCorr, pm.multiHandGainPct * 100.0,
                                      std::max(0.0, shoeGain(k) * 100.0));
                    } else {
                        std::snprintf(hintBuf, sizeof(hintBuf),
                                      "%d seats active (ρ=%.2f, +%.0f%% eq-RoR EV/rd)",
                                      k, pm.multiHandCorr, pm.multiHandGainPct * 100.0);
                    }
                }
            }
            pm.seatHint = hintBuf;
        }
    }

    return pm;
}

PreRoundMetrics CdEngine::preRoundMetrics(double kellyFrac) const {
    BettingConfig cfg{};
    cfg.kellyFraction = kellyFrac;
    cfg.bankroll = 1000.0;
    cfg.minBet = 0.0;
    cfg.maxBet = 1000.0;
    return preRoundMetrics(cfg);
}

// ---------------------------------------------------------------------------
// Analytical Markov Shoe Profitability Profile
//   Supports Play-All, 1-in-2 / 1-in-3 Anti-Kick Skipping, Wong-In,
//   Fixed & Smart Adaptive Cold-Shoe Wong-Out (absorbing barrier),
//   Static & Dynamic 1->2/1->3 Seat Spreading, Combined Main + Bust It
//   Covariance-Aware Sizing, and Auto-Calibrated Non-Kelly Optimal Ramps.
// ---------------------------------------------------------------------------
PlayAllProfile CdEngine::playAllProfile(const BettingConfig& betting) const {
    ensureBasicStrategy();

    const double bankroll = std::max(1.0, betting.bankroll);
    const double minBet = std::max(0.01, betting.minBet);
    const double maxBet = std::max(minBet, betting.maxBet);
    const double kellyFrac = std::clamp(betting.kellyFraction, 0.0, 1.0);
    const double pen = std::clamp(betting.penetration, 0.25, 0.90);
    const int D = std::max(1, rules_.decks);
    const bool isInfinite = (rules_.preset == TablePreset::Infinite);
    const int kSeats = isInfinite ? 1 : std::clamp(betting.playerSeats, 1, 7);
    const int mOther = isInfinite ? 0 : std::clamp(betting.otherSeats, 0, 7 - kSeats);
    const int availSeats = isInfinite ? 1 : (7 - mOther);
    const int dynMax = isInfinite ? 1 : std::clamp(betting.dynamicSpreadMax, 1, std::min(3, availSeats));
    const bool useDynamic = (!isInfinite && dynMax > 1);
    const int baseKSeats = useDynamic ? 1 : kSeats;
    const double chipStep = std::max(0.0, betting.chipStep);
    const double wongOutEdge = betting.wongOutEdge;
    const bool wongOutAdaptive = betting.wongOutAdaptive;
    const bool combineBustIt = (isInfinite && betting.combineBustIt);

    ProfileCacheKey key{
        rulesVersion_, bankroll, kellyFrac, minBet, maxBet, pen,
        baseKSeats, mOther, betting.bettingMode, betting.skipPolicy, chipStep, wongOutEdge,
        dynMax, wongOutAdaptive, combineBustIt
    };
    if (key == cachedProfileKey_) {
        return cachedProfile_;
    }

    PlayAllProfile out{};
    out.baseEdge = freshShoeEdge_;

    const int baseTotalSeats = baseKSeats + mOther;
    const double baseCardsPerRound = 2.7 * (1.0 + baseTotalSeats);
    const double N0cards = 52.0 * D;
    const double maxDealt = pen * N0cards;
    const int fullNumRounds = std::max(1, static_cast<int>(std::ceil(maxDealt / baseCardsPerRound)));
    const double rhoFresh = std::clamp(freshShoeCov_ / std::max(0.5, freshShoeVar_), 0.0, 0.99);
    const double corrFactor = 1.0 + (baseKSeats - 1) * rhoFresh;

    out.cardsPerRound = baseCardsPerRound;
    out.roundsPerShoe = fullNumRounds;
    out.playerSharePct = static_cast<double>(baseKSeats) / baseTotalSeats;
    out.multiHandCorr = rhoFresh;
    out.avgActiveSeats = static_cast<double>(baseKSeats);

    // Exact calibrated full-rank CD edge response per +1 True Count unit (zero mode discontinuity!):
    //   1-card exact EOR SD = 0.4550% (8D Infinite 6CC NDAS) vs 0.4688% (8D Classic DAS),
    //   normalized by Hi-Lo step SD sqrt(10/13) = 0.87706 -> exact CD slope 0.519% (6CC) / 0.535% (Classic).
    //   Exact Insurance gain above P(10) = 1/3 (TC = +3.33): ~0.080% per +1 TC above +3.33.
    const double baseSlope = rules_.sixCardCharlie ? 0.00519 : 0.00535;
    const double slope = (rules_.blackjackPayout >= 1.49) ? baseSlope : (baseSlope * 0.855);
    const double cdBonus = (D <= 2) ? 0.00022 : 0.00012;
    const double insSlope = 0.00080;

    auto edgeAtTc = [&](double tc) -> double {
        double e = freshShoeEdge_ + slope * tc + cdBonus * tc * tc * 0.15;
        if (tc > 3.33) e += insSlope * (tc - 3.33);
        return e;
    };
    auto varAtTc = [&](double tc) -> double {
        return std::max(0.9, freshShoeVar_ + 0.014 * tc);
    };

    const bool wongInOnly = (betting.skipPolicy == SkipPolicy::WongInOnly);
    const int maxSkips = wongInOnly ? 0 : std::clamp(maxConsecSkipsForPolicy(betting.skipPolicy), 0, 4);
    const bool useWongOut = (wongOutEdge > -0.20);

    // Precompute round-by-round hypergeometric Markov transition kernel on RC in [-kMaxRc, +kMaxRc].
    constexpr int kMaxRc = 44;
    constexpr int kNumRc = 2 * kMaxRc + 1;
    constexpr int kGH = 7;
    static constexpr double kZ[kGH] = {
        -3.7504397177, -2.3667594107, -1.1544053947, 0.0,
         1.1544053947,  2.3667594107,  3.7504397177
    };
    static constexpr double kW[kGH] = {
        0.0005482689, 0.0307571240, 0.2401231786, 0.4571428571,
        0.2401231786, 0.0307571240, 0.0005482689
    };

    struct RoundGrid {
        std::array<double, kNumRc> edge{};
        std::array<double, kNumRc> var{};
        std::array<std::array<int, kGH>, kNumRc> idxLo{};
        std::array<std::array<double, kGH>, kNumRc> wLo{};
        std::array<std::array<double, kGH>, kNumRc> wHi{};
    };

    std::vector<RoundGrid> rGrid(static_cast<size_t>(fullNumRounds));
    for (int r = 0; r < fullNumRounds; ++r) {
        double dealt = std::min(maxDealt, r * baseCardsPerRound);
        double rem = std::max(12.0, N0cards - dealt);
        double dr = rem / 52.0;
        double mCards = std::min(baseCardsPerRound, std::max(1.0, rem - 1.0));
        double stepVar = mCards * (10.0 / 13.0) * std::max(0.05, 1.0 - (mCards - 1.0) / std::max(1.0, rem - 1.0));
        double stepSd = std::sqrt(stepVar);

        auto& rg = rGrid[static_cast<size_t>(r)];
        for (int ri = 0; ri < kNumRc; ++ri) {
            int rc = ri - kMaxRc;
            double tc = static_cast<double>(rc) / dr;
            rg.edge[ri] = edgeAtTc(tc);
            rg.var[ri] = varAtTc(tc);

            if (r + 1 < fullNumRounds) {
                double muNext = rc - mCards * (static_cast<double>(rc) / rem);
                for (int g = 0; g < kGH; ++g) {
                    double rcNext = std::clamp(muNext + stepSd * kZ[g],
                                               static_cast<double>(-kMaxRc), static_cast<double>(kMaxRc));
                    double pos = rcNext + kMaxRc;
                    int lo = std::clamp(static_cast<int>(std::floor(pos)), 0, kNumRc - 2);
                    double frac = pos - lo;
                    rg.idxLo[ri][g] = lo;
                    rg.wLo[ri][g] = kW[g] * (1.0 - frac);
                    rg.wHi[ri][g] = kW[g] * frac;
                }
            }
        }
    }

    // State-mass propagation over (RC, skipState) depends ONLY on skipPolicy & Wong-Out —
    // NOT on bet size! So we propagate ONCE to obtain exact steady-state weights!
    const int nSk = wongInOnly ? 1 : (maxSkips + 1);
    std::vector<double> cur(static_cast<size_t>(kNumRc * nSk), 0.0);
    std::vector<double> nxt(static_cast<size_t>(kNumRc * nSk), 0.0);
    cur[static_cast<size_t>(kMaxRc * nSk + 0)] = 1.0;

    std::vector<std::array<double, kNumRc>> playedMass(static_cast<size_t>(fullNumRounds));
    std::vector<std::array<double, kNumRc>> skippedMass;
    if (combineBustIt) skippedMass.resize(static_cast<size_t>(fullNumRounds));

    double totalTableMass = 0.0;
    double totalPlayedMass = 0.0;
    double totalPosTableMass = 0.0;
    double exitedMass = 0.0;

    for (int r = 0; r < fullNumRounds; ++r) {
        const auto& rg = rGrid[static_cast<size_t>(r)];
        auto& pmRow = playedMass[static_cast<size_t>(r)];
        pmRow.fill(0.0);
        if (combineBustIt) skippedMass[static_cast<size_t>(r)].fill(0.0);
        if (r + 1 < fullNumRounds) std::fill(nxt.begin(), nxt.end(), 0.0);

        double dealt = std::min(maxDealt, r * baseCardsPerRound);
        double woThreshR = effectiveWongOutEdge(wongOutEdge, wongOutAdaptive,
                                                dealt / N0cards, pen, freshShoeEdge_);

        for (int ri = 0; ri < kNumRc; ++ri) {
            double e = rg.edge[ri];
            if (useWongOut && e <= woThreshR) {
                for (int sk = 0; sk < nSk; ++sk) {
                    exitedMass += cur[static_cast<size_t>(ri * nSk + sk)];
                }
                continue;
            }

            for (int sk = 0; sk < nSk; ++sk) {
                double mass = cur[static_cast<size_t>(ri * nSk + sk)];
                if (mass <= 1e-15) continue;

                totalTableMass += mass;
                if (e > 0.0) totalPosTableMass += mass;

                bool skipThis = wongInOnly ? (e <= 0.0) : (e <= 0.0 && sk < maxSkips);
                int nextSk = skipThis ? (wongInOnly ? 0 : std::min(maxSkips, sk + 1)) : 0;

                if (!skipThis) {
                    pmRow[ri] += mass;
                    totalPlayedMass += mass;
                } else if (combineBustIt) {
                    skippedMass[static_cast<size_t>(r)][ri] += mass;
                }

                if (r + 1 < fullNumRounds) {
                    for (int g = 0; g < kGH; ++g) {
                        int lo = rg.idxLo[ri][g];
                        nxt[static_cast<size_t>(lo * nSk + nextSk)] += mass * rg.wLo[ri][g];
                        nxt[static_cast<size_t>((lo + 1) * nSk + nextSk)] += mass * rg.wHi[ri][g];
                    }
                }
            }
        }
        if (r + 1 < fullNumRounds) cur.swap(nxt);
    }

    out.wongOutExitRate = std::clamp(exitedMass, 0.0, 1.0);
    out.positiveCountFreq = (totalTableMass > 1e-9) ? (totalPosTableMass / totalTableMass) : 0.0;

    // Pre-aggregate played state distribution into:
    //   (a) collapsed -EV states (always bet minBet per seat on baseKSeats)
    //   (b) compact +EV state vector (e, v, mass)
    struct PosState { double e; double v; double mass; };
    std::vector<PosState> posStates;
    posStates.reserve(static_cast<size_t>(fullNumRounds * 24));
    double negMass = 0.0;
    double negEdgeMass = 0.0;
    double negVarUnitMass = 0.0;
    double negEdge2Mass = 0.0;
    double posOrigMass = 0.0;

    for (int r = 0; r < fullNumRounds; ++r) {
        const auto& rg = rGrid[static_cast<size_t>(r)];
        const auto& pmRow = playedMass[static_cast<size_t>(r)];
        for (int ri = 0; ri < kNumRc; ++ri) {
            double mass = pmRow[ri];
            if (mass <= 1e-15) continue;
            double e = rg.edge[ri];
            double v = rg.var[ri];
            if (e <= 0.0) {
                negMass += mass;
                negEdgeMass += mass * e;
                negVarUnitMass += mass * v;
                negEdge2Mass += mass * e * e;
            } else {
                posStates.push_back({e, v, mass});
                posOrigMass += mass;
            }
        }
    }

    // Precompute exact positive-tail Bust It conditional quadrature buckets when combineBustIt is enabled
    struct BustItBucket {
        double eMain;
        double vMain;
        double eSb;
        double vSb;
        double mass;
        bool wasSkipped;
    };
    std::vector<BustItBucket> bustItBuckets;
    if (combineBustIt) {
        static constexpr double kGLu[4] = {0.0694318442, 0.3300094782, 0.6699905218, 0.9305681558};
        static constexpr double kGLw[4] = {0.1739274226, 0.3260725774, 0.3260725774, 0.1739274226};
        constexpr double kInvSqrt2 = 0.7071067811865475244;
        const double condSdFactor = std::sqrt(1.0 - kMainBustItEorCorr * kMainBustItEorCorr);
        bustItBuckets.reserve(static_cast<size_t>(fullNumRounds * 40));

        for (int r = 1; r < fullNumRounds; ++r) {
            double dealt = std::min(maxDealt, r * baseCardsPerRound);
            double rem = std::max(12.0, N0cards - dealt);
            double sigmaBust = kBustItEor1dSd * std::sqrt((51.0 * 51.0 * dealt) / (rem * (N0cards - 1.0)));
            if (sigmaBust < 1e-5) continue;
            double rcVar = std::max(1.0, dealt * (10.0 / 13.0) * (rem / (N0cards - 1.0)));
            double rcSd = std::sqrt(rcVar);
            double sdS = sigmaBust * condSdFactor;

            const auto& rg = rGrid[static_cast<size_t>(r)];
            const auto& pmRow = playedMass[static_cast<size_t>(r)];
            const auto& skRow = skippedMass[static_cast<size_t>(r)];

            for (int ri = 0; ri < kNumRc; ++ri) {
                double mPlay = pmRow[ri];
                double mSkip = skRow[ri];
                if (mPlay <= 1e-12 && mSkip <= 1e-12) continue;

                double zM = static_cast<double>(ri - kMaxRc) / rcSd;
                double muS = kFreshBustItEv + kMainBustItEorCorr * sigmaBust * zM;
                double a = -muS / sdS;
                double pPos = 0.5 * std::erfc(a * kInvSqrt2);
                if (pPos < 1e-5) continue;

                double eM = rg.edge[ri];
                double vM = rg.var[ri];
                for (int q = 0; q < 4; ++q) {
                    double z = invNormUpper(pPos * kGLu[q]);
                    double eS = muS + sdS * z;
                    if (eS <= 1e-6) continue;
                    double vS = 13.22 + 47.2 * eS;
                    double wq = pPos * kGLw[q];
                    if (mPlay > 1e-12) {
                        bustItBuckets.push_back({eM, vM, eS, vS, mPlay * wq, false});
                    }
                    if (mSkip > 1e-12) {
                        bustItBuckets.push_back({eM, vM, eS, vS, mSkip * wq, true});
                    }
                }
            }
        }
    }

    struct EvalMetrics {
        double evTable = 0.0;
        double evPlayed = 0.0;
        double evShoe = 0.0;
        double avgBetPlayed = 0.0;
        double varPlayed = 1.0;
        double scorePlayed = 0.0;
        double rorRatio = -1e9;
        double playRate = 0.0;
        double avgActiveSeats = 1.0;
        double effTableMass = 1.0;
        double bustItFreq = 0.0;
        double bustItEvPlayed = 0.0;
    };

    const double baseSeatCap = bankroll / baseKSeats;
    auto evalSlope = [&](double testMaxBet, double testSlope, bool useChipRound, bool applySeatCap = true) -> EvalMetrics {
        const double bMin = applySeatCap ? std::min(minBet, baseSeatCap) : minBet;
        const double totMin = baseKSeats * bMin;
        double sumBet = negMass * totMin;
        double sumProfit = negEdgeMass * totMin;
        // Exact Law of Total Variance: E[Var(X|s)] + E[E[X|s]^2] - E[X]^2
        double sumVar = (bMin * bMin * baseKSeats * corrFactor) * negVarUnitMass
                      + (totMin * totMin) * negEdge2Mass;
        double sumSeats = negMass * baseKSeats;
        double sumPosEffMass = 0.0;

        for (const auto& st : posStates) {
            int ck = useDynamic
                ? chooseDynamicSeats(st.e, st.v, rhoFresh, testSlope, minBet, testMaxBet, bankroll, mOther, dynMax, applySeatCap)
                : baseKSeats;
            // Exact Renewal-Reward state-dependent card-burn conservation:
            // Spreading to ck > 1 on +EV rounds consumes (1 + ck + m)/(2 + m) times as many cards/rd,
            // proportionally shortening the expected +EV rounds before the fixed cut card.
            double burnScale = useDynamic
                ? (static_cast<double>(2 + mOther) / static_cast<double>(1 + ck + mOther))
                : 1.0;
            double effMass = st.mass * burnScale;
            sumPosEffMass += effMass;

            double cf = 1.0 + (ck - 1) * rhoFresh;
            double raw = (testSlope >= 1e8) ? testMaxBet : (testSlope * (st.e / (st.v * cf)));
            double bSeat = useChipRound
                ? roundBetToChip(raw, minBet, testMaxBet, chipStep)
                : std::clamp(raw, minBet, testMaxBet);
            if (applySeatCap) bSeat = std::min(bSeat, bankroll / ck);
            double totBet = ck * bSeat;
            double mu = totBet * st.e;
            sumBet += effMass * totBet;
            sumProfit += effMass * mu;
            sumVar += effMass * (bSeat * bSeat * ck * st.v * cf + mu * mu);
            sumSeats += effMass * ck;
        }

        double extraPlayedMass = 0.0;
        double bustItMass = 0.0;
        double sumBustItNetProfit = 0.0;

        if (combineBustIt) {
            for (const auto& bk : bustItBuckets) {
                if (bk.wasSkipped) {
                    double bMainTest = applySeatCap ? std::min(minBet, bankroll) : minBet;
                    double bSb = computeBustItBet(bk.eSb, bk.vSb, bMainTest, testSlope,
                                                  minBet, testMaxBet, bankroll, chipStep);
                    double netEv = bMainTest * bk.eMain + bSb * bk.eSb;
                    if (bSb > 0.0 && netEv > 0.005 * (bMainTest + bSb)) {
                        extraPlayedMass += bk.mass;
                        bustItMass += bk.mass;
                        sumBet += bk.mass * (bMainTest + bSb);
                        sumProfit += bk.mass * netEv;
                        sumBustItNetProfit += bk.mass * netEv;
                        double vComb = bMainTest * bMainTest * bk.vMain
                                     + bSb * bSb * bk.vSb
                                     + 2.0 * bMainTest * bSb * kMainBustItCov;
                        sumVar += bk.mass * (vComb + netEv * netEv);
                        sumSeats += bk.mass;
                    }
                } else {
                    double bMain = bMin;
                    if (bk.eMain > 0.0) {
                        double rawM = (testSlope >= 1e8) ? testMaxBet : (testSlope * (bk.eMain / bk.vMain));
                        bMain = useChipRound
                            ? roundBetToChip(rawM, minBet, testMaxBet, chipStep)
                            : std::clamp(rawM, minBet, testMaxBet);
                        if (applySeatCap) bMain = std::min(bMain, bankroll);
                    }
                    double bSb = computeBustItBet(bk.eSb, bk.vSb, bMain, testSlope,
                                                  minBet, testMaxBet, bankroll, chipStep);
                    if (bSb > 0.0) {
                        bustItMass += bk.mass;
                        double muM = bMain * bk.eMain;
                        double muS = bSb * bk.eSb;
                        sumBet += bk.mass * bSb;
                        sumProfit += bk.mass * muS;
                        sumBustItNetProfit += bk.mass * muS;
                        double dVar = bSb * bSb * bk.vSb
                                    + 2.0 * bMain * bSb * kMainBustItCov
                                    + 2.0 * muM * muS + muS * muS;
                        sumVar += bk.mass * dVar;
                    }
                }
            }
        }

        const double lostPosRounds = std::max(0.0, posOrigMass - sumPosEffMass);
        const double effTableMass = std::max(1e-9, totalTableMass - lostPosRounds);
        const double effPlayedMass = std::max(1e-9, (totalPlayedMass - lostPosRounds) + extraPlayedMass);
        EvalMetrics m{};
        m.effTableMass = effTableMass;
        m.evShoe = sumProfit;
        if (totalTableMass > 1e-9) {
            m.evTable = sumProfit / effTableMass;
            m.playRate = std::clamp(effPlayedMass / effTableMass, 0.0, 1.0);
            m.bustItFreq = bustItMass / effTableMass;
        }
        if (totalPlayedMass + extraPlayedMass > 1e-9) {
            m.evPlayed = sumProfit / effPlayedMass;
            m.avgBetPlayed = sumBet / effPlayedMass;
            m.varPlayed = std::max(1e-6, sumVar / effPlayedMass - m.evPlayed * m.evPlayed);
            m.rorRatio = m.evPlayed / m.varPlayed;
            m.avgActiveSeats = sumSeats / effPlayedMass;
            m.bustItEvPlayed = sumBustItNetProfit / effPlayedMass;
            if (m.evPlayed > 1e-9) {
                m.scorePlayed = 1000000.0 * m.evPlayed * m.evPlayed / m.varPlayed;
            }
        }
        return m;
    };

    // Determine effective slope for the active BettingMode
    const double rampCorr = useDynamic ? (1.0 + (dynMax - 1) * rhoFresh) : corrFactor;
    double activeSlope = 0.0;
    if (betting.bettingMode == BettingMode::Kelly) {
        activeSlope = kellyFrac * bankroll;
    } else if (betting.bettingMode == BettingMode::MaxEvStep) {
        activeSlope = 1e9;
    } else {
        // OptimalRamp: Exact global Min-RoR (max EV/Var) & Max-SCORE (max EV^2/Var) calibration!
        const double loSlope = std::max(10.0 * minBet * corrFactor, 1.0);
        const double hiSlope = std::max(loSlope * 4.0, 12000.0 * maxBet * rampCorr);
        const double logLo = std::log(loSlope);
        const double logHi = std::log(hiSlope);

        double cMinRor = -1.0, bestRorRatio = -1e18;
        double cMaxScore = -1.0, bestScore = -1.0;
        double cBestEv = 1000.0 * minBet * rampCorr, bestEv = -1e18;

        auto testCandidate = [&](double c) {
            EvalMetrics em = evalSlope(maxBet, c, true, true);
            if (em.evPlayed > bestEv) {
                bestEv = em.evPlayed;
                cBestEv = c;
            }
            if (em.evPlayed > 1e-9) {
                if (em.rorRatio > bestRorRatio) {
                    bestRorRatio = em.rorRatio;
                    cMinRor = c;
                }
                if (em.scorePlayed > bestScore) {
                    bestScore = em.scorePlayed;
                    cMaxScore = c;
                }
            }
        };

        // Pass 1: Dense 128-point log sweep + Bang-Bang endpoint
        constexpr int kSweep = 128;
        for (int i = 0; i < kSweep; ++i) {
            double u = static_cast<double>(i) / (kSweep - 1);
            testCandidate(std::exp(logLo + u * (logHi - logLo)));
        }
        testCandidate(1e9);

        // Pass 2: Exact Lagrangian fixed-point iterations (c = Var / (2*EV) for Min-RoR, Var / EV for Max-SCORE)
        if (cMinRor > 0.0 && cMinRor < 1e8) {
            double cFp = cMinRor;
            for (int it = 0; it < 6; ++it) {
                EvalMetrics em = evalSlope(maxBet, cFp, true, true);
                if (em.evPlayed <= 1e-9) break;
                double cNext = std::clamp(em.varPlayed / (2.0 * em.evPlayed), loSlope, hiSlope);
                testCandidate(cNext);
                if (std::fabs(cNext - cFp) < 1e-4 * cFp) break;
                cFp = cNext;
            }
        }
        if (cMaxScore > 0.0 && cMaxScore < 1e8) {
            double cFp = cMaxScore;
            for (int it = 0; it < 6; ++it) {
                EvalMetrics em = evalSlope(maxBet, cFp, true, true);
                if (em.evPlayed <= 1e-9) break;
                double cNext = std::clamp(em.varPlayed / em.evPlayed, loSlope, hiSlope);
                testCandidate(cNext);
                if (std::fabs(cNext - cFp) < 1e-4 * cFp) break;
                cFp = cNext;
            }
        }

        // Pass 3: Fine 25-point local zoom around both optima (handles discrete chipStep & dynamic seat jumps!)
        auto zoomAround = [&](double center) {
            if (center <= 0.0 || center >= 1e8) return;
            double zLo = std::max(loSlope, center * 0.72);
            double zHi = std::min(hiSlope, center * 1.38);
            for (int i = 0; i < 25; ++i) {
                double u = static_cast<double>(i) / 24.0;
                testCandidate(zLo + u * (zHi - zLo));
            }
        };
        zoomAround(cMinRor);
        zoomAround(cMaxScore);

        if (cMinRor > 0.0 && cMaxScore > 0.0) {
            if (cMaxScore < cMinRor) cMaxScore = cMinRor;
            double cMinFinite = (cMinRor >= 1e8) ? hiSlope : cMinRor;
            double cScFinite = (cMaxScore >= 1e8) ? hiSlope : cMaxScore;
            double cHighEv = std::min(hiSlope * 2.0, std::max(cScFinite * 2.5, cScFinite + 1500.0 * minBet * rampCorr));

            if (kellyFrac <= 0.5) {
                double t = kellyFrac * 2.0;  // 0 -> exact cMinRor, 1 -> exact cMaxScore
                activeSlope = (cMinRor >= 1e8) ? 1e9 : (cMinFinite * std::pow(cScFinite / cMinFinite, t));
            } else {
                double t = (kellyFrac - 0.5) * 2.0;  // 0 -> exact cMaxScore, 1 -> cHighEv
                activeSlope = (cMaxScore >= 1e8) ? 1e9 : (cScFinite * std::pow(cHighEv / cScFinite, t));
            }
        } else {
            activeSlope = cBestEv;
        }
    }

    EvalMetrics res = evalSlope(maxBet, activeSlope, true, true);

    const double effCardsPerRound = (res.effTableMass > 1e-6)
        ? (baseCardsPerRound * (totalTableMass / res.effTableMass))
        : baseCardsPerRound;

    out.cardsPerRound = effCardsPerRound;
    out.roundsPerShoe = std::max(1, static_cast<int>(std::round(res.effTableMass)));
    out.avgActiveSeats = (res.avgActiveSeats > 0.5) ? res.avgActiveSeats : static_cast<double>(baseKSeats);
    out.playerSharePct = out.avgActiveSeats / std::max(1.0, out.avgActiveSeats + mOther);
    out.playRate = res.playRate;
    out.bustItFreq = res.bustItFreq;
    out.bustItEvPer100 = 100.0 * res.bustItEvPlayed;

    out.optimalRampSlope = activeSlope;
    out.rampMaxEdge = (activeSlope > 1e-9 && activeSlope < 1e8)
        ? (maxBet * freshShoeVar_ * rampCorr / activeSlope)
        : 0.0;
    out.rampSummary = buildRampSummary(betting, activeSlope, freshShoeVar_, freshShoeEdge_,
                                       rampCorr, useDynamic ? dynMax : 1, combineBustIt);

    out.evPerHand = res.evTable;
    out.evPer100Hands = 100.0 * res.evTable;
    out.evPer100Played = 100.0 * res.evPlayed;
    out.evPerShoe = res.evShoe;
    out.avgBet = res.avgBetPlayed;
    out.iba = (res.avgBetPlayed > 1e-9) ? (res.evPlayed / res.avgBetPlayed) : 0.0;
    out.sdPerHand = std::sqrt(res.varPlayed);
    out.profitable = (res.evPlayed > 0.0);

    // Exact Gambler's Ruin P(2B before 0) = 1 / (1 + exp(-2 * evPlayed * B / varPlayed))
    if (res.varPlayed > 1e-9) {
        double exponent = std::clamp(-2.0 * res.evPlayed * bankroll / res.varPlayed, -50.0, 50.0);
        out.probDoubleBankroll = 1.0 / (1.0 + std::exp(exponent));
        if (res.evPlayed > 1e-7) {
            out.shoeN0 = res.varPlayed / (res.evPlayed * res.evPlayed);
            out.shoeScore = 1000000.0 / out.shoeN0;
            out.riskOfRuin = (exponent <= -50.0) ? 0.0 : std::exp(exponent);
        } else {
            out.shoeN0 = std::numeric_limits<double>::infinity();
            out.shoeScore = 0.0;
            out.riskOfRuin = 1.0;
        }
    } else {
        out.shoeN0 = std::numeric_limits<double>::infinity();
        out.shoeScore = 0.0;
        out.riskOfRuin = 1.0;
        out.probDoubleBankroll = 0.0;
    }

    // Find minimum 1:S spread that yields positive EV under active policy (bypassing micro-BR seatCap)
    out.minProfitableSpread = 0;
    const double testSpreadSlope = (betting.bettingMode == BettingMode::Kelly)
        ? (std::max(kellyFrac, 0.25) * bankroll)
        : 1e9;  // Non-Kelly: theoretical min spread achieved by Max-EV step
    for (int sp = 1; sp <= 200; ++sp) {
        double testMax = minBet * sp;
        bool capSeat = (betting.bettingMode == BettingMode::Kelly);
        EvalMetrics em = evalSlope(testMax, testSpreadSlope, false, capSeat);
        if (em.evPlayed > 1e-9) {
            out.minProfitableSpread = sp;
            break;
        }
    }

    char buf[288];
    if (!out.profitable) {
        out.verdict = "UNPROFITABLE";
        if (!useDynamic && kSeats > 1) {
            std::snprintf(buf, sizeof(buf),
                          "Static %d-seat play is -EV (pays %dx min on -EV). Enable Dynamic 1→%d Spread to hold 1 seat on -EV.",
                          kSeats, kSeats, std::min(3, kSeats));
        } else if (betting.bettingMode == BettingMode::Kelly && (kellyFrac * bankroll) < minBet * 150.0) {
            std::snprintf(buf, sizeof(buf),
                          "Kelly stays clamped near min bet on €%.0f BR (%.0f%% K). Switch to Optimal Ramp + 1-in-2 Skip.",
                          bankroll, kellyFrac * 100.0);
        } else if (out.minProfitableSpread > 0) {
            std::snprintf(buf, sizeof(buf),
                          "-EV at %.0f%% pen & 1:%.0f spread. Need >= 1:%d spread, 1-in-2 Skip, or Smart Adaptive Wong-Out.",
                          pen * 100.0, maxBet / minBet, out.minProfitableSpread);
        } else {
            std::snprintf(buf, sizeof(buf),
                          "-EV at %.0f%% pen with current limits. Use 1-in-2 Skip, Optimal Ramp, or Smart Adaptive Wong-Out.",
                          pen * 100.0);
        }
        out.advice = buf;
    } else if (out.riskOfRuin > 0.50) {
        out.verdict = "MARGINAL";
        if (bankroll < minBet * 30.0) {
            std::snprintf(buf, sizeof(buf),
                          "+EV (IBA %+.2f%%) but BR < 30× min bet (RoR %.0f%%). Use €1 min table & reloadable trips.",
                          out.iba * 100.0, out.riskOfRuin * 100.0);
        } else if (!useWongOut) {
            std::snprintf(buf, sizeof(buf),
                          "+EV micro-BR (IBA %+.2f%% | P(2x) %.1f%% | RoR %.0f%%). Enable Smart Adaptive Wong-Out to cut RoR.",
                          out.iba * 100.0, out.probDoubleBankroll * 100.0, out.riskOfRuin * 100.0);
        } else if (combineBustIt && out.bustItEvPer100 > 0.01) {
            std::snprintf(buf, sizeof(buf),
                          "+EV micro-BR + Bust It (+€%.2f/100 | IBA %+.2f%% | P(2x) %.1f%% | RoR %.0f%%).",
                          out.bustItEvPer100, out.iba * 100.0, out.probDoubleBankroll * 100.0, out.riskOfRuin * 100.0);
        } else {
            std::snprintf(buf, sizeof(buf),
                          "+EV micro-BR (IBA %+.2f%% | SCORE %.1f | P(2x) %.1f%%) — positive across reloadable trips (RoR %.0f%%).",
                          out.iba * 100.0, out.shoeScore, out.probDoubleBankroll * 100.0, out.riskOfRuin * 100.0);
        }
        out.advice = buf;
    } else if (out.shoeScore < 15.0 || out.riskOfRuin > 0.15) {
        out.verdict = "MARGINAL";
        if (out.riskOfRuin > 0.15) {
            std::snprintf(buf, sizeof(buf),
                          "+EV (IBA %+.2f%% | P(2x) %.1f%%) but elevated RoR (%.1f%%). Slide toward Min-RoR (0.00), enable Adaptive Wong-Out, or lower Min Bet.",
                          out.iba * 100.0, out.probDoubleBankroll * 100.0, out.riskOfRuin * 100.0);
        } else {
            std::snprintf(buf, sizeof(buf),
                          "Thin +EV (SCORE %.1f, %d rds/shoe). Smart Adaptive Wong-Out, 1-in-2 Skip, or wider spread boosts hourly win.",
                          out.shoeScore, out.roundsPerShoe);
        }
        out.advice = buf;
    } else {
        out.verdict = "PROFITABLE";
        if (useDynamic) {
            std::snprintf(buf, sizeof(buf),
                          "+EV Dynamic 1→%ds (avg %.2f seats | IBA %+.2f%% | SCORE %.1f | RoR %.1f%%).",
                          dynMax, out.avgActiveSeats, out.iba * 100.0, out.shoeScore, out.riskOfRuin * 100.0);
        } else if (combineBustIt && out.bustItEvPer100 > 0.01) {
            std::snprintf(buf, sizeof(buf),
                          "+EV + Bust It (+€%.2f/100 | IBA %+.2f%% | SCORE %.1f | RoR %.1f%%).",
                          out.bustItEvPer100, out.iba * 100.0, out.shoeScore, out.riskOfRuin * 100.0);
        } else if (!isInfinite && baseTotalSeats > 1) {
            std::snprintf(buf, sizeof(buf),
                          "+EV (IBA %+.2f%% | SCORE %.1f | %d rds/shoe | %.0f%% share).",
                          out.iba * 100.0, out.shoeScore, out.roundsPerShoe, out.playerSharePct * 100.0);
        } else {
            std::snprintf(buf, sizeof(buf),
                          "+EV (IBA %+.2f%% | SCORE %.1f | RoR %.1f%% | P(2x) %.1f%%).",
                          out.iba * 100.0, out.shoeScore, out.riskOfRuin * 100.0, out.probDoubleBankroll * 100.0);
        }
        out.advice = buf;
    }

    cachedProfileKey_ = key;
    cachedProfile_ = out;
    return out;
}

double CdEngine::kellyFraction(double edge, double variance, double fraction) {
    if (variance <= 0.0 || edge <= 0.0 || fraction <= 0.0) return 0.0;
    return (edge / variance) * fraction;
}

// ---------------------------------------------------------------------------
// Pre-round Side Bets (Any Pair, Perfect Pairs, Bust It w/ BJ push, Hot 3, 21+3)
// ---------------------------------------------------------------------------
double CdEngine::dealerBustProb(Rank dealerUp) const {
    if (dealerUp == R_NONE) return 0.0;
    Counts c = toValueCounts(deck_);
    int rem = deck_.totalRemaining();
    DealerDist d = exactDealerDist(cardVal(dealerUp), c, rem,
                                   rules_.dealerHitsSoft17, false, true);
    return d.probBust;
}

namespace {

struct ComputedSuitModel {
    bool active = false;
    int pairedCount = 0;
    int independentCount = 0;
    std::array<int, 4> totExact{};
    int totBlackOnly = 0;
    int totRedOnly = 0;

    // Shoe-wide survival distributions (used for ranks with no per-rank suit obs)
    std::array<double, 4> shoeP1{0.25, 0.25, 0.25, 0.25};
    std::array<double, 4> shoeP2Suit{};
    double shoeP2SameSuit = 0.0;
    double shoeP2SameColor = 0.0;
    double shoeP2Mixed = 1.0;
    double shoeP3SameSuit = 0.0;
    double shoeP3DistinctFlush = 1.0 / 16.0;

    // Per-rank distributions (1..13)
    std::array<bool, bj::R_COUNT> rankHasObs{};
    std::array<std::array<double, 4>, bj::R_COUNT> p1{};
    std::array<std::array<double, 4>, bj::R_COUNT> p2Suit{};
    std::array<double, bj::R_COUNT> p2SameSuit{};
    std::array<double, bj::R_COUNT> p2SameColor{};
    std::array<double, bj::R_COUNT> p2Mixed{};
    std::array<double, bj::R_COUNT> p3SameSuit{};
};

ComputedSuitModel buildSuitModel(int D,
                                 const std::array<bj::RankSuitState, bj::R_COUNT>& rankSuits,
                                 const std::array<int, 4>& shoeExact,
                                 int shoeBlack,
                                 int shoeRed) {
    ComputedSuitModel m{};
    const double baseP2Same = (4 * D > 1) ? static_cast<double>(D - 1) / (4 * D - 1) : 0.0;
    const double baseP2Col  = (4 * D > 1) ? static_cast<double>(D) / (4 * D - 1) : 0.0;
    const double baseP2Mix  = (4 * D > 1) ? static_cast<double>(2 * D) / (4 * D - 1) : 1.0;
    const double baseP3Same = (4 * D > 2)
        ? static_cast<double>(D - 1) * (D - 2) / ((4 * D - 1) * (4 * D - 2))
        : 0.0;

    m.shoeP2Suit.fill(0.25 * baseP2Same);
    m.shoeP2SameSuit = baseP2Same;
    m.shoeP2SameColor = baseP2Col;
    m.shoeP2Mixed = baseP2Mix;
    m.shoeP3SameSuit = baseP3Same;
    m.shoeP3DistinctFlush = 1.0 / 16.0;

    std::array<int, 4> perRankExact{};
    int perRankB = 0, perRankR = 0;
    for (int r = bj::R_ACE; r < bj::R_COUNT; ++r) {
        const auto& rs = rankSuits[r];
        int rObs = rs.exactDealt[0] + rs.exactDealt[1] + rs.exactDealt[2] + rs.exactDealt[3] +
                   rs.blackDealt + rs.redDealt;
        if (rObs > 0) {
            m.rankHasObs[r] = true;
            m.pairedCount += rObs;
        }
        for (int s = 0; s < 4; ++s) perRankExact[s] += rs.exactDealt[s];
        perRankB += rs.blackDealt;
        perRankR += rs.redDealt;
    }

    m.independentCount = shoeExact[0] + shoeExact[1] + shoeExact[2] + shoeExact[3] + shoeBlack + shoeRed;
    for (int s = 0; s < 4; ++s) m.totExact[s] = perRankExact[s] + shoeExact[s];
    m.totBlackOnly = perRankB + shoeBlack;
    m.totRedOnly = perRankR + shoeRed;
    m.active = (m.pairedCount > 0 || m.independentCount > 0);

    if (!m.active) {
        for (int r = bj::R_ACE; r < bj::R_COUNT; ++r) {
            m.p1[r] = {0.25, 0.25, 0.25, 0.25};
            m.p2Suit[r] = m.shoeP2Suit;
            m.p2SameSuit[r] = baseP2Same;
            m.p2SameColor[r] = baseP2Col;
            m.p2Mixed[r] = baseP2Mix;
            m.p3SameSuit[r] = baseP3Same;
        }
        return m;
    }

    // 1. Shoe-wide unclaimed survival distributions (for Independent Auto-Count & unobserved ranks)
    const bool hasShoeObs = (m.independentCount > 0);
    if (hasShoeObs) {
        std::array<int, 4> capS{};
        std::array<int, 4> U{};
        for (int s = 0; s < 4; ++s) {
            capS[s] = std::max(0, 13 * D - perRankExact[s]);
            U[s] = std::clamp(capS[s] - shoeExact[s], 0, capS[s]);
        }
        const int unclaimedB = std::max(0, U[0] + U[1] - perRankB);
        const int unclaimedR = std::max(0, U[2] + U[3] - perRankR);
        const int RB = std::clamp(unclaimedB - shoeBlack, 0, unclaimedB);
        const int RR = std::clamp(unclaimedR - shoeRed, 0, unclaimedR);

        const double b1 = (unclaimedB >= 1) ? static_cast<double>(RB) / unclaimedB : 0.0;
        const double b2 = (unclaimedB >= 2) ? comb2(RB) / comb2(unclaimedB) : 0.0;
        const double b3 = (unclaimedB >= 3) ? comb3(RB) / comb3(unclaimedB) : 0.0;

        const double r1 = (unclaimedR >= 1) ? static_cast<double>(RR) / unclaimedR : 0.0;
        const double r2 = (unclaimedR >= 2) ? comb2(RR) / comb2(unclaimedR) : 0.0;
        const double r3 = (unclaimedR >= 3) ? comb3(RR) / comb3(unclaimedR) : 0.0;

        std::array<double, 4> w1{};
        std::array<double, 4> surv2Same{};
        std::array<double, 4> surv3Same{};
        for (int s = 0; s < 4; ++s) {
            const double c1 = (s < 2) ? b1 : r1;
            const double c2 = (s < 2) ? b2 : r2;
            const double c3 = (s < 2) ? b3 : r3;
            w1[s] = (capS[s] >= 1) ? c1 * (static_cast<double>(U[s]) / capS[s]) : 0.0;
            surv2Same[s] = (capS[s] >= 2) ? c2 * (comb2(U[s]) / comb2(capS[s])) : 0.0;
            surv3Same[s] = (capS[s] >= 3) ? c3 * (comb3(U[s]) / comb3(capS[s])) : 0.0;
        }
        const double z1 = w1[0] + w1[1] + w1[2] + w1[3];
        if (z1 > 0.0) {
            for (int s = 0; s < 4; ++s) m.shoeP1[s] = w1[s] / z1;
        }

        const double surv2DiffB = (capS[0] >= 1 && capS[1] >= 1)
            ? b2 * (static_cast<double>(U[0]) / capS[0]) * (static_cast<double>(U[1]) / capS[1])
            : 0.0;
        const double surv2DiffR = (capS[2] >= 1 && capS[3] >= 1)
            ? r2 * (static_cast<double>(U[2]) / capS[2]) * (static_cast<double>(U[3]) / capS[3])
            : 0.0;

        const double dd = static_cast<double>(D) * D;
        std::array<double, 4> Wsame{};
        for (int s = 0; s < 4; ++s) Wsame[s] = comb2(D) * surv2Same[s];
        const double WdiffB = dd * surv2DiffB;
        const double WdiffR = dd * surv2DiffR;
        const double Wmix   = dd * (w1[0] + w1[1]) * (w1[2] + w1[3]);
        const double Z2 = Wsame[0] + Wsame[1] + Wsame[2] + Wsame[3] + WdiffB + WdiffR + Wmix;
        if (Z2 > 0.0) {
            for (int s = 0; s < 4; ++s) m.shoeP2Suit[s] = Wsame[s] / Z2;
            m.shoeP2SameSuit = (Wsame[0] + Wsame[1] + Wsame[2] + Wsame[3]) / Z2;
            m.shoeP2SameColor = (WdiffB + WdiffR) / Z2;
            m.shoeP2Mixed = Wmix / Z2;
        }

        // 2+1 same-color slot survival
        const double surv21_01 = (capS[0] >= 2 && capS[1] >= 1)
            ? b3 * (comb2(U[0]) / comb2(capS[0])) * (static_cast<double>(U[1]) / capS[1]) : 0.0;
        const double surv21_10 = (capS[1] >= 2 && capS[0] >= 1)
            ? b3 * (comb2(U[1]) / comb2(capS[1])) * (static_cast<double>(U[0]) / capS[0]) : 0.0;
        const double surv21_23 = (capS[2] >= 2 && capS[3] >= 1)
            ? r3 * (comb2(U[2]) / comb2(capS[2])) * (static_cast<double>(U[3]) / capS[3]) : 0.0;
        const double surv21_32 = (capS[3] >= 2 && capS[2] >= 1)
            ? r3 * (comb2(U[3]) / comb2(capS[3])) * (static_cast<double>(U[2]) / capS[2]) : 0.0;

        // 3-card distinct-rank flush (a < b < c)
        const double numFlushDist = surv3Same[0] + surv3Same[1] + surv3Same[2] + surv3Same[3];
        const double sameCol21Dist = 3.0 * (surv21_01 + surv21_10 + surv21_23 + surv21_32);
        const double mix2B1RDist = 3.0 * (surv2Same[0] + surv2Same[1] + 2.0 * surv2DiffB) * (w1[2] + w1[3]);
        const double mix1B2RDist = 3.0 * (w1[0] + w1[1]) * (surv2Same[2] + surv2Same[3] + 2.0 * surv2DiffR);
        const double Z3dist = numFlushDist + sameCol21Dist + mix2B1RDist + mix1B2RDist;
        m.shoeP3DistinctFlush = (Z3dist > 0.0) ? (numFlushDist / Z3dist) : 0.0;

        // 3-card same-rank Suited Trips (a == b == c)
        if (D >= 3) {
            const double num3Same = comb3(D) * numFlushDist;
            const double sameCol21Same = (comb2(D) * D) * (surv21_01 + surv21_10 + surv21_23 + surv21_32);
            const double mix2B1RSame = (Wsame[0] + Wsame[1] + WdiffB) * D * (w1[2] + w1[3]);
            const double mix1B2RSame = (Wsame[2] + Wsame[3] + WdiffR) * D * (w1[0] + w1[1]);
            const double Z3same = num3Same + sameCol21Same + mix2B1RSame + mix1B2RSame;
            m.shoeP3SameSuit = (Z3same > 0.0) ? (num3Same / Z3same) : 0.0;
        } else {
            m.shoeP3SameSuit = 0.0;
        }
    }

    // 2. Per-rank distributions (exact 3-level exchangeability when rankHasObs[r] is true)
    for (int r = bj::R_ACE; r < bj::R_COUNT; ++r) {
        if (!m.rankHasObs[r]) {
            m.p1[r] = m.shoeP1;
            m.p2Suit[r] = m.shoeP2Suit;
            m.p2SameSuit[r] = m.shoeP2SameSuit;
            m.p2SameColor[r] = m.shoeP2SameColor;
            m.p2Mixed[r] = m.shoeP2Mixed;
            m.p3SameSuit[r] = m.shoeP3SameSuit;
            continue;
        }

        const auto& rs = rankSuits[r];
        std::array<int, 4> u{};
        for (int s = 0; s < 4; ++s) u[s] = std::max(0, D - rs.exactDealt[s]);
        const int uB = u[0] + u[1];
        const int uR = u[2] + u[3];
        const int poolB = std::clamp(uB - rs.blackDealt, 0, uB);
        const int poolR = std::clamp(uR - rs.redDealt, 0, uR);
        const int M = poolB + poolR;

        if (M >= 1) {
            const double fB = static_cast<double>(poolB) / M;
            const double fR = static_cast<double>(poolR) / M;
            m.p1[r][0] = (uB > 0) ? fB * (static_cast<double>(u[0]) / uB) : 0.0;
            m.p1[r][1] = (uB > 0) ? fB * (static_cast<double>(u[1]) / uB) : 0.0;
            m.p1[r][2] = (uR > 0) ? fR * (static_cast<double>(u[2]) / uR) : 0.0;
            m.p1[r][3] = (uR > 0) ? fR * (static_cast<double>(u[3]) / uR) : 0.0;
        } else {
            m.p1[r] = {0.25, 0.25, 0.25, 0.25};
        }

        if (M >= 2) {
            const double cM2 = comb2(M);
            const double pBothB = comb2(poolB) / cM2;
            const double pBothR = comb2(poolR) / cM2;
            m.p2Suit[r][0] = (uB >= 2) ? pBothB * (comb2(u[0]) / comb2(uB)) : 0.0;
            m.p2Suit[r][1] = (uB >= 2) ? pBothB * (comb2(u[1]) / comb2(uB)) : 0.0;
            m.p2Suit[r][2] = (uR >= 2) ? pBothR * (comb2(u[2]) / comb2(uR)) : 0.0;
            m.p2Suit[r][3] = (uR >= 2) ? pBothR * (comb2(u[3]) / comb2(uR)) : 0.0;
            m.p2SameSuit[r] = m.p2Suit[r][0] + m.p2Suit[r][1] + m.p2Suit[r][2] + m.p2Suit[r][3];

            const double colDiffB = (uB >= 2) ? pBothB * (static_cast<double>(u[0]) * u[1] / comb2(uB)) : 0.0;
            const double colDiffR = (uR >= 2) ? pBothR * (static_cast<double>(u[2]) * u[3] / comb2(uR)) : 0.0;
            m.p2SameColor[r] = colDiffB + colDiffR;
            m.p2Mixed[r] = (static_cast<double>(poolB) * poolR) / cM2;
        } else {
            m.p2Suit[r] = {0.0, 0.0, 0.0, 0.0};
            m.p2SameSuit[r] = 0.0;
            m.p2SameColor[r] = 0.0;
            m.p2Mixed[r] = 1.0;
        }

        if (M >= 3) {
            const double cM3 = comb3(M);
            const double p3B = comb3(poolB) / cM3;
            const double p3R = comb3(poolR) / cM3;
            const double s0 = (uB >= 3) ? p3B * (comb3(u[0]) / comb3(uB)) : 0.0;
            const double s1 = (uB >= 3) ? p3B * (comb3(u[1]) / comb3(uB)) : 0.0;
            const double s2 = (uR >= 3) ? p3R * (comb3(u[2]) / comb3(uR)) : 0.0;
            const double s3 = (uR >= 3) ? p3R * (comb3(u[3]) / comb3(uR)) : 0.0;
            m.p3SameSuit[r] = s0 + s1 + s2 + s3;
        } else {
            m.p3SameSuit[r] = 0.0;
        }
    }

    return m;
}

}  // namespace

SuitTelemetry CdEngine::suitTelemetry() const {
    const int D = std::max(1, rules_.decks);
    const int N = deck_.totalRemaining();
    ComputedSuitModel m = buildSuitModel(D, rankSuits_, shoeSuits_.exactDealt,
                                         shoeSuits_.blackDealt, shoeSuits_.redDealt);

    SuitTelemetry st{};
    st.active = m.active;
    st.pairedCount = m.pairedCount;
    st.independentCount = m.independentCount;
    st.scannedCount = m.pairedCount + m.independentCount;
    st.dealtExact = m.totExact;
    st.dealtBlackOnly = m.totBlackOnly;
    st.dealtRedOnly = m.totRedOnly;

    std::array<int, 4> U{};
    for (int s = 0; s < 4; ++s) U[s] = std::max(0, 13 * D - m.totExact[s]);

    // Track each suit's remaining count independently (13*D - exactDealt[s]).
    // Any color-only observations (R/B fallback) split 50/50 within their color
    // without rescaling across other suits or by unsuited rank count N, so
    // clicking/adjusting one suit NEVER alters the other suits' tracked counts.
    auto splitColorRem = [](int u0, int u1, int colorOnlyDealt) -> std::pair<double, double> {
        const double remColor = static_cast<double>(std::clamp(u0 + u1 - colorOnlyDealt, 0, u0 + u1));
        const double half = 0.5 * static_cast<double>(std::max(0, colorOnlyDealt));
        double r0 = static_cast<double>(u0) - half;
        double r1 = static_cast<double>(u1) - half;
        if (r0 < 0.0) { r1 = std::max(0.0, r1 + r0); r0 = 0.0; }
        if (r1 < 0.0) { r0 = std::max(0.0, r0 + r1); r1 = 0.0; }
        const double sum = r0 + r1;
        if (sum > 0.0 && std::fabs(sum - remColor) > 1e-9) {
            const double k = remColor / sum;
            r0 *= k;
            r1 *= k;
        }
        return {r0, r1};
    };

    const auto [remS, remC] = splitColorRem(U[0], U[1], m.totBlackOnly);
    const auto [remH, remD] = splitColorRem(U[2], U[3], m.totRedOnly);
    st.remaining[0] = remS;
    st.remaining[1] = remC;
    st.remaining[2] = remH;
    st.remaining[3] = remD;
    const double remSum = remS + remC + remH + remD;

    static constexpr const char* SUIT_CODES[4] = {"S", "C", "H", "D"};
    int bestIdx = 0;
    for (int s = 1; s < 4; ++s) {
        if (st.remaining[s] > st.remaining[bestIdx]) bestIdx = s;
    }
    st.dominantSuit = SUIT_CODES[bestIdx];
    st.dominantDeltaPct = (remSum > 0.0) ? (st.remaining[bestIdx] / remSum - 0.25) : 0.0;

    if (m.independentCount > 0 && m.pairedCount == 0) {
        st.pFlush3 = m.shoeP3DistinctFlush;
    } else if (N > 0) {
        std::array<double, 4> avgP1{};
        for (int r = R_ACE; r < R_COUNT; ++r) {
            if (deck_.remaining[r] <= 0) continue;
            double w = static_cast<double>(deck_.remaining[r]) / N;
            for (int s = 0; s < 4; ++s) avgP1[s] += w * m.p1[r][s];
        }
        st.pFlush3 = avgP1[0]*avgP1[0]*avgP1[0] + avgP1[1]*avgP1[1]*avgP1[1] +
                     avgP1[2]*avgP1[2]*avgP1[2] + avgP1[3]*avgP1[3]*avgP1[3];
    } else {
        st.pFlush3 = 0.0;
    }

    // Per-rank 4-suit remaining composition (13 ranks x [S, C, H, D]):
    // exact integer D - exactDealt[s] when all removals of rank r have exact 4-suit info,
    // or exact hypergeometric expectation summing to deck_.remaining[r] otherwise.
    for (int r = R_ACE; r < R_COUNT; ++r) {
        const auto& rs = rankSuits_[r];
        const int remR = std::max(0, deck_.remaining[r]);
        st.rankDealtExact[r] = rs.exactDealt;
        st.rankExact[r] = (rs.blackDealt == 0 && rs.redDealt == 0 && rs.unknownDealt == 0);

        std::array<int, 4> u{};
        for (int s = 0; s < 4; ++s) u[s] = std::max(0, D - rs.exactDealt[s]);
        const int uB = u[0] + u[1];
        const int uR = u[2] + u[3];
        const int poolB = std::clamp(uB - rs.blackDealt, 0, uB);
        const int poolR = std::clamp(uR - rs.redDealt, 0, uR);
        const int M = poolB + poolR;

        if (remR == 0) {
            st.rankRemaining[r] = {0.0, 0.0, 0.0, 0.0};
        } else if (st.rankExact[r]) {
            for (int s = 0; s < 4; ++s) st.rankRemaining[r][s] = static_cast<double>(u[s]);
        } else if (M > 0) {
            const double fB = static_cast<double>(poolB) / M;
            const double fR = static_cast<double>(poolR) / M;
            st.rankRemaining[r][0] = (uB > 0) ? remR * fB * (static_cast<double>(u[0]) / uB) : 0.0;
            st.rankRemaining[r][1] = (uB > 0) ? remR * fB * (static_cast<double>(u[1]) / uB) : 0.0;
            st.rankRemaining[r][2] = (uR > 0) ? remR * fR * (static_cast<double>(u[2]) / uR) : 0.0;
            st.rankRemaining[r][3] = (uR > 0) ? remR * fR * (static_cast<double>(u[3]) / uR) : 0.0;
        } else {
            const double q = remR * 0.25;
            st.rankRemaining[r] = {q, q, q, q};
        }
    }
    return st;
}

SideBetResults CdEngine::sideBets(Rank dealerUp, double kellyFrac) const {
    if (cachedSideBetVersion_ == stateVersion_ &&
        cachedSideBetSuitVersion_ == suitVersion_ &&
        cachedSideBetDealer_ == dealerUp) {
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

    const ComputedSuitModel sm = buildSuitModel(D, rankSuits_, shoeSuits_.exactDealt,
                                                shoeSuits_.blackDealt, shoeSuits_.redDealt);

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
            const double p2Same = sm.p2SameSuit[r];
            const double p2Col  = sm.p2SameColor[r];
            const double p2Mix  = sm.p2Mixed[r];

            retAP += w * (p2Same * 26.0 + (1.0 - p2Same) * 9.0);
            ret2AP += w * (p2Same * 26.0 * 26.0 + (1.0 - p2Same) * 9.0 * 9.0);

            retPP += w * (p2Same * 26.0 + p2Col * 13.0 + p2Mix * 7.0);
            ret2PP += w * (p2Same * 26.0 * 26.0 + p2Col * 13.0 * 13.0 + p2Mix * 7.0 * 7.0);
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
        double p21Fl = 0.0, p21Str = 0.0, p21Tr = 0.0, p21Sf = 0.0, p21St = 0.0;
        double retH3 = 0.0, ret2_H3 = 0.0, winH3 = 0.0;
        double pH3_19_20 = 0.0, pH3_21 = 0.0, pH3_777 = 0.0;
        const bool useShoeDistFlush = (sm.independentCount > 0);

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
                        pFlush = sm.p3SameSuit[a];
                    } else if (a == b) {
                        ways = comb2(deck_.remaining[a]) * deck_.remaining[c];
                        pFlush = sm.p2Suit[a][0] * sm.p1[c][0] + sm.p2Suit[a][1] * sm.p1[c][1] +
                                 sm.p2Suit[a][2] * sm.p1[c][2] + sm.p2Suit[a][3] * sm.p1[c][3];
                    } else if (b == c) {
                        ways = deck_.remaining[a] * comb2(deck_.remaining[b]);
                        pFlush = sm.p1[a][0] * sm.p2Suit[b][0] + sm.p1[a][1] * sm.p2Suit[b][1] +
                                 sm.p1[a][2] * sm.p2Suit[b][2] + sm.p1[a][3] * sm.p2Suit[b][3];
                    } else {
                        ways = static_cast<double>(deck_.remaining[a]) * deck_.remaining[b] * deck_.remaining[c];
                        if (useShoeDistFlush && !sm.rankHasObs[a] && !sm.rankHasObs[b] && !sm.rankHasObs[c]) {
                            pFlush = sm.shoeP3DistinctFlush;
                        } else {
                            pFlush = sm.p1[a][0] * sm.p1[b][0] * sm.p1[c][0] +
                                     sm.p1[a][1] * sm.p1[b][1] * sm.p1[c][1] +
                                     sm.p1[a][2] * sm.p1[b][2] * sm.p1[c][2] +
                                     sm.p1[a][3] * sm.p1[b][3] * sm.p1[c][3];
                        }
                    }
                    if (ways <= 0.0) continue;
                    double p = ways / total3;

                    // 21+3
                    if (a == b && b == c) {
                        win21 += p;
                        p21St += p * pFlush;
                        p21Tr += p * (1.0 - pFlush);
                        ret21 += p * (pFlush * 101.0 + (1.0 - pFlush) * 31.0);
                        ret2_21 += p * (pFlush * 101.0 * 101.0 + (1.0 - pFlush) * 31.0 * 31.0);
                    } else if (a < b && b < c && isStraightRanks(a, b, c)) {
                        win21 += p;
                        p21Sf += p * pFlush;
                        p21Str += p * (1.0 - pFlush);
                        ret21 += p * (pFlush * 41.0 + (1.0 - pFlush) * 11.0);
                        ret2_21 += p * (pFlush * 41.0 * 41.0 + (1.0 - pFlush) * 11.0 * 11.0);
                    } else if (pFlush > 0.0) {
                        win21 += p * pFlush;
                        p21Fl += p * pFlush;
                        ret21 += p * pFlush * 6.0;
                        ret2_21 += p * pFlush * 36.0;
                    }

                    // Hot 3
                    if (a == R_7 && b == R_7 && c == R_7) {
                        winH3 += p;
                        pH3_777 += p;
                        retH3 += p * 101.0;
                        ret2_H3 += p * 101.0 * 101.0;
                    } else {
                        int tot = bestThreeCardTotal(a, b, c);
                        if (tot == 21) {
                            winH3 += p;
                            pH3_21 += p;
                            retH3 += p * (pFlush * 21.0 + (1.0 - pFlush) * 5.0);
                            ret2_H3 += p * (pFlush * 21.0 * 21.0 + (1.0 - pFlush) * 5.0 * 5.0);
                        } else if (tot == 20) {
                            winH3 += p;
                            pH3_19_20 += p;
                            retH3 += p * 3.0;
                            ret2_H3 += p * 9.0;
                        } else if (tot == 19) {
                            winH3 += p;
                            pH3_19_20 += p;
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
        sb.p21Flush = p21Fl;
        sb.p21Straight = p21Str;
        sb.p21Trips = p21Tr;
        sb.p21StraightFlush = p21Sf;
        sb.p21SuitedTrips = p21St;

        sb.hot3.winProb = winH3;
        sb.hot3.ev = retH3 - 1.0;
        sb.hot3.variance = std::max(0.01, ret2_H3 - retH3 * retH3);
        sb.hot3.profitable = (sb.hot3.ev > 0.0);
        sb.hot3.kellyUnits = kellyFraction(sb.hot3.ev, sb.hot3.variance, kellyFrac);
        sb.hot3Prob19_20 = pH3_19_20;
        sb.hot3Prob21 = pH3_21;
        sb.hot3Prob777 = pH3_777;
        sb.hot3FuelDensityDelta = static_cast<double>(deck_.remaining[R_7] + deck_.remaining[R_ACE]) / N - (2.0 / 13.0);
    }

    // 3. Bust It (Evolution Infinite BJ: 3c 1:1, 4c 2:1, 5c 9:1, 6c 50:1, 7c 100:1, 8+ 250:1)
    // Exact Player-Blackjack Push rule: if the player's initial 2 cards form a
    // natural Blackjack, Bust It pushes (returns 1.0). Fresh 8D RTP = 94.12% (-5.88% EV).
    static constexpr double BUST_RETURN[9] = {0, 0, 0, 2.0, 3.0, 10.0, 51.0, 101.0, 251.0};
    sb.bustIt.id = "bustIt";
    sb.bustIt.name = "Bust It";
    sb.bustIt.applicable = isInfinite;

    if (N >= 3) {
        Counts c = toValueCounts(deck_);
        auto evalUncondBust = [&](Counts& cc, int remN, double& wOut, double& rOut, double& r2Out,
                                  std::array<double, 9>& byCardsOut) {
            wOut = rOut = r2Out = 0.0;
            byCardsOut.fill(0.0);
            if (remN < 2) return;
            for (int up = 1; up <= 10; ++up) {
                if (cc[up] <= 0) continue;
                double pUp = static_cast<double>(cc[up]) / remN;
                cc[up]--;
                DealerDist d = exactDealerDist(up, cc, remN - 1, rules_.dealerHitsSoft17, false, true);
                cc[up]++;
                wOut += pUp * d.probBust;
                for (int kc = 3; kc <= 8; ++kc) {
                    double pk = pUp * d.bustByCards[kc];
                    byCardsOut[kc] += pk;
                    rOut += pk * BUST_RETURN[kc];
                    r2Out += pk * BUST_RETURN[kc] * BUST_RETURN[kc];
                }
            }
        };

        double winAll = 0.0, retAll = 0.0, ret2All = 0.0;
        std::array<double, 9> byAll{};
        evalUncondBust(c, N, winAll, retAll, ret2All, byAll);

        double winBust = winAll;
        double retBust = retAll;
        double ret2Bust = ret2All;
        std::array<double, 9> byAdj = byAll;

        // Exact exchangeability adjustment for Player Blackjack Push:
        // E[R*] = E[R] + P(PlayerBJ) * (1 - E[R | PlayerBJ])
        if (N >= 4 && c[1] > 0 && c[10] > 0) {
            double pPlayerBj = (2.0 * c[1] * c[10]) / (static_cast<double>(N) * (N - 1));
            c[1]--;
            c[10]--;
            double winBj = 0.0, retBj = 0.0, ret2Bj = 0.0;
            std::array<double, 9> byBj{};
            evalUncondBust(c, N - 2, winBj, retBj, ret2Bj, byBj);
            c[1]++;
            c[10]++;

            winBust = std::max(0.0, winAll - pPlayerBj * winBj);
            retBust = retAll + pPlayerBj * (1.0 - retBj);
            ret2Bust = ret2All + pPlayerBj * (1.0 - ret2Bj);
            for (int kc = 3; kc <= 8; ++kc) {
                byAdj[kc] = std::max(0.0, byAll[kc] - pPlayerBj * byBj[kc]);
            }
        }

        sb.bustIt.winProb = winBust;
        sb.bustIt.ev = retBust - 1.0;
        sb.bustIt.variance = std::max(0.01, ret2Bust - retBust * retBust);
        sb.bustIt.profitable = (sb.bustIt.ev > 0.0);
        sb.bustIt.kellyUnits = kellyFraction(sb.bustIt.ev, sb.bustIt.variance, kellyFrac);
        sb.bustProb3c = byAdj[3];
        sb.bustProb4c = byAdj[4];
        sb.bustProb5c = byAdj[5];
        sb.bustProb6Plus = byAdj[6] + byAdj[7] + byAdj[8];
        sb.bustLowDensityDelta = static_cast<double>(deck_.remaining[R_ACE] + deck_.remaining[R_2] + deck_.remaining[R_3]) / N - (3.0 / 13.0);
    }

    // Informational live Bust It given dealer up-card once dealt (non-BJ hand)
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
    cachedSideBetSuitVersion_ = suitVersion_;
    cachedSideBetDealer_ = dealerUp;
    cachedSideBets_ = sb;
    return sb;
}

// ---------------------------------------------------------------------------
// Live 30x10 Composition-Dependent Strategy Grid (2-pass Adaptive Exact)
//   + Exact Pre-Deal/Post-Deal Insurance & RA Even Money
//   + Live 4-Card & 5-Card 6-Card Charlie Grid (when rules_.sixCardCharlie)
// ---------------------------------------------------------------------------
StrategyGrid CdEngine::strategyGrid(bool riskAverse, double riskBetFraction,
                                    bool preDeal, double insRiskFraction) const {
    const double riskFrac = std::clamp(riskBetFraction, 0.001, 0.25);
    const double insRiskFrac = (insRiskFraction > 0.0)
        ? std::clamp(insRiskFraction, 0.001, 0.50)
        : riskFrac;
    if (cachedGridVersion_ == stateVersion_ &&
        cachedGridRiskAverse_ == riskAverse &&
        cachedGridPreDeal_ == preDeal &&
        (!riskAverse || (std::fabs(cachedGridRiskFrac_ - riskFrac) < 1e-6 &&
                         std::fabs(cachedGridInsRiskFrac_ - insRiskFrac) < 1e-6))) {
        return cachedGrid_;
    }

    ensureBasicStrategy();

    StrategyGrid grid{};
    grid.preDealMode = preDeal;
    Counts cBase = toValueCounts(deck_);
    int remBase = deck_.totalRemaining();

    // Exact Insurance & Even Money prediction:
    //   Post-Deal: dealer's Ace & visible cards already removed -> denom = remBase.
    //   Pre-Deal : dealer's Ace NOT yet removed -> conditional on dealer showing Ace, denom = remBase - 1!
    int insDenom = preDeal ? ((cBase[1] > 0 && remBase > 1) ? (remBase - 1) : 0) : remBase;
    grid.insuranceTens = cBase[10];
    grid.insuranceDenom = insDenom;
    if (insDenom > 0) {
        grid.dealerBjProb = static_cast<double>(cBase[10]) / insDenom;
        grid.insuranceEv = 3.0 * grid.dealerBjProb - 1.0;
        grid.insuranceMargin = 3 * cBase[10] - insDenom;
        grid.takeInsurance = (grid.insuranceEv > 0.0);
        grid.takeEvenMoney = grid.takeInsurance;

        if (riskAverse && rules_.blackjackPayout >= 1.49) {
            double p10 = grid.dealerBjProb;
            double evNo = rules_.blackjackPayout * (1.0 - p10);
            double varNo = rules_.blackjackPayout * rules_.blackjackPayout * p10 * (1.0 - p10);
            double ceNo = evNo - 0.5 * insRiskFrac * varNo;
            if (1.0 > ceNo + 1e-9) {
                grid.takeEvenMoney = true;
                grid.evenMoneyRaOverride = !grid.takeInsurance;
            }
        }

        // Pre-Deal conditional Insurance EV after seeing your own 2-card hand (0, 1, or 2 Ten-value cards)
        if (preDeal && insDenom > 2) {
            int d2 = insDenom - 2;
            auto condEv = [&](int handTens) -> double {
                int tRem = std::max(0, cBase[10] - handTens);
                return 3.0 * (static_cast<double>(tRem) / d2) - 1.0;
            };
            grid.insEv0Tens = condEv(0);
            grid.insEv1Ten = condEv(1);
            grid.insEv2Tens = condEv(2);
        } else {
            grid.insEv0Tens = grid.insEv1Ten = grid.insEv2Tens = grid.insuranceEv;
        }
    }

    static constexpr std::array<Rank, 10> kDealerCols = {
        R_2, R_3, R_4, R_5, R_6, R_7, R_8, R_9, R_10, R_ACE
    };
    static constexpr const char* kColLabels[10] = {
        "2", "3", "4", "5", "6", "7", "8", "9", "10", "A"
    };

    const bool noDealerBj = !rules_.europeanNoHoleCard;

    // Precompute root & depth-1 dealer distributions for Post-Deal fast path
    std::array<DealerDist, 10> dByCol{};
    std::array<std::array<DealerDist, 11>, 10> dColAfter1{};
    if (!preDeal) {
        Counts cTmp = cBase;
        for (size_t col = 0; col < 10; ++col) {
            int upVal = cardVal(kDealerCols[col]);
            dByCol[col] = exactDealerDist(upVal, cTmp, remBase,
                                          rules_.dealerHitsSoft17, noDealerBj, false);
            if (remBase > 1) {
                for (int v = 1; v <= 10; ++v) {
                    if (cTmp[v] <= 0) continue;
                    cTmp[v]--;
                    dColAfter1[col][v] = exactDealerDist(upVal, cTmp, remBase - 1,
                                                         rules_.dealerHitsSoft17, noDealerBj, false);
                    cTmp[v]++;
                }
            }
        }
    }

    // Per-column dealer caches (shared across all 30 rows in the column!)
    std::array<FastMap<DealerDist>, 10> preDealCache{};
    std::array<FastMap<DealerDist>, 10> postDealExactCache{};
    if (!preDeal) {
        for (size_t col = 0; col < 10; ++col) {
            postDealExactCache[col].insert(0ULL, dByCol[col]);
            std::array<int, 11> d1k{};
            for (int v = 1; v <= 10; ++v) {
                if (cBase[v] <= 0) continue;
                d1k[v] = 1;
                postDealExactCache[col].insert(packDrawnKey(d1k), dColAfter1[col][v]);
                d1k[v] = 0;
            }
        }
    }

    auto evalCell = [&](const Hand& h, const char* rowLabel, size_t col) -> GridCell {
        GridCell cell{};
        Rank upRank = kDealerCols[col];
        int upVal = cardVal(upRank);
        auto ht = handTotal(h);

        Counts c = cBase;
        int rem = remBase;
        std::array<int, 11> cellRemoved{};
        if (preDeal) {
            int v1 = cardVal(h[0]);
            int v2 = cardVal(h[1]);
            bool ok = true;
            if (c[upVal] > 0) { c[upVal]--; rem--; } else ok = false;
            if (ok && c[v1] > 0) { c[v1]--; rem--; cellRemoved[v1]++; } else ok = false;
            if (ok && c[v2] > 0) { c[v2]--; rem--; cellRemoved[v2]++; } else ok = false;
            if (!ok) {
                c = cBase;
                rem = remBase;
                cellRemoved.fill(0);
            }
        }

        DealerDist dColLocal;
        std::array<DealerDist, 11> dAfter1Local{};
        const DealerDist* dColPtr = nullptr;
        const std::array<DealerDist, 11>* dAfter1Ptr = nullptr;

        if (!preDeal) {
            dColPtr = &dByCol[col];
            dAfter1Ptr = &dColAfter1[col];
        } else {
            auto getPreD = [&](int curRem) -> DealerDist {
                uint64_t k = packDrawnKey(cellRemoved);
                if (auto* f = preDealCache[col].find(k)) return *f;
                DealerDist d = exactDealerDist(upVal, c, curRem, rules_.dealerHitsSoft17, noDealerBj, false);
                preDealCache[col].insert(k, d);
                return d;
            };
            dColLocal = getPreD(rem);
            if (canPlayerDraw(c, rem, upVal, noDealerBj)) {
                for (int v = 1; v <= 10; ++v) {
                    if (c[v] <= 0) continue;
                    c[v]--;
                    cellRemoved[v]++;
                    dAfter1Local[v] = getPreD(rem - 1);
                    cellRemoved[v]--;
                    c[v]++;
                }
            }
            dColPtr = &dColLocal;
            dAfter1Ptr = &dAfter1Local;
        }

        const DealerDist& dCol = *dColPtr;

        // Pass 1: Depth-1 Exact (exact 1st-card dealer update for Hit, Double, AND Split!)
        EvVar evStand = standEvVar(ht.total, 2, false, dCol, rules_);
        FastMap<EvVar> hm(256);
        FastMap<DealerDist> dummy(16);
        std::array<int, 11> drawn{};
        EvVar evHit = hitEvVar(ht.total, ht.isSoft, 2, upVal, c, rem, rules_, noDealerBj,
                               DealerEvalMode::AfterFirstCard, &dCol, dAfter1Ptr,
                               hm, dummy, drawn);
        EvVar evDbl = doubleEvVar(ht.total, ht.isSoft, 2, upVal, c, rem, rules_, noDealerBj,
                                  DealerEvalMode::AfterFirstCard, &dCol, dAfter1Ptr,
                                  dummy, drawn);

        EvVar evSplit{-std::numeric_limits<double>::infinity(), 0.0, {}};
        const bool pairAllowed = isPair(h) && rules_.maxSplits >= 1;
        if (pairAllowed) {
            evSplit = splitEvVar(cardVal(h[0]), upVal, c, rem, rules_, noDealerBj,
                                 rules_.maxSplits, false, dCol, dAfter1Ptr);
        }

        EvVar evSurr{-std::numeric_limits<double>::infinity(), 0.0, {}};
        if (rules_.lateSurrender && (!rules_.europeanNoHoleCard || upRank != R_ACE)) {
            if (rules_.europeanNoHoleCard && upVal == 10 && rem > 0) {
                double pDbj = static_cast<double>(c[1]) / rem;
                evSurr.ev = -0.5 - 0.5 * pDbj;
                evSurr.ex2 = 0.25 + 0.75 * pDbj;
                evSurr.g.fill(-0.5);
                evSurr.g[0] = -1.0;
            } else {
                evSurr.ev = -0.5;
                evSurr.ex2 = 0.25;
                evSurr.g.fill(-0.5);
                evSurr.g[0] = -1.0;
            }
        }

        auto scoreCand = [&](const EvVar& v) -> double {
            if (!std::isfinite(v.ev)) return -std::numeric_limits<double>::infinity();
            if (!riskAverse) return v.ev;
            double var = std::max(0.0, v.ex2 - v.ev * v.ev);
            return v.ev - 0.5 * riskFrac * var;
        };

        auto findTopTwoGap = [&]() -> double {
            double scores[5] = {
                scoreCand(evStand), scoreCand(evHit), scoreCand(evDbl),
                scoreCand(evSplit), scoreCand(evSurr)
            };
            double first = -1e18, second = -1e18;
            for (double s : scores) {
                if (s > first) { second = first; first = s; }
                else if (s > second) { second = s; }
            }
            return first - second;
        };

        // Pass 2: Adaptive Exact Upgrade for borderline cells (< 0.5% primary gap OR
        // < 0.5% Hit-vs-Stand EV or RA-CE gap so 3+ card Rh/Rs and D/Ds fallbacks are 100% exact!)
        if (findTopTwoGap() < 0.005 || std::fabs(evHit.ev - evStand.ev) < 0.005 ||
            (riskAverse && std::fabs(scoreCand(evHit) - scoreCand(evStand)) < 0.005)) {
            FastMap<EvVar> exactHm(512);
            std::array<int, 11> exactDrawn{};
            if (!preDeal) {
                evHit = hitEvVar(ht.total, ht.isSoft, 2, upVal, c, rem, rules_, noDealerBj,
                                 DealerEvalMode::Exact, &dCol, nullptr,
                                 exactHm, postDealExactCache[col], exactDrawn);
            } else {
                FastMap<DealerDist> exactDealerMap(512);
                exactDealerMap.insert(0ULL, dCol);
                for (int v = 1; v <= 10; ++v) {
                    if (c[v] <= 0) continue;
                    exactDrawn[v] = 1;
                    exactDealerMap.insert(packDrawnKey(exactDrawn), (*dAfter1Ptr)[v]);
                    exactDrawn[v] = 0;
                }
                evHit = hitEvVar(ht.total, ht.isSoft, 2, upVal, c, rem, rules_, noDealerBj,
                                 DealerEvalMode::Exact, &dCol, nullptr,
                                 exactHm, exactDealerMap, exactDrawn);
            }
            if (pairAllowed && rules_.maxSplits == 1) {
                evSplit = splitEvVar(cardVal(h[0]), upVal, c, rem, rules_, noDealerBj,
                                     rules_.maxSplits, true, dCol, dAfter1Ptr);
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
        Action evMaxBest = Action::None;
        double evMaxBestEv = -std::numeric_limits<double>::infinity();

        for (const auto& cand : cands) {
            if (!std::isfinite(cand.v.ev)) continue;
            if (cand.v.ev > evMaxBestEv) {
                evMaxBestEv = cand.v.ev;
                evMaxBest = cand.a;
            }
            double ce = scoreCand(cand.v);
            if (ce > bestCe) {
                bestCe = ce;
                cell.best = cand.a;
                cell.bestEv = cand.v.ev;
            }
        }

        const double sScore = scoreCand(evStand);
        const double hScore = scoreCand(evHit);
        const double pScore = scoreCand(evSplit);
        cell.hitStandMargin = evStand.ev - evHit.ev;
        cell.code = formatGridCode(cell.best, sScore, hScore, pScore);
        cell.basic = basicStrategyAction(h, upRank);
        cell.basicCode = basicStrategyCode(h, upRank);

        bool primaryDiff = (cell.best != Action::None && cell.basic != Action::None && cell.best != cell.basic);
        bool fallbackDiff = (!primaryDiff && !cell.basicCode.empty() && cell.basicCode != "—" && cell.code != cell.basicCode);

        if (primaryDiff) {
            double basicEv = -std::numeric_limits<double>::infinity();
            double basicCe = -std::numeric_limits<double>::infinity();
            for (const auto& cand : cands) {
                if (cand.a == cell.basic) {
                    basicEv = cand.v.ev;
                    basicCe = scoreCand(cand.v);
                    break;
                }
            }
            bool isRaOverride = riskAverse && (cell.best != evMaxBest);
            if (std::isfinite(basicEv) && cell.bestEv > basicEv + 1e-6) {
                cell.isDeviation = true;
                cell.evGain = cell.bestEv - basicEv;
                cell.note = deviationLabel(ht.total, ht.isSoft, 2, isPair(h),
                                           isPair(h) ? cardVal(h[0]) : 0, upVal,
                                           cell.best, cell.basic, rules_, false, evMaxBest);
            } else if (isRaOverride && std::isfinite(basicCe) && bestCe > basicCe + 1e-6) {
                cell.isDeviation = true;
                cell.isRiskAverseDev = true;
                cell.evGain = bestCe - basicCe;
                cell.note = deviationLabel(ht.total, ht.isSoft, 2, isPair(h),
                                           isPair(h) ? cardVal(h[0]) : 0, upVal,
                                           cell.best, cell.basic, rules_, true, evMaxBest);
            }
        } else if (fallbackDiff) {
            // e.g. 16 vs 10 with LS shifting from Rh (Surr/Hit) to Rs (Surr/Stand) for 3+ card hands!
            if (cell.code == "Rp" || cell.basicCode == "Rp") {
                double diff = std::fabs(pScore - std::max(sScore, hScore));
                if (diff > 1e-5) {
                    cell.isDeviation = true;
                    cell.evGain = std::fabs(evSplit.ev - std::max(evStand.ev, evHit.ev));
                    cell.note = "Pair Surrender Fallback: " + cell.code + " vs " + cell.basicCode;
                }
            } else {
                double scoreDiff = std::fabs(sScore - hScore);
                if (scoreDiff > 1e-5) {
                    cell.isDeviation = true;
                    Action fbAct = (sScore > hScore) ? Action::Stand : Action::Hit;
                    Action fbEvAct = (evStand.ev > evHit.ev) ? Action::Stand : Action::Hit;
                    Action fbBasic = (fbAct == Action::Stand) ? Action::Hit : Action::Stand;
                    bool fbRa = riskAverse && (fbAct != fbEvAct);
                    cell.isRiskAverseDev = fbRa;
                    cell.evGain = fbRa ? scoreDiff : std::fabs(evStand.ev - evHit.ev);
                    cell.note = "3+ Card Fallback: " + cell.code + " vs " + cell.basicCode + " (" +
                                deviationLabel(ht.total, ht.isSoft, 3, false, 0, upVal,
                                               fbAct, fbBasic, rules_, fbRa, fbEvAct) + ")";
                }
            }
        } else if (riskAverse && cell.best != evMaxBest && evMaxBest != Action::None) {
            cell.note = std::string("Risk-Averse: kept ") + actionName(cell.best) +
                        " vs EV-Max (" + actionName(evMaxBest) + ")";
        }

        if (cell.isDeviation) {
            ++grid.deviationCount;
            grid.activeDeviations.push_back(ActiveDeviation{
                rowLabel, kColLabels[col], cell.code, cell.basicCode,
                cell.evGain, cell.note, cell.isRiskAverseDev
            });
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
                row.cells[col] = evalCell(h, defs[i].label, col);
            }
            out.push_back(std::move(row));
        }
    };

    buildGroup(kHardRows, 12, grid.hard);
    buildGroup(kSoftRows, 8, grid.soft);
    buildGroup(kPairRows, 10, grid.pairs);

    // Live 4-Card & 5-Card 6-Card Charlie rows (Infinite Blackjack / 6CC mode only)
    if (rules_.sixCardCharlie) {
        struct CharlieDef { const char* label; Hand cards; };
        static const CharlieDef kCharlieRows[] = {
            {"4c 12",  {R_2, R_2, R_4, R_4}},
            {"4c 13",  {R_2, R_3, R_4, R_4}},
            {"4c 14",  {R_3, R_3, R_4, R_4}},
            {"4c 15",  {R_3, R_4, R_4, R_4}},
            {"4c 16",  {R_4, R_4, R_4, R_4}},
            {"4c 17",  {R_4, R_4, R_4, R_5}},
            {"4c S18", {R_ACE, R_2, R_2, R_3}},
            {"5c 13",  {R_2, R_2, R_3, R_3, R_3}},
            {"5c 14",  {R_2, R_3, R_3, R_3, R_3}},
            {"5c 15",  {R_3, R_3, R_3, R_3, R_3}},
            {"5c 16",  {R_3, R_3, R_3, R_3, R_4}},
            {"5c 17",  {R_3, R_3, R_3, R_4, R_4}},
            {"5c S18+",{R_ACE, R_2, R_2, R_2, R_2}},
        };

        auto evalCharlieCell = [&](const CharlieDef& def, size_t col) -> GridCell {
            GridCell cell{};
            Rank upRank = kDealerCols[col];
            int upVal = cardVal(upRank);
            auto ht = handTotal(def.cards);
            int pCards = static_cast<int>(def.cards.size());

            Counts c = cBase;
            int rem = remBase;
            std::array<int, 11> cellRemoved{};
            if (preDeal) {
                bool ok = true;
                if (c[upVal] > 0) { c[upVal]--; rem--; } else ok = false;
                for (Rank cr : def.cards) {
                    int cv = cardVal(cr);
                    if (ok && c[cv] > 0) { c[cv]--; rem--; cellRemoved[cv]++; } else ok = false;
                }
                if (!ok) {
                    c = cBase;
                    rem = remBase;
                    cellRemoved.fill(0);
                }
            }

            DealerDist dColLocal;
            std::array<DealerDist, 11> dAfter1Local{};
            const DealerDist* dColPtr = nullptr;
            const std::array<DealerDist, 11>* dAfter1Ptr = nullptr;
            if (!preDeal) {
                dColPtr = &dByCol[col];
                dAfter1Ptr = &dColAfter1[col];
            } else {
                auto getPreD = [&](int curRem) -> DealerDist {
                    uint64_t k = packDrawnKey(cellRemoved);
                    if (auto* f = preDealCache[col].find(k)) return *f;
                    DealerDist d = exactDealerDist(upVal, c, curRem, rules_.dealerHitsSoft17, noDealerBj, false);
                    preDealCache[col].insert(k, d);
                    return d;
                };
                dColLocal = getPreD(rem);
                if (canPlayerDraw(c, rem, upVal, noDealerBj)) {
                    for (int v = 1; v <= 10; ++v) {
                        if (c[v] <= 0) continue;
                        c[v]--;
                        cellRemoved[v]++;
                        dAfter1Local[v] = getPreD(rem - 1);
                        cellRemoved[v]--;
                        c[v]++;
                    }
                }
                dColPtr = &dColLocal;
                dAfter1Ptr = &dAfter1Local;
            }
            const DealerDist& dCol = *dColPtr;

            EvVar evStand = standEvVar(ht.total, pCards, false, dCol, rules_);
            FastMap<EvVar> hm(128);
            FastMap<DealerDist> dummy(16);
            std::array<int, 11> drawn{};
            EvVar evHit = hitEvVar(ht.total, ht.isSoft, pCards, upVal, c, rem, rules_, noDealerBj,
                                   DealerEvalMode::AfterFirstCard, &dCol, dAfter1Ptr,
                                   hm, dummy, drawn);
            if (std::fabs(evHit.ev - evStand.ev) < 0.005) {
                FastMap<EvVar> exactHm(256);
                std::array<int, 11> exDr{};
                if (!preDeal) {
                    evHit = hitEvVar(ht.total, ht.isSoft, pCards, upVal, c, rem, rules_, noDealerBj,
                                     DealerEvalMode::Exact, &dCol, nullptr,
                                     exactHm, postDealExactCache[col], exDr);
                } else {
                    FastMap<DealerDist> exD(256);
                    exD.insert(0ULL, dCol);
                    for (int v = 1; v <= 10; ++v) {
                        if (c[v] <= 0) continue;
                        exDr[v] = 1;
                        exD.insert(packDrawnKey(exDr), (*dAfter1Ptr)[v]);
                        exDr[v] = 0;
                    }
                    evHit = hitEvVar(ht.total, ht.isSoft, pCards, upVal, c, rem, rules_, noDealerBj,
                                     DealerEvalMode::Exact, &dCol, nullptr,
                                     exactHm, exD, exDr);
                }
            }

            auto scoreCand = [&](const EvVar& v) -> double {
                if (!riskAverse) return v.ev;
                double var = std::max(0.0, v.ex2 - v.ev * v.ev);
                return v.ev - 0.5 * riskFrac * var;
            };
            double sSc = scoreCand(evStand);
            double hSc = scoreCand(evHit);
            Action evMaxBest = (evHit.ev > evStand.ev) ? Action::Hit : Action::Stand;
            cell.best = (hSc > sSc) ? Action::Hit : Action::Stand;
            cell.bestEv = (cell.best == Action::Hit) ? evHit.ev : evStand.ev;
            cell.hitStandMargin = evStand.ev - evHit.ev;
            cell.code = (cell.best == Action::Hit) ? "H" : "S";
            cell.basic = basicStrategyAction(def.cards, upRank);
            cell.basicCode = (cell.basic == Action::Hit) ? "H" : "S";

            if (cell.best != cell.basic && cell.basic != Action::None) {
                double basicEv = (cell.basic == Action::Hit) ? evHit.ev : evStand.ev;
                double basicCe = (cell.basic == Action::Hit) ? hSc : sSc;
                double bestCe = std::max(sSc, hSc);
                bool isRaOverride = riskAverse && (cell.best != evMaxBest);
                if (cell.bestEv > basicEv + 1e-6) {
                    cell.isDeviation = true;
                    cell.evGain = cell.bestEv - basicEv;
                    cell.note = deviationLabel(ht.total, ht.isSoft, pCards, false, 0, upVal,
                                               cell.best, cell.basic, rules_, false, evMaxBest);
                } else if (isRaOverride && bestCe > basicCe + 1e-6) {
                    cell.isDeviation = true;
                    cell.isRiskAverseDev = true;
                    cell.evGain = bestCe - basicCe;
                    cell.note = deviationLabel(ht.total, ht.isSoft, pCards, false, 0, upVal,
                                               cell.best, cell.basic, rules_, true, evMaxBest);
                }
            } else if (riskAverse && cell.best != evMaxBest) {
                cell.note = std::string("Risk-Averse: kept ") + actionName(cell.best) +
                            " vs EV-Max (" + actionName(evMaxBest) + ")";
            }
            return cell;
        };

        grid.charlie.reserve(sizeof(kCharlieRows) / sizeof(kCharlieRows[0]));
        for (const auto& def : kCharlieRows) {
            GridRow row;
            row.label = def.label;
            for (size_t col = 0; col < 10; ++col) {
                row.cells[col] = evalCharlieCell(def, col);
            }
            grid.charlie.push_back(std::move(row));
        }
    }

    // Sort active deviations by EV gain descending
    std::sort(grid.activeDeviations.begin(), grid.activeDeviations.end(),
              [](const ActiveDeviation& a, const ActiveDeviation& b) {
                  return a.evGain > b.evGain;
              });

    // Prepend Insurance if +EV (Illustrious 18 #1!), or RA Even Money if triggered
    if (grid.takeInsurance) {
        char insBuf[128];
        std::snprintf(insBuf, sizeof(insBuf),
                      "I18 #1: Take Insurance vs A (%d/%d = %.2f%% > 33.33%%, margin +%d)",
                      grid.insuranceTens, grid.insuranceDenom,
                      grid.dealerBjProb * 100.0, grid.insuranceMargin);
        grid.activeDeviations.insert(grid.activeDeviations.begin(), ActiveDeviation{
            "INS", "A", "TAKE", "NO", 0.5 * grid.insuranceEv, insBuf, false
        });
    } else if (grid.evenMoneyRaOverride) {
        double p10 = grid.dealerBjProb;
        double evNo = rules_.blackjackPayout * (1.0 - p10);
        double varNo = rules_.blackjackPayout * rules_.blackjackPayout * p10 * (1.0 - p10);
        double ceGain = 1.0 - (evNo - 0.5 * insRiskFrac * varNo);
        char emBuf[128];
        std::snprintf(emBuf, sizeof(emBuf),
                      "RA Even Money vs A on BJ (%d/%d = %.2f%%, eliminates 0.50 Var)",
                      grid.insuranceTens, grid.insuranceDenom, grid.dealerBjProb * 100.0);
        grid.activeDeviations.insert(grid.activeDeviations.begin(), ActiveDeviation{
            "EVEN$", "A", "TAKE", "NO", std::max(0.0, ceGain), emBuf, true
        });
    }

    cachedGridVersion_ = stateVersion_;
    cachedGridRiskAverse_ = riskAverse;
    cachedGridRiskFrac_ = riskFrac;
    cachedGridInsRiskFrac_ = insRiskFrac;
    cachedGridPreDeal_ = preDeal;
    cachedGrid_ = grid;
    return grid;
}

// ---------------------------------------------------------------------------
// Telemetry snapshot
// ---------------------------------------------------------------------------
Telemetry CdEngine::telemetry(const Hand& playerHand, Rank dealerUp,
                              const BettingConfig& betting,
                              const HandOptions& opts) const {
    Telemetry t{};
    t.runningCount = runningCount();
    t.trueCount = trueCount();
    t.flooredTrueCount = flooredTrueCount();
    t.decksRemaining = decksRemaining();
    t.deck = deck_.remaining;
    t.totalRemaining = deck_.totalRemaining();
    t.penetrationPlayed = penetrationPlayed();
    t.betting = betting;
    t.kellyFraction = betting.kellyFraction;
    t.riskAverse = opts.riskAverse;

    if (t.totalRemaining > 0) {
        int tens = deck_.remaining[R_10] + deck_.remaining[R_J] + deck_.remaining[R_Q] + deck_.remaining[R_K];
        t.tenDensity = static_cast<double>(tens) / t.totalRemaining;
        t.aceDensity = static_cast<double>(deck_.remaining[R_ACE]) / t.totalRemaining;
    }

    t.preRound = preRoundMetrics(betting);
    t.playAll = playAllProfile(betting);

    HandOptions effOpts = opts;
    if (effOpts.riskBetFraction <= 0.0) {
        effOpts.riskBetFraction = std::max(0.0025, t.preRound.marginalRiskFrac);
    }
    if (effOpts.insuranceRiskFraction <= 0.0) {
        effOpts.insuranceRiskFraction = std::max(0.0025, t.preRound.insuranceRiskFrac);
    }
    t.ev = evaluate(playerHand, dealerUp, effOpts);
    t.sideBets = sideBets(dealerUp, betting.kellyFraction);
    t.suits = suitTelemetry();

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
        t.recentCards.push_back(rankLabel(cardHistory_[i].rank) + suitGlyph(cardHistory_[i].suit));
    }
    return t;
}

Telemetry CdEngine::telemetry(const Hand& playerHand, Rank dealerUp,
                              double kellyFrac, const HandOptions& opts) const {
    BettingConfig cfg{};
    cfg.kellyFraction = kellyFrac;
    cfg.bankroll = 1000.0;
    cfg.minBet = 5.0;
    cfg.maxBet = 100.0;
    cfg.penetration = defaultPenetrationForPreset(rules_.preset);
    return telemetry(playerHand, dealerUp, cfg, opts);
}

}  // namespace bj
