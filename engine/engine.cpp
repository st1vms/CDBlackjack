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
// 8 canonical dealer outcomes: [0]=BJ, [1]=Bust 23+, [2]=Bust 22, [3..7]=Stand 17..21.
struct EvVar {
    double ev = 0.0;
    double ex2 = 0.0;
    std::array<double, 8> g{};
};

// Compact dealer distribution for standard shoes (totalCards >= 14,
// where dealer is guaranteed to finish at BJ, Bust (22 vs 23+), or Stand 17..21).
struct DealerCore {
    double probBlackjack = 0.0;
    double probBust = 0.0;
    double probBust22 = 0.0;
    std::array<double, 5> stand{};  // indices 0..4 map to totals 17..21
};

struct DealerDist {
    double probBlackjack = 0.0;
    std::array<double, 22> stand{};        // totals 17..21 (or <17 if deck empties)
    std::array<double, 9> bustByCards{};   // indices 3..8 (8 = 8+ cards)
    double probBust = 0.0;
    double probBust22 = 0.0;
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
            if (t == 22) d.probBust22 = 1.0;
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
                if (nt == 22) res.probBust22 += p;
            } else if (nt >= 18 || (nt == 17 && (!ns || !h17))) {
                res.stand[nt - 17] += p;
            } else {
                c[v]--;
                drawn[v]++;
                DealerCore sub = self(self, nt, ns, rem - 1);
                drawn[v]--;
                c[v]++;

                res.probBust += p * sub.probBust;
                res.probBust22 += p * sub.probBust22;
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
        acc.probBust22 += ph * sub.probBust22;
        for (int i = 0; i < 5; ++i) acc.stand[i] += ph * sub.stand[i];
    }

    out.probBlackjack = acc.probBlackjack;
    out.probBust = acc.probBust;
    out.probBust22 = acc.probBust22;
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
            if (t == 22) d.probBust22 = 1.0;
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
            res.probBust22 += p * sub.probBust22;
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
        out.probBust22 += ph * sub.probBust22;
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

// Fun Fun 21 Bonus 21 state (tracks 6-7-8, 7-7-7, Super Bonus 7-7-7 vs 7, split/double flags).
struct Bonus21State {
    int mask678 = 0;       // 3-bit mask of distinct {6,7,8} cards when nc <= 3
    int cnt7 = 0;          // count of 7s when all cards so far are 7 and nc <= 3
    bool isSplit = false;  // true on split hands (voids 50:1 Super Bonus, retains regular Bonus 21)
    bool isDoubled = false;// true on doubled hands (voids all Bonus 21 payouts)
    int upVal = 0;         // dealer up-card value (1..10)
};

inline Bonus21State initBonusState2(int v1, int v2, int upVal, bool isSplit) {
    Bonus21State bs{};
    bs.isSplit = isSplit;
    bs.upVal = upVal;
    if (v1 >= 6 && v1 <= 8 && v2 >= 6 && v2 <= 8 && v1 != v2) {
        bs.mask678 = (1 << (v1 - 6)) | (1 << (v2 - 6));
    }
    if (v1 == 7 && v2 == 7) {
        bs.cnt7 = 2;
    }
    return bs;
}

inline Bonus21State initBonusStateHand(const Hand& h, int upVal, bool isSplit) {
    Bonus21State bs{};
    bs.isSplit = isSplit;
    bs.upVal = upVal;
    if (h.empty() || h.size() > 3) return bs;
    int m = 0;
    bool ok678 = true;
    int c7 = 0;
    for (Rank rk : h) {
        int v = cardVal(rk);
        if (v >= 6 && v <= 8) {
            int bit = 1 << (v - 6);
            if ((m & bit) != 0) ok678 = false;
            m |= bit;
        } else {
            ok678 = false;
        }
        if (v == 7) ++c7;
    }
    if (ok678) bs.mask678 = m;
    if (c7 == static_cast<int>(h.size())) bs.cnt7 = c7;
    return bs;
}

inline Bonus21State advanceBonusState(Bonus21State bs, int prevCards, int drawnVal) {
    const int nc = prevCards + 1;
    if (nc <= 3 && bs.mask678 != 0 && drawnVal >= 6 && drawnVal <= 8) {
        const int bit = 1 << (drawnVal - 6);
        bs.mask678 = ((bs.mask678 & bit) == 0) ? (bs.mask678 | bit) : 0;
    } else {
        bs.mask678 = 0;
    }
    if (nc <= 3 && drawnVal == 7 && bs.cnt7 == prevCards) {
        bs.cnt7 = prevCards + 1;
    } else {
        bs.cnt7 = 0;
    }
    return bs;
}

inline void funFunBonusMoments(int pCards, const Bonus21State& bs, const Rules& r,
                               double& outPay, double& outPaySq) {
    outPay = 1.0;
    outPaySq = 1.0;
    if (!r.funFunBonuses || bs.isDoubled) return;
    if (pCards == 3 && bs.mask678 == 7) {
        // 6-7-8: Spades 4:1 (1/64), other suited 3:1 (3/64), mixed 2:1 (60/64)
        outPay = (1.0 / 64.0) * 4.0 + (3.0 / 64.0) * 3.0 + (60.0 / 64.0) * 2.0;
        outPaySq = (1.0 / 64.0) * 16.0 + (3.0 / 64.0) * 9.0 + (60.0 / 64.0) * 4.0;
        return;
    }
    if (pCards == 3 && bs.cnt7 == 3) {
        // Super Bonus 21: unsplit, undoubled 7-7-7 vs Dealer 7 pays 50:1!
        if (bs.upVal == 7 && !bs.isSplit) {
            outPay = 50.0;
            outPaySq = 2500.0;
            return;
        }
        // Regular 7-7-7: Spades 5:1, other suited 4:1, mixed 3:1
        outPay = (56.0 / 4960.0) * 5.0 + (168.0 / 4960.0) * 4.0 + (4736.0 / 4960.0) * 3.0;
        outPaySq = (56.0 / 4960.0) * 25.0 + (168.0 / 4960.0) * 16.0 + (4736.0 / 4960.0) * 9.0;
        return;
    }
    if (pCards == 5) { outPay = 2.0; outPaySq = 4.0; return; }
    if (pCards == 6) { outPay = 3.0; outPaySq = 9.0; return; }
    if (pCards >= 7) { outPay = 4.0; outPaySq = 16.0; return; }
}

// EV, E[X^2], and conditional dealer-outcome vector of standing on (pTotal, pCards, isNaturalBj).
// Supports Dealer 22 Push (`r.dealerPush22`), post-Free-Split Free Hands (`isFreeHand`, where loss = 0),
// and Fun Fun 21 (`r.player21AlwaysWins`, `r.funFunBonuses`).
EvVar standEvVar(int pTotal, int pCards, bool isNaturalBj,
                 const DealerDist& d, const Rules& r, bool isFreeHand = false,
                 const Bonus21State& bs = {}) {
    const double lossPay = isFreeHand ? 0.0 : -1.0;
    const double lossSq = isFreeHand ? 0.0 : 1.0;

    if (pTotal > 21) {
        EvVar b{lossPay, lossSq, {}};
        b.g.fill(lossPay);
        return b;
    }
    if (r.sixCardCharlie && pCards >= 6) {
        EvVar ch{};
        double pWin = 1.0 - d.probBlackjack;
        ch.ev = pWin * 1.0 + d.probBlackjack * lossPay;
        ch.ex2 = pWin * 1.0 + d.probBlackjack * lossSq;
        ch.g.fill(1.0);
        ch.g[0] = lossPay;
        return ch;
    }

    EvVar res{};
    if (isNaturalBj) {
        if (r.player21AlwaysWins) {
            // Fun Fun 21: Player natural BJ ALWAYS beats Dealer BJ and pays 3:2!
            res.ev = r.blackjackPayout;
            res.ex2 = r.blackjackPayout * r.blackjackPayout;
            res.g.fill(r.blackjackPayout);
            return res;
        }
        res.g[0] = 0.0;
        double pWin = 1.0 - d.probBlackjack;
        res.ev += pWin * r.blackjackPayout;
        res.ex2 += pWin * r.blackjackPayout * r.blackjackPayout;
        for (int o = 1; o < 8; ++o) res.g[o] = r.blackjackPayout;
        return res;
    }

    if (pTotal == 21 && (r.player21AlwaysWins || r.funFunBonuses)) {
        double winPay = 1.0, winPaySq = 1.0;
        funFunBonusMoments(pCards, bs, r, winPay, winPaySq);
        if (r.player21AlwaysWins) {
            // Under Peek d.probBlackjack == 0 so Player 21 wins 100% (beats Dealer 21!).
            // Under ENHC dealer natural BJ still beats a non-BJ 21, while dealer non-BJ 21 loses.
            const double pWin = 1.0 - d.probBlackjack;
            res.ev = pWin * winPay + d.probBlackjack * lossPay;
            res.ex2 = pWin * winPaySq + d.probBlackjack * lossSq;
            res.g.fill(winPay);
            res.g[0] = lossPay;
            return res;
        }
        // funFunBonuses without player21AlwaysWins: beats Bust/17..20 at winPay, pushes 21
        if (d.probBlackjack > 0.0) {
            res.ev += d.probBlackjack * lossPay;
            res.ex2 += d.probBlackjack * lossSq;
        }
        res.g[0] = lossPay;
        const double pBust22 = std::clamp(d.probBust22, 0.0, d.probBust);
        const double pBust23 = std::max(0.0, d.probBust - pBust22);
        const double pBustWin = r.dealerPush22 ? pBust23 : d.probBust;
        res.ev += pBustWin * winPay;
        res.ex2 += pBustWin * winPaySq;
        res.g[1] = winPay;
        res.g[2] = r.dealerPush22 ? 0.0 : winPay;
        for (int t = 4; t <= 21; ++t) {
            double pt = d.stand[t];
            double pay = (t < 21) ? winPay : 0.0;
            double paySq = (t < 21) ? winPaySq : 0.0;
            if (t >= 17) res.g[3 + (t - 17)] = pay;
            if (pt == 0.0 || pay == 0.0) continue;
            res.ev += pt * pay;
            res.ex2 += pt * paySq;
        }
        return res;
    }

    if (d.probBlackjack > 0.0) {
        res.ev += d.probBlackjack * lossPay;
        res.ex2 += d.probBlackjack * lossSq;
    }
    res.g[0] = lossPay;

    const double pBust22 = std::clamp(d.probBust22, 0.0, d.probBust);
    const double pBust23 = std::max(0.0, d.probBust - pBust22);
    const double pBustWin = r.dealerPush22 ? pBust23 : d.probBust;
    res.ev += pBustWin * 1.0;
    res.ex2 += pBustWin * 1.0;
    res.g[1] = 1.0;
    res.g[2] = r.dealerPush22 ? 0.0 : 1.0;

    for (int t = 4; t <= 21; ++t) {
        double pt = d.stand[t];
        double pay = (pTotal > t) ? 1.0 : ((pTotal < t) ? lossPay : 0.0);
        if (t >= 17) res.g[3 + (t - 17)] = pay;
        if (pt == 0.0) continue;
        if (pay != 0.0) {
            res.ev += pt * pay;
            res.ex2 += pt * (pay * pay);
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

// Exact shared-dealer covariance Cov(X1, X2) across dealer's 8 terminal outcomes.
inline double sharedDealerCov(const EvVar& a, const EvVar& b, const DealerDist& d) {
    const double pBust22 = std::clamp(d.probBust22, 0.0, d.probBust);
    const double pBust23 = std::max(0.0, d.probBust - pBust22);
    const double probs[8] = {
        d.probBlackjack, pBust23, pBust22,
        d.stand[17], d.stand[18], d.stand[19], d.stand[20], d.stand[21]
    };
    double pSum = 0.0, ma = 0.0, mb = 0.0, mab = 0.0;
    for (int o = 0; o < 8; ++o) {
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
    for (int o = 0; o < 8; ++o) out.g[o] = a.g[o] + b.g[o];
    return out;
}

inline EvVar scaleIdenticalSplitHands(const EvVar& one, int k, const DealerDist& d) {
    if (k <= 0) return EvVar{};
    if (k == 1) return one;
    EvVar out{};
    out.ev = k * one.ev;
    double cov = sharedDealerCov(one, one, d);
    out.ex2 = k * one.ex2 + k * (k - 1) * (one.ev * one.ev + cov);
    for (int o = 0; o < 8; ++o) out.g[o] = k * one.g[o];
    return out;
}

inline bool isFreeDoubleHand(int pTotal, bool pSoft, int pCards, const Rules& r) {
    return r.freeDouble9_10_11 && pCards == 2 && !pSoft && (pTotal >= 9 && pTotal <= 11);
}

inline bool canDoubleHand(int pTotal, bool pSoft, int pCards, bool isPostSplit,
                          bool splitAcesNoHit, bool isFreeHand, const Rules& r) {
    const bool validCardCount = (pCards == 2) || (r.doubleOnAnyCards && pCards >= 2);
    if (!validCardCount || splitAcesNoHit || pTotal >= 21) return false;
    if (isPostSplit && !r.doubleAfterSplit) return false;
    if (isFreeDoubleHand(pTotal, pSoft, pCards, r)) return true;
    if (r.freeDouble9_10_11 && (r.freeBetRestrictPaidDbl || isFreeHand)) return false;
    return !isFreeHand;
}

inline bool isFreeSplitPair(int pairVal, const Rules& r) {
    return r.freeSplitNoTens && pairVal != 10;
}

inline bool canSplitPair(int pairVal, int splitsUsed, bool isPostSplit, const Rules& r) {
    if (splitsUsed >= r.maxSplits) return false;
    if (isPostSplit && pairVal == 1 && !r.resplitAces) return false;
    if (pairVal == 10 && r.freeSplitNoTens && r.freeBetRestrictSplitTens) return false;
    return true;
}

// 1x base outcome of drawing exactly 1 card and standing (real-money hand).
// Multiply by M in {2, 3, 4} via scalePaidMult() for Double, Triple, and Quadruple Down!
// Note: Doubling voids Fun Fun 21 Bonus 21 payouts (`isDoubled = true`), while retaining `player21AlwaysWins`.
EvVar oneCardStandEvVar(int pTotal, bool pSoft, int pCards, int upVal, Counts& c, int rem,
                        const Rules& r, bool noDealerBj, DealerEvalMode mode,
                        const DealerDist* fallbackDealer,
                        const std::array<DealerDist, 11>* dAfter1,
                        FastMap<DealerDist>& dealerByDrawn,
                        std::array<int, 11>& drawn,
                        bool isSplit = false) {
    Bonus21State dblBs{0, 0, isSplit, /*isDoubled=*/true, upVal};
    if (!canPlayerDraw(c, rem, upVal, noDealerBj)) {
        DealerDist dLocal;
        const DealerDist* d = fallbackDealer;
        if (mode == DealerEvalMode::Exact) {
            dLocal = exactDealerDist(upVal, c, rem, r.dealerHitsSoft17, noDealerBj, false);
            d = &dLocal;
        }
        return standEvVar(pTotal, pCards, false, *d, r, false, dblBs);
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
            s = standEvVar(nt, nc, false, *dSub, r, false, dblBs);
            drawn[v]--;
            c[v]++;
        }

        res.ev += p * s.ev;
        res.ex2 += p * s.ex2;
        for (int o = 0; o < 8; ++o) res.g[o] += p * s.g[o];
    }
    return res;
}

inline EvVar scalePaidMult(const EvVar& base1x, int mult) {
    const double m = static_cast<double>(mult);
    EvVar out{m * base1x.ev, (m * m) * base1x.ex2, {}};
    for (int o = 0; o < 8; ++o) out.g[o] = m * base1x.g[o];
    return out;
}

// Recursive exact hit EV, E[X^2], and conditional dealer vector.
// Uses exact American Peek Bayesian conditioning when `noDealerBj == true`,
// zero-loss free-token payoffs when `isFreeHand == true`, and Fun Fun 21 Bonus 21 +
// multi-card Double-Anytime when `r.funFunBonuses` / `r.doubleOnAnyCards` are active.
EvVar hitEvVar(int pTotal, bool pSoft, int pCards, int upVal, Counts& c, int rem,
               const Rules& r, bool noDealerBj, DealerEvalMode mode,
               const DealerDist* fallbackDealer,
               const std::array<DealerDist, 11>* dAfter1,
               FastMap<EvVar>& hitMemo,
               FastMap<DealerDist>& dealerByDrawn,
               std::array<int, 11>& drawn,
               int depth = 0,
               bool isFreeHand = false,
               Bonus21State bs = {}) {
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
        EvVar s = standEvVar(pTotal, pCards, false, d, r, isFreeHand, bs);
        if (mode != DealerEvalMode::AfterFirstCard || depth == 0) {
            hitMemo.insert(key, s);
        }
        return s;
    }

    const double lossPay = isFreeHand ? 0.0 : -1.0;
    const double lossSq = isFreeHand ? 0.0 : 1.0;
    EvVar res{};
    for (int v = 1; v <= 10; ++v) {
        double p = playerDrawProb(v, c, rem, upVal, noDealerBj);
        if (p <= 0.0) continue;

        bool ns = pSoft;
        int nt = addCardTotal(pTotal, ns, v);
        int nc = pCards + 1;
        Bonus21State nbs = r.funFunBonuses ? advanceBonusState(bs, pCards, v) : bs;
        EvVar sub{};

        if (nt > 21) {
            sub = {lossPay, lossSq, {}};
            sub.g.fill(lossPay);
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
                sub = standEvVar(nt, nc, false, *dSub, r, isFreeHand, nbs);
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

            EvVar sEv = standEvVar(nt, nc, false, *dSub, r, isFreeHand, nbs);
            if (nt == 21 || nc >= 12) {
                sub = sEv;
            } else {
                const DealerDist* recFallback = (mode == DealerEvalMode::AfterFirstCard && depth == 0)
                    ? fallbackDealer
                    : dSub;
                sub = hitEvVar(nt, ns, nc, upVal, c, rem - 1, r, noDealerBj,
                               nextMode, recFallback, nullptr, hitMemo, dealerByDrawn, drawn,
                               depth + 1, isFreeHand, nbs);
                if (sEv.ev >= sub.ev) sub = sEv;
                if (r.doubleOnAnyCards && canDoubleHand(nt, ns, nc, nbs.isSplit, false, isFreeHand, r)) {
                    EvVar d2 = scalePaidMult(
                        oneCardStandEvVar(nt, ns, nc, upVal, c, rem - 1, r, noDealerBj,
                                          nextMode, dSub, nullptr, dealerByDrawn, drawn, nbs.isSplit),
                        2);
                    if (d2.ev > sub.ev) sub = d2;
                }
            }
            drawn[v]--;
            c[v]++;
        }

        res.ev += p * sub.ev;
        res.ex2 += p * sub.ex2;
        for (int o = 0; o < 8; ++o) res.g[o] += p * sub.g[o];
    }

    if (mode != DealerEvalMode::AfterFirstCard || depth == 0) {
        hitMemo.insert(key, res);
    }
    return res;
}

// House-funded Free Double (Free Bet Blackjack on 2-card Hard 9, 10, 11):
//   - Win: +2.0 (original stake + 1u win + 1u free-bet token win)
//   - Push / Dealer 22: 0.0
//   - Lose / Bust: -1.0 on a real-money hand, 0.0 on a post-Free-Split Free Hand!
EvVar freeDoubleEvVar(int pTotal, bool pSoft, int pCards, int upVal, Counts& c, int rem,
                      const Rules& r, bool noDealerBj, DealerEvalMode mode,
                      const DealerDist* fallbackDealer,
                      const std::array<DealerDist, 11>* dAfter1,
                      FastMap<DealerDist>& dealerByDrawn,
                      std::array<int, 11>& drawn,
                      bool isFreeHand = false) {
    (void)pCards;
    const double lossPay = isFreeHand ? 0.0 : -1.0;
    const double lossSq = isFreeHand ? 0.0 : 1.0;

    auto standFreeDbl = [&](int nt, const DealerDist& d) -> EvVar {
        if (nt > 21) {
            EvVar b{lossPay, lossSq, {}};
            b.g.fill(lossPay);
            return b;
        }
        EvVar s{};
        if (d.probBlackjack > 0.0) {
            s.ev += d.probBlackjack * lossPay;
            s.ex2 += d.probBlackjack * lossSq;
        }
        s.g[0] = lossPay;

        const double pBust22 = std::clamp(d.probBust22, 0.0, d.probBust);
        const double pBust23 = std::max(0.0, d.probBust - pBust22);
        const double pBustWin = r.dealerPush22 ? pBust23 : d.probBust;
        s.ev += pBustWin * 2.0;
        s.ex2 += pBustWin * 4.0;
        s.g[1] = 2.0;
        s.g[2] = r.dealerPush22 ? 0.0 : 2.0;

        for (int t = 4; t <= 21; ++t) {
            double pt = d.stand[t];
            double pay = (nt > t) ? 2.0 : ((nt < t) ? lossPay : 0.0);
            if (t >= 17) s.g[3 + (t - 17)] = pay;
            if (pt == 0.0) continue;
            if (pay != 0.0) {
                s.ev += pt * pay;
                s.ex2 += pt * (pay * pay);
            }
        }
        return s;
    };

    if (!canPlayerDraw(c, rem, upVal, noDealerBj)) {
        DealerDist dLocal;
        const DealerDist* d = fallbackDealer;
        if (mode == DealerEvalMode::Exact) {
            dLocal = exactDealerDist(upVal, c, rem, r.dealerHitsSoft17, noDealerBj, false);
            d = &dLocal;
        }
        return standFreeDbl(pTotal, *d);
    }

    EvVar res{};
    for (int v = 1; v <= 10; ++v) {
        double p = playerDrawProb(v, c, rem, upVal, noDealerBj);
        if (p <= 0.0) continue;

        bool ns = pSoft;
        int nt = addCardTotal(pTotal, ns, v);
        EvVar s{};
        if (nt > 21) {
            s = {lossPay, lossSq, {}};
            s.g.fill(lossPay);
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
            s = standFreeDbl(nt, *dSub);
            drawn[v]--;
            c[v]++;
        }

        res.ev += p * s.ev;
        res.ex2 += p * s.ex2;
        for (int o = 0; o < 8; ++o) res.g[o] += p * s.g[o];
    }
    return res;
}

// Evaluate a single post-split 2-card hand {pairVal, cCard} with NO further splits
// and NO 3:2 natural Blackjack. Supports Power BJ post-split 2x/3x/4x, Free Bet BJ Free Hands,
// and Fun Fun 21 Bonus 21 + Double-on-any-cards.
EvVar playPostSplitSingle(int pairVal, int cCard, int upVal, Counts& c, int rem,
                          const Rules& r, bool noDealerBj, const DealerDist& dBase,
                          bool isFreeHand = false) {
    bool soft = false;
    int t = 0;
    t = addCardTotal(t, soft, pairVal);
    t = addCardTotal(t, soft, cCard);
    Bonus21State bsPost = initBonusState2(pairVal, cCard, upVal, /*isSplit=*/true);

    // Aces split: 1 card per Ace unless hitSplitAces is enabled.
    EvVar best = standEvVar(t, 2, false, dBase, r, isFreeHand, bsPost);
    if (pairVal == 1 && !r.hitSplitAces) {
        return best;
    }

    if (t < 21) {
        FastMap<EvVar> hm(256);
        FastMap<DealerDist> dummyDealer(16);
        std::array<int, 11> drawn{};
        EvVar h = hitEvVar(t, soft, 2, upVal, c, rem, r, noDealerBj,
                           DealerEvalMode::Fixed, &dBase, nullptr, hm, dummyDealer, drawn, 0, isFreeHand, bsPost);
        if (h.ev > best.ev) best = h;

        const bool splitAcesNoHit = (pairVal == 1 && !r.hitSplitAces);
        if (canDoubleHand(t, soft, 2, true, splitAcesNoHit, isFreeHand, r)) {
            if (isFreeDoubleHand(t, soft, 2, r)) {
                EvVar fd = freeDoubleEvVar(t, soft, 2, upVal, c, rem, r, noDealerBj,
                                           DealerEvalMode::Fixed, &dBase, nullptr, dummyDealer, drawn, isFreeHand);
                if (fd.ev > best.ev) best = fd;
            } else {
                EvVar s1 = oneCardStandEvVar(t, soft, 2, upVal, c, rem, r, noDealerBj,
                                             DealerEvalMode::Fixed, &dBase, nullptr, dummyDealer, drawn, true);
                EvVar d2 = scalePaidMult(s1, 2);
                if (d2.ev > best.ev) best = d2;
                if (r.tripleQuadruple) {
                    EvVar d4 = scalePaidMult(s1, 4);
                    if (d4.ev > best.ev) best = d4;
                }
            }
        }
    }
    return best;
}

// Evaluate splitting a pair of `pairVal` with remaining split budget `splitsAllowed`
// and exact shared-dealer covariance across split hands (including 1 Real + 1..3 Free hands in Free Bet BJ).
EvVar splitEvVar(int pairVal, int upVal, Counts& c, int rem, const Rules& r,
                 bool noDealerBj, int splitsAllowed, bool exactTwoHand,
                 const DealerDist& dRoot,
                 const std::array<DealerDist, 11>* dAfter1Opt = nullptr,
                 bool parentIsFreeHand = false) {
    if (!canPlayerDraw(c, rem, upVal, noDealerBj) || rem < 2 || splitsAllowed <= 0) {
        return {-std::numeric_limits<double>::infinity(), 0.0, {}};
    }
    if (pairVal == 10 && r.freeSplitNoTens && r.freeBetRestrictSplitTens) {
        return {-std::numeric_limits<double>::infinity(), 0.0, {}};
    }

    int extraResplits = splitsAllowed - 1;
    if (pairVal == 1 && !r.resplitAces) {
        extraResplits = 0;
    }

    const bool freeSplit = isFreeSplitPair(pairVal, r);
    const bool h1Free = parentIsFreeHand;
    const bool h2Free = parentIsFreeHand || freeSplit;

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
            EvVar ev1 = playPostSplitSingle(pairVal, c1, upVal, c, rem - 1, r, noDealerBj, d1, h1Free);

            EvVar ev2{};
            if (canPlayerDraw(c, rem - 1, upVal, noDealerBj)) {
                for (int c2 = 1; c2 <= 10; ++c2) {
                    double p2 = playerDrawProb(c2, c, rem - 1, upVal, noDealerBj);
                    if (p2 <= 0.0) continue;
                    c[c2]--;
                    DealerDist d2 = exactDealerDist(upVal, c, rem - 2, r.dealerHitsSoft17, noDealerBj, false);
                    EvVar s2 = playPostSplitSingle(pairVal, c2, upVal, c, rem - 2, r, noDealerBj, d2, h2Free);
                    c[c2]++;
                    ev2.ev += p2 * s2.ev;
                    ev2.ex2 += p2 * s2.ex2;
                    for (int o = 0; o < 8; ++o) ev2.g[o] += p2 * s2.g[o];
                }
            }
            c[c1]++;

            EvVar comb = combineSplitHands(ev1, ev2, d1);
            total.ev += p1 * comb.ev;
            total.ex2 += p1 * comb.ex2;
            for (int o = 0; o < 8; ++o) total.g[o] += p1 * comb.g[o];
        }
        return total;
    }

    // Fast multi-split / grid / pre-round path with precomputed one-card outcomes
    // and exact shared-dealer covariance across all 2..4 split hands (Real + Free).
    const bool needReal = !h1Free || !h2Free;
    const bool needFree = h1Free || h2Free;
    EvVar oneCardReal[11]{};
    EvVar oneCardFree[11]{};
    for (int c1 = 1; c1 <= 10; ++c1) {
        if (c[c1] <= 0) continue;
        c[c1]--;
        DealerDist d1 = dAfter1Opt
            ? (*dAfter1Opt)[c1]
            : exactDealerDist(upVal, c, rem - 1, r.dealerHitsSoft17, noDealerBj, false);
        if (needReal) oneCardReal[c1] = playPostSplitSingle(pairVal, c1, upVal, c, rem - 1, r, noDealerBj, d1, false);
        if (needFree) oneCardFree[c1] = playPostSplitSingle(pairVal, c1, upVal, c, rem - 1, r, noDealerBj, d1, true);
        c[c1]++;
    }

    auto buildAvgNonV = [&](const EvVar (&oneCard)[11]) -> EvVar {
        EvVar avg{};
        double sumQ = 0.0;
        for (int c1 = 1; c1 <= 10; ++c1) {
            if (c1 == pairVal) continue;
            double q = playerDrawProb(c1, c, rem, upVal, noDealerBj);
            if (q <= 0.0) continue;
            sumQ += q;
            avg.ev += q * oneCard[c1].ev;
            avg.ex2 += q * oneCard[c1].ex2;
            for (int o = 0; o < 8; ++o) avg.g[o] += q * oneCard[c1].g[o];
        }
        if (sumQ > 0.0) {
            double inv = 1.0 / sumQ;
            avg.ev *= inv;
            avg.ex2 *= inv;
            for (int o = 0; o < 8; ++o) avg.g[o] *= inv;
        }
        return avg;
    };
    const EvVar avgNonVReal = needReal ? buildAvgNonV(oneCardReal) : EvVar{};
    const EvVar avgNonVFree = needFree ? buildAvgNonV(oneCardFree) : EvVar{};

    const int origV = c[pairVal];
    const int origNonV = rem - origV;
    const bool peekCond = noDealerBj && (upVal == 1 || upVal == 10);
    const int bjVal = (upVal == 1) ? 10 : 1;

    auto recPending = [&](auto& self, int realPend, int freePend, int splitsLeft, int nonVDrawn) -> EvVar {
        int vDrawn = origV - c[pairVal];
        int curRem = rem - vDrawn - nonVDrawn;
        if ((realPend + freePend) <= 0 || curRem <= 0) return EvVar{};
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
            auto makeOne = [&](const EvVar (&oc)[11], const EvVar& avgNv) -> EvVar {
                EvVar one{};
                one.ev = pv * oc[pairVal].ev + pNonV * avgNv.ev;
                one.ex2 = pv * oc[pairVal].ex2 + pNonV * avgNv.ex2;
                for (int o = 0; o < 8; ++o) {
                    one.g[o] = pv * oc[pairVal].g[o] + pNonV * avgNv.g[o];
                }
                return one;
            };
            if (freePend == 0) {
                return scaleIdenticalSplitHands(makeOne(oneCardReal, avgNonVReal), realPend, dRoot);
            }
            if (realPend == 0) {
                return scaleIdenticalSplitHands(makeOne(oneCardFree, avgNonVFree), freePend, dRoot);
            }
            EvVar rPart = scaleIdenticalSplitHands(makeOne(oneCardReal, avgNonVReal), realPend, dRoot);
            EvVar fPart = scaleIdenticalSplitHands(makeOne(oneCardFree, avgNonVFree), freePend, dRoot);
            return combineSplitHands(rPart, fPart, dRoot);
        }

        const bool resolvingReal = (realPend > 0);
        const EvVar& curAvgNonV = resolvingReal ? avgNonVReal : avgNonVFree;
        const EvVar& curPairCard = resolvingReal ? oneCardReal[pairVal] : oneCardFree[pairVal];
        const int nextRealAfterOne = resolvingReal ? (realPend - 1) : realPend;
        const int nextFreeAfterOne = resolvingReal ? freePend : (freePend - 1);

        EvVar res{};
        if (pNonV > 0.0) {
            EvVar remAfterNonV = self(self, nextRealAfterOne, nextFreeAfterOne, splitsLeft, nonVDrawn + 1);
            EvVar comb = combineSplitHands(curAvgNonV, remAfterNonV, dRoot);
            res.ev += pNonV * comb.ev;
            res.ex2 += pNonV * comb.ex2;
            for (int o = 0; o < 8; ++o) res.g[o] += pNonV * comb.g[o];
        }
        if (pv > 0.0) {
            c[pairVal]--;
            EvVar remNo = self(self, nextRealAfterOne, nextFreeAfterOne, splitsLeft, nonVDrawn);
            EvVar optNo = combineSplitHands(curPairCard, remNo, dRoot);
            // Re-splitting adds a Free Hand if freeSplit is active, else a Real Hand!
            const int resplitReal = freeSplit ? realPend : (realPend + 1);
            const int resplitFree = freeSplit ? (freePend + 1) : freePend;
            EvVar optYes = self(self, resplitReal, resplitFree, splitsLeft - 1, nonVDrawn);
            c[pairVal]++;
            const EvVar& chosen = (optYes.ev > optNo.ev) ? optYes : optNo;
            res.ev += pv * chosen.ev;
            res.ex2 += pv * chosen.ex2;
            for (int o = 0; o < 8; ++o) res.g[o] += pv * chosen.g[o];
        }
        return res;
    };

    const int initReal = (h1Free ? 0 : 1) + (h2Free ? 0 : 1);
    const int initFree = (h1Free ? 1 : 0) + (h2Free ? 1 : 0);
    return recPending(recPending, initReal, initFree, extraResplits, 0);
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

inline std::string formatGridCode(Action best, double evStand, double evHit, double evSplit,
                                  bool freeDbl = false, bool freeSpl = false) {
    if (best == Action::Quadruple) {
        return (evStand > evHit) ? "4s" : "4x";
    }
    if (best == Action::Triple) {
        return (evStand > evHit) ? "3s" : "3x";
    }
    if (best == Action::Double) {
        if (freeDbl) return (evStand > evHit) ? "FDs" : "FD";
        return (evStand > evHit) ? "Ds" : "D";
    }
    if (best == Action::Surrender) {
        Action fb = Action::Hit;
        double fbVal = evHit;
        if (evStand > fbVal) { fb = Action::Stand; fbVal = evStand; }
        if (std::isfinite(evSplit) && evSplit > fbVal) { fb = Action::Split; }
        return (fb == Action::Split) ? "Rp" : (fb == Action::Stand ? "Rs" : "Rh");
    }
    if (best == Action::Split) return freeSpl ? "FP" : "P";
    if (best == Action::Stand) return "S";
    if (best == Action::Hit) return "H";
    return "—";
}

// Live Next-Card & Dealer-Hidden-Card probabilities driving any hand decision.
struct NextCardImpact {
    double nextBustProb = 0.0;
    double nextBustDelta = 0.0;
    double nextPatProb = 0.0;
    double nextPatDelta = 0.0;
    double dealerHolePatProb = 0.0;
    double dealerBustProb = 0.0;
    double dealerPush22Prob = 0.0;
};

inline double dealerHolePatProbOnCounts(int upVal, const Counts& c, int rem,
                                        bool h17, bool noDealerBj) {
    if (upVal < 1 || upVal > 10 || rem <= 0) return 0.0;
    int validH = rem;
    if (noDealerBj) {
        if (upVal == 1) validH -= c[10];
        else if (upVal == 10) validH -= c[1];
    }
    if (validH <= 0) return 0.0;
    const int upTotal = (upVal == 1) ? 11 : upVal;
    const bool upSoft = (upVal == 1);
    double pat = 0.0;
    for (int h = 1; h <= 10; ++h) {
        if (noDealerBj && ((upVal == 1 && h == 10) || (upVal == 10 && h == 1))) continue;
        if (c[h] <= 0) continue;
        if ((upVal == 1 && h == 10) || (upVal == 10 && h == 1)) continue;
        bool ns = upSoft;
        int nt = addCardTotal(upTotal, ns, h);
        if (nt >= 18 || (nt == 17 && (!ns || !h17))) {
            pat += static_cast<double>(c[h]) / validH;
        }
    }
    return pat;
}

inline void nextCardDrawSummary(int pTotal, bool pSoft, int upVal,
                                const Counts& c, int rem, bool noDealerBj,
                                double& outBust, double& outPat) {
    outBust = 0.0;
    outPat = 0.0;
    if (pTotal >= 21 || !canPlayerDraw(c, rem, upVal, noDealerBj)) return;
    for (int v = 1; v <= 10; ++v) {
        double p = playerDrawProb(v, c, rem, upVal, noDealerBj);
        if (p <= 0.0) continue;
        bool ns = pSoft;
        int nt = addCardTotal(pTotal, ns, v);
        if (nt > 21) outBust += p;
        else if (nt >= 17 && nt <= 21) outPat += p;
    }
}

inline NextCardImpact computeNextCardImpact(int pTotal, bool pSoft, int upVal,
                                            const Counts& cLive, int remLive,
                                            const Counts& cFresh, int remFresh,
                                            const DealerDist& dLive,
                                            bool h17, bool noDealerBj) {
    NextCardImpact out{};
    double fBust = 0.0, fPat = 0.0;
    nextCardDrawSummary(pTotal, pSoft, upVal, cLive, remLive, noDealerBj, out.nextBustProb, out.nextPatProb);
    nextCardDrawSummary(pTotal, pSoft, upVal, cFresh, remFresh, noDealerBj, fBust, fPat);
    out.nextBustDelta = out.nextBustProb - fBust;
    out.nextPatDelta = out.nextPatProb - fPat;
    out.dealerHolePatProb = dealerHolePatProbOnCounts(upVal, cLive, remLive, h17, noDealerBj);
    out.dealerBustProb = dLive.probBust;
    out.dealerPush22Prob = dLive.probBust22;
    return out;
}

// Comprehensive deviation labeling: Illustrious 18, Fab 4, Expanded Hard, Soft,
// Pairs, Surrender, ENHC, 6-Card Charlie, Power BJ, Free Bet, Fun Fun 21, and Risk-Averse deviations.
std::string deviationLabel(int total, bool isSoft, int numCards,
                           bool isPairHand, int pairVal, int upVal,
                           Action cdAction, Action basicAction,
                           const Rules& r, bool isRaDev = false,
                           Action evMaxAction = Action::None,
                           bool isFreeHand = false,
                           bool isBonus21Row = false) {
    if (isRaDev && evMaxAction != Action::None && cdAction != evMaxAction) {
        return std::string("Risk-Averse: ") + actionName(cdAction) +
               " vs EV-Max (" + actionName(evMaxAction) + ")";
    }

    const std::string uName = (upVal == 1) ? "A" : std::to_string(upVal);
    const std::string hBase = isSoft
        ? ("A," + std::to_string(std::max(1, total - 11)))
        : std::to_string(total);

    if (isFreeHand) {
        const char* actLbl = (cdAction == Action::Double && isFreeDoubleHand(total, isSoft, numCards, r))
            ? "Free Double"
            : actionName(cdAction);
        return std::string("Free-Hand Dev: ") + actLbl + " " + hBase + " vs " + uName +
               " (over " + actionName(basicAction) + ")";
    }

    if (r.funFunBonuses || r.doubleOnAnyCards) {
        if (isBonus21Row || numCards >= 3) {
            std::string hLbl = isSoft ? ("S" + std::to_string(total)) : std::to_string(total);
            if (cdAction == Action::Double && numCards >= 3) {
                return "Fun21 " + std::to_string(numCards) + "c Double Dev: Double " + hLbl +
                       " vs " + uName + " (over " + actionName(basicAction) + ")";
            }
            if (isPairHand && pairVal == 7 && upVal == 7) {
                return std::string("Super Bonus 50:1 Dev: ") + actionName(cdAction) +
                       " 7,7 vs 7 (over " + actionName(basicAction) + ")";
            }
            return std::string("Bonus 21 CD Dev: ") + actionName(cdAction) + " " +
                   std::to_string(numCards) + "c " + hLbl + " vs " + uName +
                   " (over " + actionName(basicAction) + ")";
        }
        if (isPairHand && pairVal == 7 && upVal == 7) {
            return std::string("Super Bonus 50:1 Dev: ") + actionName(cdAction) +
                   " 7,7 vs 7 (over " + actionName(basicAction) + ")";
        }
    }

    if (r.tripleQuadruple &&
        (cdAction == Action::Quadruple || cdAction == Action::Triple ||
         basicAction == Action::Quadruple || basicAction == Action::Triple)) {
        std::string subj = isPairHand
            ? ((pairVal == 1) ? "A,A" : (std::to_string(pairVal) + "," + std::to_string(pairVal)))
            : hBase;
        if (cdAction == Action::Quadruple) {
            return "Power 4x Dev: Quadruple " + subj + " vs " + uName +
                   " (over " + actionName(basicAction) + ")";
        }
        if (cdAction == Action::Triple) {
            return "Power 3x Dev: Triple " + subj + " vs " + uName +
                   " (over " + actionName(basicAction) + ")";
        }
        if (cdAction == Action::Double && basicAction == Action::Quadruple) {
            return "Power Defensive 2x: Double " + subj + " vs " + uName + " (1c EV < 0, beats 4x & Hit)";
        }
        return std::string("Power Dev: ") + actionName(cdAction) + " " + subj + " vs " + uName +
               " (over " + actionName(basicAction) + ")";
    }

    if (r.dealerPush22 || r.freeDouble9_10_11 || r.freeSplitNoTens) {
        if (isPairHand && isFreeSplitPair(pairVal, r)) {
            std::string pName = (pairVal == 1) ? "A,A" : (std::to_string(pairVal) + "," + std::to_string(pairVal));
            if (cdAction == Action::Split) {
                return "Free Bet Dev: Free Split " + pName + " vs " + uName;
            }
            if (basicAction == Action::Split) {
                const char* actLbl = (cdAction == Action::Double && isFreeDoubleHand(total, isSoft, numCards, r))
                    ? "Free Double"
                    : actionName(cdAction);
                return std::string("Free Bet Dev: ") + actLbl + " " + pName + " vs " + uName + " (over Free Split)";
            }
        }
        if (cdAction == Action::Double && isFreeDoubleHand(total, isSoft, numCards, r)) {
            return "Free Bet Dev: Free Double " + hBase + " vs " + uName + " (over " + actionName(basicAction) + ")";
        }
        if (basicAction == Action::Double && isFreeDoubleHand(total, isSoft, numCards, r)) {
            return std::string("Free Bet Dev: ") + actionName(cdAction) + " " + hBase + " vs " + uName + " (over Free Double)";
        }
    }

    if (r.sixCardCharlie && numCards >= 3 &&
        ((cdAction == Action::Hit && basicAction == Action::Stand) ||
         (cdAction == Action::Stand && basicAction == Action::Hit))) {
        std::string hLbl = isSoft ? ("S" + std::to_string(total)) : std::to_string(total);
        return std::to_string(numCards) + "-Card Charlie CD " + actionName(cdAction) +
               " (" + hLbl + " vs " + uName + ")";
    }

    // Pairs (note: 5,5 is never split in Blackjack and intentionally falls through to Hard 10 labels!)
    if (isPairHand && (pairVal != 5 || cdAction == Action::Split)) {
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

struct PreRoundAux {
    std::array<std::array<std::array<double, 11>, 11>, 11> mainEvTriple{};
    std::array<double, 11> mainNoBjByUp{};
    std::array<double, 11> mainBustNumByUp{};
    std::array<double, 11> bustProbNoBjByUp{};
    double playerBjMainEv = 1.43;
};

// Compute exact pre-round EV, single-hand variance, and shared-dealer multi-hand
// covariance Cov(X_1, X_2) for a given shoe state `deck` and `rules`.
// Uses per-upcard cached exact dealer distributions (depth-1 exact for hits/doubles/splits),
// exact American Peek Bayesian conditioning, shared-dealer split covariance, exact
// Insurance EV & variance, and Bayes-weighted Law of Total Covariance over (up, D).
void computePreRoundEvVar(const DeckState& deck, const Rules& rules,
                          double& outEv, double& outVar, double& outCov,
                          PreRoundAux* auxOut = nullptr) {
    if (auxOut) {
        for (auto& m : auxOut->mainEvTriple) for (auto& row : m) row.fill(0.0);
        auxOut->mainNoBjByUp.fill(0.0);
        auxOut->mainBustNumByUp.fill(0.0);
        auxOut->bustProbNoBjByUp.fill(0.0);
        auxOut->playerBjMainEv = rules.blackjackPayout * 0.95;
    }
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
    double sumPbjW = 0.0;
    double sumPbjEv = 0.0;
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
        double numUp[8]{};
        double denUp[8]{};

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

                    const Bonus21State bs2 = initBonusState2(p1, p2, up, false);
                    EvVar best = standEvVar(t, 2, false, dUse, rules, false, bs2);

                    FastMap<EvVar> hm(128);
                    FastMap<DealerDist> dummy(16);
                    std::array<int, 11> dr{};
                    EvVar hEv = hitEvVar(t, soft, 2, up, c, rem3, rules, noBj,
                                         DealerEvalMode::AfterFirstCard, &dUse, &dAfter1,
                                         hm, dummy, dr, 0, false, bs2);
                    if (hEv.ev > best.ev) best = hEv;

                    if (canDoubleHand(t, soft, 2, false, false, false, rules)) {
                        if (isFreeDoubleHand(t, soft, 2, rules)) {
                            EvVar fdEv = freeDoubleEvVar(t, soft, 2, up, c, rem3, rules, noBj,
                                                         DealerEvalMode::AfterFirstCard, &dUse, &dAfter1,
                                                         dummy, dr, false);
                            if (fdEv.ev > best.ev) best = fdEv;
                        } else {
                            EvVar s1 = oneCardStandEvVar(t, soft, 2, up, c, rem3, rules, noBj,
                                                         DealerEvalMode::AfterFirstCard, &dUse, &dAfter1,
                                                         dummy, dr, false);
                            EvVar d2 = scalePaidMult(s1, 2);
                            if (d2.ev > best.ev) best = d2;
                            if (rules.tripleQuadruple) {
                                EvVar d4 = scalePaidMult(s1, 4);
                                if (d4.ev > best.ev) best = d4;
                            }
                        }
                    }

                    if (p1 == p2 && canSplitPair(p1, 0, false, rules)) {
                        EvVar spEv = splitEvVar(p1, up, c, rem3, rules, noBj,
                                                rules.maxSplits, false, dUse, &dAfter1, false);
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
                        for (int o = 1; o < 8; ++o) handEv.g[o] -= 0.5;
                    }
                }

                const double pBust22 = std::clamp(dFull.probBust22, 0.0, dFull.probBust);
                const double pBust23 = std::max(0.0, dFull.probBust - pBust22);
                const double dProbs[8] = {
                    dFull.probBlackjack, pBust23, pBust22,
                    dFull.stand[17], dFull.stand[18], dFull.stand[19],
                    dFull.stand[20], dFull.stand[21]
                };
                for (int o = 0; o < 8; ++o) {
                    double po = dProbs[o];
                    if (po <= 0.0) continue;
                    denUp[o] += wPair * po;
                    numUp[o] += wPair * po * handEv.g[o];
                }

                res.ev += weight * handEv.ev;
                res.ex2 += weight * handEv.ex2;
                if (auxOut) {
                    auxOut->mainEvTriple[up][p1][p2] = handEv.ev;
                    auxOut->mainEvTriple[up][p2][p1] = handEv.ev;
                    if (pBj) {
                        sumPbjW += weight;
                        sumPbjEv += weight * handEv.ev;
                    } else {
                        auxOut->mainNoBjByUp[up] += wPair * handEv.ev;
                        auxOut->mainBustNumByUp[up] += wPair * (pBust23 * handEv.g[1] + pBust22 * handEv.g[2]);
                        auxOut->bustProbNoBjByUp[up] += wPair * dFull.probBust;
                    }
                }
                removed[p2]--;
                c[p2]++;
            }
            removed[p1]--;
            c[p1]++;
        }

        for (int o = 0; o < 8; ++o) {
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
    if (auxOut && sumPbjW > 1e-12) {
        auxOut->playerBjMainEv = sumPbjEv / sumPbjW;
    }
}

// Compute exact fresh-shoe EVs for a single hand composition {r1, r2} vs upVal.
struct CompEval {
    double evStand = -1e9;
    double evHit = -1e9;
    double evDbl = -1e9;
    double evTriple = -1e9;
    double evQuad = -1e9;
    double evSplit = -1e9;
    double evSurr = -1e9;
    bool freeDbl = false;
    bool freeSpl = false;
};

CompEval evalCompositionOnCounts(int v1, int v2, int upVal, Counts& c, int rem,
                                 const Rules& r, bool evalSplit, bool isPostSplit,
                                 int pCards, int splitsAllowed,
                                 const DealerDist& dRoot,
                                 const std::array<DealerDist, 11>& dAfter1,
                                 bool isFreeHand = false) {
    CompEval out{};
    const bool noBj = !r.europeanNoHoleCard;
    bool soft = false;
    int t = addCardTotal(addCardTotal(0, soft, v1), soft, v2);
    const Bonus21State bs2 = (pCards == 2) ? initBonusState2(v1, v2, upVal, isPostSplit)
                                           : Bonus21State{0, 0, isPostSplit, false, upVal};

    out.evStand = standEvVar(t, pCards, false, dRoot, r, isFreeHand, bs2).ev;

    const bool splitAcesNoHit = (isPostSplit && v1 == 1 && v2 == 1 && !r.hitSplitAces);
    FastMap<EvVar> hm(256);
    FastMap<DealerDist> dummy(16);
    std::array<int, 11> dr{};
    if (!splitAcesNoHit && t < 21) {
        out.evHit = hitEvVar(t, soft, pCards, upVal, c, rem, r, noBj,
                             DealerEvalMode::AfterFirstCard, &dRoot, &dAfter1,
                             hm, dummy, dr, 0, isFreeHand, bs2).ev;
    }

    if (pCards == 2) {
        if (canDoubleHand(t, soft, 2, isPostSplit, splitAcesNoHit, isFreeHand, r)) {
            if (isFreeDoubleHand(t, soft, 2, r)) {
                out.freeDbl = true;
                out.evDbl = freeDoubleEvVar(t, soft, 2, upVal, c, rem, r, noBj,
                                            DealerEvalMode::AfterFirstCard, &dRoot, &dAfter1,
                                            dummy, dr, isFreeHand).ev;
            } else {
                EvVar s1 = oneCardStandEvVar(t, soft, 2, upVal, c, rem, r, noBj,
                                             DealerEvalMode::AfterFirstCard, &dRoot, &dAfter1,
                                             dummy, dr, isPostSplit);
                out.evDbl = 2.0 * s1.ev;
                if (r.tripleQuadruple) {
                    out.evTriple = 3.0 * s1.ev;
                    out.evQuad = 4.0 * s1.ev;
                }
            }
        }
        const int splitsUsed = std::max(0, r.maxSplits - splitsAllowed);
        if (evalSplit && v1 == v2 && splitsAllowed >= 1 &&
            canSplitPair(v1, splitsUsed, isPostSplit, r)) {
            out.freeSpl = isFreeSplitPair(v1, r);
            out.evSplit = splitEvVar(v1, upVal, c, rem, r, noBj,
                                     splitsAllowed, false, dRoot, &dAfter1, isFreeHand).ev;
        }
        if (!isPostSplit && !isFreeHand && r.lateSurrender && (!r.europeanNoHoleCard || upVal != 1)) {
            if (r.europeanNoHoleCard && upVal == 10 && rem > 0) {
                out.evSurr = -0.5 - 0.5 * (static_cast<double>(c[1]) / rem);
            } else {
                out.evSurr = -0.5;
            }
        }
        // Borderline exact upgrade so fresh-shoe Basic Strategy is 100% exact on razor-thin cells
        double vals[7] = {out.evStand, out.evHit, out.evDbl, out.evTriple, out.evQuad, out.evSplit, out.evSurr};
        double top1 = -1e18, top2 = -1e18;
        for (double x : vals) {
            if (x > top1) { top2 = top1; top1 = x; }
            else if (x > top2) { top2 = x; }
        }
        if (top1 - top2 < 0.004 || (!splitAcesNoHit && std::fabs(out.evHit - out.evStand) < 0.004)) {
            if (!splitAcesNoHit && t < 21) {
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
                                     exactHm, exactD, exDr, 0, isFreeHand, bs2).ev;
            }
            if (evalSplit && v1 == v2 && splitsAllowed == 1 &&
                canSplitPair(v1, splitsUsed, isPostSplit, r)) {
                out.evSplit = splitEvVar(v1, upVal, c, rem, r, noBj,
                                         1, true, dRoot, &dAfter1, isFreeHand).ev;
            }
        }
    }
    return out;
}

Action bestOf(double evStand, double evHit, double evDbl, double evTriple, double evQuad,
              double evSplit, double evSurr) {
    Action best = Action::Stand;
    double bestV = evStand;
    if (evHit > bestV) { best = Action::Hit; bestV = evHit; }
    if (evDbl > bestV) { best = Action::Double; bestV = evDbl; }
    if (evTriple > bestV) { best = Action::Triple; bestV = evTriple; }
    if (evQuad > bestV) { best = Action::Quadruple; bestV = evQuad; }
    if (evSplit > bestV) { best = Action::Split; bestV = evSplit; }
    if (evSurr > bestV) { best = Action::Surrender; bestV = evSurr; }
    return best;
}

}  // namespace

// ---------------------------------------------------------------------------
// CdEngine lifecycle & deck state
// ---------------------------------------------------------------------------
CdEngine::CdEngine(Rules rules) : rules_(std::move(rules)) {
    deck_.reset(rules_.decks, rules_.noNinesAndTens, rules_.noTens);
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
    bool resetNeeded = forceReset || (r.decks != rules_.decks) ||
                       (r.noNinesAndTens != rules_.noNinesAndTens) ||
                       (r.noTens != rules_.noTens);
    rules_ = r;
    ++rulesVersion_;
    if (resetNeeded) {
        deck_.reset(rules_.decks, rules_.noNinesAndTens, rules_.noTens);
        for (auto& rs : rankSuits_) rs.reset();
        shoeSuits_.reset();
        cardHistory_.clear();
        lastEffectiveSuit_ = SuitObs::Unknown;
    }
    bumpVersion();
    return resetNeeded;
}

void CdEngine::resetDeck() {
    deck_.reset(rules_.decks, rules_.noNinesAndTens, rules_.noTens);
    for (auto& rs : rankSuits_) rs.reset();
    shoeSuits_.reset();
    cardHistory_.clear();
    lastEffectiveSuit_ = SuitObs::Unknown;
    bumpVersion();
}

bool CdEngine::recordCard(Rank r, SuitObs suit) {
    if (!deck_.canRemove(r)) return false;
    deck_.remove(r);
    const int rankPerSuitCap = rules_.maxPerRank(r) / 4;
    SuitObs eff = applyRankSuitRemoval(rankSuits_[r], suit, rankPerSuitCap);
    lastEffectiveSuit_ = eff;
    cardHistory_.push_back({r, eff});
    bumpVersion();
    return true;
}

bool CdEngine::restoreCard(Rank r, SuitObs suit) {
    if (!deck_.restore(r, rules_.maxPerRank(r))) return false;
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
    deck_.restore(rec.rank, rules_.maxPerRank(rec.rank));
    revertRankSuitRemoval(rankSuits_[rec.rank], rec.suit);
    bumpVersion();
    return true;
}

SuitObs CdEngine::upgradeCardSuit(Rank r, SuitObs oldSuit, SuitObs newSuit) {
    if (r < R_ACE || r >= R_COUNT || newSuit == SuitObs::Unknown) return oldSuit;
    const int maxR = rules_.maxPerRank(r);
    const int seen = maxR - deck_.remaining[r];
    if (seen <= 0) return oldSuit;

    revertRankSuitRemoval(rankSuits_[r], oldSuit);
    SuitObs eff = applyRankSuitRemoval(rankSuits_[r], newSuit, maxR / 4);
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
    const int rps = rules_.ranksPerSuit();
    const int totExactS = perRankExact[0] + shoeSuits_.exactDealt[0];
    const int totExactC = perRankExact[1] + shoeSuits_.exactDealt[1];
    const int totExactH = perRankExact[2] + shoeSuits_.exactDealt[2];
    const int totExactD = perRankExact[3] + shoeSuits_.exactDealt[3];
    const int remShoeB = (2 * rps * D) - totExactS - totExactC - perRankB - shoeSuits_.blackDealt;
    const int remShoeR = (2 * rps * D) - totExactH - totExactD - perRankR - shoeSuits_.redDealt;

    SuitObs eff = SuitObs::Unknown;
    switch (suit) {
        case SuitObs::Spades:
            if (totExactS < rps * D && remShoeB > 0) { ++shoeSuits_.exactDealt[0]; eff = SuitObs::Spades; }
            break;
        case SuitObs::Clubs:
            if (totExactC < rps * D && remShoeB > 0) { ++shoeSuits_.exactDealt[1]; eff = SuitObs::Clubs; }
            break;
        case SuitObs::Hearts:
            if (totExactH < rps * D && remShoeR > 0) { ++shoeSuits_.exactDealt[2]; eff = SuitObs::Hearts; }
            break;
        case SuitObs::Diamonds:
            if (totExactD < rps * D && remShoeR > 0) { ++shoeSuits_.exactDealt[3]; eff = SuitObs::Diamonds; }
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
    for (int r = R_ACE; r < R_COUNT; ++r) {
        rankSuits_[r].reset();
        rankSuits_[r].unknownDealt = std::max(0, rules_.maxPerRank(static_cast<Rank>(r)) - deck_.remaining[r]);
    }
    shoeSuits_.reset();
    for (auto& rec : cardHistory_) rec.suit = SuitObs::Unknown;
    lastEffectiveSuit_ = SuitObs::Unknown;
    bumpSuitVersion();
}

int CdEngine::runningCount() const {
    int rc = 0;
    for (int r = R_ACE; r < R_COUNT; ++r) {
        Rank rk = static_cast<Rank>(r);
        int fresh = rules_.maxPerRank(rk);
        int seen = fresh - deck_.remaining[r];
        rc += hiLoTag(rk, rules_.noNinesAndTens, rules_.noTens) * seen;
    }
    return rc;
}

double CdEngine::decksRemaining() const {
    return deck_.totalRemaining() / static_cast<double>(rules_.cardsPerDeck());
}

double CdEngine::penetrationPlayed() const {
    int total = rules_.cardsPerDeck() * std::max(1, rules_.decks);
    int dealt = total - deck_.totalRemaining();
    return std::clamp(static_cast<double>(dealt) / total, 0.0, 1.0);
}

double CdEngine::trueCount() const {
    double dr = decksRemaining();
    if (dr <= 0.0) return 0.0;
    const double minDr = 1.0 / static_cast<double>(rules_.cardsPerDeck());
    if (dr < minDr) dr = minDr;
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
    freshDeck.reset(rules_.decks, rules_.noNinesAndTens, rules_.noTens);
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
            tbl.hard3cDbl[t][col] = def;
            tbl.hard4cDbl[t][col] = def;
            tbl.hard5cDbl[t][col] = def;
            tbl.hardCode[t][col] = (def == Action::Stand) ? "S" : "H";
            tbl.hard3cCode[t][col] = tbl.hardCode[t][col];
            tbl.hard4cCode[t][col] = tbl.hardCode[t][col];
            tbl.hard5cCode[t][col] = tbl.hardCode[t][col];
            tbl.freeHard2[t][col] = def;
            tbl.freeHardNoDbl[t][col] = def;
            tbl.freeHardCode[t][col] = (def == Action::Stand) ? "S" : "H";

            Action sdef = (t >= 19) ? Action::Stand : Action::Hit;
            tbl.soft2[t][col] = sdef;
            tbl.softNoSurr[t][col] = sdef;
            tbl.softNoDbl[t][col] = sdef;
            tbl.soft3c[t][col] = sdef;
            tbl.soft4c[t][col] = sdef;
            tbl.soft5c[t][col] = sdef;
            tbl.soft3cDbl[t][col] = sdef;
            tbl.soft4cDbl[t][col] = sdef;
            tbl.soft5cDbl[t][col] = sdef;
            tbl.softCode[t][col] = (sdef == Action::Stand) ? "S" : "H";
            tbl.soft3cCode[t][col] = tbl.softCode[t][col];
            tbl.soft4cCode[t][col] = tbl.softCode[t][col];
            tbl.soft5cCode[t][col] = tbl.softCode[t][col];
            tbl.freeSoft2[t][col] = sdef;
            tbl.freeSoftNoDbl[t][col] = sdef;
            tbl.freeSoftCode[t][col] = (sdef == Action::Stand) ? "S" : "H";
        }
    }
    for (int b = 0; b < 4; ++b) {
        for (int col = 0; col < 10; ++col) {
            tbl.bonus2cAct[b][col] = Action::Hit;
            tbl.bonus2cCode[b][col] = "H";
        }
    }

    for (int col = 0; col < 10; ++col) {
        const int up = kColUp[col];
        Counts c = c0;
        int rem1 = N0;
        if (c[up] > 0) {
            c[up]--;
            rem1 = N0 - 1;
        }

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
                                                  2, rules_.maxSplits, dRoot, dAfter1, false);
            tbl.pairInitial[v][col] = bestOf(ce.evStand, ce.evHit, ce.evDbl, ce.evTriple, ce.evQuad,
                                             ce.evSplit, ce.evSurr);
            tbl.pairCode[v][col] = formatGridCode(tbl.pairInitial[v][col], ce.evStand, ce.evHit,
                                                  ce.evSplit, ce.freeDbl, ce.freeSpl);

            // Post-split pair (if resplitting allowed)
            int resplitBudget = std::max(0, rules_.maxSplits - 1);
            CompEval cePost = evalCompositionOnCounts(v, v, up, c, rem3, rules_, resplitBudget > 0, true,
                                                      2, resplitBudget, dRoot, dAfter1, false);
            tbl.pairResplit[v][col] = bestOf(cePost.evStand, cePost.evHit, cePost.evDbl, cePost.evTriple,
                                             cePost.evQuad, cePost.evSplit, -1e9);

            if (rules_.freeSplitNoTens) {
                CompEval ceFreePost = evalCompositionOnCounts(v, v, up, c, rem3, rules_, resplitBudget > 0, true,
                                                              2, resplitBudget, dRoot, dAfter1, true);
                tbl.freePairResplit[v][col] = bestOf(ceFreePost.evStand, ceFreePost.evHit, ceFreePost.evDbl,
                                                     -1e9, -1e9, ceFreePost.evSplit, -1e9);
            } else {
                tbl.freePairResplit[v][col] = tbl.pairResplit[v][col];
            }

            remd[v] -= 2;
            c[v] += 2;
        }

        // 2. Soft 2-card hands (A, v) for v = 1..9 (Soft 12..20, incl. non-splittable A+A when hitSplitAces)
        for (int v = 1; v <= 9; ++v) {
            if ((v == 1 && c[1] < 2) || (v > 1 && (c[1] < 1 || c[v] < 1))) continue;
            int t = 11 + v;
            c[1]--;
            c[v]--;
            remd[1]++;
            remd[v]++;
            int rem3 = rem1 - 2;
            const DealerDist dRoot = getD(rem3);
            auto dAfter1 = buildAfter1(rem3);

            CompEval ce = evalCompositionOnCounts(1, v, up, c, rem3, rules_, false, false,
                                                  2, 0, dRoot, dAfter1, false);
            tbl.soft2[t][col] = bestOf(ce.evStand, ce.evHit, ce.evDbl, ce.evTriple, ce.evQuad, -1e9, ce.evSurr);
            tbl.softNoSurr[t][col] = bestOf(ce.evStand, ce.evHit, ce.evDbl, ce.evTriple, ce.evQuad, -1e9, -1e9);
            tbl.softNoDbl[t][col] = (ce.evHit > ce.evStand) ? Action::Hit : Action::Stand;
            tbl.softCode[t][col] = formatGridCode(tbl.soft2[t][col], ce.evStand, ce.evHit, -1e9, ce.freeDbl, false);

            if (rules_.freeSplitNoTens) {
                CompEval ceFree = evalCompositionOnCounts(1, v, up, c, rem3, rules_, false, true,
                                                          2, 0, dRoot, dAfter1, true);
                tbl.freeSoft2[t][col] = bestOf(ceFree.evStand, ceFree.evHit, ceFree.evDbl, -1e9, -1e9, -1e9, -1e9);
                tbl.freeSoftNoDbl[t][col] = (ceFree.evHit > ceFree.evStand) ? Action::Hit : Action::Stand;
                tbl.freeSoftCode[t][col] = formatGridCode(tbl.freeSoft2[t][col], ceFree.evStand, ceFree.evHit,
                                                          -1e9, ceFree.freeDbl, false);
            }

            // 3-card, 4-card, and 5-card soft hands for 6-Card Charlie or Fun Fun 21 Basic Strategy
            if ((rules_.sixCardCharlie || rules_.funFunBonuses || rules_.doubleOnAnyCards) && v >= 2) {
                auto evalSoftMulti = [&](int kCards, Action& outNoDbl, Action& outDbl, std::string& outCode) {
                    outNoDbl = tbl.softNoDbl[t][col];
                    outDbl = tbl.softNoDbl[t][col];
                    outCode = (outNoDbl == Action::Hit) ? "H" : "S";
                    // Build balanced canonical soft k-card hand: 1 Ace + (k-1) small cards summing to (t - 11)
                    int remSum = t - 11;
                    int extra = kCards - 1;
                    if (remSum < extra) return;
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
                    if (ok) {
                        int remK = rem1 - static_cast<int>(removedCards.size());
                        const DealerDist dK = getD(remK);
                        auto dAK = buildAfter1(remK);
                        FastMap<EvVar> hmk(128);
                        FastMap<DealerDist> dummy(16);
                        std::array<int, 11> dr{};
                        Bonus21State bsM{0, 0, false, false, up};
                        double sK = standEvVar(t, kCards, false, dK, rules_, false, bsM).ev;
                        double hK = hitEvVar(t, true, kCards, up, c, remK, rules_, noBj,
                                             DealerEvalMode::AfterFirstCard, &dK, &dAK, hmk, dummy, dr, 0, false, bsM).ev;
                        double dKval = -1e9;
                        if (rules_.doubleOnAnyCards && canDoubleHand(t, true, kCards, false, false, false, rules_)) {
                            dKval = 2.0 * oneCardStandEvVar(t, true, kCards, up, c, remK, rules_, noBj,
                                                            DealerEvalMode::AfterFirstCard, &dK, &dAK, dummy, dr, false).ev;
                        }
                        double best2 = std::max({sK, hK, dKval});
                        double second2 = (best2 == sK) ? std::max(hK, dKval)
                                       : ((best2 == hK) ? std::max(sK, dKval) : std::max(sK, hK));
                        if (std::fabs(hK - sK) < 0.005 || (best2 - second2) < 0.005) {
                            FastMap<EvVar> exHm(256);
                            FastMap<DealerDist> exD(256);
                            std::array<int, 11> exDr{};
                            exD.insert(0ULL, dK);
                            for (int dv = 1; dv <= 10; ++dv) {
                                if (c[dv] <= 0) continue;
                                exDr[dv] = 1;
                                exD.insert(packDrawnKey(exDr), dAK[dv]);
                                exDr[dv] = 0;
                            }
                            hK = hitEvVar(t, true, kCards, up, c, remK, rules_, noBj,
                                          DealerEvalMode::Exact, &dK, nullptr, exHm, exD, exDr, 0, false, bsM).ev;
                        }
                        outNoDbl = (hK > sK) ? Action::Hit : Action::Stand;
                        outDbl = bestOf(sK, hK, dKval, -1e9, -1e9, -1e9, -1e9);
                        outCode = formatGridCode(outDbl, sK, hK, -1e9, false, false);
                    }
                    for (int cv : removedCards) { remd[cv]--; c[cv]++; }
                };
                // Temporarily restore 2-card {1, v} so evalSoftMulti removes exact k-card composition cleanly
                remd[1]--; remd[v]--; c[1]++; c[v]++;
                evalSoftMulti(3, tbl.soft3c[t][col], tbl.soft3cDbl[t][col], tbl.soft3cCode[t][col]);
                evalSoftMulti(4, tbl.soft4c[t][col], tbl.soft4cDbl[t][col], tbl.soft4cCode[t][col]);
                evalSoftMulti(5, tbl.soft5c[t][col], tbl.soft5cDbl[t][col], tbl.soft5cCode[t][col]);
                c[1]--; c[v]--; remd[1]++; remd[v]++;
            } else {
                tbl.soft3c[t][col] = tbl.softNoDbl[t][col];
                tbl.soft4c[t][col] = tbl.softNoDbl[t][col];
                tbl.soft5c[t][col] = tbl.softNoDbl[t][col];
                tbl.soft3cDbl[t][col] = tbl.softNoDbl[t][col];
                tbl.soft4cDbl[t][col] = tbl.softNoDbl[t][col];
                tbl.soft5cDbl[t][col] = tbl.softNoDbl[t][col];
            }

            remd[1]--;
            remd[v]--;
            c[1]++;
            c[v]++;
        }

        // 3. Hard Totals 5..19 (frequency-weighted Total-Dependent average over all non-pair 2-card hands)
        for (int t = 5; t <= 19; ++t) {
            double wSum = 0.0;
            double sumStand = 0.0, sumHit = 0.0, sumDbl = 0.0, sumTriple = 0.0, sumQuad = 0.0, sumSurr = 0.0;
            bool dblValid = false, tripleValid = false, surrValid = false, anyFreeDbl = false;
            double fSumStand = 0.0, fSumHit = 0.0, fSumDbl = 0.0;
            bool fDblValid = false;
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
                                                      2, 0, dRoot, dAfter1, false);
                wSum += w;
                sumStand += w * ce.evStand;
                sumHit += w * ce.evHit;
                if (ce.evDbl > -1e8) { sumDbl += w * ce.evDbl; dblValid = true; }
                if (ce.evTriple > -1e8) { sumTriple += w * ce.evTriple; sumQuad += w * ce.evQuad; tripleValid = true; }
                if (ce.freeDbl) anyFreeDbl = true;
                if (ce.evSurr > -1e8 && std::isfinite(ce.evSurr)) {
                    sumSurr += w * ce.evSurr;
                    surrValid = true;
                }

                if (rules_.freeSplitNoTens) {
                    CompEval ceFree = evalCompositionOnCounts(a, b, up, c, rem3, rules_, false, true,
                                                              2, 0, dRoot, dAfter1, true);
                    fSumStand += w * ceFree.evStand;
                    fSumHit += w * ceFree.evHit;
                    if (ceFree.evDbl > -1e8) { fSumDbl += w * ceFree.evDbl; fDblValid = true; }
                }

                remd[a]--;
                remd[b]--;
                c[a]++;
                c[b]++;
            }
            if (wSum > 0.0) {
                double eS = sumStand / wSum;
                double eH = sumHit / wSum;
                double eD = dblValid ? (sumDbl / wSum) : -1e9;
                double eT = tripleValid ? (sumTriple / wSum) : -1e9;
                double eQ = tripleValid ? (sumQuad / wSum) : -1e9;
                double eR = surrValid ? (sumSurr / wSum) : -1e9;
                tbl.hard2[t][col] = bestOf(eS, eH, eD, eT, eQ, -1e9, eR);
                tbl.hardNoSurr[t][col] = bestOf(eS, eH, eD, eT, eQ, -1e9, -1e9);
                tbl.hardNoDbl[t][col] = (eH > eS) ? Action::Hit : Action::Stand;
                tbl.hardCode[t][col] = formatGridCode(tbl.hard2[t][col], eS, eH, -1e9, anyFreeDbl, false);

                if (rules_.freeSplitNoTens) {
                    double fS = fSumStand / wSum;
                    double fH = fSumHit / wSum;
                    double fD = fDblValid ? (fSumDbl / wSum) : -1e9;
                    tbl.freeHard2[t][col] = bestOf(fS, fH, fD, -1e9, -1e9, -1e9, -1e9);
                    tbl.freeHardNoDbl[t][col] = (fH > fS) ? Action::Hit : Action::Stand;
                    tbl.freeHardCode[t][col] = formatGridCode(tbl.freeHard2[t][col], fS, fH, -1e9, fDblValid, false);
                }
            }
        }

        // Fun Fun 21 specific 2-card Bonus-21 chase hands: 6+7, 6+8, 7+8, and 7+7 (no-split view)
        if (rules_.funFunBonuses) {
            static constexpr int kB2[4][2] = {{6, 7}, {6, 8}, {7, 8}, {7, 7}};
            for (int bi = 0; bi < 4; ++bi) {
                int v1 = kB2[bi][0], v2 = kB2[bi][1];
                if ((v1 == v2 && c[v1] < 2) || (v1 != v2 && (c[v1] < 1 || c[v2] < 1))) continue;
                c[v1]--; c[v2]--; remd[v1]++; remd[v2]++;
                int rem3 = rem1 - 2;
                const DealerDist dRoot = getD(rem3);
                auto dAfter1 = buildAfter1(rem3);
                const bool allowSp = (bi == 3);
                CompEval ce = evalCompositionOnCounts(v1, v2, up, c, rem3, rules_, allowSp, false,
                                                      2, allowSp ? rules_.maxSplits : 0, dRoot, dAfter1, false);
                tbl.bonus2cAct[bi][col] = bestOf(ce.evStand, ce.evHit, ce.evDbl, ce.evTriple, ce.evQuad,
                                                 allowSp ? ce.evSplit : -1e9, ce.evSurr);
                tbl.bonus2cCode[bi][col] = formatGridCode(tbl.bonus2cAct[bi][col], ce.evStand, ce.evHit,
                                                          allowSp ? ce.evSplit : -1e9, ce.freeDbl, ce.freeSpl);
                remd[v1]--; remd[v2]--; c[v1]++; c[v2]++;
            }
        }

        // 3-card, 4-card & 5-card Hard totals for 6-Card Charlie or Fun Fun 21 Basic Strategy
        // (Removes canonical composition of k small cards summing to t so fresh-shoe
        //  multi-card Basic Strategy reflects real card depletion — e.g. 5c 17 vs 8 = Stand, 3c 11 = Double!)
        if (rules_.sixCardCharlie || rules_.funFunBonuses || rules_.doubleOnAnyCards) {
            auto evalHardMulti = [&](int t, int kCards, Action& outNoDbl, Action& outDbl, std::string& outCode) {
                outNoDbl = tbl.hardNoDbl[t][col];
                outDbl = tbl.hardNoDbl[t][col];
                outCode = (outNoDbl == Action::Hit) ? "H" : "S";
                if (t < 2 * kCards) {
                    if (t <= 11) {
                        outNoDbl = Action::Hit;
                        outDbl = Action::Hit;
                        outCode = "H";
                    }
                    return;
                }
                int q = t / kCards;
                int rmd = t % kCards;
                if (q > 10 || (q == 10 && rmd > 0)) {
                    outNoDbl = Action::Stand;
                    outDbl = Action::Stand;
                    outCode = "S";
                    return;
                }
                std::vector<int> removedCards;
                bool ok = true;
                for (int idx = 0; idx < kCards; ++idx) {
                    int cv = q + (idx < rmd ? 1 : 0);
                    if (cv < 2 || cv > 10 || c[cv] <= 0) { ok = false; break; }
                    c[cv]--;
                    remd[cv]++;
                    removedCards.push_back(cv);
                }
                if (ok) {
                    int remK = rem1 - static_cast<int>(removedCards.size());
                    const DealerDist dK = getD(remK);
                    auto dAK = buildAfter1(remK);
                    FastMap<EvVar> hmk(128);
                    FastMap<DealerDist> dummy(16);
                    std::array<int, 11> dr{};
                    Bonus21State bsM{0, 0, false, false, up};
                    double sK = standEvVar(t, kCards, false, dK, rules_, false, bsM).ev;
                    double hK = hitEvVar(t, false, kCards, up, c, remK, rules_, noBj,
                                         DealerEvalMode::AfterFirstCard, &dK, &dAK, hmk, dummy, dr, 0, false, bsM).ev;
                    double dKval = -1e9;
                    if (rules_.doubleOnAnyCards && canDoubleHand(t, false, kCards, false, false, false, rules_)) {
                        dKval = 2.0 * oneCardStandEvVar(t, false, kCards, up, c, remK, rules_, noBj,
                                                        DealerEvalMode::AfterFirstCard, &dK, &dAK, dummy, dr, false).ev;
                    }
                    double best2 = std::max({sK, hK, dKval});
                    double second2 = (best2 == sK) ? std::max(hK, dKval)
                                   : ((best2 == hK) ? std::max(sK, dKval) : std::max(sK, hK));
                    if (std::fabs(hK - sK) < 0.005 || (best2 - second2) < 0.005) {
                        FastMap<EvVar> exHm(256);
                        FastMap<DealerDist> exD(256);
                        std::array<int, 11> exDr{};
                        exD.insert(0ULL, dK);
                        for (int dv = 1; dv <= 10; ++dv) {
                            if (c[dv] <= 0) continue;
                            exDr[dv] = 1;
                            exD.insert(packDrawnKey(exDr), dAK[dv]);
                            exDr[dv] = 0;
                        }
                        hK = hitEvVar(t, false, kCards, up, c, remK, rules_, noBj,
                                      DealerEvalMode::Exact, &dK, nullptr, exHm, exD, exDr, 0, false, bsM).ev;
                    }
                    outNoDbl = (hK > sK) ? Action::Hit : Action::Stand;
                    outDbl = bestOf(sK, hK, dKval, -1e9, -1e9, -1e9, -1e9);
                    outCode = formatGridCode(outDbl, sK, hK, -1e9, false, false);
                }
                for (int cv : removedCards) { remd[cv]--; c[cv]++; }
            };
            for (int t = 6; t <= 20; ++t) {
                evalHardMulti(t, 3, tbl.hard3c[t][col], tbl.hard3cDbl[t][col], tbl.hard3cCode[t][col]);
                evalHardMulti(t, 4, tbl.hard4c[t][col], tbl.hard4cDbl[t][col], tbl.hard4cCode[t][col]);
                evalHardMulti(t, 5, tbl.hard5c[t][col], tbl.hard5cDbl[t][col], tbl.hard5cCode[t][col]);
            }
        } else {
            for (int t = 4; t <= 21; ++t) {
                tbl.hard3c[t][col] = tbl.hardNoDbl[t][col];
                tbl.hard4c[t][col] = tbl.hardNoDbl[t][col];
                tbl.hard5c[t][col] = tbl.hardNoDbl[t][col];
                tbl.hard3cDbl[t][col] = tbl.hardNoDbl[t][col];
                tbl.hard4cDbl[t][col] = tbl.hardNoDbl[t][col];
                tbl.hard5cDbl[t][col] = tbl.hardNoDbl[t][col];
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
    if (ht.total == 21) return Action::Stand;

    const bool firstTwo = (playerHand.size() == 2);
    const int pairVal = isPair(playerHand) ? cardVal(playerHand[0]) : 0;
    const bool canSplit = (pairVal > 0) && canSplitPair(pairVal, opts.splitsUsed, opts.isSplitHand, rules_);
    const bool splitAcesNoHit = (opts.isSplitHand && opts.splitOriginRank == R_ACE && !rules_.hitSplitAces);

    if (splitAcesNoHit && !canSplit) {
        return Action::Stand;
    }

    ensureBasicStrategy();

    const int up = cardVal(dealerUp);
    const int col = upValToCol(up);
    if (col < 0) return Action::None;

    const bool canDouble = canDoubleHand(ht.total, ht.isSoft, static_cast<int>(playerHand.size()),
                                         opts.isSplitHand, splitAcesNoHit, opts.isFreeHand, rules_);
    const bool canSurrender = !opts.isSplitHand && !opts.isFreeHand && firstTwo && rules_.lateSurrender &&
                              (!rules_.europeanNoHoleCard || dealerUp != R_ACE);

    if (canSplit) {
        if (opts.isFreeHand) return bs_.freePairResplit[pairVal][col];
        return opts.isSplitHand ? bs_.pairResplit[pairVal][col] : bs_.pairInitial[pairVal][col];
    }

    int t = std::clamp(ht.total, 4, 21);
    if (opts.isFreeHand) {
        if (ht.isSoft) {
            return (firstTwo && canDouble) ? bs_.freeSoft2[t][col] : bs_.freeSoftNoDbl[t][col];
        }
        return (firstTwo && canDouble) ? bs_.freeHard2[t][col] : bs_.freeHardNoDbl[t][col];
    }

    if (ht.isSoft) {
        if (firstTwo) {
            if (canSurrender && canDouble) return bs_.soft2[t][col];
            if (canDouble) return bs_.softNoSurr[t][col];
            return bs_.softNoDbl[t][col];
        }
        if (rules_.doubleOnAnyCards && canDouble) {
            if (playerHand.size() >= 5) return bs_.soft5cDbl[t][col];
            if (playerHand.size() == 4) return bs_.soft4cDbl[t][col];
            if (playerHand.size() == 3) return bs_.soft3cDbl[t][col];
        }
        if (rules_.sixCardCharlie || rules_.funFunBonuses || rules_.doubleOnAnyCards) {
            if (playerHand.size() >= 5) return bs_.soft5c[t][col];
            if (playerHand.size() == 4) return bs_.soft4c[t][col];
            if (playerHand.size() == 3) return bs_.soft3c[t][col];
        }
        return bs_.softNoDbl[t][col];
    }

    if (firstTwo) {
        if (rules_.funFunBonuses && !opts.isFreeHand) {
            int a = std::min(cardVal(playerHand[0]), cardVal(playerHand[1]));
            int b = std::max(cardVal(playerHand[0]), cardVal(playerHand[1]));
            if (a == 6 && b == 7) return bs_.bonus2cAct[0][col];
            if (a == 6 && b == 8) return bs_.bonus2cAct[1][col];
            if (a == 7 && b == 8) return bs_.bonus2cAct[2][col];
        }
        if (canSurrender && canDouble) return bs_.hard2[t][col];
        if (canDouble) return bs_.hardNoSurr[t][col];
        return bs_.hardNoDbl[t][col];
    }
    if (rules_.doubleOnAnyCards && canDouble) {
        if (playerHand.size() >= 5) return bs_.hard5cDbl[t][col];
        if (playerHand.size() == 4) return bs_.hard4cDbl[t][col];
        if (playerHand.size() == 3) return bs_.hard3cDbl[t][col];
    }
    if (rules_.sixCardCharlie || rules_.funFunBonuses || rules_.doubleOnAnyCards) {
        if (playerHand.size() >= 5) return bs_.hard5c[t][col];
        if (playerHand.size() == 4) return bs_.hard4c[t][col];
        if (playerHand.size() == 3) return bs_.hard3c[t][col];
    }
    return bs_.hardNoDbl[t][col];
}

std::string CdEngine::basicStrategyCode(const Hand& playerHand, Rank dealerUp,
                                        const HandOptions& opts) const {
    if (playerHand.size() < 2 || dealerUp == R_NONE) return "—";
    ensureBasicStrategy();
    const int col = upValToCol(cardVal(dealerUp));
    if (col < 0) return "—";
    if (!opts.isSplitHand && !opts.isFreeHand && isPair(playerHand) &&
        canSplitPair(cardVal(playerHand[0]), opts.splitsUsed, false, rules_)) {
        return bs_.pairCode[cardVal(playerHand[0])][col];
    }
    auto ht = handTotal(playerHand);
    int t = std::clamp(ht.total, 4, 21);
    if (opts.isFreeHand) {
        if (ht.isSoft) return bs_.freeSoftCode[t][col];
        return bs_.freeHardCode[t][col];
    }
    if (playerHand.size() == 2 && rules_.funFunBonuses && !ht.isSoft) {
        int a = std::min(cardVal(playerHand[0]), cardVal(playerHand[1]));
        int b = std::max(cardVal(playerHand[0]), cardVal(playerHand[1]));
        if (a == 6 && b == 7) return bs_.bonus2cCode[0][col];
        if (a == 6 && b == 8) return bs_.bonus2cCode[1][col];
        if (a == 7 && b == 8) return bs_.bonus2cCode[2][col];
    }
    if (playerHand.size() >= 3 && (rules_.funFunBonuses || rules_.doubleOnAnyCards)) {
        if (ht.isSoft) {
            if (playerHand.size() >= 5) return bs_.soft5cCode[t][col];
            if (playerHand.size() == 4) return bs_.soft4cCode[t][col];
            return bs_.soft3cCode[t][col];
        }
        if (playerHand.size() >= 5) return bs_.hard5cCode[t][col];
        if (playerHand.size() == 4) return bs_.hard4cCode[t][col];
        return bs_.hard3cCode[t][col];
    }
    if (ht.isSoft) return bs_.softCode[t][col];
    return bs_.hardCode[t][col];
}

// ---------------------------------------------------------------------------
// Top-level exact Composition-Dependent evaluate()
// ---------------------------------------------------------------------------
EvResult CdEngine::evaluate(const Hand& playerHand, Rank dealerUp, const HandOptions& opts) const {
    EvResult res{};
    res.isFreeHand = opts.isFreeHand;
    Counts c = toValueCounts(deck_);
    int rem = deck_.totalRemaining();
    const double riskFrac = std::clamp(opts.riskBetFraction, 0.001, 0.25);
    const double insRiskFrac = (opts.insuranceRiskFraction > 0.0)
        ? std::clamp(opts.insuranceRiskFraction, 0.001, 0.50)
        : riskFrac;

    // Insurance is offered ONLY on the initial 2-card hand (never on 3+ cards or post-split/free hands).
    if (dealerUp == R_ACE && rem > 0 && !opts.isSplitHand && !opts.isFreeHand && playerHand.size() <= 2) {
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
        const double bustEv = opts.isFreeHand ? 0.0 : -1.0;
        res.best = Action::None;
        res.bestEv = bustEv;
        res.evMaxBest = Action::None;
        res.evMaxBestEv = bustEv;
        return res;
    }

    int upVal = cardVal(dealerUp);
    bool isCharlie = (rules_.sixCardCharlie && playerHand.size() >= 6);
    bool isNaturalBj = (!opts.isSplitHand && !opts.isFreeHand && playerHand.size() == 2 && ht.total == 21);

    if (isCharlie) {
        if (rules_.europeanNoHoleCard && (upVal == 1 || upVal == 10)) {
            DealerDist dFull = exactDealerDist(upVal, c, rem, rules_.dealerHitsSoft17, false, false);
            EvVar sEv = standEvVar(ht.total, static_cast<int>(playerHand.size()), false, dFull, rules_, opts.isFreeHand);
            res.stand = sEv.ev;
            res.standVar = std::max(0.0, sEv.ex2 - sEv.ev * sEv.ev);
            res.bestEv = sEv.ev;
            res.evMaxBestEv = sEv.ev;
        } else {
            res.stand = 1.0;
            res.standVar = 0.0;
            res.bestEv = 1.0;
            res.evMaxBestEv = 1.0;
        }
        res.best = Action::Stand;
        res.evMaxBest = Action::Stand;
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
            if (!rules_.player21AlwaysWins && rules_.blackjackPayout >= 1.49) {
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
            } else if (!rules_.player21AlwaysWins && opts.riskAverse) {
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

    // Populate live Next-Card & Dealer-Hidden-Card impact metrics (conditioned on Peek/ENHC)
    {
        DeckState freshDeck;
        freshDeck.reset(rules_.decks, rules_.noNinesAndTens, rules_.noTens);
        Counts cFresh = toValueCounts(freshDeck);
        const int remFresh = freshDeck.totalRemaining();
        NextCardImpact nci = computeNextCardImpact(ht.total, ht.isSoft, upVal, c, rem, cFresh, remFresh,
                                                   dRoot, rules_.dealerHitsSoft17, noDealerBj);
        res.nextBustProb = nci.nextBustProb;
        res.nextBustDelta = nci.nextBustDelta;
        res.nextPatProb = nci.nextPatProb;
        res.nextPatDelta = nci.nextPatDelta;
        res.dealerHolePatProb = nci.dealerHolePatProb;
        res.dealerBustProb = nci.dealerBustProb;
        res.dealerPush22Prob = nci.dealerPush22Prob;
    }

    const Bonus21State bsHand = initBonusStateHand(playerHand, upVal, opts.isSplitHand);
    res.bonus21Active = rules_.funFunBonuses &&
        (bsHand.mask678 != 0 || bsHand.cnt7 >= 2 || playerHand.size() >= 4 || ht.total == 21);

    EvVar evVarStand = standEvVar(ht.total, static_cast<int>(playerHand.size()), false, dRoot, rules_, opts.isFreeHand, bsHand);
    res.stand = evVarStand.ev;
    res.standVar = std::max(0.0, evVarStand.ex2 - evVarStand.ev * evVarStand.ev);

    EvVar evVarHit{-std::numeric_limits<double>::infinity(), 0.0, {}};
    EvVar evVarDouble{-std::numeric_limits<double>::infinity(), 0.0, {}};
    EvVar evVarTriple{-std::numeric_limits<double>::infinity(), 0.0, {}};
    EvVar evVarQuad{-std::numeric_limits<double>::infinity(), 0.0, {}};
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
                            &dRoot, nullptr, hitMemo, dealerByDrawn, drawn, 0, opts.isFreeHand, bsHand);
        res.hit = evVarHit.ev;
        res.hitVar = std::max(0.0, evVarHit.ex2 - evVarHit.ev * evVarHit.ev);

        bool canDouble = canDoubleHand(ht.total, ht.isSoft, static_cast<int>(playerHand.size()),
                                       opts.isSplitHand, splitAcesNoHit, opts.isFreeHand, rules_);
        if (canDouble) {
            if (isFreeDoubleHand(ht.total, ht.isSoft, static_cast<int>(playerHand.size()), rules_)) {
                res.isFreeDouble = true;
                evVarDouble = freeDoubleEvVar(ht.total, ht.isSoft, static_cast<int>(playerHand.size()),
                                              upVal, c, rem, rules_, noDealerBj, DealerEvalMode::Exact,
                                              &dRoot, nullptr, dealerByDrawn, drawn, opts.isFreeHand);
                res.dbl = evVarDouble.ev;
                res.dblVar = std::max(0.0, evVarDouble.ex2 - evVarDouble.ev * evVarDouble.ev);
            } else {
                EvVar s1 = oneCardStandEvVar(ht.total, ht.isSoft, static_cast<int>(playerHand.size()),
                                             upVal, c, rem, rules_, noDealerBj, DealerEvalMode::Exact,
                                             &dRoot, nullptr, dealerByDrawn, drawn, opts.isSplitHand);
                evVarDouble = scalePaidMult(s1, 2);
                res.dbl = evVarDouble.ev;
                res.dblVar = std::max(0.0, evVarDouble.ex2 - evVarDouble.ev * evVarDouble.ev);
                if (rules_.tripleQuadruple) {
                    evVarTriple = scalePaidMult(s1, 3);
                    res.triple = evVarTriple.ev;
                    res.tripleVar = std::max(0.0, evVarTriple.ex2 - evVarTriple.ev * evVarTriple.ev);
                    evVarQuad = scalePaidMult(s1, 4);
                    res.quadruple = evVarQuad.ev;
                    res.quadrupleVar = std::max(0.0, evVarQuad.ex2 - evVarQuad.ev * evVarQuad.ev);
                }
            }
        }
    }

    const int pairVal = isPair(playerHand) ? cardVal(playerHand[0]) : 0;
    bool canSplit = (pairVal > 0) && canSplitPair(pairVal, opts.splitsUsed, opts.isSplitHand, rules_);
    if (canSplit) {
        res.isFreeSplit = isFreeSplitPair(pairVal, rules_);
        int splitsRemaining = rules_.maxSplits - opts.splitsUsed;
        evVarSplit = splitEvVar(pairVal, upVal, c, rem, rules_,
                                noDealerBj, splitsRemaining, true, dRoot, nullptr, opts.isFreeHand);
        res.split = evVarSplit.ev;
        res.splitVar = std::max(0.0, evVarSplit.ex2 - evVarSplit.ev * evVarSplit.ev);
    }

    bool canSurrender = !opts.isSplitHand && !opts.isFreeHand && (playerHand.size() == 2) &&
                        rules_.lateSurrender && (!rules_.europeanNoHoleCard || dealerUp != R_ACE);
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
    Cand cands[7] = {
        {Action::Stand, evVarStand},
        {Action::Hit, evVarHit},
        {Action::Double, evVarDouble},
        {Action::Triple, evVarTriple},
        {Action::Quadruple, evVarQuad},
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
                                               canSplit, canSplit ? pairVal : 0,
                                               upVal, res.best, res.basicStrategy, rules_, false, res.evMaxBest, opts.isFreeHand);
        } else if (isRaOverride && std::isfinite(basicEv)) {
            double basicCe = basicEv - 0.5 * riskFrac * basicVar;
            if (bestCe > basicCe + 1e-7) {
                res.isDeviation = true;
                res.isRiskAverseDeviation = true;
                res.deviationGain = bestCe - basicCe;
                res.deviationNote = deviationLabel(ht.total, ht.isSoft, static_cast<int>(playerHand.size()),
                                                   canSplit, canSplit ? pairVal : 0,
                                                   upVal, res.best, res.basicStrategy, rules_, true, res.evMaxBest, opts.isFreeHand);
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

void CdEngine::ensurePreRoundCache() const {
    if (cachedPreRoundVersion_ == stateVersion_) return;
    PreRoundAux aux{};
    computePreRoundEvVar(deck_, rules_, cachedPreRoundEv_, cachedPreRoundVar_, cachedPreRoundCov_, &aux);
    cachedMainEvTriple_ = aux.mainEvTriple;
    cachedMainNoBjByUp_ = aux.mainNoBjByUp;
    cachedMainBustNumByUp_ = aux.mainBustNumByUp;
    cachedBustProbNoBjByUp_ = aux.bustProbNoBjByUp;
    cachedPlayerBjMainEv_ = aux.playerBjMainEv;
    cachedPreRoundVersion_ = stateVersion_;
}

PreRoundMetrics CdEngine::preRoundMetrics(const BettingConfig& betting) const {
    ensureBasicStrategy();

    PreRoundMetrics pm{};
    int total = deck_.totalRemaining();
    const double bankroll = std::max(0.0, betting.bankroll);
    const double minBet = std::max(0.0, betting.minBet);
    const double maxBet = std::max(minBet, betting.maxBet);
    const bool isInfinite = isInfiniteFamilyPreset(rules_.preset);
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

    ensurePreRoundCache();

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

    // Combined Main + Bust It exact discrete CRRA / live-covariance sizing (Infinite 8D)
    // Uses the exact same joint optimizer as sideBets() so Betting Panel and Side Bets Panel always agree!
    if (isInfinite && betting.combineBustIt && !pm.wongOut) {
        SideBetResults sb = sideBets(R_NONE, betting, &pm);
        if (sb.bustIt.applicable && sb.bustIt.recommendedBet > 0.0) {
            const double bSb = sb.bustIt.recommendedBet;
            if (pm.shouldSkip && sb.overrideSkip) {
                double bMainTest = std::min(minBet, bankroll);
                pm.bustItOverrideSkip = true;
                pm.shouldSkip = false;
                pm.betSignal = "SNIPE BUST IT";
                pm.recommendedBetPerSeat = bMainTest;
                pm.recommendedBet = bMainTest;
                pm.recommendedTotalBet = bMainTest;
                pm.recommendedUnits = (minBet > 0.0) ? (bMainTest / minBet) : 0.0;
                pm.bustItRecBet = bSb;
                pm.betFraction = (bankroll > 0.0) ? ((bMainTest + bSb) / bankroll) : 0.0;
            } else if (!pm.shouldSkip) {
                pm.bustItRecBet = bSb;
                pm.betFraction = (bankroll > 0.0) ? ((pm.recommendedTotalBet + bSb) / bankroll) : 0.0;
            }
            if (pm.bustItRecBet > 0.0) {
                double bm = pm.recommendedBetPerSeat;
                double bs = pm.bustItRecBet;
                double liveCov = sb.bustIt.covWithMain;
                pm.combinedRoundEv = bm * pm.edge + bs * sb.bustIt.ev;
                pm.combinedRoundVar = bm * bm * pm.variance +
                                      bs * bs * std::max(0.01, sb.bustIt.variance) +
                                      2.0 * bm * bs * liveCov;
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
    const bool isInfinite = isInfiniteFamilyPreset(rules_.preset);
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
    const double cpd = static_cast<double>(rules_.cardsPerDeck());
    const double N0cards = cpd * D;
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
    double baseSlope = rules_.sixCardCharlie ? 0.00519 : 0.00535;
    if (rules_.tripleQuadruple && rules_.noNinesAndTens) {
        baseSlope = 0.00585;  // Power BJ: 4x doubles amplify positive-count edge gain
    } else if (rules_.funFunBonuses && rules_.noTens) {
        baseSlope = 0.00445;  // Fun Fun 21: Walker 48c Hi-Lo (A=-2, J/Q/K=-1)
    } else if (rules_.dealerPush22) {
        baseSlope = 0.00425;  // Free Bet BJ: Push 22 moderates high-TC dealer busts
    }
    const double slope = (rules_.blackjackPayout >= 1.49) ? baseSlope : (baseSlope * 0.855);
    const double cdBonus = (D <= 2) ? 0.00022 : 0.00012;
    const double insTcThresh = rules_.noNinesAndTens ? 4.80 : (rules_.noTens ? 6.40 : 3.33);
    const double insSlope = 0.00080;

    auto edgeAtTc = [&](double tc) -> double {
        double e = freshShoeEdge_ + slope * tc + cdBonus * tc * tc * 0.15;
        if (tc > insTcThresh) e += insSlope * (tc - insTcThresh);
        return e;
    };
    auto varAtTc = [&](double tc) -> double {
        const double vSlope = rules_.tripleQuadruple ? 0.045 : 0.014;
        return std::max(0.9, freshShoeVar_ + vSlope * tc);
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

    const double stepVarPerCard = rules_.noNinesAndTens ? (10.0 / 11.0)
                                : (rules_.noTens ? 1.0 : (10.0 / 13.0));
    std::vector<RoundGrid> rGrid(static_cast<size_t>(fullNumRounds));
    for (int r = 0; r < fullNumRounds; ++r) {
        double dealt = std::min(maxDealt, r * baseCardsPerRound);
        double rem = std::max(12.0, N0cards - dealt);
        double dr = rem / cpd;
        double mCards = std::min(baseCardsPerRound, std::max(1.0, rem - 1.0));
        double stepVar = mCards * stepVarPerCard * std::max(0.05, 1.0 - (mCards - 1.0) / std::max(1.0, rem - 1.0));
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
        double sigmaBustFactor = 0.0;
        double freshBustEvUse = kFreshBustItEv;
        double corrMbUse = kMainBustItEorCorr;
        if (rules_.noNinesAndTens) {
            freshBustEvUse = -0.052893;
            corrMbUse = -0.1973;
        } else if (rules_.noTens) {
            freshBustEvUse = -0.018502;
            corrMbUse = -0.2100;
        }
        const double bust1dSdUse = rules_.noNinesAndTens ? 0.020311
                                 : (rules_.noTens ? 0.021500 : kBustItEor1dSd);
        const double condSdFactor = std::sqrt(1.0 - corrMbUse * corrMbUse);
        bustItBuckets.reserve(static_cast<size_t>(fullNumRounds * 40));

        for (int r = 1; r < fullNumRounds; ++r) {
            double dealt = std::min(maxDealt, r * baseCardsPerRound);
            double rem = std::max(12.0, N0cards - dealt);
            double sigmaBust = bust1dSdUse * std::sqrt(((cpd - 1.0) * (cpd - 1.0) * dealt) / (rem * (N0cards - 1.0)));
            (void)sigmaBustFactor;
            if (sigmaBust < 1e-5) continue;
            double rcVar = std::max(1.0, dealt * stepVarPerCard * (rem / (N0cards - 1.0)));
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
                double muS = freshBustEvUse + corrMbUse * sigmaBust * zM;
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
                                 int shoeRed,
                                 int ranksPerSuit = 13) {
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
            capS[s] = std::max(0, ranksPerSuit * D - perRankExact[s]);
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
        const int rankPerSuitCap =
            ((ranksPerSuit == 11 && (r == bj::R_9 || r == bj::R_10)) ||
             (ranksPerSuit == 12 && r == bj::R_10)) ? 0 : D;
        std::array<int, 4> u{};
        for (int s = 0; s < 4; ++s) u[s] = std::max(0, rankPerSuitCap - rs.exactDealt[s]);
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
    const int rps = rules_.ranksPerSuit();
    const int N = deck_.totalRemaining();
    ComputedSuitModel m = buildSuitModel(D, rankSuits_, shoeSuits_.exactDealt,
                                         shoeSuits_.blackDealt, shoeSuits_.redDealt, rps);

    SuitTelemetry st{};
    st.active = m.active;
    st.pairedCount = m.pairedCount;
    st.independentCount = m.independentCount;
    st.scannedCount = m.pairedCount + m.independentCount;
    st.dealtExact = m.totExact;
    st.dealtBlackOnly = m.totBlackOnly;
    st.dealtRedOnly = m.totRedOnly;

    std::array<int, 4> U{};
    for (int s = 0; s < 4; ++s) U[s] = std::max(0, rps * D - m.totExact[s]);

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
    } else if (N >= 3) {
        // Exact without-replacement 3-card flush probability across all 455 rank triples
        // (respects per-rank suit depletion & matches 21+3 Flush+SF+ST sum identically!)
        const double total3 = comb3(N);
        const bool useShoeDistFlush = (m.independentCount > 0);
        double pFl3 = 0.0;
        for (int a = R_ACE; a < R_COUNT; ++a) {
            if (deck_.remaining[a] == 0) continue;
            for (int b = a; b < R_COUNT; ++b) {
                if (deck_.remaining[b] == 0) continue;
                for (int c = b; c < R_COUNT; ++c) {
                    if (deck_.remaining[c] == 0) continue;
                    double ways = 0.0;
                    double pFl = 0.0;
                    if (a == b && b == c) {
                        ways = comb3(deck_.remaining[a]);
                        pFl = m.p3SameSuit[a];
                    } else if (a == b) {
                        ways = comb2(deck_.remaining[a]) * deck_.remaining[c];
                        pFl = m.p2Suit[a][0] * m.p1[c][0] + m.p2Suit[a][1] * m.p1[c][1] +
                              m.p2Suit[a][2] * m.p1[c][2] + m.p2Suit[a][3] * m.p1[c][3];
                    } else if (b == c) {
                        ways = deck_.remaining[a] * comb2(deck_.remaining[b]);
                        pFl = m.p1[a][0] * m.p2Suit[b][0] + m.p1[a][1] * m.p2Suit[b][1] +
                              m.p1[a][2] * m.p2Suit[b][2] + m.p1[a][3] * m.p2Suit[b][3];
                    } else {
                        ways = static_cast<double>(deck_.remaining[a]) * deck_.remaining[b] * deck_.remaining[c];
                        if (useShoeDistFlush && !m.rankHasObs[a] && !m.rankHasObs[b] && !m.rankHasObs[c]) {
                            pFl = m.shoeP3DistinctFlush;
                        } else {
                            pFl = m.p1[a][0] * m.p1[b][0] * m.p1[c][0] +
                                  m.p1[a][1] * m.p1[b][1] * m.p1[c][1] +
                                  m.p1[a][2] * m.p1[b][2] * m.p1[c][2] +
                                  m.p1[a][3] * m.p1[b][3] * m.p1[c][3];
                        }
                    }
                    if (ways > 0.0) pFl3 += (ways / total3) * pFl;
                }
            }
        }
        st.pFlush3 = pFl3;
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

        const int rankPerSuitCap = rules_.maxPerRank(static_cast<Rank>(r)) / 4;
        std::array<int, 4> u{};
        for (int s = 0; s < 4; ++s) u[s] = std::max(0, rankPerSuitCap - rs.exactDealt[s]);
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

namespace {

struct DiscreteOutcome {
    double p = 0.0;
    double x = -1.0;  // net profit per unit wagered
};

// Exact discrete log-utility Full Kelly:
//   f* = argmax_{f in [0, 1)} sum_i p_i * ln(1 + f * x_i)
// Strictly concave on [0, 1), safeguarded Newton-Raphson + bisection to 1e-13.
double exactDiscreteKelly(const DiscreteOutcome* outcomes, size_t n) {
    double mu = 0.0;
    double pLoss = 0.0;
    for (size_t i = 0; i < n; ++i) {
        if (outcomes[i].p <= 0.0) continue;
        mu += outcomes[i].p * outcomes[i].x;
        if (outcomes[i].x < 0.0) pLoss += outcomes[i].p;
    }
    if (mu <= 1e-12) return 0.0;
    if (pLoss <= 1e-15) return 1.0;

    double lo = 0.0;
    double hi = 1.0 - 1e-12;
    double w = std::clamp(mu / std::max(1.0, pLoss * 10.0), 1e-7, 0.5);

    auto evalDeriv = [&](double f, double& g1, double& g2) {
        g1 = 0.0;
        g2 = 0.0;
        for (size_t i = 0; i < n; ++i) {
            if (outcomes[i].p <= 0.0) continue;
            const double x = outcomes[i].x;
            const double denom = 1.0 + f * x;
            if (denom <= 1e-15) {
                g1 = -1e18;
                g2 = -1e18;
                return;
            }
            const double t = x / denom;
            g1 += outcomes[i].p * t;
            g2 -= outcomes[i].p * t * t;
        }
    };

    for (int iter = 0; iter < 64; ++iter) {
        double g1 = 0.0, g2 = 0.0;
        evalDeriv(w, g1, g2);
        if (std::fabs(g1) < 1e-13 || (hi - lo) < 1e-13) break;
        if (g1 > 0.0) lo = w;
        else hi = w;
        double wNew = (g2 < -1e-18) ? (w - g1 / g2) : (0.5 * (lo + hi));
        if (!(wNew > lo && wNew < hi)) {
            wNew = 0.5 * (lo + hi);
        }
        w = wNew;
    }
    return std::clamp(w, 0.0, 1.0);
}

inline double crraVal(double M, double gamma) {
    if (M <= 1e-12) return -1e30;
    if (std::fabs(gamma - 1.0) < 1e-9) {
        return std::log(M);
    }
    const double om = 1.0 - gamma;
    return (std::pow(M, om) - 1.0) / om;
}

inline double crraDeriv1(double M, double gamma) {
    if (M <= 1e-12) return 1e30;
    if (std::fabs(gamma - 1.0) < 1e-9) return 1.0 / M;
    return std::pow(M, -gamma);
}

inline double crraDeriv2(double M, double gamma) {
    if (M <= 1e-12) return -1e30;
    if (std::fabs(gamma - 1.0) < 1e-9) return -1.0 / (M * M);
    return -gamma * std::pow(M, -gamma - 1.0);
}

// 8-state Bust It net profit per unit wagered:
//   0: Loss (-1), 1: Push/PlayerBJ (0), 2..7: 3c..8+c Bust
static constexpr std::array<double, 8> kBustNetPayoffStd = {
    -1.0, 0.0, 1.0, 2.0, 9.0, 50.0, 100.0, 250.0
};
static constexpr std::array<double, 8> kBustNetPayoffPower = {
    -1.0, 0.0, 1.0, 2.0, 8.0, 25.0, 100.0, 250.0
};
static constexpr std::array<double, 8> kBustNetPayoffFunFun = {
    -1.0, 0.0, 1.0, 2.0, 6.0, 50.0, 100.0, 250.0
};
inline const std::array<double, 8>& bustNetPayoffForRules(const bj::Rules& r) {
    if (r.noNinesAndTens) return kBustNetPayoffPower;
    if (r.noTens) return kBustNetPayoffFunFun;
    return kBustNetPayoffStd;
}

struct JointState {
    double p = 0.0;
    double mBase = 1.0;          // 1 + (Main outcome) / B
    std::array<double, 4> x{};   // net payoff per unit for active side bets 0..K-1
};

double evalPortfolioCrra(const std::vector<JointState>& states,
                         const std::array<double, 4>& b, int K,
                         double invB, double gamma) {
    double u = 0.0;
    for (const auto& s : states) {
        double M = s.mBase;
        for (int i = 0; i < K; ++i) M += (b[i] * invB) * s.x[i];
        if (M <= 1e-12) return -1e30;
        u += s.p * crraVal(M, gamma);
    }
    return u;
}

// 1D exact CRRA analysis for a single side bet on its own exact discrete distribution + Main covariance:
//   - rawOpt1d  : continuous optimal stake (€/$) in [0, maxCap]
//   - maxSafe   : zero-CRRA-growth overbetting ceiling (€/$ where E[U(b)] == E[U(0)])
//   - minEdge   : live minimum EV required for betting sbMin to achieve E[U(sbMin)] > E[U(0)]
struct SingleBetCrraStats {
    double rawOpt1d = 0.0;
    double maxSafe = 0.0;
    double minEdge = 0.0;
};

SingleBetCrraStats analyzeSingleSideBetCrra(const std::vector<JointState>& states,
                                            double currentEv, double sbMin,
                                            double maxCap, double bankroll,
                                            double gamma) {
    SingleBetCrraStats out{};
    if (states.empty() || bankroll <= 1e-9 || maxCap <= 1e-9) return out;
    const double invB = 1.0 / bankroll;

    auto evalU = [&](double b, double edgeShift) -> double {
        double u = 0.0;
        const double w = b * invB;
        for (const auto& s : states) {
            double M = s.mBase + w * (s.x[0] + edgeShift);
            if (M <= 1e-12) return -1e30;
            u += s.p * crraVal(M, gamma);
        }
        return u;
    };

    const double u0 = evalU(0.0, 0.0);

    // 1. Live minimum edge required to clear both Main covariance AND discrete sbMin chip hurdle:
    //    Solve E[U_gamma(mBase + (sbMin / B) * (x + shift))] == u0 for shift!
    const double testMin = std::min(sbMin, maxCap);
    if (testMin > 1e-9) {
        double lo = -1.0;
        double hi = 2.0;
        // Expand hi if needed (e.g. massive chip relative to tiny bankroll)
        while (evalU(testMin, hi) <= u0 && hi < 50.0) hi *= 2.0;
        if (evalU(testMin, hi) > u0) {
            // Ensure lo is below root
            while (evalU(testMin, lo) >= u0 && lo > -50.0) lo *= 2.0;
            for (int it = 0; it < 50; ++it) {
                double mid = 0.5 * (lo + hi);
                if (evalU(testMin, mid) > u0) hi = mid;
                else lo = mid;
                if (hi - lo < 1e-10) break;
            }
            out.minEdge = std::max(0.0, currentEv + 0.5 * (lo + hi));
        } else {
            out.minEdge = 1.0;  // Impossible to bet testMin safely on this bankroll
        }
    } else {
        // Infinitesimal hurdle: E[x * mBase^-gamma] == 0 -> shift = -E[x*mBase^-g] / E[mBase^-g]
        double num = 0.0, den = 0.0;
        for (const auto& s : states) {
            double d1 = crraDeriv1(s.mBase, gamma);
            num += s.p * s.x[0] * d1;
            den += s.p * d1;
        }
        double shift = (den > 1e-18) ? (-num / den) : 0.0;
        out.minEdge = std::max(0.0, currentEv + shift);
    }

    // 2. Continuous 1D optimal stake in [0, bankroll) via safeguarded Newton
    auto evalD = [&](double b, double& g1, double& g2) {
        g1 = 0.0;
        g2 = 0.0;
        const double w = b * invB;
        for (const auto& s : states) {
            double M = s.mBase + w * s.x[0];
            if (M <= 1e-12) { g1 = -1e30; g2 = -1e30; return; }
            double t = s.x[0] * invB;
            g1 += s.p * t * crraDeriv1(M, gamma);
            g2 += s.p * t * t * crraDeriv2(M, gamma);
        }
    };

    double g1_0 = 0.0, g2_0 = 0.0;
    evalD(0.0, g1_0, g2_0);
    if (g1_0 <= 1e-15) {
        out.rawOpt1d = 0.0;
        out.maxSafe = 0.0;
        return out;
    }

    // Maximum feasible b keeping M > 0 in all loss states
    double bRuin = bankroll;
    for (const auto& s : states) {
        if (s.x[0] < -1e-12) {
            double lim = (s.mBase * bankroll) / (-s.x[0]);
            if (lim < bRuin) bRuin = lim;
        }
    }
    const double upperUnconstrained = std::max(0.0, bRuin * (1.0 - 1e-7));
    double lo = 0.0, hi = upperUnconstrained;
    double b = std::clamp((g2_0 < -1e-18) ? (-g1_0 / g2_0) : (0.01 * upperUnconstrained),
                          1e-7, 0.5 * upperUnconstrained);
    for (int it = 0; it < 55; ++it) {
        double g1 = 0.0, g2 = 0.0;
        evalD(b, g1, g2);
        if (std::fabs(g1) < 1e-13 || (hi - lo) < 1e-9) break;
        if (g1 > 0.0) lo = b;
        else hi = b;
        double bNew = (g2 < -1e-20) ? (b - g1 / g2) : (0.5 * (lo + hi));
        if (!(bNew > lo && bNew < hi)) bNew = 0.5 * (lo + hi);
        b = bNew;
    }
    const double bPeak = std::clamp(b, 0.0, upperUnconstrained);
    out.rawOpt1d = std::min(bPeak, maxCap);

    // 3. Exact zero-CRRA-growth overbetting ceiling: unique root bZero in (bPeak, upperUnconstrained)
    if (bPeak > 1e-9 && evalU(bPeak, 0.0) > u0 + 1e-15) {
        if (evalU(upperUnconstrained, 0.0) > u0) {
            out.maxSafe = upperUnconstrained;
        } else {
            double zLo = bPeak;
            double zHi = upperUnconstrained;
            for (int it = 0; it < 55; ++it) {
                double mid = 0.5 * (zLo + zHi);
                if (evalU(mid, 0.0) > u0) zLo = mid;
                else zHi = mid;
                if (zHi - zLo < 1e-6) break;
            }
            out.maxSafe = 0.5 * (zLo + zHi);
        }
    }
    return out;
}

// Projected coordinate Newton ascent over continuous joint polytope:
//   0 <= b_i <= betCap,  sum_i b_i <= totalCap
std::array<double, 4> solveJointContinuousCrra(const std::vector<JointState>& states,
                                               int K, double betCap, double totalCap,
                                               double bankroll, double gamma) {
    std::array<double, 4> b{};
    if (K <= 0 || states.empty() || bankroll <= 1e-9 || betCap <= 1e-9 || totalCap <= 1e-9) {
        return b;
    }
    const double invB = 1.0 / bankroll;

    for (int sweep = 0; sweep < 45; ++sweep) {
        double maxStep = 0.0;
        for (int i = 0; i < K; ++i) {
            double sumOthers = 0.0;
            for (int j = 0; j < K; ++j) if (j != i) sumOthers += b[j];
            const double hiBound = std::max(0.0, std::min(betCap, totalCap - sumOthers));

            double g1 = 0.0, g2 = 0.0;
            for (const auto& s : states) {
                double M = s.mBase;
                for (int j = 0; j < K; ++j) M += (b[j] * invB) * s.x[j];
                if (M <= 1e-12) { g1 = -1e30; g2 = -1e30; break; }
                double t = s.x[i] * invB;
                g1 += s.p * t * crraDeriv1(M, gamma);
                g2 += s.p * t * t * crraDeriv2(M, gamma);
            }
            if ((b[i] <= 1e-12 && g1 <= 0.0) || (b[i] >= hiBound - 1e-12 && g1 >= 0.0)) {
                continue;
            }
            double step = (g2 < -1e-22) ? (-g1 / g2) : ((g1 > 0.0) ? (0.05 * hiBound) : (-0.5 * b[i]));
            const double uCur = evalPortfolioCrra(states, b, K, invB, gamma);
            double alpha = 1.0;
            double bOld = b[i];
            for (int ls = 0; ls < 24; ++ls) {
                double cand = std::clamp(bOld + alpha * step, 0.0, hiBound);
                b[i] = cand;
                if (evalPortfolioCrra(states, b, K, invB, gamma) >= uCur - 1e-15) {
                    break;
                }
                alpha *= 0.5;
                if (ls == 23) b[i] = bOld;
            }
            maxStep = std::max(maxStep, std::fabs(b[i] - bOld));
        }
        if (maxStep < 1e-7) break;
    }
    return b;
}

}  // namespace

void CdEngine::ensureSideBetBase(Rank dealerUp, bool needMainCov) const {
    const bool cacheHit =
        (cachedSideBetVersion_ == stateVersion_ &&
         cachedSideBetSuitVersion_ == suitVersion_ &&
         cachedSideBetDealer_ == dealerUp &&
         (!needMainCov || cachedSideBetHasMainCov_));
    if (cacheHit) return;

    const int N = deck_.totalRemaining();
    const bool hasMainCov = needMainCov && (N >= 12);
    if (hasMainCov) {
        ensurePreRoundCache();
    }

    SideBetResults sb{};
    const bool isInfinite = isInfiniteFamilyPreset(rules_.preset);
    const int D = std::max(1, rules_.decks);
    const int rps = rules_.ranksPerSuit();

    const ComputedSuitModel sm = buildSuitModel(D, rankSuits_, shoeSuits_.exactDealt,
                                                shoeSuits_.blackDealt, shoeSuits_.redDealt, rps);

    const bool isPowerPay = rules_.noNinesAndTens;
    const bool useMatchSideBet = isInfinite && (rules_.preset == TablePreset::FunFun21 || rules_.funFunBonuses || rules_.noTens);
    const double apPaySuit   = isPowerPay ? 20.0 : 25.0;
    const double apPayUnsuit = isPowerPay ? 7.0  : 8.0;
    const double p21PayFl    = 5.0;
    const double p21PayStr   = isPowerPay ? 8.0  : 10.0;
    const double p21PayTr    = isPowerPay ? 25.0 : 30.0;
    const double p21PaySf    = isPowerPay ? 35.0 : 40.0;
    const double p21PaySt    = 100.0;
    const auto& bustNetPay   = bustNetPayoffForRules(rules_);

    // 1. Any Pair (Evo Infinite/FreeBet: 25:1/8:1 -> 95.90% RTP; Power 44c: 20:1/7:1 -> 96.58% RTP)
    //    Perfect Pairs (Classic: 25:1, 12:1, 6:1 -> 95.90% RTP)
    //    Match the Dealer (Fun Fun 21: 24/15/12/6/3 -> 97.01% RTP)
    sb.anyPair.id = "anyPair";
    sb.anyPair.name = "Any Pair";
    sb.anyPair.applicable = isInfinite && !useMatchSideBet;

    sb.perfectPairs.id = "perfectPairs";
    sb.perfectPairs.name = "Perfect Pairs";
    sb.perfectPairs.applicable = !isInfinite;

    sb.matchDealer.id = "matchDealer";
    sb.matchDealer.name = "Match";
    sb.matchDealer.applicable = useMatchSideBet;

    if (N >= 2) {
        const double totalPairs = comb2(N);
        double pSuited = 0.0, pColored = 0.0, pMixed = 0.0;
        for (int r = R_ACE; r < R_COUNT; ++r) {
            double w = comb2(deck_.remaining[r]) / totalPairs;
            if (w <= 0.0) continue;
            pSuited += w * sm.p2SameSuit[r];
            pColored += w * sm.p2SameColor[r];
            pMixed += w * sm.p2Mixed[r];
        }
        const double pWin = pSuited + pColored + pMixed;
        const double pLose = std::max(0.0, 1.0 - pWin);
        sb.pairProbSuited = pSuited;
        sb.pairProbColored = pColored;
        sb.pairProbMixed = pMixed;

        const double pUnsuited = pColored + pMixed;
        const double retSuit = apPaySuit + 1.0;
        const double retUnsuit = apPayUnsuit + 1.0;
        const double retAP = pSuited * retSuit + pUnsuited * retUnsuit;
        const double ret2AP = pSuited * retSuit * retSuit + pUnsuited * retUnsuit * retUnsuit;
        sb.anyPair.winProb = pWin;
        sb.anyPair.ev = retAP - 1.0;
        sb.anyPair.variance = std::max(0.01, ret2AP - retAP * retAP);
        sb.anyPair.profitable = (sb.anyPair.ev > 0.0);
        sb.anyPair.quadFullKelly = (sb.anyPair.ev > 0.0) ? (sb.anyPair.ev / sb.anyPair.variance) : 0.0;
        DiscreteOutcome apOut[3] = {{pLose, -1.0}, {pUnsuited, apPayUnsuit}, {pSuited, apPaySuit}};
        sb.anyPair.exactFullKelly = exactDiscreteKelly(apOut, 3);

        const double retPP = pSuited * 26.0 + pColored * 13.0 + pMixed * 7.0;
        const double ret2PP = pSuited * 26.0 * 26.0 + pColored * 13.0 * 13.0 + pMixed * 7.0 * 7.0;
        sb.perfectPairs.winProb = pWin;
        sb.perfectPairs.ev = retPP - 1.0;
        sb.perfectPairs.variance = std::max(0.01, ret2PP - retPP * retPP);
        sb.perfectPairs.profitable = (sb.perfectPairs.ev > 0.0);
        sb.perfectPairs.quadFullKelly = (sb.perfectPairs.ev > 0.0) ? (sb.perfectPairs.ev / sb.perfectPairs.variance) : 0.0;
        DiscreteOutcome ppOut[4] = {{pLose, -1.0}, {pMixed, 6.0}, {pColored, 12.0}, {pSuited, 25.0}};
        sb.perfectPairs.exactFullKelly = exactDiscreteKelly(ppOut, 4);
    }

    // 2. 21+3 (100/40/30/10/5) & Hot 3 (100/20/4/2/1) + Exact Compressed Joint 3-Card Table
    sb.twentyOnePlus3.id = "twentyOnePlus3";
    sb.twentyOnePlus3.name = "21+3";
    sb.twentyOnePlus3.applicable = true;

    sb.hot3.id = "hot3";
    sb.hot3.name = "Hot 3";
    sb.hot3.applicable = isInfinite;

    cachedJoint3Outcomes_.clear();
    if (N >= 3) {
        const double total3 = comb3(N);
        double ret21 = 0.0, ret2_21 = 0.0, win21 = 0.0;
        double p21Fl = 0.0, p21Str = 0.0, p21Tr = 0.0, p21Sf = 0.0, p21St = 0.0;
        double retH3 = 0.0, ret2_H3 = 0.0, winH3 = 0.0;
        double pH3_19 = 0.0, pH3_20 = 0.0, pH3_21u = 0.0, pH3_21s = 0.0, pH3_777 = 0.0;
        double pM_DblS = 0.0, pM_SN = 0.0, pM_S = 0.0, pM_DblN = 0.0, pM_N = 0.0;
        const bool useShoeDistFlush = (sm.independentCount > 0);

        // Slot 0 = active Pair/Match bet:
        //   Standard/Classic (useMatchSideBet=false): 0=No, 1=Mixed, 2=Colored, 3=Suited (4 states)
        //   Fun Fun 21 Match (useMatchSideBet=true) : 0=No, 1=NonS(3:1), 2=DblNon(6:1), 3=Suited(12:1), 4=S+N(15:1), 5=DblS(24:1) (6 states)
        // 6 (Pair/Match) x 6 (Hot3) x 6 (21+3) = 216 exact slots
        std::array<double, 216> slotProb{};
        std::array<double, 216> slotMainSum{};

        auto addJoint = [&](double pw, int idxPair, int idxH3, int idx21, double condMainEv) {
            if (pw <= 0.0) return;
            const int slot = (idxPair * 6 + idxH3) * 6 + idx21;
            slotProb[slot] += pw;
            if (hasMainCov) slotMainSum[slot] += pw * condMainEv;
        };
        auto hot3Idx = [](int a, int b, int c, bool isFl) -> int {
            if (a == R_7 && b == R_7 && c == R_7) return 5;
            int tot = bestThreeCardTotal(a, b, c);
            if (tot == 21) return isFl ? 4 : 3;
            if (tot == 20) return 2;
            if (tot == 19) return 1;
            return 0;
        };
        auto p21Idx = [](int a, int b, int c, bool isStr, bool isFl) -> int {
            if (a == b && b == c) return isFl ? 5 : 3;
            if (isStr) return isFl ? 4 : 2;
            return isFl ? 1 : 0;
        };

        for (int a = R_ACE; a < R_COUNT; ++a) {
            if (deck_.remaining[a] == 0) continue;
            const int va = cardVal(static_cast<Rank>(a));
            for (int b = a; b < R_COUNT; ++b) {
                if (deck_.remaining[b] == 0) continue;
                const int vb = cardVal(static_cast<Rank>(b));
                for (int c = b; c < R_COUNT; ++c) {
                    if (deck_.remaining[c] == 0) continue;
                    const int vc = cardVal(static_cast<Rank>(c));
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
                    const double p = ways / total3;
                    const bool isStr = (a < b && b < c && isStraightRanks(a, b, c));

                    // 21+3 marginals (Std: 100/40/30/10/5 -> 96.30%; Power 44c: 100/35/25/8/5 -> 96.09%)
                    if (a == b && b == c) {
                        win21 += p;
                        p21St += p * pFlush;
                        p21Tr += p * (1.0 - pFlush);
                        const double rSt = p21PaySt + 1.0, rTr = p21PayTr + 1.0;
                        ret21 += p * (pFlush * rSt + (1.0 - pFlush) * rTr);
                        ret2_21 += p * (pFlush * rSt * rSt + (1.0 - pFlush) * rTr * rTr);
                    } else if (isStr) {
                        win21 += p;
                        p21Sf += p * pFlush;
                        p21Str += p * (1.0 - pFlush);
                        const double rSf = p21PaySf + 1.0, rStr = p21PayStr + 1.0;
                        ret21 += p * (pFlush * rSf + (1.0 - pFlush) * rStr);
                        ret2_21 += p * (pFlush * rSf * rSf + (1.0 - pFlush) * rStr * rStr);
                    } else if (pFlush > 0.0) {
                        win21 += p * pFlush;
                        p21Fl += p * pFlush;
                        const double rFl = p21PayFl + 1.0;
                        ret21 += p * pFlush * rFl;
                        ret2_21 += p * pFlush * rFl * rFl;
                    }

                    // Hot 3 marginals
                    if (a == R_7 && b == R_7 && c == R_7) {
                        winH3 += p;
                        pH3_777 += p;
                        retH3 += p * 101.0;
                        ret2_H3 += p * 101.0 * 101.0;
                    } else {
                        int tot = bestThreeCardTotal(a, b, c);
                        if (tot == 21) {
                            winH3 += p;
                            pH3_21s += p * pFlush;
                            pH3_21u += p * (1.0 - pFlush);
                            retH3 += p * (pFlush * 21.0 + (1.0 - pFlush) * 5.0);
                            ret2_H3 += p * (pFlush * 21.0 * 21.0 + (1.0 - pFlush) * 5.0 * 5.0);
                        } else if (tot == 20) {
                            winH3 += p;
                            pH3_20 += p;
                            retH3 += p * 3.0;
                            ret2_H3 += p * 9.0;
                        } else if (tot == 19) {
                            winH3 += p;
                            pH3_19 += p;
                            retH3 += p * 2.0;
                            ret2_H3 += p * 4.0;
                        }
                    }

                    // Exact Joint (Pair/Match, Hot3, 21+3, Main) slot accumulation + Match marginals
                    const int h3Fl = hot3Idx(a, b, c, true);
                    const int h3Nf = hot3Idx(a, b, c, false);
                    const int i21Fl = p21Idx(a, b, c, isStr, true);
                    const int i21Nf = p21Idx(a, b, c, isStr, false);

                    if (a == b && b == c) {
                        const double mEv = hasMainCov ? cachedMainEvTriple_[va][va][va] : 0.0;
                        const double pDblS = pFlush;
                        const double pSN   = std::max(0.0, 2.0 * (sm.p2SameSuit[a] - pFlush));
                        const double pDblN = std::max(0.0, 1.0 - pDblS - pSN);
                        pM_DblS += p * pDblS;
                        pM_SN   += p * pSN;
                        pM_DblN += p * pDblN;

                        if (useMatchSideBet) {
                            addJoint(p * pDblS, 5, h3Fl, i21Fl, mEv);
                            addJoint(p * pSN,   4, h3Nf, i21Nf, mEv);
                            addJoint(p * pDblN, 2, h3Nf, i21Nf, mEv);
                        } else {
                            const double pSuitNf = std::max(0.0, sm.p2SameSuit[a] - pFlush);
                            addJoint(p * pFlush,            3, h3Fl, i21Fl, mEv);
                            addJoint(p * pSuitNf,           3, h3Nf, i21Nf, mEv);
                            addJoint(p * sm.p2SameColor[a], 2, h3Nf, i21Nf, mEv);
                            addJoint(p * sm.p2Mixed[a],     1, h3Nf, i21Nf, mEv);
                        }
                    } else if (a == b) {
                        const double pRolePair = p / 3.0;       // U = c, Player = {a, a} -> Pair, No Match
                        const double pRoleMatch = p * (2.0 / 3.0); // U = a, Player = {a, c} -> 1 Match, No Pair
                        const double mEvP = hasMainCov ? cachedMainEvTriple_[vc][va][va] : 0.0;
                        const double mEvNP = hasMainCov ? cachedMainEvTriple_[va][va][vc] : 0.0;

                        const double pS = sm.p2SameSuit[a];
                        const double pS_nf = std::max(0.0, pS - pFlush);
                        const double pN = std::max(0.0, 1.0 - pS);
                        pM_S += pRoleMatch * pS;
                        pM_N += pRoleMatch * pN;

                        if (useMatchSideBet) {
                            addJoint(pRolePair * pFlush,         0, h3Fl, i21Fl, mEvP);
                            addJoint(pRolePair * (1.0 - pFlush), 0, h3Nf, i21Nf, mEvP);
                            addJoint(pRoleMatch * pFlush,        3, h3Fl, i21Fl, mEvNP);
                            addJoint(pRoleMatch * pS_nf,         3, h3Nf, i21Nf, mEvNP);
                            addJoint(pRoleMatch * pN,            1, h3Nf, i21Nf, mEvNP);
                        } else {
                            addJoint(pRolePair * pFlush,            3, h3Fl, i21Fl, mEvP);
                            addJoint(pRolePair * pS_nf,             3, h3Nf, i21Nf, mEvP);
                            addJoint(pRolePair * sm.p2SameColor[a], 2, h3Nf, i21Nf, mEvP);
                            addJoint(pRolePair * sm.p2Mixed[a],     1, h3Nf, i21Nf, mEvP);

                            addJoint(pRoleMatch * pFlush,         0, h3Fl, i21Fl, mEvNP);
                            addJoint(pRoleMatch * (1.0 - pFlush), 0, h3Nf, i21Nf, mEvNP);
                        }
                    } else if (b == c) {
                        const double pRolePair = p / 3.0;          // U = a, Player = {b, b} -> Pair, No Match
                        const double pRoleMatch = p * (2.0 / 3.0); // U = b, Player = {a, b} -> 1 Match, No Pair
                        const double mEvP = hasMainCov ? cachedMainEvTriple_[va][vb][vb] : 0.0;
                        const double mEvNP = hasMainCov ? cachedMainEvTriple_[vb][va][vb] : 0.0;

                        const double pS = sm.p2SameSuit[b];
                        const double pS_nf = std::max(0.0, pS - pFlush);
                        const double pN = std::max(0.0, 1.0 - pS);
                        pM_S += pRoleMatch * pS;
                        pM_N += pRoleMatch * pN;

                        if (useMatchSideBet) {
                            addJoint(pRolePair * pFlush,         0, h3Fl, i21Fl, mEvP);
                            addJoint(pRolePair * (1.0 - pFlush), 0, h3Nf, i21Nf, mEvP);
                            addJoint(pRoleMatch * pFlush,        3, h3Fl, i21Fl, mEvNP);
                            addJoint(pRoleMatch * pS_nf,         3, h3Nf, i21Nf, mEvNP);
                            addJoint(pRoleMatch * pN,            1, h3Nf, i21Nf, mEvNP);
                        } else {
                            addJoint(pRolePair * pFlush,            3, h3Fl, i21Fl, mEvP);
                            addJoint(pRolePair * pS_nf,             3, h3Nf, i21Nf, mEvP);
                            addJoint(pRolePair * sm.p2SameColor[b], 2, h3Nf, i21Nf, mEvP);
                            addJoint(pRolePair * sm.p2Mixed[b],     1, h3Nf, i21Nf, mEvP);

                            addJoint(pRoleMatch * pFlush,         0, h3Fl, i21Fl, mEvNP);
                            addJoint(pRoleMatch * (1.0 - pFlush), 0, h3Nf, i21Nf, mEvNP);
                        }
                    } else {
                        const double mEv = hasMainCov
                            ? (cachedMainEvTriple_[va][vb][vc] +
                               cachedMainEvTriple_[vb][va][vc] +
                               cachedMainEvTriple_[vc][va][vb]) / 3.0
                            : 0.0;
                        addJoint(p * pFlush,         0, h3Fl, i21Fl, mEv);
                        addJoint(p * (1.0 - pFlush), 0, h3Nf, i21Nf, mEv);
                    }
                }
            }
        }

        sb.twentyOnePlus3.winProb = win21;
        sb.twentyOnePlus3.ev = ret21 - 1.0;
        sb.twentyOnePlus3.variance = std::max(0.01, ret2_21 - ret21 * ret21);
        sb.twentyOnePlus3.profitable = (sb.twentyOnePlus3.ev > 0.0);
        sb.twentyOnePlus3.quadFullKelly = (sb.twentyOnePlus3.ev > 0.0)
            ? (sb.twentyOnePlus3.ev / sb.twentyOnePlus3.variance) : 0.0;
        sb.p21Flush = p21Fl;
        sb.p21Straight = p21Str;
        sb.p21Trips = p21Tr;
        sb.p21StraightFlush = p21Sf;
        sb.p21SuitedTrips = p21St;
        {
            DiscreteOutcome o21[6] = {
                {std::max(0.0, 1.0 - win21), -1.0},
                {p21Fl, p21PayFl}, {p21Str, p21PayStr}, {p21Tr, p21PayTr}, {p21Sf, p21PaySf}, {p21St, p21PaySt}
            };
            sb.twentyOnePlus3.exactFullKelly = exactDiscreteKelly(o21, 6);
        }

        sb.hot3.winProb = winH3;
        sb.hot3.ev = retH3 - 1.0;
        sb.hot3.variance = std::max(0.01, ret2_H3 - retH3 * retH3);
        sb.hot3.profitable = (sb.hot3.ev > 0.0);
        sb.hot3.quadFullKelly = (sb.hot3.ev > 0.0) ? (sb.hot3.ev / sb.hot3.variance) : 0.0;
        sb.hot3Prob19 = pH3_19;
        sb.hot3Prob20 = pH3_20;
        sb.hot3Prob19_20 = pH3_19 + pH3_20;
        sb.hot3Prob21Unsuited = pH3_21u;
        sb.hot3Prob21Suited = pH3_21s;
        sb.hot3Prob21 = pH3_21u + pH3_21s;
        sb.hot3Prob777 = pH3_777;
        sb.hot3FuelDensityDelta = static_cast<double>(deck_.remaining[R_7] + deck_.remaining[R_ACE]) / N - (2.0 / rps);
        {
            DiscreteOutcome oH3[6] = {
                {std::max(0.0, 1.0 - winH3), -1.0},
                {pH3_19, 1.0}, {pH3_20, 2.0}, {pH3_21u, 4.0}, {pH3_21s, 20.0}, {pH3_777, 100.0}
            };
            sb.hot3.exactFullKelly = exactDiscreteKelly(oH3, 6);
        }

        // Match the Dealer exact metrics (Fun Fun 21: 24/15/12/6/3 -> 97.01% RTP)
        {
            const double pMWin = pM_DblS + pM_SN + pM_S + pM_DblN + pM_N;
            const double pMLose = std::max(0.0, 1.0 - pMWin);
            const double retM = pM_DblS * 25.0 + pM_SN * 16.0 + pM_S * 13.0 + pM_DblN * 7.0 + pM_N * 4.0;
            const double ret2M = pM_DblS * 625.0 + pM_SN * 256.0 + pM_S * 169.0 + pM_DblN * 49.0 + pM_N * 16.0;
            sb.matchDealer.winProb = pMWin;
            sb.matchDealer.ev = retM - 1.0;
            sb.matchDealer.variance = std::max(0.01, ret2M - retM * retM);
            sb.matchDealer.profitable = (sb.matchDealer.ev > 0.0);
            sb.matchDealer.quadFullKelly = (sb.matchDealer.ev > 0.0) ? (sb.matchDealer.ev / sb.matchDealer.variance) : 0.0;
            sb.matchProbDblSuited = pM_DblS;
            sb.matchProbSuitedNon = pM_SN;
            sb.matchProbSuited = pM_S;
            sb.matchProbDblNon = pM_DblN;
            sb.matchProbNonSuited = pM_N;
            DiscreteOutcome oM[6] = {
                {pMLose, -1.0}, {pM_N, 3.0}, {pM_DblN, 6.0}, {pM_S, 12.0}, {pM_SN, 15.0}, {pM_DblS, 24.0}
            };
            sb.matchDealer.exactFullKelly = exactDiscreteKelly(oM, 6);
        }

        // Compact non-zero joint 3-card slots & compute exact live pairwise + Main covariances!
        const double kPairApPay[6] = {-1.0, apPayUnsuit, apPayUnsuit, apPaySuit, -1.0, -1.0};
        static constexpr double kPairPpPay[6] = {-1.0, 6.0, 12.0, 25.0, -1.0, -1.0};
        static constexpr double kMatchPay[6]  = {-1.0, 3.0, 6.0, 12.0, 15.0, 24.0};
        static constexpr double kH3Pay[6]     = {-1.0, 1.0, 2.0, 4.0, 20.0, 100.0};
        const double k21Pay[6]     = {-1.0, p21PayFl, p21PayStr, p21PayTr, p21PaySf, p21PaySt};

        double ePair21 = 0.0, eH3_21 = 0.0, ePairH3 = 0.0;
        double eMainAp = 0.0, eMainPp = 0.0, eMainMatch = 0.0, eMainH3 = 0.0, eMain21 = 0.0;
        cachedJoint3Outcomes_.reserve(56);

        const int maxIp = useMatchSideBet ? 6 : 4;
        for (int ip = 0; ip < maxIp; ++ip) {
            for (int ih = 0; ih < 6; ++ih) {
                for (int i21 = 0; i21 < 6; ++i21) {
                    const int slot = (ip * 6 + ih) * 6 + i21;
                    const double pw = slotProb[slot];
                    if (pw <= 1e-15) continue;
                    const double xAp = kPairApPay[ip];
                    const double xPp = kPairPpPay[ip];
                    const double xM  = kMatchPay[ip];
                    const double xPair = useMatchSideBet ? xM : (isInfinite ? xAp : xPp);
                    const double xH3 = kH3Pay[ih];
                    const double x21 = k21Pay[i21];
                    const double mEv = hasMainCov ? (slotMainSum[slot] / pw) : 0.0;

                    cachedJoint3Outcomes_.push_back(Joint3CardOutcome{pw, xPair, xH3, x21, mEv});

                    ePair21 += pw * xPair * x21;
                    eH3_21  += pw * xH3 * x21;
                    ePairH3 += pw * xPair * xH3;
                    if (hasMainCov) {
                        if (useMatchSideBet) {
                            eMainMatch += pw * mEv * xM;
                        } else {
                            eMainAp += pw * mEv * xAp;
                            eMainPp += pw * mEv * xPp;
                        }
                        eMainH3 += pw * mEv * xH3;
                        eMain21 += pw * mEv * x21;
                    }
                }
            }
        }

        const double activePairEv = useMatchSideBet ? sb.matchDealer.ev
                                  : (isInfinite ? sb.anyPair.ev : sb.perfectPairs.ev);
        sb.covPair21Plus3 = ePair21 - activePairEv * sb.twentyOnePlus3.ev;
        sb.covHot321Plus3 = eH3_21  - sb.hot3.ev * sb.twentyOnePlus3.ev;
        sb.covPairHot3    = ePairH3 - activePairEv * sb.hot3.ev;

        if (hasMainCov) {
            const double mV = std::max(0.01, cachedPreRoundVar_);
            if (useMatchSideBet) {
                sb.matchDealer.covWithMain = eMainMatch - cachedPreRoundEv_ * sb.matchDealer.ev;
                sb.matchDealer.corrWithMain = sb.matchDealer.covWithMain / std::sqrt(mV * sb.matchDealer.variance);
            } else {
                sb.anyPair.covWithMain = eMainAp - cachedPreRoundEv_ * sb.anyPair.ev;
                sb.anyPair.corrWithMain = sb.anyPair.covWithMain / std::sqrt(mV * sb.anyPair.variance);

                sb.perfectPairs.covWithMain = eMainPp - cachedPreRoundEv_ * sb.perfectPairs.ev;
                sb.perfectPairs.corrWithMain = sb.perfectPairs.covWithMain / std::sqrt(mV * sb.perfectPairs.variance);
            }

            sb.hot3.covWithMain = eMainH3 - cachedPreRoundEv_ * sb.hot3.ev;
            sb.hot3.corrWithMain = sb.hot3.covWithMain / std::sqrt(mV * sb.hot3.variance);

            sb.twentyOnePlus3.covWithMain = eMain21 - cachedPreRoundEv_ * sb.twentyOnePlus3.ev;
            sb.twentyOnePlus3.corrWithMain = sb.twentyOnePlus3.covWithMain / std::sqrt(mV * sb.twentyOnePlus3.variance);
        }
    }

    // 3. Bust It (Std: 3c 1:1, 4c 2:1, 5c 9:1, 6c 50:1, 7c 100:1, 8+ 250:1 -> 94.12% RTP;
    //             Power 44c: 3c 1:1, 4c 2:1, 5c 8:1, 6c 25:1, 7c 100:1, 8+ 250:1 -> 94.71% RTP)
    // Exact Player-Blackjack Push rule + exact 8-state discrete Kelly + exact live Cov(Main, BustIt)
    double BUST_RETURN[9] = {0.0, 0.0, 0.0};
    for (int kc = 3; kc <= 8; ++kc) BUST_RETURN[kc] = bustNetPay[kc - 1] + 1.0;
    sb.bustIt.id = "bustIt";
    sb.bustIt.name = "Bust It";
    sb.bustIt.applicable = isInfinite;
    cachedBustProbs_.fill(0.0);
    cachedBustMainEv_.fill(0.0);

    if (N >= 3) {
        Counts c = toValueCounts(deck_);
        std::array<DealerDist, 11> dAllByUp{};
        std::array<double, 11> pUpAll{};
        double winAll = 0.0, retAll = 0.0, ret2All = 0.0;
        std::array<double, 9> byAll{};
        for (int up = 1; up <= 10; ++up) {
            if (c[up] <= 0) continue;
            pUpAll[up] = static_cast<double>(c[up]) / N;
            c[up]--;
            dAllByUp[up] = exactDealerDist(up, c, N - 1, rules_.dealerHitsSoft17, false, true);
            c[up]++;
            winAll += pUpAll[up] * dAllByUp[up].probBust;
            for (int kc = 3; kc <= 8; ++kc) {
                double pk = pUpAll[up] * dAllByUp[up].bustByCards[kc];
                byAll[kc] += pk;
                retAll += pk * BUST_RETURN[kc];
                ret2All += pk * BUST_RETURN[kc] * BUST_RETURN[kc];
            }
        }

        double pPlayerBj = 0.0;
        double winBust = winAll;
        double retBust = retAll;
        double ret2Bust = ret2All;
        std::array<double, 9> byAdj = byAll;
        std::array<std::array<double, 9>, 11> qNoBjBust{};
        for (int up = 1; up <= 10; ++up) {
            for (int kc = 3; kc <= 8; ++kc) {
                qNoBjBust[up][kc] = pUpAll[up] * dAllByUp[up].bustByCards[kc];
            }
        }

        // Exact exchangeability adjustment for Player Blackjack Push:
        // E[R*] = E[R] + P(PlayerBJ) * (1 - E[R | PlayerBJ])
        if (N >= 4 && c[1] > 0 && c[10] > 0) {
            pPlayerBj = (2.0 * c[1] * c[10]) / (static_cast<double>(N) * (N - 1));
            c[1]--;
            c[10]--;
            double winBj = 0.0, retBj = 0.0, ret2Bj = 0.0;
            std::array<double, 9> byBj{};
            for (int up = 1; up <= 10; ++up) {
                if (c[up] <= 0) continue;
                double pUpBj = static_cast<double>(c[up]) / (N - 2);
                c[up]--;
                DealerDist dBj = exactDealerDist(up, c, N - 3, rules_.dealerHitsSoft17, false, true);
                c[up]++;
                winBj += pUpBj * dBj.probBust;
                for (int kc = 3; kc <= 8; ++kc) {
                    double pk = pUpBj * dBj.bustByCards[kc];
                    byBj[kc] += pk;
                    retBj += pk * BUST_RETURN[kc];
                    ret2Bj += pk * BUST_RETURN[kc] * BUST_RETURN[kc];
                    qNoBjBust[up][kc] = std::max(0.0, qNoBjBust[up][kc] - pPlayerBj * pk);
                }
            }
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
        sb.bustIt.quadFullKelly = (sb.bustIt.ev > 0.0) ? (sb.bustIt.ev / sb.bustIt.variance) : 0.0;
        sb.bustProbPush = pPlayerBj;
        sb.bustProb3c = byAdj[3];
        sb.bustProb4c = byAdj[4];
        sb.bustProb5c = byAdj[5];
        sb.bustProb6c = byAdj[6];
        sb.bustProb7c = byAdj[7];
        sb.bustProb8Plus = byAdj[8];
        sb.bustProb6Plus = byAdj[6] + byAdj[7] + byAdj[8];
        sb.bustLowDensityDelta = static_cast<double>(deck_.remaining[R_ACE] + deck_.remaining[R_2] + deck_.remaining[R_3]) / N - (3.0 / rps);

        double sumWinP = 0.0;
        for (int kc = 3; kc <= 8; ++kc) {
            cachedBustProbs_[kc - 1] = byAdj[kc];
            sumWinP += byAdj[kc];
        }
        cachedBustProbs_[1] = pPlayerBj;
        cachedBustProbs_[0] = std::max(0.0, 1.0 - pPlayerBj - sumWinP);

        DiscreteOutcome bOut[8];
        for (int s = 0; s < 8; ++s) bOut[s] = {cachedBustProbs_[s], bustNetPay[s]};
        sb.bustIt.exactFullKelly = exactDiscreteKelly(bOut, 8);

        if (hasMainCov) {
            double mainRetProd = pPlayerBj * cachedPlayerBjMainEv_;
            cachedBustMainEv_[1] = cachedPlayerBjMainEv_;
            double sumAssignedMain = pPlayerBj * cachedPlayerBjMainEv_;

            for (int kc = 3; kc <= 8; ++kc) {
                double numM = 0.0, denM = 0.0;
                for (int up = 1; up <= 10; ++up) {
                    const double q = qNoBjBust[up][kc];
                    if (q <= 0.0) continue;
                    const double condMainBust = (cachedBustProbNoBjByUp_[up] > 1e-12)
                        ? (cachedMainBustNumByUp_[up] / cachedBustProbNoBjByUp_[up])
                        : cachedPreRoundEv_;
                    numM += q * condMainBust;
                    denM += q;
                }
                const double mKc = (denM > 1e-12) ? (numM / denM) : cachedPreRoundEv_;
                cachedBustMainEv_[kc - 1] = mKc;
                sumAssignedMain += byAdj[kc] * mKc;
                mainRetProd += byAdj[kc] * BUST_RETURN[kc] * mKc;
            }
            if (cachedBustProbs_[0] > 1e-12) {
                cachedBustMainEv_[0] = (cachedPreRoundEv_ - sumAssignedMain) / cachedBustProbs_[0];
            } else {
                cachedBustMainEv_[0] = cachedPreRoundEv_;
            }
            sb.bustIt.covWithMain = mainRetProd - cachedPreRoundEv_ * retBust;
            sb.bustIt.corrWithMain = sb.bustIt.covWithMain /
                std::sqrt(std::max(1e-9, cachedPreRoundVar_ * sb.bustIt.variance));
        }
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

    // Determine best active side bet by EV
    const SideBetMetrics* candidates[6] = {
        &sb.anyPair, &sb.perfectPairs, &sb.matchDealer, &sb.bustIt, &sb.hot3, &sb.twentyOnePlus3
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
        sb.anySideBetProfitable = (bestSb->ev > 0.0);
    }

    cachedSideBetVersion_ = stateVersion_;
    cachedSideBetSuitVersion_ = suitVersion_;
    cachedSideBetDealer_ = dealerUp;
    cachedSideBetHasMainCov_ = hasMainCov;
    cachedSideBets_ = sb;
}

SideBetResults CdEngine::sideBets(Rank dealerUp, double kellyFrac) const {
    ensureSideBetBase(dealerUp, false);
    SideBetResults sb = cachedSideBets_;
    const double kf = std::max(0.0, kellyFrac);
    auto setLegacy = [&](SideBetMetrics& m) {
        m.kellyUnits = m.profitable ? (kf * m.exactFullKelly) : 0.0;
        if (!m.applicable) {
            m.signal = "SKIP";
        } else if (m.profitable) {
            m.signal = "BET";
        } else if (m.ev > -0.015) {
            m.signal = "WARM";
        } else {
            m.signal = "SKIP";
        }
    };
    setLegacy(sb.anyPair);
    setLegacy(sb.perfectPairs);
    setLegacy(sb.matchDealer);
    setLegacy(sb.bustIt);
    setLegacy(sb.hot3);
    setLegacy(sb.twentyOnePlus3);
    if (sb.bestSideBetId == "anyPair") sb.bestSideBetKelly = sb.anyPair.kellyUnits;
    else if (sb.bestSideBetId == "perfectPairs") sb.bestSideBetKelly = sb.perfectPairs.kellyUnits;
    else if (sb.bestSideBetId == "matchDealer") sb.bestSideBetKelly = sb.matchDealer.kellyUnits;
    else if (sb.bestSideBetId == "bustIt") sb.bestSideBetKelly = sb.bustIt.kellyUnits;
    else if (sb.bestSideBetId == "hot3") sb.bestSideBetKelly = sb.hot3.kellyUnits;
    else if (sb.bestSideBetId == "twentyOnePlus3") sb.bestSideBetKelly = sb.twentyOnePlus3.kellyUnits;
    return sb;
}

SideBetResults CdEngine::sideBets(Rank dealerUp, const BettingConfig& betting,
                                  const PreRoundMetrics* preRoundOpt) const {
    const int N = deck_.totalRemaining();
    ensureSideBetBase(dealerUp, N >= 12);
    SideBetResults sb = cachedSideBets_;

    const bool isInfinite = isInfiniteFamilyPreset(rules_.preset);
    const double bankroll = std::max(0.0, betting.bankroll);
    const double minBet = std::max(0.0, betting.minBet);
    const double maxBet = std::max(minBet, betting.maxBet);
    const double kellyFrac = std::clamp(betting.kellyFraction, 0.0, 1.0);

    // Resolve side-bet table limits & discrete chip increment
    const double autoSbMin = (betting.chipStep > 1e-9)
        ? betting.chipStep
        : ((minBet > 1e-9) ? std::min(minBet, 1.0) : 0.01);
    const double sbMin = (betting.sideBetMin > 1e-9) ? betting.sideBetMin : autoSbMin;
    const double sbMax = (betting.sideBetMax > 1e-9)
        ? std::max(sbMin, betting.sideBetMax)
        : std::max(sbMin, maxBet);
    const double sbStep = (betting.chipStep > 1e-9)
        ? ((betting.sideBetMin > 1e-9) ? std::min(betting.chipStep, betting.sideBetMin) : betting.chipStep)
        : 0.0;

    sb.effectiveSbMin = sbMin;
    sb.effectiveSbMax = sbMax;

    // Fractional exact discrete Kelly units for display/back-compat
    auto setBasicKelly = [&](SideBetMetrics& m) {
        m.kellyUnits = m.profitable ? (kellyFrac * m.exactFullKelly) : 0.0;
        m.rawOptimalBet = 0.0;
        m.recommendedBet = 0.0;
        m.expectedProfit = 0.0;
        m.logGrowthGain = 0.0;
        m.minEdgeToBet = 0.0;
        m.maxSafeBet = 0.0;
        if (!m.applicable) {
            m.signal = "SKIP";
            m.reason = "Not offered on this preset";
        } else if (m.ev <= -0.015) {
            m.signal = "SKIP";
            m.reason = "";
        } else if (m.ev <= 0.0) {
            m.signal = "WARM";
            m.reason = "Close to +EV — watch shoe";
        } else {
            m.signal = "HOLD";
            m.reason = "";
        }
    };
    setBasicKelly(sb.anyPair);
    setBasicKelly(sb.perfectPairs);
    setBasicKelly(sb.matchDealer);
    setBasicKelly(sb.bustIt);
    setBasicKelly(sb.hot3);
    setBasicKelly(sb.twentyOnePlus3);

    if (sb.bestSideBetId == "anyPair") sb.bestSideBetKelly = sb.anyPair.kellyUnits;
    else if (sb.bestSideBetId == "perfectPairs") sb.bestSideBetKelly = sb.perfectPairs.kellyUnits;
    else if (sb.bestSideBetId == "matchDealer") sb.bestSideBetKelly = sb.matchDealer.kellyUnits;
    else if (sb.bestSideBetId == "bustIt") sb.bestSideBetKelly = sb.bustIt.kellyUnits;
    else if (sb.bestSideBetId == "hot3") sb.bestSideBetKelly = sb.hot3.kellyUnits;
    else if (sb.bestSideBetId == "twentyOnePlus3") sb.bestSideBetKelly = sb.twentyOnePlus3.kellyUnits;

    if (N < 12 || bankroll <= 1e-9) {
        return sb;
    }

    // Resolve pre-round main-hand context (avoid recursion if caller already passed &pm)
    PreRoundMetrics localPm{};
    const PreRoundMetrics* pmPtr = preRoundOpt;
    if (!pmPtr) {
        BettingConfig mainCfg = betting;
        mainCfg.combineBustIt = false;
        localPm = preRoundMetrics(mainCfg);
        pmPtr = &localPm;
    }
    const PreRoundMetrics& pm = *pmPtr;

    // Resolve CRRA risk aversion gamma = max(1.0, bankroll / S):
    //   Kelly mode  : S = kellyFrac * B  -> gamma = 1 / kellyFrac (>= 1.0)
    //   OptimalRamp : S = c*             -> gamma = max(1.0, B / c*) (never overbets Full Kelly!)
    //   MaxEvStep   : S = max(0.5B, 20*maxBet) -> gamma = 1.0 (Full Kelly ceiling)
    double riskScale = 0.0;
    if (betting.bettingMode == BettingMode::Kelly) {
        riskScale = kellyFrac * bankroll;
    } else if (betting.bettingMode == BettingMode::MaxEvStep || pm.effectiveRampSlope >= 1e8) {
        riskScale = std::max(0.5 * bankroll, 20.0 * maxBet);
    } else {
        riskScale = std::max(0.0, pm.effectiveRampSlope);
    }

    if (riskScale <= 1e-9) {
        // User set 0% Kelly -> zero bets across all side bets
        sb.combinedRoundEv = pm.recommendedTotalBet * pm.edge;
        const double cf = 1.0 + (pm.activePlayerSeats - 1) * pm.multiHandCorr;
        sb.combinedRoundSd = std::sqrt(std::max(0.0, pm.recommendedBetPerSeat * pm.recommendedBetPerSeat *
                                                     pm.activePlayerSeats * pm.variance * cf));
        for (SideBetMetrics* m : {&sb.anyPair, &sb.perfectPairs, &sb.matchDealer, &sb.bustIt, &sb.hot3, &sb.twentyOnePlus3}) {
            if (m->applicable && m->profitable) {
                m->signal = "HOLD";
                m->reason = "Kelly fraction is 0%";
            }
        }
        return sb;
    }

    const double gamma = std::max(1.0, bankroll / riskScale);
    const double invB = 1.0 / bankroll;

    // Active main-hand exposure (note: if preRoundOpt->bustItOverrideSkip is already true,
    // main bet is already set to minBet and this round WAS a SKIP HAND overridden to SNIPE!)
    const bool alreadySniping = pm.bustItOverrideSkip;
    const bool wasSkipRound = pm.shouldSkip && !pm.wongOut;
    const int kSeatsActive = (wasSkipRound || alreadySniping) ? 1 : std::max(1, pm.activePlayerSeats);
    const double bSeatActive = wasSkipRound
        ? std::min(minBet, bankroll)
        : pm.recommendedBetPerSeat;
    const double bMainTotActive = kSeatsActive * bSeatActive;
    const double corrFactorActive = 1.0 + (kSeatsActive - 1) * pm.multiHandCorr;
    const double mainVarActive = bSeatActive * bSeatActive * kSeatsActive * pm.variance * corrFactorActive;
    const double mainEvActive = bMainTotActive * pm.edge;

    // Default main-only round EV & SD (used if no side bets are placed)
    if (!wasSkipRound) {
        sb.combinedRoundEv = mainEvActive;
        sb.combinedRoundSd = std::sqrt(std::max(0.0, mainVarActive));
    }

    // Helper: build exact joint states for any subset of active side bets
    // Bet type codes: 0=Pair(AP/PP), 1=Hot3, 2=21+3, 3=BustIt
    const auto& bustNetPayLive = bustNetPayoffForRules(rules_);
    auto buildJointStates = [&](const std::array<int, 4>& types, int K,
                                double bSeat, double bTot, double mVar) -> std::vector<JointState> {
        bool has3 = false, hasBust = false;
        for (int i = 0; i < K; ++i) {
            if (types[i] == 3) hasBust = true;
            else has3 = true;
        }
        auto val3 = [](const Joint3CardOutcome& o, int t) -> double {
            if (t == 0) return o.xPair;
            if (t == 1) return o.xHot3;
            return o.x21p3;
        };

        std::vector<JointState> out;
        const double muM = bTot * cachedPreRoundEv_;

        auto pushSplit = [&](double prob, double muCond, double sigmaRes,
                             const std::array<double, 4>& xs) {
            if (prob <= 1e-15) return;
            if (sigmaRes <= 1e-9) {
                double mBase = std::max(0.05, 1.0 + muCond * invB);
                out.push_back(JointState{prob, mBase, xs});
            } else {
                double mLo = std::max(0.05, 1.0 + (muCond - sigmaRes) * invB);
                double mHi = std::max(0.05, 1.0 + (muCond + sigmaRes) * invB);
                out.push_back(JointState{0.5 * prob, mLo, xs});
                out.push_back(JointState{0.5 * prob, mHi, xs});
            }
        };

        if (has3 && !hasBust) {
            double vExp = 0.0;
            for (const auto& o : cachedJoint3Outcomes_) {
                double dm = bSeat * (o.mainEv - cachedPreRoundEv_);
                vExp += o.prob * dm * dm;
            }
            const double sigRes = std::sqrt(std::max(0.0, mVar - vExp));
            out.reserve(cachedJoint3Outcomes_.size() * 2);
            for (const auto& o : cachedJoint3Outcomes_) {
                std::array<double, 4> xs{};
                for (int i = 0; i < K; ++i) xs[i] = val3(o, types[i]);
                double muCond = muM + bSeat * (o.mainEv - cachedPreRoundEv_);
                pushSplit(o.prob, muCond, sigRes, xs);
            }
        } else if (hasBust && !has3) {
            double vExp = 0.0;
            for (int t = 0; t < 8; ++t) {
                if (cachedBustProbs_[t] <= 1e-15) continue;
                double dm = bSeat * (cachedBustMainEv_[t] - cachedPreRoundEv_);
                vExp += cachedBustProbs_[t] * dm * dm;
            }
            const double sigRes = std::sqrt(std::max(0.0, mVar - vExp));
            out.reserve(16);
            for (int t = 0; t < 8; ++t) {
                if (cachedBustProbs_[t] <= 1e-15) continue;
                std::array<double, 4> xs{};
                for (int i = 0; i < K; ++i) xs[i] = bustNetPayLive[t];
                double muCond = muM + bSeat * (cachedBustMainEv_[t] - cachedPreRoundEv_);
                pushSplit(cachedBustProbs_[t], muCond, sigRes, xs);
            }
        } else if (has3 && hasBust) {
            double vExp3 = 0.0, vExpB = 0.0;
            for (const auto& o : cachedJoint3Outcomes_) {
                double dm = bSeat * (o.mainEv - cachedPreRoundEv_);
                vExp3 += o.prob * dm * dm;
            }
            for (int t = 0; t < 8; ++t) {
                if (cachedBustProbs_[t] <= 1e-15) continue;
                double dm = bSeat * (cachedBustMainEv_[t] - cachedPreRoundEv_);
                vExpB += cachedBustProbs_[t] * dm * dm;
            }
            const double sigRes = std::sqrt(std::max(0.0, mVar - vExp3 - vExpB));
            out.reserve(cachedJoint3Outcomes_.size() * 16);
            for (const auto& o : cachedJoint3Outcomes_) {
                double dm3 = bSeat * (o.mainEv - cachedPreRoundEv_);
                for (int t = 0; t < 8; ++t) {
                    const double q = cachedBustProbs_[t];
                    if (q <= 1e-15) continue;
                    std::array<double, 4> xs{};
                    for (int i = 0; i < K; ++i) {
                        xs[i] = (types[i] == 3) ? bustNetPayLive[t] : val3(o, types[i]);
                    }
                    double muCond = muM + dm3 + bSeat * (cachedBustMainEv_[t] - cachedPreRoundEv_);
                    pushSplit(o.prob * q, muCond, sigRes, xs);
                }
            }
        }
        return out;
    };

    // Bankroll cap across all side bets combined
    const double totalSbCap = std::min(0.25 * bankroll, std::max(0.0, bankroll - bMainTotActive));
    const double betCap = std::min(sbMax, totalSbCap);

    // Step 1: Compute per-bet exact live minEdgeToBet & maxSafeBet for ALL applicable side bets
    struct AppSlot {
        int typeCode = 0;          // 0=Pair, 1=Hot3, 2=21+3, 3=BustIt
        SideBetMetrics* ptr = nullptr;
    };
    std::array<AppSlot, 4> appSlots{};
    int nApp = 0;
    const bool useMatchSlot = isInfinite && sb.matchDealer.applicable;
    if (isInfinite) {
        SideBetMetrics* slot0Ptr = useMatchSlot ? &sb.matchDealer : &sb.anyPair;
        appSlots = {AppSlot{0, slot0Ptr}, AppSlot{3, &sb.bustIt},
                    AppSlot{1, &sb.hot3}, AppSlot{2, &sb.twentyOnePlus3}};
        nApp = 4;
    } else {
        appSlots[0] = AppSlot{0, &sb.perfectPairs};
        appSlots[1] = AppSlot{2, &sb.twentyOnePlus3};
        nApp = 2;
    }

    const double hurdleCap = std::max(sbMin, betCap);
    for (int idx = 0; idx < nApp; ++idx) {
        auto& sl = appSlots[idx];
        std::array<int, 4> oneType = {sl.typeCode, 0, 0, 0};
        auto states1 = buildJointStates(oneType, 1, bSeatActive, bMainTotActive, mainVarActive);
        SingleBetCrraStats st1 = analyzeSingleSideBetCrra(states1, sl.ptr->ev, sbMin,
                                                          hurdleCap, bankroll, gamma);
        sl.ptr->minEdgeToBet = st1.minEdge;
        sl.ptr->maxSafeBet = st1.maxSafe;
    }

    // If Table Wong-Out is active, never recommend betting
    if (pm.wongOut) {
        for (int idx = 0; idx < nApp; ++idx) {
            auto& sl = appSlots[idx];
            if (sl.ptr->profitable) {
                sl.ptr->signal = "HOLD";
                sl.ptr->reason = "Table Wong-Out active — leave table";
            }
        }
        return sb;
    }

    // Step 2: Gather all applicable +EV side bets and solve the exact joint CRRA portfolio!
    std::array<AppSlot, 4> posSlots{};
    int K = 0;
    for (int idx = 0; idx < nApp; ++idx) {
        if (appSlots[idx].ptr->profitable) posSlots[K++] = appSlots[idx];
    }

    if (K == 0) {
        // Fill concise "need >= +X.XX%" reasons for WARM bets
        for (int idx = 0; idx < nApp; ++idx) {
            auto& sl = appSlots[idx];
            if (sl.ptr->signal == "WARM") {
                char buf[96];
                std::snprintf(buf, sizeof(buf), "Warm (%.2f%%, need ≥ +%.2f%%)",
                              sl.ptr->ev * 100.0, sl.ptr->minEdgeToBet * 100.0);
                sl.ptr->reason = buf;
            }
        }
        return sb;
    }

    std::array<int, 4> posTypes{};
    for (int i = 0; i < K; ++i) posTypes[i] = posSlots[i].typeCode;

    auto jointStates = buildJointStates(posTypes, K, bSeatActive, bMainTotActive, mainVarActive);
    const std::array<double, 4> zeroB{};
    const double uZeroSb = evalPortfolioCrra(jointStates, zeroB, K, invB, gamma);

    // Continuous joint optimum
    std::array<double, 4> bCont = solveJointContinuousCrra(jointStates, K, betCap, totalSbCap, bankroll, gamma);
    for (int i = 0; i < K; ++i) {
        posSlots[i].ptr->rawOptimalBet = bCont[i];
    }

    // Build tiny discrete candidate stake set per active +EV bet (<= 4 choices each!)
    std::array<std::vector<double>, 4> cands;
    for (int i = 0; i < K; ++i) {
        auto& vec = cands[i];
        vec.push_back(0.0);
        auto pushUnique = [&](double v) {
            if (v < sbMin - 1e-9 || v > betCap + 1e-9) return;
            for (double ex : vec) if (std::fabs(ex - v) < 1e-6) return;
            vec.push_back(v);
        };
        if (betCap >= sbMin - 1e-9) {
            if (sbStep > 1e-9) {
                double minChip = std::ceil((sbMin - 1e-9) / sbStep) * sbStep;
                double maxChip = std::floor((betCap + 1e-9) / sbStep) * sbStep;
                if (minChip <= maxChip + 1e-9) {
                    pushUnique(minChip);
                    double fl = std::clamp(std::floor(bCont[i] / sbStep) * sbStep, minChip, maxChip);
                    double cl = std::clamp(std::ceil(bCont[i] / sbStep) * sbStep, minChip, maxChip);
                    pushUnique(fl);
                    pushUnique(cl);
                }
            } else {
                double minCents = std::ceil(sbMin * 100.0 - 1e-9) / 100.0;
                if (minCents <= betCap + 1e-9) pushUnique(minCents);
                if (bCont[i] >= sbMin - 1e-9) {
                    double flC = std::clamp(std::floor(bCont[i] * 100.0) / 100.0, sbMin, betCap);
                    double rdC = std::clamp(std::round(bCont[i] * 100.0) / 100.0, sbMin, betCap);
                    pushUnique(flC);
                    pushUnique(rdC);
                }
            }
        }
    }

    // Exhaustive search over discrete candidate grid (at most 4^4 = 256 points!)
    std::array<double, 4> bestDisc{};
    double bestDiscU = uZeroSb;
    std::array<double, 4> curDisc{};
    auto dfs = [&](auto& self, int idx, double sumSoFar) -> void {
        if (idx == K) {
            if (sumSoFar <= 1e-12) return;
            double u = evalPortfolioCrra(jointStates, curDisc, K, invB, gamma);
            if (u > bestDiscU + 1e-13) {
                bestDiscU = u;
                bestDisc = curDisc;
            }
            return;
        }
        for (double v : cands[idx]) {
            if (sumSoFar + v > totalSbCap + 1e-9) continue;
            curDisc[idx] = v;
            self(self, idx + 1, sumSoFar + v);
        }
    };
    dfs(dfs, 0, 0.0);

    double totalSbBet = 0.0;
    double totalSbEv = 0.0;
    for (int i = 0; i < K; ++i) {
        totalSbBet += bestDisc[i];
        totalSbEv += bestDisc[i] * posSlots[i].ptr->ev;
    }

    // Step 3: Evaluate SKIP HAND snipe decision (require net +EV AND net positive CRRA growth vs €0 skip!)
    bool allowPortfolio = (totalSbBet > 0.0 && bestDiscU > uZeroSb + 1e-13);
    bool snipeAccepted = false;
    double snipeNetEv = mainEvActive + totalSbEv;

    if (wasSkipRound) {
        // Skipping gives M = 1.0 identically -> U_gamma(1.0) == 0.0!
        // Sniping gives [bMainTest + bestDisc] -> utility bestDiscU, net EV = bMainTest * edge + totalSbEv!
        if (allowPortfolio && snipeNetEv > 1e-9 && bestDiscU > 1e-12) {
            snipeAccepted = true;
            sb.overrideSkip = true;
        } else {
            allowPortfolio = false;
            bestDisc.fill(0.0);
            totalSbBet = 0.0;
            totalSbEv = 0.0;
        }
    } else if (alreadySniping && allowPortfolio) {
        snipeAccepted = true;
        sb.overrideSkip = true;
    }

    // Step 4: Populate per-bet recommendations, marginal growth gains, signals & reasons
    if (allowPortfolio) {
        sb.anyRecommended = true;
        sb.totalRecommendedBet = totalSbBet;
        sb.totalExpectedProfit = totalSbEv;
        sb.jointLogGrowthGain = (wasSkipRound || alreadySniping) ? bestDiscU : (bestDiscU - uZeroSb);

        for (int i = 0; i < K; ++i) {
            SideBetMetrics* m = posSlots[i].ptr;
            if (bestDisc[i] > 0.0) {
                m->recommendedBet = bestDisc[i];
                m->expectedProfit = bestDisc[i] * m->ev;
                // Marginal growth contribution of bet i holding other chosen bets fixed
                std::array<double, 4> withoutI = bestDisc;
                withoutI[i] = 0.0;
                double uWithout = evalPortfolioCrra(jointStates, withoutI, K, invB, gamma);
                m->logGrowthGain = std::max(0.0, bestDiscU - uWithout);
                m->signal = snipeAccepted ? "SNIPE" : "BET";
                char buf[128];
                if (snipeAccepted) {
                    std::snprintf(buf, sizeof(buf), "SNIPE %s + %s main (net +%s EV, max safe %s)",
                                  fmtEur(m->recommendedBet).c_str(), fmtEur(bSeatActive).c_str(),
                                  fmtEur(snipeNetEv).c_str(), fmtEur(m->maxSafeBet).c_str());
                } else {
                    std::snprintf(buf, sizeof(buf), "BET %s (+%s EV, raw %s, max safe %s)",
                                  fmtEur(m->recommendedBet).c_str(), fmtEur(m->expectedProfit).c_str(),
                                  fmtEur(m->rawOptimalBet).c_str(), fmtEur(m->maxSafeBet).c_str());
                }
                m->reason = buf;
            }
        }

        // Exact combined round EV & SD including full live covariance matrix!
        const SideBetMetrics& slot0Sb = useMatchSlot ? sb.matchDealer : (isInfinite ? sb.anyPair : sb.perfectPairs);
        const double bPair = slot0Sb.recommendedBet;
        const double bBust = sb.bustIt.recommendedBet;
        const double bHot3 = sb.hot3.recommendedBet;
        const double b21   = sb.twentyOnePlus3.recommendedBet;
        const double vPair = slot0Sb.variance;
        const double covMPair = slot0Sb.covWithMain;

        double combVar = mainVarActive
            + bPair * bPair * vPair
            + bBust * bBust * sb.bustIt.variance
            + bHot3 * bHot3 * sb.hot3.variance
            + b21 * b21 * sb.twentyOnePlus3.variance
            + 2.0 * bSeatActive * (bPair * covMPair + bBust * sb.bustIt.covWithMain +
                                   bHot3 * sb.hot3.covWithMain + b21 * sb.twentyOnePlus3.covWithMain)
            + 2.0 * (bPair * b21 * sb.covPair21Plus3 +
                     bHot3 * b21 * sb.covHot321Plus3 +
                     bPair * bHot3 * sb.covPairHot3);

        sb.combinedRoundEv = mainEvActive + totalSbEv;
        sb.combinedRoundSd = std::sqrt(std::max(0.0, combVar));
    }

    // Fill clear HOLD reasons for any +EV side bets that were not bet (0€)
    for (int i = 0; i < K; ++i) {
        SideBetMetrics* m = posSlots[i].ptr;
        if (m->recommendedBet > 0.0) continue;
        m->signal = "HOLD";
        char buf[144];
        if (betCap < sbMin - 1e-9) {
            std::snprintf(buf, sizeof(buf), "Bankroll cap below %s min chip", fmtEur(sbMin).c_str());
        } else if (wasSkipRound && m->ev >= m->minEdgeToBet) {
            std::snprintf(buf, sizeof(buf), "Skip: %s main drag (%+.2f%%) > side-bet gain",
                          fmtEur(bSeatActive).c_str(), pm.edge * 100.0);
        } else if (m->ev < m->minEdgeToBet) {
            std::snprintf(buf, sizeof(buf), "Thin +EV: need ≥ +%.2f%% for %s chip (max safe %s)",
                          m->minEdgeToBet * 100.0, fmtEur(sbMin).c_str(), fmtEur(m->maxSafeBet).c_str());
        } else {
            std::snprintf(buf, sizeof(buf), "Trimmed by joint corr/cap (raw %s < %s min)",
                          fmtEur(m->rawOptimalBet).c_str(), fmtEur(sbMin).c_str());
        }
        m->reason = buf;
    }

    // Fill concise reasons for WARM bets
    for (int idx = 0; idx < nApp; ++idx) {
        auto& sl = appSlots[idx];
        if (sl.ptr->signal == "WARM") {
            char buf[96];
            std::snprintf(buf, sizeof(buf), "Warm (%.2f%%, need ≥ +%.2f%%)",
                          sl.ptr->ev * 100.0, sl.ptr->minEdgeToBet * 100.0);
            sl.ptr->reason = buf;
        }
    }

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

    DeckState freshDeckGrid;
    freshDeckGrid.reset(rules_.decks, rules_.noNinesAndTens, rules_.noTens);
    const Counts cFreshBase = toValueCounts(freshDeckGrid);
    const int remFreshBase = freshDeckGrid.totalRemaining();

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
        grid.takeEvenMoney = (!rules_.player21AlwaysWins) && grid.takeInsurance;

        if (riskAverse && !rules_.player21AlwaysWins && rules_.blackjackPayout >= 1.49) {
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
            const bool t0 = (grid.insEv0Tens > 0.0);
            const bool t1 = (grid.insEv1Ten > 0.0);
            const bool t2 = (grid.insEv2Tens > 0.0);
            grid.insCondSplit = (t0 != grid.takeInsurance || t1 != grid.takeInsurance || t2 != grid.takeInsurance);
        } else {
            grid.insEv0Tens = grid.insEv1Ten = grid.insEv2Tens = grid.insuranceEv;
            grid.insCondSplit = false;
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
        const int pairVal = isPair(h) ? cardVal(h[0]) : 0;

        // In Power Blackjack (noNinesAndTens), physical 9s do not exist: Dealer 9, A,9, and 9,9 never occur
        if (rules_.noNinesAndTens &&
            (upVal == 9 || pairVal == 9 || (ht.isSoft && ht.total == 20))) {
            cell.code = "—";
            cell.basicCode = "—";
            return cell;
        }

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
        const Bonus21State bsCell = initBonusStateHand(h, upVal, false);

        // Compute exact live Next-Card & Dealer-Hidden-Card probabilities for this cell
        {
            Counts cF = cFreshBase;
            int remF = remFreshBase;
            if (preDeal) {
                int v1 = cardVal(h[0]), v2 = cardVal(h[1]);
                if (cF[upVal] > 0 && cF[v1] > 0 && cF[v2] > 0) {
                    cF[upVal]--; remF--;
                    if (cF[v1] > 0) { cF[v1]--; remF--; }
                    if (cF[v2] > 0) { cF[v2]--; remF--; }
                }
            }
            NextCardImpact nci = computeNextCardImpact(ht.total, ht.isSoft, upVal, c, rem, cF, remF,
                                                       dCol, rules_.dealerHitsSoft17, noDealerBj);
            cell.nextBustProb = nci.nextBustProb;
            cell.nextBustDelta = nci.nextBustDelta;
            cell.nextPatProb = nci.nextPatProb;
            cell.nextPatDelta = nci.nextPatDelta;
            cell.dealerHolePatProb = nci.dealerHolePatProb;
            cell.dealerBustProb = nci.dealerBustProb;
            cell.dealerPush22Prob = nci.dealerPush22Prob;
        }

        // Pass 1: Depth-1 Exact (exact 1st-card dealer update for Hit, Double/Triple/Quad, AND Split!)
        EvVar evStand = standEvVar(ht.total, 2, false, dCol, rules_, false, bsCell);
        FastMap<EvVar> hm(256);
        FastMap<DealerDist> dummy(16);
        std::array<int, 11> drawn{};
        EvVar evHit = hitEvVar(ht.total, ht.isSoft, 2, upVal, c, rem, rules_, noDealerBj,
                               DealerEvalMode::AfterFirstCard, &dCol, dAfter1Ptr,
                               hm, dummy, drawn, 0, false, bsCell);
        EvVar evDbl{-std::numeric_limits<double>::infinity(), 0.0, {}};
        EvVar evTriple{-std::numeric_limits<double>::infinity(), 0.0, {}};
        EvVar evQuad{-std::numeric_limits<double>::infinity(), 0.0, {}};
        const bool freeDbl = isFreeDoubleHand(ht.total, ht.isSoft, 2, rules_);
        if (canDoubleHand(ht.total, ht.isSoft, 2, false, false, false, rules_)) {
            if (freeDbl) {
                evDbl = freeDoubleEvVar(ht.total, ht.isSoft, 2, upVal, c, rem, rules_, noDealerBj,
                                        DealerEvalMode::AfterFirstCard, &dCol, dAfter1Ptr,
                                        dummy, drawn, false);
            } else {
                EvVar s1 = oneCardStandEvVar(ht.total, ht.isSoft, 2, upVal, c, rem, rules_, noDealerBj,
                                             DealerEvalMode::AfterFirstCard, &dCol, dAfter1Ptr,
                                             dummy, drawn, false);
                evDbl = scalePaidMult(s1, 2);
                if (rules_.tripleQuadruple) {
                    evTriple = scalePaidMult(s1, 3);
                    evQuad = scalePaidMult(s1, 4);
                }
            }
        }

        EvVar evSplit{-std::numeric_limits<double>::infinity(), 0.0, {}};
        const bool pairAllowed = (pairVal > 0) && canSplitPair(pairVal, 0, false, rules_);
        const bool freeSpl = pairAllowed && isFreeSplitPair(pairVal, rules_);
        if (pairAllowed) {
            evSplit = splitEvVar(pairVal, upVal, c, rem, rules_, noDealerBj,
                                 rules_.maxSplits, false, dCol, dAfter1Ptr, false);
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
            double scores[7] = {
                scoreCand(evStand), scoreCand(evHit), scoreCand(evDbl),
                scoreCand(evTriple), scoreCand(evQuad),
                scoreCand(evSplit), scoreCand(evSurr)
            };
            double first = -1e18, second = -1e18;
            for (double s : scores) {
                if (s > first) { second = first; first = s; }
                else if (s > second) { second = s; }
            }
            return first - second;
        };

        // Pass 2: Adaptive Exact Upgrade for borderline cells (widened on deep shoes)
        const double initGap = findTopTwoGap();
        const double exactGapThresh = (rem < 80) ? 0.020 : 0.006;
        const double pairExactThresh = rules_.tripleQuadruple ? 0.025 : 0.015;
        if (initGap < exactGapThresh || std::fabs(evHit.ev - evStand.ev) < exactGapThresh ||
            (riskAverse && std::fabs(scoreCand(evHit) - scoreCand(evStand)) < exactGapThresh) ||
            (pairAllowed && rules_.maxSplits == 1 && (initGap < pairExactThresh || rem < 80))) {
            FastMap<EvVar> exactHm(512);
            std::array<int, 11> exactDrawn{};
            if (!preDeal) {
                evHit = hitEvVar(ht.total, ht.isSoft, 2, upVal, c, rem, rules_, noDealerBj,
                                 DealerEvalMode::Exact, &dCol, nullptr,
                                 exactHm, postDealExactCache[col], exactDrawn, 0, false, bsCell);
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
                                 exactHm, exactDealerMap, exactDrawn, 0, false, bsCell);
            }
            if (pairAllowed && rules_.maxSplits == 1) {
                evSplit = splitEvVar(pairVal, upVal, c, rem, rules_, noDealerBj,
                                     rules_.maxSplits, true, dCol, dAfter1Ptr, false);
            }
        }

        struct Cand { Action a; EvVar v; };
        Cand cands[7] = {
            {Action::Stand, evStand},
            {Action::Hit, evHit},
            {Action::Double, evDbl},
            {Action::Triple, evTriple},
            {Action::Quadruple, evQuad},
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
        cell.code = formatGridCode(cell.best, sScore, hScore, pScore, freeDbl, freeSpl);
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

        size_t canonDevIdx = std::string::npos;
        if (cell.isDeviation) {
            ++grid.deviationCount;
            std::string cat = "hard";
            if (cell.isRiskAverseDev) cat = "ra";
            else if (fallbackDiff) cat = "fallback";
            else if (isPair(h)) cat = "pair";
            else if (ht.isSoft) cat = "soft";
            canonDevIdx = grid.activeDeviations.size();
            grid.activeDeviations.push_back(ActiveDeviation{
                rowLabel, kColLabels[col], cell.code, cell.basicCode,
                cell.evGain, cell.note, cell.isRiskAverseDev, cat,
                cell.nextBustProb, cell.nextBustDelta, cell.nextPatProb, cell.nextPatDelta,
                cell.dealerHolePatProb, cell.dealerBustProb, cell.dealerPush22Prob
            });
        }

        // Pre-Deal 2-Card Composition-Dependent (CD) Split Detection for borderline Hard totals (8..17):
        // Detects when an alternative 2-card composition (e.g. 9+7 vs 10, or 8+4 vs 4) has a different
        // optimal action from the canonical Hard row composition (e.g. 10+6 vs 10, or 10+2 vs 4)!
        const double cdSplitGapThresh = std::clamp(2.5 / std::max(24.0, static_cast<double>(remBase)), 0.015, 0.065);
        if (preDeal && !isPair(h) && !ht.isSoft && ht.total >= 8 && ht.total <= 17 &&
            findTopTwoGap() < cdSplitGapThresh && cBase[upVal] > 0) {
            const int canonLo = std::min(cardVal(h[0]), cardVal(h[1]));
            const int canonHi = std::max(cardVal(h[0]), cardVal(h[1]));
            for (int a = 2; a <= 9; ++a) {
                int b = ht.total - a;
                if (b <= a || b > 10) continue;
                if (a == canonLo && b == canonHi) continue;
                if (rules_.funFunBonuses && ((a == 6 && b == 7) || (a == 6 && b == 8) || (a == 7 && b == 8))) continue;
                if (cBase[a] <= 0 || cBase[b] <= 0) continue;

                Counts cAlt = cBase;
                int remAlt = remBase;
                cAlt[upVal]--; remAlt--;
                if (cAlt[a] <= 0) continue;
                cAlt[a]--; remAlt--;
                if (cAlt[b] <= 0) continue;
                cAlt[b]--; remAlt--;

                std::array<int, 11> altRem{};
                altRem[a]++; altRem[b]++;
                auto getAltD = [&](int curRem) -> DealerDist {
                    uint64_t k = packDrawnKey(altRem);
                    if (auto* f = preDealCache[col].find(k)) return *f;
                    DealerDist d = exactDealerDist(upVal, cAlt, curRem, rules_.dealerHitsSoft17, noDealerBj, false);
                    preDealCache[col].insert(k, d);
                    return d;
                };
                DealerDist dAlt = getAltD(remAlt);
                std::array<DealerDist, 11> dAlt1{};
                if (canPlayerDraw(cAlt, remAlt, upVal, noDealerBj)) {
                    for (int v = 1; v <= 10; ++v) {
                        if (cAlt[v] <= 0) continue;
                        cAlt[v]--; altRem[v]++;
                        dAlt1[v] = getAltD(remAlt - 1);
                        altRem[v]--; cAlt[v]++;
                    }
                }
                const Bonus21State altBs = initBonusState2(a, b, upVal, false);
                EvVar aS = standEvVar(ht.total, 2, false, dAlt, rules_, false, altBs);
                FastMap<EvVar> aHm(128);
                FastMap<DealerDist> aDum(16);
                std::array<int, 11> aDr{};
                EvVar aH = hitEvVar(ht.total, false, 2, upVal, cAlt, remAlt, rules_, noDealerBj,
                                    DealerEvalMode::AfterFirstCard, &dAlt, &dAlt1, aHm, aDum, aDr, 0, false, altBs);
                EvVar aD{-std::numeric_limits<double>::infinity(), 0.0, {}};
                EvVar aT{-std::numeric_limits<double>::infinity(), 0.0, {}};
                EvVar aQ{-std::numeric_limits<double>::infinity(), 0.0, {}};
                const bool altFreeDbl = isFreeDoubleHand(ht.total, false, 2, rules_);
                if (canDoubleHand(ht.total, false, 2, false, false, false, rules_)) {
                    if (altFreeDbl) {
                        aD = freeDoubleEvVar(ht.total, false, 2, upVal, cAlt, remAlt, rules_, noDealerBj,
                                             DealerEvalMode::AfterFirstCard, &dAlt, &dAlt1, aDum, aDr, false);
                    } else {
                        EvVar as1 = oneCardStandEvVar(ht.total, false, 2, upVal, cAlt, remAlt, rules_, noDealerBj,
                                                      DealerEvalMode::AfterFirstCard, &dAlt, &dAlt1, aDum, aDr, false);
                        aD = scalePaidMult(as1, 2);
                        if (rules_.tripleQuadruple) {
                            aT = scalePaidMult(as1, 3);
                            aQ = scalePaidMult(as1, 4);
                        }
                    }
                }
                EvVar aR{-std::numeric_limits<double>::infinity(), 0.0, {}};
                if (rules_.lateSurrender && (!rules_.europeanNoHoleCard || upRank != R_ACE)) {
                    if (rules_.europeanNoHoleCard && upVal == 10 && remAlt > 0) {
                        double pDbj = static_cast<double>(cAlt[1]) / remAlt;
                        aR.ev = -0.5 - 0.5 * pDbj; aR.ex2 = 0.25 + 0.75 * pDbj;
                    } else {
                        aR.ev = -0.5; aR.ex2 = 0.25;
                    }
                }
                double aScores[6] = {scoreCand(aS), scoreCand(aH), scoreCand(aD), scoreCand(aT), scoreCand(aQ), scoreCand(aR)};
                double a1 = -1e18, a2 = -1e18;
                for (double sc : aScores) {
                    if (sc > a1) { a2 = a1; a1 = sc; }
                    else if (sc > a2) { a2 = sc; }
                }
                if (a1 - a2 < exactGapThresh || std::fabs(aH.ev - aS.ev) < exactGapThresh) {
                    FastMap<EvVar> exHm(256);
                    FastMap<DealerDist> exD(256);
                    std::array<int, 11> exDr{};
                    exD.insert(0ULL, dAlt);
                    for (int v = 1; v <= 10; ++v) {
                        if (cAlt[v] <= 0) continue;
                        exDr[v] = 1;
                        exD.insert(packDrawnKey(exDr), dAlt1[v]);
                        exDr[v] = 0;
                    }
                    aH = hitEvVar(ht.total, false, 2, upVal, cAlt, remAlt, rules_, noDealerBj,
                                  DealerEvalMode::Exact, &dAlt, nullptr, exHm, exD, exDr, 0, false, altBs);
                }
                Cand aCands[6] = {
                    {Action::Stand, aS}, {Action::Hit, aH}, {Action::Double, aD},
                    {Action::Triple, aT}, {Action::Quadruple, aQ}, {Action::Surrender, aR}
                };
                Action altBest = Action::Stand;
                double altBestCe = -1e18, altBestEv = -1e18;
                Action altEvMax = Action::Stand;
                double altEvMaxEv = -1e18;
                for (const auto& ac : aCands) {
                    if (!std::isfinite(ac.v.ev)) continue;
                    if (ac.v.ev > altEvMaxEv) { altEvMaxEv = ac.v.ev; altEvMax = ac.a; }
                    double sc = scoreCand(ac.v);
                    if (sc > altBestCe) { altBestCe = sc; altBest = ac.a; altBestEv = ac.v.ev; }
                }
                if (altBest != cell.best) {
                    std::string altCode = formatGridCode(altBest, scoreCand(aS), scoreCand(aH), -1e9, altFreeDbl, false);
                    std::string compLbl = std::to_string(b) + "+" + std::to_string(a);
                    std::string splitTag = "CD Split: " + compLbl + " → " + altCode;
                    if (cell.note.empty()) cell.note = splitTag;
                    else cell.note += " | " + splitTag;
                    if (canonDevIdx != std::string::npos) {
                        grid.activeDeviations[canonDevIdx].note = cell.note;
                    }

                    if (altBest != cell.basic && cell.basic != Action::None) {
                        double altBasicEv = -1e18, altBasicCe = -1e18;
                        for (const auto& ac : aCands) {
                            if (ac.a == cell.basic) { altBasicEv = ac.v.ev; altBasicCe = scoreCand(ac.v); break; }
                        }
                        bool altRa = riskAverse && (altBest != altEvMax);
                        double gain = altRa ? (altBestCe - altBasicCe) : (altBestEv - altBasicEv);
                        if (std::isfinite(altBasicEv) && gain > 1e-6) {
                            Counts cAltF = cFreshBase;
                            int remAltF = remFreshBase;
                            if (cAltF[upVal] > 0 && cAltF[a] > 0 && cAltF[b] > 0) {
                                cAltF[upVal]--; remAltF--;
                                if (cAltF[a] > 0) { cAltF[a]--; remAltF--; }
                                if (cAltF[b] > 0) { cAltF[b]--; remAltF--; }
                            }
                            NextCardImpact altNci = computeNextCardImpact(
                                ht.total, false, upVal, cAlt, remAlt, cAltF, remAltF,
                                dAlt, rules_.dealerHitsSoft17, noDealerBj);
                            ++grid.deviationCount;
                            ++grid.cdSplitDeviationCount;
                            std::string note = "CD Hand Split (" + compLbl + " vs " + std::to_string(canonHi) + "+" +
                                               std::to_string(canonLo) + "): " +
                                               deviationLabel(ht.total, false, 2, false, 0, upVal,
                                                              altBest, cell.basic, rules_, altRa, altEvMax);
                            grid.activeDeviations.push_back(ActiveDeviation{
                                compLbl, kColLabels[col], altCode, cell.basicCode,
                                gain, note, altRa, altRa ? "ra" : "cd_split",
                                altNci.nextBustProb, altNci.nextBustDelta, altNci.nextPatProb, altNci.nextPatDelta,
                                altNci.dealerHolePatProb, altNci.dealerBustProb, altNci.dealerPush22Prob
                            });
                        }
                    }
                }
            }
        }

        return cell;
    };

    struct RowDef { const char* label; Rank r1; Rank r2; };
    static const RowDef kHardRows[12] = {
        {"<=7", R_2, R_5}, {"8", R_6, R_2}, {"9", R_7, R_2}, {"10", R_6, R_4},
        {"11", R_6, R_5}, {"12", R_K, R_2}, {"13", R_K, R_3}, {"14", R_K, R_4},
        {"15", R_K, R_5}, {"16", R_K, R_6}, {"17", R_K, R_7}, {"18+", R_K, R_8}
    };
    static const RowDef kSoftRows[8] = {
        {"A,2", R_ACE, R_2}, {"A,3", R_ACE, R_3}, {"A,4", R_ACE, R_4}, {"A,5", R_ACE, R_5},
        {"A,6", R_ACE, R_6}, {"A,7", R_ACE, R_7}, {"A,8", R_ACE, R_8}, {"A,9", R_ACE, R_9}
    };
    static const RowDef kPairRows[10] = {
        {"2,2", R_2, R_2}, {"3,3", R_3, R_3}, {"4,4", R_4, R_4}, {"5,5", R_5, R_5},
        {"6,6", R_6, R_6}, {"7,7", R_7, R_7}, {"8,8", R_8, R_8}, {"9,9", R_9, R_9},
        {"10,10", R_K, R_K}, {"A,A", R_ACE, R_ACE}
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

    // Live Post-Free-Split Free-Hand Strategy Grid & Deviations (Free Bet Blackjack mode)
    if (rules_.freeSplitNoTens) {
        static const RowDef kFreeHandRows[] = {
            {"Free 9",   R_7, R_2},
            {"Free 10",  R_6, R_4},
            {"Free 11",  R_6, R_5},
            {"Free 12",  R_K, R_2},
            {"Free 13",  R_K, R_3},
            {"Free 14",  R_K, R_4},
            {"Free 15",  R_K, R_5},
            {"Free 16",  R_K, R_6},
            {"Free 17",  R_K, R_7},
            {"Free 18",  R_K, R_8},
            {"Free A,5", R_ACE, R_5},
            {"Free A,6", R_ACE, R_6},
            {"Free A,7", R_ACE, R_7},
            {"Free A,8", R_ACE, R_8},
        };
        HandOptions freeOpts{};
        freeOpts.isSplitHand = true;
        freeOpts.isFreeHand = true;
        freeOpts.splitsUsed = rules_.maxSplits; // post-split terminal free hand

        auto evalFreeCell = [&](const RowDef& def, size_t col) -> GridCell {
            GridCell cell{};
            Rank upRank = kDealerCols[col];
            int upVal = cardVal(upRank);
            if (rules_.noNinesAndTens && upVal == 9) {
                cell.code = "—";
                cell.basicCode = "—";
                return cell;
            }
            Hand h{def.r1, def.r2};
            auto ht = handTotal(h);

            Counts c = cBase;
            int rem = remBase;
            std::array<int, 11> cellRemoved{};
            if (preDeal) {
                int v1 = cardVal(def.r1), v2 = cardVal(def.r2);
                bool ok = true;
                if (c[upVal] > 0) { c[upVal]--; rem--; } else ok = false;
                if (ok && c[v1] > 0) { c[v1]--; rem--; cellRemoved[v1]++; } else ok = false;
                if (ok && c[v2] > 0) { c[v2]--; rem--; cellRemoved[v2]++; } else ok = false;
                if (!ok) { c = cBase; rem = remBase; cellRemoved.fill(0); }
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
                        c[v]--; cellRemoved[v]++;
                        dAfter1Local[v] = getPreD(rem - 1);
                        cellRemoved[v]--; c[v]++;
                    }
                }
                dColPtr = &dColLocal;
                dAfter1Ptr = &dAfter1Local;
            }
            const DealerDist& dCol = *dColPtr;

            {
                Counts cF = cFreshBase;
                int remF = remFreshBase;
                if (preDeal) {
                    int v1 = cardVal(def.r1), v2 = cardVal(def.r2);
                    if (cF[upVal] > 0 && cF[v1] > 0 && cF[v2] > 0) {
                        cF[upVal]--; remF--;
                        if (cF[v1] > 0) { cF[v1]--; remF--; }
                        if (cF[v2] > 0) { cF[v2]--; remF--; }
                    }
                }
                NextCardImpact nci = computeNextCardImpact(ht.total, ht.isSoft, upVal, c, rem, cF, remF,
                                                           dCol, rules_.dealerHitsSoft17, noDealerBj);
                cell.nextBustProb = nci.nextBustProb;
                cell.nextBustDelta = nci.nextBustDelta;
                cell.nextPatProb = nci.nextPatProb;
                cell.nextPatDelta = nci.nextPatDelta;
                cell.dealerHolePatProb = nci.dealerHolePatProb;
                cell.dealerBustProb = nci.dealerBustProb;
                cell.dealerPush22Prob = nci.dealerPush22Prob;
            }

            auto scoreCand = [&](const EvVar& v) -> double {
                if (!std::isfinite(v.ev)) return -std::numeric_limits<double>::infinity();
                if (!riskAverse) return v.ev;
                double var = std::max(0.0, v.ex2 - v.ev * v.ev);
                return v.ev - 0.5 * riskFrac * var;
            };

            EvVar evStand = standEvVar(ht.total, 2, false, dCol, rules_, true);
            FastMap<EvVar> hm(128);
            FastMap<DealerDist> dummy(16);
            std::array<int, 11> drawn{};
            EvVar evHit = hitEvVar(ht.total, ht.isSoft, 2, upVal, c, rem, rules_, noDealerBj,
                                   DealerEvalMode::AfterFirstCard, &dCol, dAfter1Ptr,
                                   hm, dummy, drawn, 0, true);
            EvVar evDbl{-std::numeric_limits<double>::infinity(), 0.0, {}};
            const bool freeDbl = isFreeDoubleHand(ht.total, ht.isSoft, 2, rules_);
            if (canDoubleHand(ht.total, ht.isSoft, 2, true, false, true, rules_) && freeDbl) {
                evDbl = freeDoubleEvVar(ht.total, ht.isSoft, 2, upVal, c, rem, rules_, noDealerBj,
                                        DealerEvalMode::AfterFirstCard, &dCol, dAfter1Ptr,
                                        dummy, drawn, true);
            }

            const double fScores[3] = {scoreCand(evStand), scoreCand(evHit), scoreCand(evDbl)};
            double fTop1 = -1e18, fTop2 = -1e18;
            for (double fs : fScores) {
                if (fs > fTop1) { fTop2 = fTop1; fTop1 = fs; }
                else if (fs > fTop2) { fTop2 = fs; }
            }
            const double freeExactThresh = (rem < 80) ? 0.020 : 0.006;
            if ((fTop1 - fTop2) < freeExactThresh || std::fabs(evHit.ev - evStand.ev) < freeExactThresh ||
                (riskAverse && std::fabs(scoreCand(evHit) - scoreCand(evStand)) < freeExactThresh)) {
                FastMap<EvVar> exactHm(256);
                std::array<int, 11> exDr{};
                if (!preDeal) {
                    evHit = hitEvVar(ht.total, ht.isSoft, 2, upVal, c, rem, rules_, noDealerBj,
                                     DealerEvalMode::Exact, &dCol, nullptr,
                                     exactHm, postDealExactCache[col], exDr, 0, true);
                } else {
                    FastMap<DealerDist> exD(256);
                    exD.insert(0ULL, dCol);
                    for (int v = 1; v <= 10; ++v) {
                        if (c[v] <= 0) continue;
                        exDr[v] = 1;
                        exD.insert(packDrawnKey(exDr), (*dAfter1Ptr)[v]);
                        exDr[v] = 0;
                    }
                    evHit = hitEvVar(ht.total, ht.isSoft, 2, upVal, c, rem, rules_, noDealerBj,
                                     DealerEvalMode::Exact, &dCol, nullptr,
                                     exactHm, exD, exDr, 0, true);
                }
            }

            struct Cand { Action a; EvVar v; };
            Cand cands[3] = {{Action::Stand, evStand}, {Action::Hit, evHit}, {Action::Double, evDbl}};
            double bestCe = -std::numeric_limits<double>::infinity();
            Action evMaxBest = Action::None;
            double evMaxBestEv = -std::numeric_limits<double>::infinity();
            for (const auto& cand : cands) {
                if (!std::isfinite(cand.v.ev)) continue;
                if (cand.v.ev > evMaxBestEv) { evMaxBestEv = cand.v.ev; evMaxBest = cand.a; }
                double ce = scoreCand(cand.v);
                if (ce > bestCe) { bestCe = ce; cell.best = cand.a; cell.bestEv = cand.v.ev; }
            }

            const double sSc = scoreCand(evStand);
            const double hSc = scoreCand(evHit);
            cell.hitStandMargin = evStand.ev - evHit.ev;
            cell.code = formatGridCode(cell.best, sSc, hSc, -1e9, freeDbl, false);
            cell.basic = basicStrategyAction(h, upRank, freeOpts);
            cell.basicCode = basicStrategyCode(h, upRank, freeOpts);

            bool primaryDiff = (cell.best != Action::None && cell.basic != Action::None && cell.best != cell.basic);
            bool fallbackDiff = (!primaryDiff && !cell.basicCode.empty() && cell.basicCode != "—" && cell.code != cell.basicCode);
            if (primaryDiff) {
                double basicEv = -std::numeric_limits<double>::infinity();
                double basicCe = -std::numeric_limits<double>::infinity();
                for (const auto& cand : cands) {
                    if (cand.a == cell.basic) { basicEv = cand.v.ev; basicCe = scoreCand(cand.v); break; }
                }
                bool isRaOverride = riskAverse && (cell.best != evMaxBest);
                if (std::isfinite(basicEv) && cell.bestEv > basicEv + 1e-6) {
                    cell.isDeviation = true;
                    cell.evGain = cell.bestEv - basicEv;
                    cell.note = deviationLabel(ht.total, ht.isSoft, 2, false, 0, upVal,
                                               cell.best, cell.basic, rules_, false, evMaxBest, true);
                } else if (isRaOverride && std::isfinite(basicCe) && bestCe > basicCe + 1e-6) {
                    cell.isDeviation = true;
                    cell.isRiskAverseDev = true;
                    cell.evGain = bestCe - basicCe;
                    cell.note = deviationLabel(ht.total, ht.isSoft, 2, false, 0, upVal,
                                               cell.best, cell.basic, rules_, true, evMaxBest, true);
                }
            } else if (fallbackDiff) {
                double scoreDiff = std::fabs(sSc - hSc);
                if (scoreDiff > 1e-5) {
                    cell.isDeviation = true;
                    Action fbAct = (sSc > hSc) ? Action::Stand : Action::Hit;
                    Action fbBasic = (fbAct == Action::Stand) ? Action::Hit : Action::Stand;
                    cell.evGain = std::fabs(evStand.ev - evHit.ev);
                    cell.note = "Free-Hand 3+ Card Fallback: " + cell.code + " vs " + cell.basicCode + " (" +
                                deviationLabel(ht.total, ht.isSoft, 3, false, 0, upVal,
                                               fbAct, fbBasic, rules_, false, fbAct, true) + ")";
                }
            }

            if (cell.isDeviation) {
                ++grid.deviationCount;
                ++grid.freeHandDeviationCount;
                grid.activeDeviations.push_back(ActiveDeviation{
                    def.label, kColLabels[col], cell.code, cell.basicCode,
                    cell.evGain, cell.note, cell.isRiskAverseDev,
                    cell.isRiskAverseDev ? "ra" : "free_hand",
                    cell.nextBustProb, cell.nextBustDelta, cell.nextPatProb, cell.nextPatDelta,
                    cell.dealerHolePatProb, cell.dealerBustProb, cell.dealerPush22Prob
                });
            }
            return cell;
        };

        grid.freeHand.reserve(sizeof(kFreeHandRows) / sizeof(kFreeHandRows[0]));
        for (const auto& def : kFreeHandRows) {
            GridRow row;
            row.label = def.label;
            for (size_t col = 0; col < 10; ++col) {
                row.cells[col] = evalFreeCell(def, col);
            }
            grid.freeHand.push_back(std::move(row));
        }
    }

    // Live Bonus 21 & Multi-Card Double-Anytime Grid (Infinite Fun Fun 21 mode)
    if (rules_.funFunBonuses || rules_.doubleOnAnyCards) {
        struct BonusRowDef { const char* label; Hand cards; };
        static const BonusRowDef kBonus21Rows[] = {
            {"6+7 (13)", {R_6, R_7}},
            {"6+8 (14)", {R_6, R_8}},
            {"7+8 (15)", {R_7, R_8}},
            {"3c 9",     {R_3, R_3, R_3}},
            {"3c 10",    {R_3, R_3, R_4}},
            {"3c 11",    {R_3, R_4, R_4}},
            {"4c 11",    {R_2, R_3, R_3, R_3}},
            {"4c 12",    {R_3, R_3, R_3, R_3}},
            {"4c 13",    {R_3, R_3, R_3, R_4}},
            {"4c 14",    {R_3, R_3, R_4, R_4}},
            {"4c 15",    {R_3, R_4, R_4, R_4}},
            {"4c 16",    {R_4, R_4, R_4, R_4}},
            {"4c 17",    {R_4, R_4, R_4, R_5}},
            {"4c S18",   {R_ACE, R_2, R_2, R_3}},
            {"5c 12",    {R_2, R_2, R_2, R_3, R_3}},
            {"5c 14",    {R_2, R_3, R_3, R_3, R_3}},
            {"5c 15",    {R_3, R_3, R_3, R_3, R_3}},
            {"5c 16",    {R_3, R_3, R_3, R_3, R_4}},
            {"5c 17",    {R_3, R_3, R_3, R_4, R_4}},
            {"5c 18",    {R_3, R_3, R_4, R_4, R_4}},
        };

        auto evalBonus21Cell = [&](const BonusRowDef& def, size_t col) -> GridCell {
            GridCell cell{};
            Rank upRank = kDealerCols[col];
            int upVal = cardVal(upRank);
            if (rules_.noNinesAndTens && upVal == 9) {
                cell.code = "—";
                cell.basicCode = "—";
                return cell;
            }
            auto ht = handTotal(def.cards);
            const int pCards = static_cast<int>(def.cards.size());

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
                if (!ok) { c = cBase; rem = remBase; cellRemoved.fill(0); }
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
                        c[v]--; cellRemoved[v]++;
                        dAfter1Local[v] = getPreD(rem - 1);
                        cellRemoved[v]--; c[v]++;
                    }
                }
                dColPtr = &dColLocal;
                dAfter1Ptr = &dAfter1Local;
            }
            const DealerDist& dCol = *dColPtr;
            const Bonus21State bsRow = initBonusStateHand(def.cards, upVal, false);

            {
                Counts cF = cFreshBase;
                int remF = remFreshBase;
                if (preDeal) {
                    if (cF[upVal] > 0) { cF[upVal]--; remF--; }
                    for (Rank cr : def.cards) {
                        int cv = cardVal(cr);
                        if (cF[cv] > 0) { cF[cv]--; remF--; }
                    }
                }
                NextCardImpact nci = computeNextCardImpact(ht.total, ht.isSoft, upVal, c, rem, cF, remF,
                                                           dCol, rules_.dealerHitsSoft17, noDealerBj);
                cell.nextBustProb = nci.nextBustProb;
                cell.nextBustDelta = nci.nextBustDelta;
                cell.nextPatProb = nci.nextPatProb;
                cell.nextPatDelta = nci.nextPatDelta;
                cell.dealerHolePatProb = nci.dealerHolePatProb;
                cell.dealerBustProb = nci.dealerBustProb;
                cell.dealerPush22Prob = nci.dealerPush22Prob;
            }

            auto scoreCand = [&](const EvVar& v) -> double {
                if (!std::isfinite(v.ev)) return -std::numeric_limits<double>::infinity();
                if (!riskAverse) return v.ev;
                double var = std::max(0.0, v.ex2 - v.ev * v.ev);
                return v.ev - 0.5 * riskFrac * var;
            };

            EvVar evStand = standEvVar(ht.total, pCards, false, dCol, rules_, false, bsRow);
            FastMap<EvVar> hm(256);
            FastMap<DealerDist> dummy(16);
            std::array<int, 11> drawn{};
            EvVar evHit = hitEvVar(ht.total, ht.isSoft, pCards, upVal, c, rem, rules_, noDealerBj,
                                   DealerEvalMode::AfterFirstCard, &dCol, dAfter1Ptr,
                                   hm, dummy, drawn, 0, false, bsRow);
            EvVar evDbl{-std::numeric_limits<double>::infinity(), 0.0, {}};
            if (canDoubleHand(ht.total, ht.isSoft, pCards, false, false, false, rules_)) {
                EvVar s1 = oneCardStandEvVar(ht.total, ht.isSoft, pCards, upVal, c, rem, rules_, noDealerBj,
                                             DealerEvalMode::AfterFirstCard, &dCol, dAfter1Ptr,
                                             dummy, drawn, false);
                evDbl = scalePaidMult(s1, 2);
            }

            const double bScores[3] = {scoreCand(evStand), scoreCand(evHit), scoreCand(evDbl)};
            double bTop1 = -1e18, bTop2 = -1e18;
            for (double bs : bScores) {
                if (bs > bTop1) { bTop2 = bTop1; bTop1 = bs; }
                else if (bs > bTop2) { bTop2 = bs; }
            }
            const double bExactThresh = (rem < 80) ? 0.020 : 0.006;
            if ((bTop1 - bTop2) < bExactThresh || std::fabs(evHit.ev - evStand.ev) < bExactThresh) {
                FastMap<EvVar> exactHm(512);
                std::array<int, 11> exDr{};
                if (!preDeal) {
                    evHit = hitEvVar(ht.total, ht.isSoft, pCards, upVal, c, rem, rules_, noDealerBj,
                                     DealerEvalMode::Exact, &dCol, nullptr,
                                     exactHm, postDealExactCache[col], exDr, 0, false, bsRow);
                } else {
                    FastMap<DealerDist> exD(512);
                    exD.insert(0ULL, dCol);
                    for (int v = 1; v <= 10; ++v) {
                        if (c[v] <= 0) continue;
                        exDr[v] = 1;
                        exD.insert(packDrawnKey(exDr), (*dAfter1Ptr)[v]);
                        exDr[v] = 0;
                    }
                    evHit = hitEvVar(ht.total, ht.isSoft, pCards, upVal, c, rem, rules_, noDealerBj,
                                     DealerEvalMode::Exact, &dCol, nullptr,
                                     exactHm, exD, exDr, 0, false, bsRow);
                }
            }

            struct Cand { Action a; EvVar v; };
            Cand cands[3] = {{Action::Stand, evStand}, {Action::Hit, evHit}, {Action::Double, evDbl}};
            double bestCe = -std::numeric_limits<double>::infinity();
            Action evMaxBest = Action::None;
            double evMaxBestEv = -std::numeric_limits<double>::infinity();
            for (const auto& cand : cands) {
                if (!std::isfinite(cand.v.ev)) continue;
                if (cand.v.ev > evMaxBestEv) { evMaxBestEv = cand.v.ev; evMaxBest = cand.a; }
                double ce = scoreCand(cand.v);
                if (ce > bestCe) { bestCe = ce; cell.best = cand.a; cell.bestEv = cand.v.ev; }
            }

            const double sSc = scoreCand(evStand);
            const double hSc = scoreCand(evHit);
            cell.hitStandMargin = evStand.ev - evHit.ev;
            cell.code = formatGridCode(cell.best, sSc, hSc, -1e9, false, false);
            cell.basic = basicStrategyAction(def.cards, upRank);
            cell.basicCode = basicStrategyCode(def.cards, upRank);

            bool primaryDiff = (cell.best != Action::None && cell.basic != Action::None && cell.best != cell.basic);
            bool fallbackDiff = (!primaryDiff && !cell.basicCode.empty() && cell.basicCode != "—" && cell.code != cell.basicCode);
            if (primaryDiff) {
                double basicEv = -std::numeric_limits<double>::infinity();
                double basicCe = -std::numeric_limits<double>::infinity();
                for (const auto& cand : cands) {
                    if (cand.a == cell.basic) { basicEv = cand.v.ev; basicCe = scoreCand(cand.v); break; }
                }
                bool isRaOverride = riskAverse && (cell.best != evMaxBest);
                if (std::isfinite(basicEv) && cell.bestEv > basicEv + 1e-6) {
                    cell.isDeviation = true;
                    cell.evGain = cell.bestEv - basicEv;
                    cell.note = deviationLabel(ht.total, ht.isSoft, pCards, false, 0, upVal,
                                               cell.best, cell.basic, rules_, false, evMaxBest, false, true);
                } else if (isRaOverride && std::isfinite(basicCe) && bestCe > basicCe + 1e-6) {
                    cell.isDeviation = true;
                    cell.isRiskAverseDev = true;
                    cell.evGain = bestCe - basicCe;
                    cell.note = deviationLabel(ht.total, ht.isSoft, pCards, false, 0, upVal,
                                               cell.best, cell.basic, rules_, true, evMaxBest, false, true);
                }
            } else if (fallbackDiff) {
                double scoreDiff = std::fabs(sSc - hSc);
                if (scoreDiff > 1e-5) {
                    cell.isDeviation = true;
                    Action fbAct = (sSc > hSc) ? Action::Stand : Action::Hit;
                    Action fbBasic = (fbAct == Action::Stand) ? Action::Hit : Action::Stand;
                    cell.evGain = std::fabs(evStand.ev - evHit.ev);
                    cell.note = "Bonus-21 Fallback: " + cell.code + " vs " + cell.basicCode + " (" +
                                deviationLabel(ht.total, ht.isSoft, pCards, false, 0, upVal,
                                               fbAct, fbBasic, rules_, false, fbAct, false, true) + ")";
                }
            } else if (riskAverse && cell.best != evMaxBest) {
                cell.note = std::string("Risk-Averse: kept ") + actionName(cell.best) +
                            " vs EV-Max (" + actionName(evMaxBest) + ")";
            }

            if (cell.isDeviation) {
                ++grid.deviationCount;
                ++grid.bonus21DeviationCount;
                grid.activeDeviations.push_back(ActiveDeviation{
                    def.label, kColLabels[col], cell.code, cell.basicCode,
                    cell.evGain, cell.note, cell.isRiskAverseDev,
                    cell.isRiskAverseDev ? "ra" : "bonus21",
                    cell.nextBustProb, cell.nextBustDelta, cell.nextPatProb, cell.nextPatDelta,
                    cell.dealerHolePatProb, cell.dealerBustProb, cell.dealerPush22Prob
                });
            }
            return cell;
        };

        grid.bonus21.reserve(sizeof(kBonus21Rows) / sizeof(kBonus21Rows[0]));
        for (const auto& def : kBonus21Rows) {
            GridRow row;
            row.label = def.label;
            for (size_t col = 0; col < 10; ++col) {
                row.cells[col] = evalBonus21Cell(def, col);
            }
            grid.bonus21.push_back(std::move(row));
        }
    }

    // Live 4-Card & 5-Card 6-Card Charlie rows (Infinite Blackjack / 6CC mode only)
    if (rules_.sixCardCharlie) {
        struct CharlieDef { const char* label; Hand cards; };
        static const CharlieDef kCharlieRows[] = {
            {"4c 12",   {R_2, R_2, R_4, R_4}},
            {"4c 13",   {R_2, R_3, R_4, R_4}},
            {"4c 14",   {R_3, R_3, R_4, R_4}},
            {"4c 15",   {R_3, R_4, R_4, R_4}},
            {"4c 16",   {R_4, R_4, R_4, R_4}},
            {"4c 17",   {R_4, R_4, R_4, R_5}},
            {"4c S18",  {R_ACE, R_2, R_2, R_3}},
            {"4c S19",  {R_ACE, R_2, R_3, R_3}},
            {"5c 12",   {R_2, R_2, R_2, R_3, R_3}},
            {"5c 13",   {R_2, R_2, R_3, R_3, R_3}},
            {"5c 14",   {R_2, R_3, R_3, R_3, R_3}},
            {"5c 15",   {R_3, R_3, R_3, R_3, R_3}},
            {"5c 16",   {R_3, R_3, R_3, R_3, R_4}},
            {"5c 17",   {R_3, R_3, R_3, R_4, R_4}},
            {"5c 18",   {R_3, R_3, R_4, R_4, R_4}},
            {"5c S18+", {R_ACE, R_ACE, R_2, R_2, R_2}},
        };

        auto evalCharlieCell = [&](const CharlieDef& def, size_t col, bool recordToActive) -> GridCell {
            GridCell cell{};
            Rank upRank = kDealerCols[col];
            int upVal = cardVal(upRank);
            if (rules_.noNinesAndTens && upVal == 9) {
                cell.code = "—";
                cell.basicCode = "—";
                return cell;
            }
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

            {
                Counts cF = cFreshBase;
                int remF = remFreshBase;
                if (preDeal) {
                    if (cF[upVal] > 0) { cF[upVal]--; remF--; }
                    for (Rank cr : def.cards) {
                        int cv = cardVal(cr);
                        if (cF[cv] > 0) { cF[cv]--; remF--; }
                    }
                }
                NextCardImpact nci = computeNextCardImpact(ht.total, ht.isSoft, upVal, c, rem, cF, remF,
                                                           dCol, rules_.dealerHitsSoft17, noDealerBj);
                cell.nextBustProb = nci.nextBustProb;
                cell.nextBustDelta = nci.nextBustDelta;
                cell.nextPatProb = nci.nextPatProb;
                cell.nextPatDelta = nci.nextPatDelta;
                cell.dealerHolePatProb = nci.dealerHolePatProb;
                cell.dealerBustProb = nci.dealerBustProb;
                cell.dealerPush22Prob = nci.dealerPush22Prob;
            }

            auto scoreCand = [&](const EvVar& v) -> double {
                if (!riskAverse) return v.ev;
                double var = std::max(0.0, v.ex2 - v.ev * v.ev);
                return v.ev - 0.5 * riskFrac * var;
            };

            EvVar evStand = standEvVar(ht.total, pCards, false, dCol, rules_);
            FastMap<EvVar> hm(128);
            FastMap<DealerDist> dummy(16);
            std::array<int, 11> drawn{};
            EvVar evHit = hitEvVar(ht.total, ht.isSoft, pCards, upVal, c, rem, rules_, noDealerBj,
                                   DealerEvalMode::AfterFirstCard, &dCol, dAfter1Ptr,
                                   hm, dummy, drawn);
            const double chExactThresh = (rem < 80) ? 0.020 : 0.006;
            if (std::fabs(evHit.ev - evStand.ev) < chExactThresh ||
                (riskAverse && std::fabs(scoreCand(evHit) - scoreCand(evStand)) < chExactThresh)) {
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

            if (recordToActive && cell.isDeviation) {
                ++grid.deviationCount;
                ++grid.charlieDeviationCount;
                grid.activeDeviations.push_back(ActiveDeviation{
                    def.label, kColLabels[col], cell.code, cell.basicCode,
                    cell.evGain, cell.note, cell.isRiskAverseDev,
                    cell.isRiskAverseDev ? "ra" : "charlie",
                    cell.nextBustProb, cell.nextBustDelta, cell.nextPatProb, cell.nextPatDelta,
                    cell.dealerHolePatProb, cell.dealerBustProb, cell.dealerPush22Prob
                });
            }
            return cell;
        };

        grid.charlie.reserve(sizeof(kCharlieRows) / sizeof(kCharlieRows[0]));
        for (const auto& def : kCharlieRows) {
            GridRow row;
            row.label = def.label;
            for (size_t col = 0; col < 10; ++col) {
                row.cells[col] = evalCharlieCell(def, col, true);
            }
            grid.charlie.push_back(std::move(row));
        }

        // Also surface 3-Card 6-Card Charlie deviations whenever 3c optimal play diverges
        // BOTH from 3c Basic Strategy AND from the 2-card Hard/Soft Hit-vs-Stand decision!
        static const struct { const char* label; Hand cards; bool isSoft; size_t refRowIdx; } k3cRows[] = {
            {"3c 12",  {R_4, R_4, R_4}, false, 5},
            {"3c 13",  {R_4, R_4, R_5}, false, 6},
            {"3c 14",  {R_4, R_5, R_5}, false, 7},
            {"3c 15",  {R_5, R_5, R_5}, false, 8},
            {"3c 16",  {R_5, R_5, R_6}, false, 9},
            {"3c 17",  {R_5, R_6, R_6}, false, 10},
            {"3c S18", {R_ACE, R_3, R_4}, true, 5},
        };
        for (const auto& r3 : k3cRows) {
            const auto& refRow = r3.isSoft ? grid.soft[r3.refRowIdx] : grid.hard[r3.refRowIdx];
            CharlieDef def3{r3.label, r3.cards};
            for (size_t col = 0; col < 10; ++col) {
                const auto& refCell = refRow.cells[col];
                Action ref2cHs = (refCell.hitStandMargin >= 0.0) ? Action::Stand : Action::Hit;
                // Wide 8% pre-filter so heavy low-card next-card spikes never miss a 3c Charlie flip
                if (std::fabs(refCell.hitStandMargin) > 0.08) continue;
                GridCell c3 = evalCharlieCell(def3, col, false);
                if (c3.isDeviation && c3.best != ref2cHs) {
                    ++grid.deviationCount;
                    ++grid.charlieDeviationCount;
                    grid.activeDeviations.push_back(ActiveDeviation{
                        r3.label, kColLabels[col], c3.code, c3.basicCode,
                        c3.evGain, c3.note, c3.isRiskAverseDev,
                        c3.isRiskAverseDev ? "ra" : "charlie",
                        c3.nextBustProb, c3.nextBustDelta, c3.nextPatProb, c3.nextPatDelta,
                        c3.dealerHolePatProb, c3.dealerBustProb, c3.dealerPush22Prob
                    });
                }
            }
        }
    }

    // Sort active deviations by EV gain descending
    std::sort(grid.activeDeviations.begin(), grid.activeDeviations.end(),
              [](const ActiveDeviation& a, const ActiveDeviation& b) {
                  return a.evGain > b.evGain;
              });

    // Prepend Insurance if +EV (Illustrious 18 #1!), RA Even Money, or Pre-Deal 0-Ten conditional Insurance
    const double insDealerHolePat = dealerHolePatProbOnCounts(1, cBase, remBase, rules_.dealerHitsSoft17, false);
    const double insDealerBust = preDeal ? 0.0 : dByCol[9].probBust;
    const double insDealerPush22 = preDeal ? 0.0 : dByCol[9].probBust22;
    if (grid.takeInsurance) {
        char insBuf[192];
        const char* condSuffix = "";
        if (preDeal && grid.insCondSplit) {
            condSuffix = (grid.insEv1Ten <= 0.0) ? " [SKIP w/ 1+ Ten]" : " [SKIP w/ 2 Tens]";
        }
        std::snprintf(insBuf, sizeof(insBuf),
                      "I18 #1: Take Insurance vs A (%d/%d = %.2f%% > 33.33%%, margin +%d)%s",
                      grid.insuranceTens, grid.insuranceDenom,
                      grid.dealerBjProb * 100.0, grid.insuranceMargin, condSuffix);
        grid.activeDeviations.insert(grid.activeDeviations.begin(), ActiveDeviation{
            "INS", "A", "TAKE", "NO", 0.5 * grid.insuranceEv, insBuf, false, "ins",
            0.0, 0.0, 0.0, 0.0, insDealerHolePat, insDealerBust, insDealerPush22
        });
    } else if (grid.evenMoneyRaOverride) {
        double p10 = grid.dealerBjProb;
        double evNo = rules_.blackjackPayout * (1.0 - p10);
        double varNo = rules_.blackjackPayout * rules_.blackjackPayout * p10 * (1.0 - p10);
        double ceGain = 1.0 - (evNo - 0.5 * insRiskFrac * varNo);
        char emBuf[160];
        std::snprintf(emBuf, sizeof(emBuf),
                      "RA Even Money vs A on BJ (%d/%d = %.2f%%, eliminates 0.50 Var)",
                      grid.insuranceTens, grid.insuranceDenom, grid.dealerBjProb * 100.0);
        grid.activeDeviations.insert(grid.activeDeviations.begin(), ActiveDeviation{
            "EVEN$", "A", "TAKE", "NO", std::max(0.0, ceGain), emBuf, true, "ra",
            0.0, 0.0, 0.0, 0.0, insDealerHolePat, insDealerBust, insDealerPush22
        });
    } else if (preDeal && grid.insCondSplit && grid.insEv0Tens > 0.0) {
        char condBuf[192];
        const char* handTag = (grid.insEv1Ten > 0.0) ? "INS(0-1T)" : "INS(0T)";
        std::snprintf(condBuf, sizeof(condBuf),
                      "Conditional Insurance vs A: TAKE if holding %s (0T EV %+.2f%%, 1T EV %+.2f%%, 2T EV %+.2f%%)",
                      (grid.insEv1Ten > 0.0) ? "0 or 1 Ten" : "0 Tens",
                      grid.insEv0Tens * 100.0, grid.insEv1Ten * 100.0, grid.insEv2Tens * 100.0);
        grid.activeDeviations.insert(grid.activeDeviations.begin(), ActiveDeviation{
            handTag, "A", "TAKE", "NO", 0.5 * grid.insEv0Tens, condBuf, false, "ins",
            0.0, 0.0, 0.0, 0.0, insDealerHolePat, insDealerBust, insDealerPush22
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
InitialDealForecast CdEngine::initialDealForecast() const {
    InitialDealForecast out{};
    out.applicable = isInfiniteFamilyPreset(rules_.preset);
    out.totalRemaining = deck_.totalRemaining();
    out.valid = (out.totalRemaining >= 1);
    out.hasTwoCard = (out.totalRemaining >= 2);

    std::array<int, R_COUNT> freshCounts{};
    int freshTotal = 0;
    for (int r = R_ACE; r < R_COUNT; ++r) {
        freshCounts[r] = rules_.maxPerRank(static_cast<Rank>(r));
        freshTotal += freshCounts[r];
    }

    struct OneCardStats {
        std::array<double, R_COUNT> rankP{};
        double drawLow = 0.0;
        double drawMid = 0.0;
        double drawHigh = 0.0;
        double dealerWeak2_6 = 0.0;
        double dealerMid7_9 = 0.0;
        double dealerTen = 0.0;
        double dealerAce = 0.0;
        double dealerStrong10A = 0.0;
    };

    auto evalOneCard = [&](const std::array<int, R_COUNT>& cnt, int total) -> OneCardStats {
        OneCardStats st{};
        if (total < 1) return st;
        const double invN = 1.0 / static_cast<double>(total);
        for (int r = R_ACE; r < R_COUNT; ++r) {
            const double p = static_cast<double>(cnt[r]) * invN;
            st.rankP[r] = p;
            const Rank rk = static_cast<Rank>(r);
            const int hl = hiLoTag(rk, rules_.noNinesAndTens, rules_.noTens);
            if (hl > 0) st.drawLow += p;
            else if (hl < 0) st.drawHigh += p;
            else st.drawMid += p;

            const int v = cardVal(rk);
            if (v >= 2 && v <= 6) st.dealerWeak2_6 += p;
            else if (v >= 7 && v <= 9) st.dealerMid7_9 += p;
            else if (v == 10) st.dealerTen += p;
            else if (v == 1) st.dealerAce += p;
        }
        st.dealerStrong10A = st.dealerTen + st.dealerAce;
        return st;
    };

    struct TwoCardStats {
        double bj = 0.0;
        double hard20 = 0.0;
        double pat17_19 = 0.0;
        double double9_11 = 0.0;
        double stiff12_16 = 0.0;
        double low4_8 = 0.0;
        double soft12_20 = 0.0;
        double rankPair = 0.0;
        double splitPair = 0.0;
        double freeSplitPair = 0.0;
    };

    auto evalTwoCard = [&](const std::array<int, R_COUNT>& cnt, int total) -> TwoCardStats {
        TwoCardStats st{};
        if (total < 2) return st;
        const double denom = static_cast<double>(total) * static_cast<double>(total - 1);
        for (int r1 = R_ACE; r1 < R_COUNT; ++r1) {
            const int c1 = cnt[r1];
            if (c1 <= 0) continue;
            const int v1 = cardVal(static_cast<Rank>(r1));
            for (int r2 = R_ACE; r2 < R_COUNT; ++r2) {
                const int c2 = (r1 == r2) ? (c1 - 1) : cnt[r2];
                if (c2 <= 0) continue;
                const double w = static_cast<double>(c1) * static_cast<double>(c2);
                const int v2 = cardVal(static_cast<Rank>(r2));

                if ((v1 == 1 && v2 == 10) || (v1 == 10 && v2 == 1)) {
                    st.bj += w;
                } else if (v1 == 1 || v2 == 1) {
                    st.soft12_20 += w;
                } else {
                    const int sum = v1 + v2;
                    if (sum == 20) st.hard20 += w;
                    else if (sum >= 17) st.pat17_19 += w;
                    else if (sum >= 12) st.stiff12_16 += w;
                    else if (sum >= 9) st.double9_11 += w;
                    else st.low4_8 += w;
                }

                if (r1 == r2) st.rankPair += w;
                if (v1 == v2) {
                    st.splitPair += w;
                    if (v1 != 10) st.freeSplitPair += w;
                }
            }
        }
        const double inv = 1.0 / denom;
        st.bj *= inv;
        st.hard20 *= inv;
        st.pat17_19 *= inv;
        st.double9_11 *= inv;
        st.stiff12_16 *= inv;
        st.low4_8 *= inv;
        st.soft12_20 *= inv;
        st.rankPair *= inv;
        st.splitPair *= inv;
        st.freeSplitPair *= inv;
        return st;
    };

    const OneCardStats live1 = evalOneCard(deck_.remaining, out.totalRemaining);
    const OneCardStats fresh1 = evalOneCard(freshCounts, freshTotal);
    const TwoCardStats live2 = evalTwoCard(deck_.remaining, out.totalRemaining);
    const TwoCardStats fresh2 = evalTwoCard(freshCounts, freshTotal);

    auto makeBucket = [](double liveVal, double freshVal, bool ok) -> InitialDealBucket {
        InitialDealBucket b{};
        b.prob = ok ? liveVal : 0.0;
        b.freshProb = freshVal;
        b.delta = ok ? (liveVal - freshVal) : 0.0;
        return b;
    };

    out.drawLow = makeBucket(live1.drawLow, fresh1.drawLow, out.valid);
    out.drawMid = makeBucket(live1.drawMid, fresh1.drawMid, out.valid);
    out.drawHigh = makeBucket(live1.drawHigh, fresh1.drawHigh, out.valid);

    out.dealerWeak2_6 = makeBucket(live1.dealerWeak2_6, fresh1.dealerWeak2_6, out.valid);
    out.dealerMid7_9 = makeBucket(live1.dealerMid7_9, fresh1.dealerMid7_9, out.valid);
    out.dealerTen = makeBucket(live1.dealerTen, fresh1.dealerTen, out.valid);
    out.dealerAce = makeBucket(live1.dealerAce, fresh1.dealerAce, out.valid);
    out.dealerStrong10A = makeBucket(live1.dealerStrong10A, fresh1.dealerStrong10A, out.valid);
    out.dealerBj = makeBucket(live2.bj, fresh2.bj, out.hasTwoCard);

    out.playerBj = makeBucket(live2.bj, fresh2.bj, out.hasTwoCard);
    out.playerHard20 = makeBucket(live2.hard20, fresh2.hard20, out.hasTwoCard);
    out.playerPat17_19 = makeBucket(live2.pat17_19, fresh2.pat17_19, out.hasTwoCard);
    out.playerDouble9_11 = makeBucket(live2.double9_11, fresh2.double9_11, out.hasTwoCard);
    out.playerStiff12_16 = makeBucket(live2.stiff12_16, fresh2.stiff12_16, out.hasTwoCard);
    out.playerLow4_8 = makeBucket(live2.low4_8, fresh2.low4_8, out.hasTwoCard);
    out.playerSoft12_20 = makeBucket(live2.soft12_20, fresh2.soft12_20, out.hasTwoCard);
    out.playerRankPair = makeBucket(live2.rankPair, fresh2.rankPair, out.hasTwoCard);
    out.playerSplitPair = makeBucket(live2.splitPair, fresh2.splitPair, out.hasTwoCard);
    out.playerFreeSplitPair = makeBucket(live2.freeSplitPair, fresh2.freeSplitPair, out.hasTwoCard);

    out.ranks.reserve(13);
    double maxAbsDelta = 0.0;
    std::vector<InitialRankForecast> enabledRanks;
    enabledRanks.reserve(13);

    for (int r = R_ACE; r < R_COUNT; ++r) {
        const Rank rk = static_cast<Rank>(r);
        InitialRankForecast rf{};
        rf.rank = rk;
        rf.label = rankLabel(rk);
        rf.remaining = deck_.remaining[r];
        rf.freshCount = freshCounts[r];
        rf.hiLo = hiLoTag(rk, rules_.noNinesAndTens, rules_.noTens);
        rf.enabled = (freshCounts[r] > 0);
        rf.prob = out.valid ? live1.rankP[r] : 0.0;
        rf.freshProb = fresh1.rankP[r];
        rf.delta = (out.valid && rf.enabled) ? (rf.prob - rf.freshProb) : 0.0;
        out.ranks.push_back(rf);
        if (rf.enabled) {
            maxAbsDelta = std::max(maxAbsDelta, std::fabs(rf.delta));
            enabledRanks.push_back(rf);
        }
    }

    out.uniform = (!out.valid) || (maxAbsDelta < 1e-6);
    if (!out.uniform) {
        auto hot = enabledRanks;
        std::sort(hot.begin(), hot.end(), [](const InitialRankForecast& a, const InitialRankForecast& b) {
            if (std::fabs(a.delta - b.delta) > 1e-9) return a.delta > b.delta;
            if (std::fabs(a.prob - b.prob) > 1e-9) return a.prob > b.prob;
            return static_cast<int>(a.rank) < static_cast<int>(b.rank);
        });
        for (const auto& rf : hot) {
            if (rf.delta > 1e-6 && out.hottest.size() < 4) out.hottest.push_back(rf);
        }

        auto cold = enabledRanks;
        std::sort(cold.begin(), cold.end(), [](const InitialRankForecast& a, const InitialRankForecast& b) {
            if (std::fabs(a.delta - b.delta) > 1e-9) return a.delta < b.delta;
            if (std::fabs(a.prob - b.prob) > 1e-9) return a.prob < b.prob;
            return static_cast<int>(a.rank) < static_cast<int>(b.rank);
        });
        for (const auto& rf : cold) {
            if (rf.delta < -1e-6 && out.coldest.size() < 4) out.coldest.push_back(rf);
        }
    }

    return out;
}

// ---------------------------------------------------------------------------
// Exact Dealer Hidden Card (Hole Card / D2) Forecast across all up-cards (2..A)
// ---------------------------------------------------------------------------
DealerHoleForecast CdEngine::dealerHoleForecast(Rank activeDealerUp, bool preDeal) const {
    const int activeCol = (activeDealerUp != R_NONE) ? upValToCol(cardVal(activeDealerUp)) : -1;
    if (cachedHoleVersion_ == stateVersion_ && cachedHolePreDeal_ == preDeal) {
        DealerHoleForecast copy = cachedHole_;
        copy.activeUpCol = activeCol;
        return copy;
    }

    DealerHoleForecast out{};
    out.preDealMode = preDeal;
    out.americanPeek = !rules_.europeanNoHoleCard;
    out.dealerPush22 = rules_.dealerPush22;
    out.h17 = rules_.dealerHitsSoft17;
    out.activeUpCol = activeCol;

    const int remTotal = deck_.totalRemaining();
    out.valid = (remTotal >= 1);

    std::array<int, R_COUNT> freshRanks{};
    int freshTotal = 0;
    for (int r = R_ACE; r < R_COUNT; ++r) {
        freshRanks[r] = rules_.maxPerRank(static_cast<Rank>(r));
        freshTotal += freshRanks[r];
    }

    auto makeBucket = [](double liveVal, double freshVal, bool ok) -> InitialDealBucket {
        InitialDealBucket b{};
        b.prob = ok ? liveVal : 0.0;
        b.freshProb = freshVal;
        b.delta = ok ? (liveVal - freshVal) : 0.0;
        return b;
    };

    // Helper: evaluate exact DealerHoleCardView for a specific up-card `upRank` (R_2..R_10, R_ACE)
    auto evalForUpCard = [&](Rank upRank, const char* upLabel) -> DealerHoleCardView {
        DealerHoleCardView v{};
        v.upRank = upRank;
        v.upLabel = upLabel;
        const int upVal = cardVal(upRank);
        if (rules_.noNinesAndTens && upVal == 9) {
            v.enabled = false;
            v.valid = false;
            return v;
        }
        v.enabled = true;
        const bool peek = (!rules_.europeanNoHoleCard) && (upVal == 1 || upVal == 10);
        v.peekActive = peek;

        struct HoleStats {
            bool ok = false;
            int unseenDenom = 0;
            int validDenom = 0;
            double bjRisk = 0.0;
            double low2_6 = 0.0, mid7_9 = 0.0, ten = 0.0, ace = 0.0;
            double pat17_20 = 0.0, stiff12_16 = 0.0, lowDraw = 0.0;
            double finalBust = 0.0, finalBust22 = 0.0, finalBust23 = 0.0;
            double final17_19 = 0.0, final20_21 = 0.0;
            double expectedVal = 0.0;
            std::string topStartLabel;
            double topStartProb = 0.0;
            std::array<double, R_COUNT> rankP{};
            std::array<double, R_COUNT> rankRemEff{};
        };

        auto computeStats = [&](const std::array<int, R_COUNT>& srcRanks, int srcTotal) -> HoleStats {
            HoleStats st{};
            if (srcTotal <= 0) return st;

            // Build exact post-upcard per-rank expected remaining counts (for Pre-Deal vs Post-Deal)
            std::array<double, R_COUNT> effRanks{};
            for (int r = R_ACE; r < R_COUNT; ++r) effRanks[r] = static_cast<double>(srcRanks[r]);
            Counts cVal{};
            for (int r = R_ACE; r <= R_9; ++r) cVal[r] = srcRanks[r];
            cVal[10] = srcRanks[R_10] + srcRanks[R_J] + srcRanks[R_Q] + srcRanks[R_K];
            int rem = srcTotal;

            if (preDeal) {
                if (cVal[upVal] <= 0 || rem <= 1) return st;
                if (upVal == 10) {
                    const double scale = static_cast<double>(cVal[10] - 1) / static_cast<double>(cVal[10]);
                    for (int r = R_10; r <= R_K; ++r) effRanks[r] *= scale;
                } else {
                    effRanks[upVal] = std::max(0.0, effRanks[upVal] - 1.0);
                }
                cVal[upVal]--;
                rem--;
            }

            st.unseenDenom = rem;
            if (rem <= 0) return st;

            if (upVal == 1) st.bjRisk = static_cast<double>(cVal[10]) / rem;
            else if (upVal == 10) st.bjRisk = static_cast<double>(cVal[1]) / rem;

            int validDenom = rem;
            if (peek) {
                if (upVal == 1) validDenom -= cVal[10];
                else if (upVal == 10) validDenom -= cVal[1];
            }
            st.validDenom = validDenom;
            if (validDenom <= 0) return st;
            st.ok = true;

            const double invValid = 1.0 / static_cast<double>(validDenom);
            const int upTotal = (upVal == 1) ? 11 : upVal;
            const bool upSoft = (upVal == 1);

            for (int r = R_ACE; r < R_COUNT; ++r) {
                const int rv = cardVal(static_cast<Rank>(r));
                st.rankRemEff[r] = effRanks[r];
                if (peek && ((upVal == 1 && rv == 10) || (upVal == 10 && rv == 1))) {
                    st.rankP[r] = 0.0;
                    continue;
                }
                st.rankP[r] = effRanks[r] * invValid;
            }

            // Track probability per resulting 2-card total (hard 4..20, soft 12..20, or BJ under ENHC)
            std::array<double, 22> startHardP{};
            std::array<double, 22> startSoftP{};
            double startBjP = 0.0;

            for (int h = 1; h <= 10; ++h) {
                if (peek && ((upVal == 1 && h == 10) || (upVal == 10 && h == 1))) continue;
                if (cVal[h] <= 0) continue;
                const double ph = static_cast<double>(cVal[h]) * invValid;

                if (h >= 2 && h <= 6) st.low2_6 += ph;
                else if (h >= 7 && h <= 9) st.mid7_9 += ph;
                else if (h == 10) st.ten += ph;
                else if (h == 1) st.ace += ph;

                const double ptVal = (h == 1) ? ((upVal == 1) ? 1.0 : 11.0) : static_cast<double>(h);
                st.expectedVal += ph * ptVal;

                if ((upVal == 1 && h == 10) || (upVal == 10 && h == 1)) {
                    startBjP += ph;
                    continue;
                }
                bool ns = upSoft;
                int nt = addCardTotal(upTotal, ns, h);
                if (ns) startSoftP[nt] += ph;
                else startHardP[nt] += ph;

                if (nt >= 18 || (nt == 17 && (!ns || !rules_.dealerHitsSoft17))) {
                    st.pat17_20 += ph;
                } else if (!ns && nt >= 12 && nt <= 16) {
                    st.stiff12_16 += ph;
                } else {
                    st.lowDraw += ph;
                }
            }

            // Most likely resulting 2-card starting total
            double bestP = -1.0;
            std::string bestLbl;
            if (startBjP > bestP) { bestP = startBjP; bestLbl = "BJ"; }
            for (int t = 4; t <= 20; ++t) {
                if (startHardP[t] > bestP + 1e-12) {
                    bestP = startHardP[t];
                    bestLbl = std::to_string(t);
                }
                if (t >= 12 && startSoftP[t] > bestP + 1e-12) {
                    bestP = startSoftP[t];
                    bestLbl = "S" + std::to_string(t);
                }
            }
            st.topStartLabel = bestLbl;
            st.topStartProb = std::max(0.0, bestP);

            // Final dealer distribution from exactDealerDist
            DealerDist d = exactDealerDist(upVal, cVal, rem, rules_.dealerHitsSoft17, peek, false);
            st.finalBust = d.probBust;
            st.finalBust22 = std::clamp(d.probBust22, 0.0, d.probBust);
            st.finalBust23 = std::max(0.0, d.probBust - st.finalBust22);
            st.final17_19 = d.stand[17] + d.stand[18] + d.stand[19];
            st.final20_21 = d.stand[20] + d.stand[21] + d.probBlackjack;
            return st;
        };

        const HoleStats live = computeStats(deck_.remaining, remTotal);
        const HoleStats fresh = computeStats(freshRanks, freshTotal);

        v.valid = live.ok;
        v.unseenDenom = live.unseenDenom;
        v.validHoleDenom = live.validDenom;
        v.bjRisk = makeBucket(live.bjRisk, fresh.bjRisk, live.unseenDenom > 0);
        v.holeLow2_6 = makeBucket(live.low2_6, fresh.low2_6, live.ok);
        v.holeMid7_9 = makeBucket(live.mid7_9, fresh.mid7_9, live.ok);
        v.holeTen = makeBucket(live.ten, fresh.ten, live.ok);
        v.holeAce = makeBucket(live.ace, fresh.ace, live.ok);
        v.startPat17_20 = makeBucket(live.pat17_20, fresh.pat17_20, live.ok);
        v.startStiff12_16 = makeBucket(live.stiff12_16, fresh.stiff12_16, live.ok);
        v.startLowDraw = makeBucket(live.lowDraw, fresh.lowDraw, live.ok);
        v.finalBust = makeBucket(live.finalBust, fresh.finalBust, live.ok);
        v.finalBust22 = makeBucket(live.finalBust22, fresh.finalBust22, live.ok);
        v.finalBust23Plus = makeBucket(live.finalBust23, fresh.finalBust23, live.ok);
        v.final17_19 = makeBucket(live.final17_19, fresh.final17_19, live.ok);
        v.final20_21 = makeBucket(live.final20_21, fresh.final20_21, live.ok);
        v.expectedHoleVal = live.ok ? live.expectedVal : 0.0;
        v.freshExpectedHoleVal = fresh.expectedVal;
        v.topStartLabel = live.ok ? live.topStartLabel : "";
        v.topStartProb = live.ok ? live.topStartProb : 0.0;

        // Top hottest / coldest valid hidden card ranks (exclude disabled & peek-excluded ranks!)
        double maxAbsDelta = 0.0;
        std::vector<InitialRankForecast> validRanks;
        validRanks.reserve(13);
        for (int r = R_ACE; r < R_COUNT; ++r) {
            if (freshRanks[r] <= 0) continue;
            const Rank rk = static_cast<Rank>(r);
            const int rv = cardVal(rk);
            if (peek && ((upVal == 1 && rv == 10) || (upVal == 10 && rv == 1))) continue;
            InitialRankForecast rf{};
            rf.rank = rk;
            rf.label = rankLabel(rk);
            rf.remaining = deck_.remaining[r];
            rf.freshCount = freshRanks[r];
            rf.hiLo = hiLoTag(rk, rules_.noNinesAndTens, rules_.noTens);
            rf.enabled = true;
            rf.prob = live.ok ? live.rankP[r] : 0.0;
            rf.freshProb = fresh.rankP[r];
            rf.delta = live.ok ? (rf.prob - rf.freshProb) : 0.0;
            maxAbsDelta = std::max(maxAbsDelta, std::fabs(rf.delta));
            validRanks.push_back(rf);
        }
        v.uniform = (!live.ok) || (maxAbsDelta < 1e-6);
        if (!v.uniform) {
            auto hot = validRanks;
            std::sort(hot.begin(), hot.end(), [](const InitialRankForecast& a, const InitialRankForecast& b) {
                if (std::fabs(a.delta - b.delta) > 1e-9) return a.delta > b.delta;
                if (std::fabs(a.prob - b.prob) > 1e-9) return a.prob > b.prob;
                return static_cast<int>(a.rank) < static_cast<int>(b.rank);
            });
            for (const auto& rf : hot) {
                if (rf.delta > 1e-6 && v.hottest.size() < 3) v.hottest.push_back(rf);
            }
            auto cold = validRanks;
            std::sort(cold.begin(), cold.end(), [](const InitialRankForecast& a, const InitialRankForecast& b) {
                if (std::fabs(a.delta - b.delta) > 1e-9) return a.delta < b.delta;
                if (std::fabs(a.prob - b.prob) > 1e-9) return a.prob < b.prob;
                return static_cast<int>(a.rank) < static_cast<int>(b.rank);
            });
            for (const auto& rf : cold) {
                if (rf.delta < -1e-6 && v.coldest.size() < 3) v.coldest.push_back(rf);
            }
        }
        return v;
    };

    static constexpr std::array<Rank, 10> kUpRanks = {
        R_2, R_3, R_4, R_5, R_6, R_7, R_8, R_9, R_10, R_ACE
    };
    static constexpr const char* kUpLabels[10] = {
        "2", "3", "4", "5", "6", "7", "8", "9", "10", "A"
    };

    for (size_t col = 0; col < 10; ++col) {
        out.byUpCard[col] = evalForUpCard(kUpRanks[col], kUpLabels[col]);
    }

    // Unconditional ("Any" up-card) view: marginal hidden card D2 + exact 2-card (D1+D2) & final dealer mix
    {
        DealerHoleCardView u{};
        u.upRank = R_NONE;
        u.upLabel = "Any";
        u.enabled = true;
        u.peekActive = false;
        u.unseenDenom = remTotal;
        u.validHoleDenom = remTotal;
        u.valid = (remTotal >= 1);

        struct UncondStats {
            double low2_6 = 0.0, mid7_9 = 0.0, ten = 0.0, ace = 0.0;
            double bj = 0.0, pat17_20 = 0.0, stiff12_16 = 0.0, lowDraw = 0.0;
            double finalBust = 0.0, finalBust22 = 0.0, finalBust23 = 0.0;
            double final17_19 = 0.0, final20_21 = 0.0;
            double expectedVal = 0.0;
            std::array<double, R_COUNT> rankP{};
        };

        auto computeUncond = [&](const std::array<int, R_COUNT>& srcRanks, int srcTotal) -> UncondStats {
            UncondStats st{};
            if (srcTotal < 1) return st;
            const double invN = 1.0 / static_cast<double>(srcTotal);
            Counts cVal{};
            for (int r = R_ACE; r < R_COUNT; ++r) {
                const double p = static_cast<double>(srcRanks[r]) * invN;
                st.rankP[r] = p;
                const int rv = cardVal(static_cast<Rank>(r));
                cVal[rv] += srcRanks[r];
                if (rv >= 2 && rv <= 6) st.low2_6 += p;
                else if (rv >= 7 && rv <= 9) st.mid7_9 += p;
                else if (rv == 10) st.ten += p;
                else if (rv == 1) st.ace += p;
                st.expectedVal += p * ((rv == 1) ? 11.0 : static_cast<double>(rv));
            }
            if (srcTotal >= 2) {
                const double invPair = 1.0 / (static_cast<double>(srcTotal) * (srcTotal - 1));
                for (int u1 = 1; u1 <= 10; ++u1) {
                    if (cVal[u1] <= 0) continue;
                    const double pU1 = static_cast<double>(cVal[u1]) * invN;
                    cVal[u1]--;
                    DealerDist d = exactDealerDist(u1, cVal, srcTotal - 1, rules_.dealerHitsSoft17, false, false);
                    cVal[u1]++;
                    const double b22 = std::clamp(d.probBust22, 0.0, d.probBust);
                    st.finalBust += pU1 * d.probBust;
                    st.finalBust22 += pU1 * b22;
                    st.finalBust23 += pU1 * std::max(0.0, d.probBust - b22);
                    st.final17_19 += pU1 * (d.stand[17] + d.stand[18] + d.stand[19]);
                    st.final20_21 += pU1 * (d.stand[20] + d.stand[21] + d.probBlackjack);

                    const int u1Tot = (u1 == 1) ? 11 : u1;
                    const bool u1Soft = (u1 == 1);
                    for (int h = 1; h <= 10; ++h) {
                        const int ch = (h == u1) ? (cVal[h] - 1) : cVal[h];
                        if (ch <= 0) continue;
                        const double w = static_cast<double>(cVal[u1]) * ch * invPair;
                        if ((u1 == 1 && h == 10) || (u1 == 10 && h == 1)) {
                            st.bj += w;
                            continue;
                        }
                        bool ns = u1Soft;
                        int nt = addCardTotal(u1Tot, ns, h);
                        if (nt >= 18 || (nt == 17 && (!ns || !rules_.dealerHitsSoft17))) st.pat17_20 += w;
                        else if (!ns && nt >= 12 && nt <= 16) st.stiff12_16 += w;
                        else st.lowDraw += w;
                    }
                }
            }
            return st;
        };

        const UncondStats liveU = computeUncond(deck_.remaining, remTotal);
        const UncondStats freshU = computeUncond(freshRanks, freshTotal);
        const bool ok2 = (remTotal >= 2);
        u.bjRisk = makeBucket(liveU.bj, freshU.bj, ok2);
        u.holeLow2_6 = makeBucket(liveU.low2_6, freshU.low2_6, u.valid);
        u.holeMid7_9 = makeBucket(liveU.mid7_9, freshU.mid7_9, u.valid);
        u.holeTen = makeBucket(liveU.ten, freshU.ten, u.valid);
        u.holeAce = makeBucket(liveU.ace, freshU.ace, u.valid);
        u.startPat17_20 = makeBucket(liveU.pat17_20, freshU.pat17_20, ok2);
        u.startStiff12_16 = makeBucket(liveU.stiff12_16, freshU.stiff12_16, ok2);
        u.startLowDraw = makeBucket(liveU.lowDraw, freshU.lowDraw, ok2);
        u.finalBust = makeBucket(liveU.finalBust, freshU.finalBust, ok2);
        u.finalBust22 = makeBucket(liveU.finalBust22, freshU.finalBust22, ok2);
        u.finalBust23Plus = makeBucket(liveU.finalBust23, freshU.finalBust23, ok2);
        u.final17_19 = makeBucket(liveU.final17_19, freshU.final17_19, ok2);
        u.final20_21 = makeBucket(liveU.final20_21, freshU.final20_21, ok2);
        u.expectedHoleVal = u.valid ? liveU.expectedVal : 0.0;
        u.freshExpectedHoleVal = freshU.expectedVal;
        u.topStartLabel = ok2 ? (liveU.ten >= 0.24 ? "10-val" : "Low") : "";
        u.topStartProb = ok2 ? liveU.ten : 0.0;

        double maxAbsDelta = 0.0;
        std::vector<InitialRankForecast> allRanks;
        allRanks.reserve(13);
        for (int r = R_ACE; r < R_COUNT; ++r) {
            if (freshRanks[r] <= 0) continue;
            const Rank rk = static_cast<Rank>(r);
            InitialRankForecast rf{};
            rf.rank = rk;
            rf.label = rankLabel(rk);
            rf.remaining = deck_.remaining[r];
            rf.freshCount = freshRanks[r];
            rf.hiLo = hiLoTag(rk, rules_.noNinesAndTens, rules_.noTens);
            rf.enabled = true;
            rf.prob = u.valid ? liveU.rankP[r] : 0.0;
            rf.freshProb = freshU.rankP[r];
            rf.delta = u.valid ? (rf.prob - rf.freshProb) : 0.0;
            maxAbsDelta = std::max(maxAbsDelta, std::fabs(rf.delta));
            allRanks.push_back(rf);
        }
        u.uniform = (!u.valid) || (maxAbsDelta < 1e-6);
        if (!u.uniform) {
            auto hot = allRanks;
            std::sort(hot.begin(), hot.end(), [](const InitialRankForecast& a, const InitialRankForecast& b) {
                if (std::fabs(a.delta - b.delta) > 1e-9) return a.delta > b.delta;
                if (std::fabs(a.prob - b.prob) > 1e-9) return a.prob > b.prob;
                return static_cast<int>(a.rank) < static_cast<int>(b.rank);
            });
            for (const auto& rf : hot) {
                if (rf.delta > 1e-6 && u.hottest.size() < 3) u.hottest.push_back(rf);
            }
            auto cold = allRanks;
            std::sort(cold.begin(), cold.end(), [](const InitialRankForecast& a, const InitialRankForecast& b) {
                if (std::fabs(a.delta - b.delta) > 1e-9) return a.delta < b.delta;
                if (std::fabs(a.prob - b.prob) > 1e-9) return a.prob < b.prob;
                return static_cast<int>(a.rank) < static_cast<int>(b.rank);
            });
            for (const auto& rf : cold) {
                if (rf.delta < -1e-6 && u.coldest.size() < 3) u.coldest.push_back(rf);
            }
        }
        out.unconditional = std::move(u);
    }

    cachedHoleVersion_ = stateVersion_;
    cachedHolePreDeal_ = preDeal;
    cachedHole_ = out;
    return out;
}

Telemetry CdEngine::telemetry(const Hand& playerHand, Rank dealerUp,
                              const BettingConfig& betting,
                              const HandOptions& opts,
                              bool preDeal) const {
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
    t.sideBets = sideBets(dealerUp, betting, &t.preRound);
    t.suits = suitTelemetry();
    t.initialDeal = initialDealForecast();
    // When dealerUp is explicitly entered in Exact Hand mode, D1 is already removed -> Post-Deal!
    const bool holePreDeal = (dealerUp == R_NONE) ? preDeal : false;
    t.dealerHole = dealerHoleForecast(dealerUp, holePreDeal);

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

    t.recentCards.reserve(cardHistory_.size());
    for (const auto& rec : cardHistory_) {
        t.recentCards.push_back(rankLabel(rec.rank) + suitGlyph(rec.suit));
    }
    return t;
}

Telemetry CdEngine::telemetry(const Hand& playerHand, Rank dealerUp,
                              double kellyFrac, const HandOptions& opts,
                              bool preDeal) const {
    BettingConfig cfg{};
    cfg.kellyFraction = kellyFrac;
    cfg.bankroll = 1000.0;
    cfg.minBet = 5.0;
    cfg.maxBet = 100.0;
    cfg.penetration = defaultPenetrationForPreset(rules_.preset);
    return telemetry(playerHand, dealerUp, cfg, opts, preDeal);
}

}  // namespace bj
