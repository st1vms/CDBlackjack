// server.cpp — HTTP + WebSocket server bridging the web UI to the CD engine.
//
// - Serves the static/ directory (index.html, style.css, app.js, instructions.html).
// - Exposes a WebSocket endpoint (/ws) for bidirectional JSON telemetry.
// - Maintains a synchronized SessionState for single-user real-time table play.

#include <httplib.h>

#include <algorithm>
#include <array>
#include <chrono>
#include <cmath>
#include <cstdio>
#include <filesystem>
#include <fstream>
#include <memory>
#include <mutex>
#include <sstream>
#include <string>
#include <vector>

#include "engine.h"

namespace {

bj::Rank labelToRank(const std::string& label) {
    if (label == "A") return bj::R_ACE;
    if (label == "10") return bj::R_10;
    if (label == "J") return bj::R_J;
    if (label == "Q") return bj::R_Q;
    if (label == "K") return bj::R_K;
    if (label.size() == 1 && label[0] >= '2' && label[0] <= '9') {
        return static_cast<bj::Rank>(label[0] - '0');
    }
    return bj::R_NONE;
}

std::string jsonEscape(const std::string& s) {
    std::string out;
    out.reserve(s.size() + 4);
    for (char c : s) {
        if (c == '"' || c == '\\') out.push_back('\\');
        else if (c == '\n') { out += "\\n"; continue; }
        else if (c == '\r') { out += "\\r"; continue; }
        else if (c == '\t') { out += "\\t"; continue; }
        out.push_back(c);
    }
    return out;
}

std::string jsonNum(double v, int prec = 6) {
    if (!std::isfinite(v)) return "null";
    char fmt[16];
    std::snprintf(fmt, sizeof(fmt), "%%.%df", prec);
    char buf[64];
    std::snprintf(buf, sizeof(buf), fmt, v);
    return buf;
}

std::string rankListJson(const std::vector<bj::Rank>& list, size_t maxItems = 0) {
    std::string out = "[";
    size_t start = (maxItems > 0 && list.size() > maxItems) ? (list.size() - maxItems) : 0;
    for (size_t i = start; i < list.size(); ++i) {
        if (i > start) out += ",";
        out += "\"" + bj::rankLabel(list[i]) + "\"";
    }
    out += "]";
    return out;
}

std::string dealBucketJson(const bj::InitialDealBucket& b) {
    return "{\"p\":" + jsonNum(b.prob, 5) +
           ",\"f\":" + jsonNum(b.freshProb, 5) +
           ",\"d\":" + jsonNum(b.delta, 5) + "}";
}

std::string rankForecastJson(const bj::InitialRankForecast& r) {
    return "{\"l\":\"" + jsonEscape(r.label) + "\"" +
           ",\"rem\":" + std::to_string(r.remaining) +
           ",\"fresh\":" + std::to_string(r.freshCount) +
           ",\"hl\":" + std::to_string(r.hiLo) +
           ",\"en\":" + std::string(r.enabled ? "true" : "false") +
           ",\"p\":" + jsonNum(r.prob, 5) +
           ",\"f\":" + jsonNum(r.freshProb, 5) +
           ",\"d\":" + jsonNum(r.delta, 5) + "}";
}

std::string rankForecastListJson(const std::vector<bj::InitialRankForecast>& list) {
    std::string out = "[";
    for (size_t i = 0; i < list.size(); ++i) {
        if (i) out += ",";
        out += rankForecastJson(list[i]);
    }
    out += "]";
    return out;
}

std::string dealerHoleViewJson(const bj::DealerHoleCardView& v) {
    std::string out = "{";
    out += "\"up\":\"" + jsonEscape(v.upLabel) + "\"";
    out += ",\"valid\":" + std::string(v.valid ? "true" : "false");
    out += ",\"en\":" + std::string(v.enabled ? "true" : "false");
    out += ",\"peek\":" + std::string(v.peekActive ? "true" : "false");
    out += ",\"unseen\":" + std::to_string(v.unseenDenom);
    out += ",\"validDenom\":" + std::to_string(v.validHoleDenom);
    out += ",\"uniform\":" + std::string(v.uniform ? "true" : "false");
    out += ",\"bjRisk\":" + dealBucketJson(v.bjRisk);
    out += ",\"low\":" + dealBucketJson(v.holeLow2_6);
    out += ",\"mid\":" + dealBucketJson(v.holeMid7_9);
    out += ",\"ten\":" + dealBucketJson(v.holeTen);
    out += ",\"ace\":" + dealBucketJson(v.holeAce);
    out += ",\"pat\":" + dealBucketJson(v.startPat17_20);
    out += ",\"stiff\":" + dealBucketJson(v.startStiff12_16);
    out += ",\"draw\":" + dealBucketJson(v.startLowDraw);
    out += ",\"bust\":" + dealBucketJson(v.finalBust);
    out += ",\"bust22\":" + dealBucketJson(v.finalBust22);
    out += ",\"bust23\":" + dealBucketJson(v.finalBust23Plus);
    out += ",\"f17_19\":" + dealBucketJson(v.final17_19);
    out += ",\"f20_21\":" + dealBucketJson(v.final20_21);
    out += ",\"expVal\":" + jsonNum(v.expectedHoleVal, 3);
    out += ",\"freshExpVal\":" + jsonNum(v.freshExpectedHoleVal, 3);
    out += ",\"topLbl\":\"" + jsonEscape(v.topStartLabel) + "\"";
    out += ",\"topP\":" + jsonNum(v.topStartProb, 4);
    out += ",\"hot\":" + rankForecastListJson(v.hottest);
    out += ",\"cold\":" + rankForecastListJson(v.coldest);
    out += "}";
    return out;
}

std::string sideBetJson(const bj::SideBetMetrics& m, double bankroll) {
    std::string out = "{";
    out += "\"id\":\"" + jsonEscape(m.id) + "\"";
    out += ",\"name\":\"" + jsonEscape(m.name) + "\"";
    out += ",\"applicable\":" + std::string(m.applicable ? "true" : "false");
    out += ",\"ev\":" + jsonNum(m.ev);
    out += ",\"winProb\":" + jsonNum(m.winProb);
    out += ",\"variance\":" + jsonNum(m.variance, 4);
    out += ",\"kellyUnits\":" + jsonNum(m.kellyUnits);
    out += ",\"kellyAmount\":" + jsonNum(m.kellyUnits * bankroll, 2);
    out += ",\"profitable\":" + std::string(m.profitable ? "true" : "false");
    out += ",\"exactFullKelly\":" + jsonNum(m.exactFullKelly, 5);
    out += ",\"quadFullKelly\":" + jsonNum(m.quadFullKelly, 5);
    out += ",\"covWithMain\":" + jsonNum(m.covWithMain, 4);
    out += ",\"corrWithMain\":" + jsonNum(m.corrWithMain, 4);
    out += ",\"minEdgeToBet\":" + jsonNum(m.minEdgeToBet, 5);
    out += ",\"maxSafeBet\":" + jsonNum(m.maxSafeBet, 2);
    out += ",\"rawOptimalBet\":" + jsonNum(m.rawOptimalBet, 2);
    out += ",\"recommendedBet\":" + jsonNum(m.recommendedBet, 2);
    out += ",\"expectedProfit\":" + jsonNum(m.expectedProfit, 4);
    out += ",\"logGrowthGain\":" + jsonNum(m.logGrowthGain, 6);
    out += ",\"signal\":\"" + jsonEscape(m.signal) + "\"";
    out += ",\"reason\":\"" + jsonEscape(m.reason) + "\"";
    out += "}";
    return out;
}

std::string gridRowsJson(const std::vector<bj::GridRow>& rows) {
    std::string out = "[";
    for (size_t i = 0; i < rows.size(); ++i) {
        if (i) out += ",";
        out += "{\"l\":\"" + jsonEscape(rows[i].label) + "\",\"c\":[";
        for (size_t col = 0; col < 10; ++col) {
            if (col) out += ",";
            const auto& cell = rows[i].cells[col];
            out += "{\"a\":\"" + jsonEscape(cell.code) + "\"";
            out += ",\"d\":" + std::string(cell.isDeviation ? "true" : "false");
            out += ",\"ra\":" + std::string(cell.isRiskAverseDev ? "true" : "false");
            out += ",\"b\":\"" + jsonEscape(cell.basicCode.empty() ? bj::actionName(cell.basic) : cell.basicCode) + "\"";
            out += ",\"ev\":" + jsonNum(cell.bestEv, 4);
            out += ",\"hs\":" + jsonNum(cell.hitStandMargin, 4);
            out += ",\"g\":" + jsonNum(cell.evGain, 4);
            out += ",\"n\":\"" + jsonEscape(cell.note) + "\"";
            out += ",\"nb\":" + jsonNum(cell.nextBustProb, 4);
            out += ",\"nbd\":" + jsonNum(cell.nextBustDelta, 4);
            out += ",\"np\":" + jsonNum(cell.nextPatProb, 4);
            out += ",\"npd\":" + jsonNum(cell.nextPatDelta, 4);
            out += ",\"dhp\":" + jsonNum(cell.dealerHolePatProb, 4);
            out += ",\"db\":" + jsonNum(cell.dealerBustProb, 4);
            out += ",\"dp22\":" + jsonNum(cell.dealerPush22Prob, 4);
            out += "}";
        }
        out += "]}";
    }
    out += "]";
    return out;
}

std::string activeDevsJson(const std::vector<bj::ActiveDeviation>& devs) {
    std::string out = "[";
    for (size_t i = 0; i < devs.size(); ++i) {
        if (i) out += ",";
        const auto& d = devs[i];
        out += "{\"hand\":\"" + jsonEscape(d.hand) + "\"";
        out += ",\"dealer\":\"" + jsonEscape(d.dealer) + "\"";
        out += ",\"cd\":\"" + jsonEscape(d.cdCode) + "\"";
        out += ",\"basic\":\"" + jsonEscape(d.basicCode) + "\"";
        out += ",\"gain\":" + jsonNum(d.evGain, 4);
        out += ",\"note\":\"" + jsonEscape(d.note) + "\"";
        out += ",\"ra\":" + std::string(d.isRiskAverse ? "true" : "false");
        out += ",\"cat\":\"" + jsonEscape(d.category) + "\"";
        out += ",\"nb\":" + jsonNum(d.nextBustProb, 4);
        out += ",\"nbd\":" + jsonNum(d.nextBustDelta, 4);
        out += ",\"np\":" + jsonNum(d.nextPatProb, 4);
        out += ",\"npd\":" + jsonNum(d.nextPatDelta, 4);
        out += ",\"dhp\":" + jsonNum(d.dealerHolePatProb, 4);
        out += ",\"db\":" + jsonNum(d.dealerBustProb, 4);
        out += ",\"dp22\":" + jsonNum(d.dealerPush22Prob, 4);
        out += "}";
    }
    out += "]";
    return out;
}

// Minimal safe JSON value scanner for flat command objects.
bool jsonGetValueRaw(const std::string& json, const std::string& key,
                     std::string& out, bool& isString) {
    std::string needle = "\"" + key + "\"";
    size_t pos = 0;
    while (true) {
        pos = json.find(needle, pos);
        if (pos == std::string::npos) return false;
        size_t after = pos + needle.size();
        while (after < json.size() && (json[after] == ' ' || json[after] == '\t' ||
               json[after] == '\r' || json[after] == '\n')) {
            ++after;
        }
        if (after < json.size() && json[after] == ':') {
            pos = after + 1;
            break;
        }
        pos = after;
    }
    while (pos < json.size() && (json[pos] == ' ' || json[pos] == '\t' ||
           json[pos] == '\r' || json[pos] == '\n')) {
        ++pos;
    }
    if (pos >= json.size()) return false;
    if (json[pos] == '"') {
        isString = true;
        ++pos;
        out.clear();
        while (pos < json.size()) {
            char c = json[pos++];
            if (c == '\\' && pos < json.size()) {
                out.push_back(json[pos++]);
            } else if (c == '"') {
                return true;
            } else {
                out.push_back(c);
            }
        }
        return false;
    }
    isString = false;
    size_t end = pos;
    while (end < json.size() && json[end] != ',' && json[end] != '}' &&
           json[end] != ' ' && json[end] != '\t' && json[end] != '\r' && json[end] != '\n') {
        ++end;
    }
    out = json.substr(pos, end - pos);
    return !out.empty();
}

bool jsonGetString(const std::string& json, const std::string& key, std::string& out) {
    bool isStr = false;
    return jsonGetValueRaw(json, key, out, isStr);
}

bool jsonGetInt(const std::string& json, const std::string& key, int& out) {
    std::string s;
    bool isStr = false;
    if (!jsonGetValueRaw(json, key, s, isStr)) return false;
    try { out = std::stoi(s); return true; } catch (...) { return false; }
}

bool jsonGetBool(const std::string& json, const std::string& key, bool& out) {
    std::string s;
    bool isStr = false;
    if (!jsonGetValueRaw(json, key, s, isStr)) return false;
    if (s == "true" || s == "1") { out = true; return true; }
    if (s == "false" || s == "0") { out = false; return true; }
    return false;
}

bool jsonGetDouble(const std::string& json, const std::string& key, double& out) {
    std::string s;
    bool isStr = false;
    if (!jsonGetValueRaw(json, key, s, isStr)) return false;
    try {
        double v = std::stod(s);
        if (!std::isfinite(v)) return false;
        out = v;
        return true;
    } catch (...) {
        return false;
    }
}

struct CardAction {
    int seq = 0;
    std::string mode;
    bj::Rank rank = bj::R_NONE;
    bj::SuitObs suit = bj::SuitObs::Unknown;
    int splitIdx = -1;
    int clientId = 0;
};

struct SessionState {
    bj::CdEngine engine{bj::Rules::infinitePreset()};
    std::vector<bj::Rank> sharedHand;
    std::vector<bj::Rank> myHits;
    bj::Rank dealerUp = bj::R_NONE;
    std::vector<bj::Rank> dealerStack;
    std::vector<bj::Rank> dealerDraws;
    std::vector<bj::Rank> tableHits;

    bool splitActive = false;
    int activeSplitIdx = 0;
    bj::Rank splitOriginRank = bj::R_NONE;
    int splitsUsed = 0;
    std::vector<bj::Hand> splitHands;
    std::vector<bool> splitHandIsFree;

    std::vector<CardAction> actionLog;
    int nextActionSeq = 1;
    int lastActionSeq = 0;

    bj::BettingConfig betting{5000.0, 0.25, 5.0, 100.0, 0.50, 1, 0};
    // 7-seat table map: index 0 = Seat 1 (rightmost / first dealt), index 6 = Seat 7 (leftmost / last dealt).
    // 0 = neutral (empty), 1 = player (green), 2 = other player (blue).
    std::array<int, 7> seats{1, 0, 0, 0, 0, 0, 0};
    bool riskAverse = false;
    bool gridPreDeal = false;  // false = Post-Deal (Streamed), true = Pre-Deal (Next Hand)

    void syncSeatsToBetting() {
        if (bj::isInfiniteFamilyPreset(engine.rules().preset)) {
            betting.playerSeats = 1;
            betting.otherSeats = 0;
            return;
        }
        int myCount = 0;
        int otherCount = 0;
        for (int s : seats) {
            if (s == 1) ++myCount;
            else if (s == 2) ++otherCount;
        }
        betting.playerSeats = std::max(1, myCount);
        betting.otherSeats = std::clamp(otherCount, 0, 7 - betting.playerSeats);
    }

    void clearRoundHands(bool clearLogNonTable) {
        sharedHand.clear();
        myHits.clear();
        dealerUp = bj::R_NONE;
        dealerStack.clear();
        dealerDraws.clear();
        splitActive = false;
        activeSplitIdx = 0;
        splitOriginRank = bj::R_NONE;
        splitsUsed = 0;
        splitHands.clear();
        splitHandIsFree.clear();
        if (clearLogNonTable) {
            actionLog.erase(
                std::remove_if(actionLog.begin(), actionLog.end(),
                               [](const CardAction& a) {
                                   return a.mode != "TABLE_HIT" && a.mode != "STREAM";
                               }),
                actionLog.end());
        }
    }

    void resetAll() {
        engine.resetDeck();
        clearRoundHands(false);
        tableHits.clear();
        actionLog.clear();
        lastActionSeq = 0;
        betting.consecSkips = 0;
    }

    bj::Hand activePlayerHand() const {
        if (splitActive && activeSplitIdx >= 0 &&
            activeSplitIdx < static_cast<int>(splitHands.size())) {
            return splitHands[activeSplitIdx];
        }
        bj::Hand h;
        h.reserve(sharedHand.size() + myHits.size());
        h.insert(h.end(), sharedHand.begin(), sharedHand.end());
        h.insert(h.end(), myHits.begin(), myHits.end());
        return h;
    }

    bool removeAction(size_t idx) {
        if (idx >= actionLog.size()) return false;
        CardAction act = actionLog[idx];
        if (!engine.restoreCard(act.rank, act.suit)) return false;
        actionLog.erase(actionLog.begin() + static_cast<std::ptrdiff_t>(idx));

        if (act.mode == "SHARED") {
            for (auto it = sharedHand.rbegin(); it != sharedHand.rend(); ++it) {
                if (*it == act.rank) {
                    sharedHand.erase(std::next(it).base());
                    break;
                }
            }
        } else if (act.mode == "DEALER") {
            for (auto it = dealerStack.rbegin(); it != dealerStack.rend(); ++it) {
                if (*it == act.rank) {
                    dealerStack.erase(std::next(it).base());
                    break;
                }
            }
            dealerUp = dealerStack.empty() ? bj::R_NONE : dealerStack.back();
        } else if (act.mode == "MY_HIT") {
            if (act.splitIdx >= 0 && act.splitIdx < static_cast<int>(splitHands.size())) {
                auto& sh = splitHands[act.splitIdx];
                if (sh.size() > 1) {
                    for (auto it = sh.rbegin(); it != sh.rend(); ++it) {
                        if (*it == act.rank) {
                            sh.erase(std::next(it).base());
                            break;
                        }
                    }
                }
            } else {
                for (auto it = myHits.rbegin(); it != myHits.rend(); ++it) {
                    if (*it == act.rank) {
                        myHits.erase(std::next(it).base());
                        break;
                    }
                }
            }
        } else if (act.mode == "DEALER_DRAW") {
            for (auto it = dealerDraws.rbegin(); it != dealerDraws.rend(); ++it) {
                if (*it == act.rank) {
                    dealerDraws.erase(std::next(it).base());
                    break;
                }
            }
        } else if (act.mode == "TABLE_HIT") {
            for (auto it = tableHits.rbegin(); it != tableHits.rend(); ++it) {
                if (*it == act.rank) {
                    tableHits.erase(std::next(it).base());
                    break;
                }
            }
        }
        return true;
    }
};

std::string buildTelemetryJson(const SessionState& st) {
    bj::Hand hand = st.activePlayerHand();
    bj::HandOptions opts{};
    opts.isSplitHand = st.splitActive;
    opts.isFreeHand = (st.splitActive && st.activeSplitIdx >= 0 &&
                       st.activeSplitIdx < static_cast<int>(st.splitHandIsFree.size()))
                          ? st.splitHandIsFree[st.activeSplitIdx]
                          : false;
    opts.splitOriginRank = st.splitOriginRank;
    opts.splitsUsed = st.splitsUsed;
    opts.riskAverse = st.riskAverse;
    opts.riskBetFraction = 0.0;  // engine fills actual Play-All betFraction

    bj::Telemetry t = st.engine.telemetry(hand, st.dealerUp, st.betting, opts, st.gridPreDeal);
    double effRiskFrac = std::max(0.0025, t.preRound.marginalRiskFrac);
    double effInsRiskFrac = std::max(0.0025, t.preRound.insuranceRiskFrac);
    bj::StrategyGrid grid = st.engine.strategyGrid(st.riskAverse, effRiskFrac, st.gridPreDeal, effInsRiskFrac);
    const bj::Rules& r = st.engine.rules();
    const double bankroll = st.betting.bankroll;

    std::string deckArr;
    for (int k = bj::R_ACE; k < bj::R_COUNT; ++k) {
        if (k > bj::R_ACE) deckArr += ",";
        deckArr += std::to_string(t.deck[k]);
    }

    std::string recent = "[";
    for (size_t i = 0; i < t.recentCards.size(); ++i) {
        if (i) recent += ",";
        recent += "\"" + jsonEscape(t.recentCards[i]) + "\"";
    }
    recent += "]";

    std::string splitHandsJson = "[";
    for (size_t i = 0; i < st.splitHands.size(); ++i) {
        if (i) splitHandsJson += ",";
        std::string lbl;
        for (size_t j = 0; j < st.splitHands[i].size(); ++j) {
            if (j) lbl += "+";
            lbl += bj::rankLabel(st.splitHands[i][j]);
        }
        auto sht = bj::handTotal(st.splitHands[i]);
        const bool isFree = (i < st.splitHandIsFree.size()) && st.splitHandIsFree[i];
        splitHandsJson += "{\"cards\":\"" + jsonEscape(lbl) + "\",\"total\":" +
                          std::to_string(sht.total) + ",\"soft\":" +
                          (sht.isSoft ? "true" : "false") + ",\"free\":" +
                          (isFree ? "true" : "false") + "}";
    }
    splitHandsJson += "]";

    std::string out;
    out.reserve(24576);
    out += "{\"rc\":" + std::to_string(t.runningCount);
    out += ",\"tc\":" + jsonNum(t.trueCount, 2);
    out += ",\"flooredTc\":" + std::to_string(t.flooredTrueCount);
    out += ",\"decksRemaining\":" + jsonNum(t.decksRemaining, 2);
    out += ",\"totalRemaining\":" + std::to_string(t.totalRemaining);
    out += ",\"penetrationPlayed\":" + jsonNum(t.penetrationPlayed * 100.0, 1);
    out += ",\"tenDensity\":" + jsonNum(t.tenDensity * 100.0, 2);
    out += ",\"aceDensity\":" + jsonNum(t.aceDensity * 100.0, 2);
    out += ",\"deck\":[" + deckArr + "]";

    out += ",\"ev\":{";
    out += "\"hit\":" + jsonNum(t.ev.hit);
    out += ",\"stand\":" + jsonNum(t.ev.stand);
    out += ",\"double\":" + jsonNum(t.ev.dbl);
    out += ",\"triple\":" + jsonNum(t.ev.triple);
    out += ",\"quadruple\":" + jsonNum(t.ev.quadruple);
    out += ",\"split\":" + jsonNum(t.ev.split);
    out += ",\"surrender\":" + jsonNum(t.ev.surrender);
    out += ",\"isFreeDouble\":" + std::string(t.ev.isFreeDouble ? "true" : "false");
    out += ",\"isFreeSplit\":" + std::string(t.ev.isFreeSplit ? "true" : "false");
    out += ",\"isFreeHand\":" + std::string(t.ev.isFreeHand ? "true" : "false");
    out += ",\"bonus21Active\":" + std::string(t.ev.bonus21Active ? "true" : "false");
    out += ",\"nextBustProb\":" + jsonNum(t.ev.nextBustProb, 4);
    out += ",\"nextBustDelta\":" + jsonNum(t.ev.nextBustDelta, 4);
    out += ",\"nextPatProb\":" + jsonNum(t.ev.nextPatProb, 4);
    out += ",\"nextPatDelta\":" + jsonNum(t.ev.nextPatDelta, 4);
    out += ",\"dealerHolePatProb\":" + jsonNum(t.ev.dealerHolePatProb, 4);
    out += ",\"dealerBustProb\":" + jsonNum(t.ev.dealerBustProb, 4);
    out += ",\"dealerPush22Prob\":" + jsonNum(t.ev.dealerPush22Prob, 4);
    out += "}";
    out += ",\"best\":\"" + std::string(bj::actionName(t.ev.best)) + "\"";
    out += ",\"bestEv\":" + jsonNum(t.ev.bestEv);
    out += ",\"evMaxBest\":\"" + std::string(bj::actionName(t.ev.evMaxBest)) + "\"";
    out += ",\"evMaxBestEv\":" + jsonNum(t.ev.evMaxBestEv);
    out += ",\"basicStrategy\":\"" + std::string(bj::actionName(t.ev.basicStrategy)) + "\"";
    out += ",\"isDeviation\":" + std::string(t.ev.isDeviation ? "true" : "false");
    out += ",\"isRiskAverseDeviation\":" + std::string(t.ev.isRiskAverseDeviation ? "true" : "false");
    out += ",\"deviationGain\":" + jsonNum(t.ev.deviationGain);
    out += ",\"deviationNote\":\"" + jsonEscape(t.ev.deviationNote) + "\"";

    out += ",\"insurance\":{";
    out += "\"available\":" + std::string(t.ev.insuranceAvailable ? "true" : "false");
    out += ",\"ev\":" + jsonNum(t.ev.insuranceEv);
    out += ",\"dealerBjProb\":" + jsonNum(t.ev.dealerBjProb);
    out += ",\"take\":" + std::string(t.ev.takeInsurance ? "true" : "false");
    out += ",\"evPositive\":" + std::string(t.ev.insuranceEvPositive ? "true" : "false");
    out += ",\"evenMoneyAvailable\":" + std::string(t.ev.evenMoneyAvailable ? "true" : "false");
    out += ",\"takeEvenMoney\":" + std::string(t.ev.takeEvenMoney ? "true" : "false");
    out += "}";

    out += ",\"preRound\":{";
    out += "\"edge\":" + jsonNum(t.preRound.edge);
    out += ",\"variance\":" + jsonNum(t.preRound.variance, 4);
    out += ",\"stdDev\":" + jsonNum(t.preRound.stdDev, 4);
    out += ",\"multiHandCov\":" + jsonNum(t.preRound.multiHandCov, 4);
    out += ",\"multiHandCorr\":" + jsonNum(t.preRound.multiHandCorr, 4);
    out += ",\"activePlayerSeats\":" + std::to_string(t.preRound.activePlayerSeats);
    out += ",\"activeOtherSeats\":" + std::to_string(t.preRound.activeOtherSeats);
    out += ",\"kellyBetUnits\":" + jsonNum(t.preRound.kellyBetUnits);
    out += ",\"kellyBetAmount\":" + jsonNum(t.preRound.kellyBetUnits * bankroll, 2);
    out += ",\"recommendedBet\":" + jsonNum(t.preRound.recommendedBet, 2);
    out += ",\"recommendedBetPerSeat\":" + jsonNum(t.preRound.recommendedBetPerSeat, 2);
    out += ",\"recommendedTotalBet\":" + jsonNum(t.preRound.recommendedTotalBet, 2);
    out += ",\"recommendedUnits\":" + jsonNum(t.preRound.recommendedUnits, 2);
    out += ",\"betFraction\":" + jsonNum(t.preRound.betFraction, 5);
    out += ",\"marginalRiskFrac\":" + jsonNum(t.preRound.marginalRiskFrac, 5);
    out += ",\"spread\":" + jsonNum(t.preRound.spread, 1);
    out += ",\"n0\":" + jsonNum(t.preRound.n0, 0);
    out += ",\"score\":" + jsonNum(t.preRound.score, 2);
    out += ",\"suggestedSeats\":" + std::to_string(t.preRound.suggestedSeats);
    out += ",\"multiHandGainPct\":" + jsonNum(t.preRound.multiHandGainPct, 4);
    out += ",\"seatHint\":\"" + jsonEscape(t.preRound.seatHint) + "\"";
    out += ",\"wongIn\":" + std::string(t.preRound.wongIn ? "true" : "false");
    out += ",\"shouldSkip\":" + std::string(t.preRound.shouldSkip ? "true" : "false");
    out += ",\"mustPlayAntiKick\":" + std::string(t.preRound.mustPlayAntiKick ? "true" : "false");
    out += ",\"wongOut\":" + std::string(t.preRound.wongOut ? "true" : "false");
    out += ",\"effectiveWongOutEdge\":" + jsonNum(t.preRound.effectiveWongOutEdge, 4);
    out += ",\"dynamicSpreadMax\":" + std::to_string(t.preRound.dynamicSpreadMax);
    out += ",\"dynamicSpreadActive\":" + std::string(t.preRound.dynamicSpreadActive ? "true" : "false");
    out += ",\"bustItRecBet\":" + jsonNum(t.preRound.bustItRecBet, 2);
    out += ",\"combinedRoundEv\":" + jsonNum(t.preRound.combinedRoundEv, 4);
    out += ",\"combinedRoundVar\":" + jsonNum(t.preRound.combinedRoundVar, 4);
    out += ",\"bustItOverrideSkip\":" + std::string(t.preRound.bustItOverrideSkip ? "true" : "false");
    out += ",\"consecSkips\":" + std::to_string(t.preRound.consecSkips);
    out += ",\"maxConsecSkips\":" + std::to_string(t.preRound.maxConsecSkips);
    out += ",\"effectiveRampSlope\":" + jsonNum(t.preRound.effectiveRampSlope, 1);
    out += ",\"rampMaxEdge\":" + jsonNum(t.preRound.rampMaxEdge, 5);
    out += ",\"betSignal\":\"" + jsonEscape(t.preRound.betSignal) + "\"";
    out += "}";

    out += ",\"playAll\":{";
    out += "\"profitable\":" + std::string(t.playAll.profitable ? "true" : "false");
    out += ",\"baseEdge\":" + jsonNum(t.playAll.baseEdge, 5);
    out += ",\"evPerHand\":" + jsonNum(t.playAll.evPerHand, 4);
    out += ",\"evPer100Hands\":" + jsonNum(t.playAll.evPer100Hands, 2);
    out += ",\"evPer100Played\":" + jsonNum(t.playAll.evPer100Played, 2);
    out += ",\"evPerShoe\":" + jsonNum(t.playAll.evPerShoe, 2);
    out += ",\"avgBet\":" + jsonNum(t.playAll.avgBet, 2);
    out += ",\"iba\":" + jsonNum(t.playAll.iba, 5);
    out += ",\"sdPerHand\":" + jsonNum(t.playAll.sdPerHand, 2);
    out += ",\"shoeN0\":" + jsonNum(t.playAll.shoeN0, 0);
    out += ",\"shoeScore\":" + jsonNum(t.playAll.shoeScore, 2);
    out += ",\"riskOfRuin\":" + jsonNum(t.playAll.riskOfRuin, 4);
    out += ",\"probDoubleBankroll\":" + jsonNum(t.playAll.probDoubleBankroll, 4);
    out += ",\"playRate\":" + jsonNum(t.playAll.playRate, 4);
    out += ",\"positiveCountFreq\":" + jsonNum(t.playAll.positiveCountFreq, 4);
    out += ",\"cardsPerRound\":" + jsonNum(t.playAll.cardsPerRound, 1);
    out += ",\"roundsPerShoe\":" + std::to_string(t.playAll.roundsPerShoe);
    out += ",\"playerSharePct\":" + jsonNum(t.playAll.playerSharePct, 4);
    out += ",\"multiHandCorr\":" + jsonNum(t.playAll.multiHandCorr, 4);
    out += ",\"minProfitableSpread\":" + std::to_string(t.playAll.minProfitableSpread);
    out += ",\"optimalRampSlope\":" + jsonNum(t.playAll.optimalRampSlope, 1);
    out += ",\"rampMaxEdge\":" + jsonNum(t.playAll.rampMaxEdge, 5);
    out += ",\"avgActiveSeats\":" + jsonNum(t.playAll.avgActiveSeats, 2);
    out += ",\"bustItFreq\":" + jsonNum(t.playAll.bustItFreq, 4);
    out += ",\"bustItEvPer100\":" + jsonNum(t.playAll.bustItEvPer100, 2);
    out += ",\"wongOutExitRate\":" + jsonNum(t.playAll.wongOutExitRate, 4);
    out += ",\"rampSummary\":\"" + jsonEscape(t.playAll.rampSummary) + "\"";
    out += ",\"verdict\":\"" + jsonEscape(t.playAll.verdict) + "\"";
    out += ",\"advice\":\"" + jsonEscape(t.playAll.advice) + "\"";
    out += "}";

    out += ",\"seats\":[";
    for (size_t i = 0; i < 7; ++i) {
        if (i) out += ",";
        out += std::to_string(st.seats[i]);
    }
    out += "]";

    out += ",\"sideBets\":{";
    out += "\"anyPair\":" + sideBetJson(t.sideBets.anyPair, bankroll);
    out += ",\"perfectPairs\":" + sideBetJson(t.sideBets.perfectPairs, bankroll);
    out += ",\"matchDealer\":" + sideBetJson(t.sideBets.matchDealer, bankroll);
    out += ",\"bustIt\":" + sideBetJson(t.sideBets.bustIt, bankroll);
    out += ",\"hot3\":" + sideBetJson(t.sideBets.hot3, bankroll);
    out += ",\"twentyOnePlus3\":" + sideBetJson(t.sideBets.twentyOnePlus3, bankroll);
    out += ",\"liveDealerBustProb\":" + jsonNum(t.sideBets.liveDealerBustProb);
    out += ",\"liveBustItEv\":" + jsonNum(t.sideBets.liveBustItEv);
    out += ",\"bustProbPush\":" + jsonNum(t.sideBets.bustProbPush, 5);
    out += ",\"bustProb3c\":" + jsonNum(t.sideBets.bustProb3c, 5);
    out += ",\"bustProb4c\":" + jsonNum(t.sideBets.bustProb4c, 5);
    out += ",\"bustProb5c\":" + jsonNum(t.sideBets.bustProb5c, 5);
    out += ",\"bustProb6c\":" + jsonNum(t.sideBets.bustProb6c, 5);
    out += ",\"bustProb7c\":" + jsonNum(t.sideBets.bustProb7c, 5);
    out += ",\"bustProb8Plus\":" + jsonNum(t.sideBets.bustProb8Plus, 5);
    out += ",\"bustProb6Plus\":" + jsonNum(t.sideBets.bustProb6Plus, 5);
    out += ",\"bustLowDensityDelta\":" + jsonNum(t.sideBets.bustLowDensityDelta, 4);
    out += ",\"hot3Prob19\":" + jsonNum(t.sideBets.hot3Prob19, 5);
    out += ",\"hot3Prob20\":" + jsonNum(t.sideBets.hot3Prob20, 5);
    out += ",\"hot3Prob19_20\":" + jsonNum(t.sideBets.hot3Prob19_20, 5);
    out += ",\"hot3Prob21Unsuited\":" + jsonNum(t.sideBets.hot3Prob21Unsuited, 5);
    out += ",\"hot3Prob21Suited\":" + jsonNum(t.sideBets.hot3Prob21Suited, 5);
    out += ",\"hot3Prob21\":" + jsonNum(t.sideBets.hot3Prob21, 5);
    out += ",\"hot3Prob777\":" + jsonNum(t.sideBets.hot3Prob777, 5);
    out += ",\"hot3FuelDensityDelta\":" + jsonNum(t.sideBets.hot3FuelDensityDelta, 4);
    out += ",\"pairProbSuited\":" + jsonNum(t.sideBets.pairProbSuited, 5);
    out += ",\"pairProbColored\":" + jsonNum(t.sideBets.pairProbColored, 5);
    out += ",\"pairProbMixed\":" + jsonNum(t.sideBets.pairProbMixed, 5);
    out += ",\"matchProbDblSuited\":" + jsonNum(t.sideBets.matchProbDblSuited, 5);
    out += ",\"matchProbSuitedNon\":" + jsonNum(t.sideBets.matchProbSuitedNon, 5);
    out += ",\"matchProbSuited\":" + jsonNum(t.sideBets.matchProbSuited, 5);
    out += ",\"matchProbDblNon\":" + jsonNum(t.sideBets.matchProbDblNon, 5);
    out += ",\"matchProbNonSuited\":" + jsonNum(t.sideBets.matchProbNonSuited, 5);
    out += ",\"p21Flush\":" + jsonNum(t.sideBets.p21Flush, 5);
    out += ",\"p21Straight\":" + jsonNum(t.sideBets.p21Straight, 5);
    out += ",\"p21Trips\":" + jsonNum(t.sideBets.p21Trips, 5);
    out += ",\"p21StraightFlush\":" + jsonNum(t.sideBets.p21StraightFlush, 5);
    out += ",\"p21SuitedTrips\":" + jsonNum(t.sideBets.p21SuitedTrips, 5);
    out += ",\"covPair21Plus3\":" + jsonNum(t.sideBets.covPair21Plus3, 4);
    out += ",\"covHot321Plus3\":" + jsonNum(t.sideBets.covHot321Plus3, 4);
    out += ",\"covPairHot3\":" + jsonNum(t.sideBets.covPairHot3, 4);
    out += ",\"bestId\":\"" + jsonEscape(t.sideBets.bestSideBetId) + "\"";
    out += ",\"bestName\":\"" + jsonEscape(t.sideBets.bestSideBetName) + "\"";
    out += ",\"bestEv\":" + jsonNum(t.sideBets.bestSideBetEv);
    out += ",\"bestKelly\":" + jsonNum(t.sideBets.bestSideBetKelly);
    out += ",\"bestKellyAmount\":" + jsonNum(t.sideBets.bestSideBetKelly * bankroll, 2);
    out += ",\"anyProfitable\":" + std::string(t.sideBets.anySideBetProfitable ? "true" : "false");
    out += ",\"anyRecommended\":" + std::string(t.sideBets.anyRecommended ? "true" : "false");
    out += ",\"overrideSkip\":" + std::string((t.sideBets.overrideSkip || t.preRound.bustItOverrideSkip) ? "true" : "false");
    out += ",\"totalRecommendedBet\":" + jsonNum(t.sideBets.totalRecommendedBet, 2);
    out += ",\"totalExpectedProfit\":" + jsonNum(t.sideBets.totalExpectedProfit, 4);
    out += ",\"combinedRoundEv\":" + jsonNum(t.sideBets.combinedRoundEv, 4);
    out += ",\"combinedRoundSd\":" + jsonNum(t.sideBets.combinedRoundSd, 3);
    out += ",\"jointLogGrowthGain\":" + jsonNum(t.sideBets.jointLogGrowthGain, 6);
    out += ",\"effectiveSbMin\":" + jsonNum(t.sideBets.effectiveSbMin, 2);
    out += ",\"effectiveSbMax\":" + jsonNum(t.sideBets.effectiveSbMax, 2);
    out += ",\"combinedEv\":" + jsonNum(t.sideBets.combinedRoundEv, 4);
    out += "}";

    out += ",\"kellyFraction\":" + jsonNum(st.betting.kellyFraction, 2);
    out += ",\"bankroll\":" + jsonNum(st.betting.bankroll, 2);
    out += ",\"minBet\":" + jsonNum(st.betting.minBet, 2);
    out += ",\"maxBet\":" + jsonNum(st.betting.maxBet, 2);
    out += ",\"sideBetMin\":" + jsonNum(st.betting.sideBetMin, 2);
    out += ",\"sideBetMax\":" + jsonNum(st.betting.sideBetMax, 2);
    out += ",\"penetration\":" + jsonNum(st.betting.penetration, 2);
    out += ",\"bettingMode\":\"" + std::string(bj::bettingModeName(st.betting.bettingMode)) + "\"";
    out += ",\"skipPolicy\":\"" + std::string(bj::skipPolicyName(st.betting.skipPolicy)) + "\"";
    out += ",\"chipStep\":" + jsonNum(st.betting.chipStep, 2);
    out += ",\"wongOutEdge\":" + jsonNum(st.betting.wongOutEdge, 4);
    out += ",\"wongOutAdaptive\":" + std::string(st.betting.wongOutAdaptive ? "true" : "false");
    out += ",\"dynamicSpreadMax\":" + std::to_string(st.betting.dynamicSpreadMax);
    out += ",\"combineBustIt\":" + std::string(st.betting.combineBustIt ? "true" : "false");
    out += ",\"consecSkips\":" + std::to_string(st.betting.consecSkips);
    out += ",\"riskAverse\":" + std::string(st.riskAverse ? "true" : "false");
    out += ",\"gridPreDeal\":" + std::string(st.gridPreDeal ? "true" : "false");

    out += ",\"rules\":{";
    out += "\"preset\":\"" + std::string(bj::presetName(r.preset)) + "\"";
    out += ",\"decks\":" + std::to_string(r.decks);
    out += ",\"h17\":" + std::string(r.dealerHitsSoft17 ? "true" : "false");
    out += ",\"das\":" + std::string(r.doubleAfterSplit ? "true" : "false");
    out += ",\"enhc\":" + std::string(r.europeanNoHoleCard ? "true" : "false");
    out += ",\"lateSurrender\":" + std::string(r.lateSurrender ? "true" : "false");
    out += ",\"blackjackPayout\":" + jsonNum(r.blackjackPayout, 2);
    out += ",\"sixCardCharlie\":" + std::string(r.sixCardCharlie ? "true" : "false");
    out += ",\"maxSplits\":" + std::to_string(r.maxSplits);
    out += ",\"hitSplitAces\":" + std::string(r.hitSplitAces ? "true" : "false");
    out += ",\"resplitAces\":" + std::string(r.resplitAces ? "true" : "false");
    out += ",\"noNinesAndTens\":" + std::string(r.noNinesAndTens ? "true" : "false");
    out += ",\"noTens\":" + std::string(r.noTens ? "true" : "false");
    out += ",\"tripleQuadruple\":" + std::string(r.tripleQuadruple ? "true" : "false");
    out += ",\"dealerPush22\":" + std::string(r.dealerPush22 ? "true" : "false");
    out += ",\"freeDouble\":" + std::string(r.freeDouble9_10_11 ? "true" : "false");
    out += ",\"restrictPaidDouble\":" + std::string(r.freeBetRestrictPaidDbl ? "true" : "false");
    out += ",\"freeSplit\":" + std::string(r.freeSplitNoTens ? "true" : "false");
    out += ",\"restrictSplitTens\":" + std::string(r.freeBetRestrictSplitTens ? "true" : "false");
    out += ",\"player21AlwaysWins\":" + std::string(r.player21AlwaysWins ? "true" : "false");
    out += ",\"doubleOnAnyCards\":" + std::string(r.doubleOnAnyCards ? "true" : "false");
    out += ",\"funFunBonuses\":" + std::string(r.funFunBonuses ? "true" : "false");
    out += "}";

    out += ",\"split\":{";
    out += "\"active\":" + std::string(st.splitActive ? "true" : "false");
    out += ",\"activeIdx\":" + std::to_string(st.activeSplitIdx);
    out += ",\"canSplit\":" + std::string(
        bj::isPair(hand) && (st.splitsUsed < r.maxSplits) &&
        (!st.splitActive || bj::cardVal(hand[0]) != 1 || r.resplitAces) &&
        !(bj::cardVal(hand[0]) == 10 && r.freeSplitNoTens && r.freeBetRestrictSplitTens)
        ? "true" : "false");
    out += ",\"hands\":" + splitHandsJson;
    out += "}";

    out += ",\"handTotal\":" + std::to_string(t.handTotal);
    out += ",\"handSoft\":" + std::string(t.handSoft ? "true" : "false");
    out += ",\"charlie\":" + std::string(t.charlie ? "true" : "false");
    out += ",\"playerHand\":\"" + jsonEscape(t.playerHand) + "\"";
    out += ",\"dealerUp\":\"" + jsonEscape(t.dealerUp) + "\"";
    out += ",\"sharedCount\":" + std::to_string(st.sharedHand.size());
    out += ",\"myHitCount\":" + std::to_string(st.myHits.size());
    out += ",\"grid\":{";
    out += "\"insuranceEv\":" + jsonNum(grid.insuranceEv);
    out += ",\"dealerBjProb\":" + jsonNum(grid.dealerBjProb);
    out += ",\"insuranceTens\":" + std::to_string(grid.insuranceTens);
    out += ",\"insuranceDenom\":" + std::to_string(grid.insuranceDenom);
    out += ",\"insuranceMargin\":" + std::to_string(grid.insuranceMargin);
    out += ",\"takeInsurance\":" + std::string(grid.takeInsurance ? "true" : "false");
    out += ",\"takeEvenMoney\":" + std::string(grid.takeEvenMoney ? "true" : "false");
    out += ",\"evenMoneyRaOverride\":" + std::string(grid.evenMoneyRaOverride ? "true" : "false");
    out += ",\"insEv0Tens\":" + jsonNum(grid.insEv0Tens);
    out += ",\"insEv1Ten\":" + jsonNum(grid.insEv1Ten);
    out += ",\"insEv2Tens\":" + jsonNum(grid.insEv2Tens);
    out += ",\"insCondSplit\":" + std::string(grid.insCondSplit ? "true" : "false");
    out += ",\"preDeal\":" + std::string(grid.preDealMode ? "true" : "false");
    out += ",\"deviationCount\":" + std::to_string(grid.deviationCount);
    out += ",\"charlieDeviationCount\":" + std::to_string(grid.charlieDeviationCount);
    out += ",\"cdSplitDeviationCount\":" + std::to_string(grid.cdSplitDeviationCount);
    out += ",\"freeHandDeviationCount\":" + std::to_string(grid.freeHandDeviationCount);
    out += ",\"bonus21DeviationCount\":" + std::to_string(grid.bonus21DeviationCount);
    out += ",\"activeDeviations\":" + activeDevsJson(grid.activeDeviations);
    out += ",\"hard\":" + gridRowsJson(grid.hard);
    out += ",\"soft\":" + gridRowsJson(grid.soft);
    out += ",\"pairs\":" + gridRowsJson(grid.pairs);
    out += ",\"charlie\":" + gridRowsJson(grid.charlie);
    out += ",\"freeHand\":" + gridRowsJson(grid.freeHand);
    out += ",\"bonus21\":" + gridRowsJson(grid.bonus21);
    out += "}";
    out += ",\"suits\":{";
    out += "\"active\":" + std::string(t.suits.active ? "true" : "false");
    out += ",\"scannedCount\":" + std::to_string(t.suits.scannedCount);
    out += ",\"pairedCount\":" + std::to_string(t.suits.pairedCount);
    out += ",\"independentCount\":" + std::to_string(t.suits.independentCount);
    out += ",\"remaining\":{";
    out += "\"S\":" + jsonNum(t.suits.remaining[0], 1);
    out += ",\"C\":" + jsonNum(t.suits.remaining[1], 1);
    out += ",\"H\":" + jsonNum(t.suits.remaining[2], 1);
    out += ",\"D\":" + jsonNum(t.suits.remaining[3], 1);
    out += "}";
    out += ",\"dealtExact\":{";
    out += "\"S\":" + std::to_string(t.suits.dealtExact[0]);
    out += ",\"C\":" + std::to_string(t.suits.dealtExact[1]);
    out += ",\"H\":" + std::to_string(t.suits.dealtExact[2]);
    out += ",\"D\":" + std::to_string(t.suits.dealtExact[3]);
    out += "}";
    out += ",\"dealtColorOnly\":{";
    out += "\"B\":" + std::to_string(t.suits.dealtBlackOnly);
    out += ",\"R\":" + std::to_string(t.suits.dealtRedOnly);
    out += "}";
    out += ",\"dominantSuit\":\"" + jsonEscape(t.suits.dominantSuit) + "\"";
    out += ",\"dominantDeltaPct\":" + jsonNum(t.suits.dominantDeltaPct * 100.0, 2);
    out += ",\"pFlush3\":" + jsonNum(t.suits.pFlush3, 5);
    out += ",\"rankRemaining\":[";
    for (int r = 0; r < bj::R_COUNT; ++r) {
        if (r > 0) out += ",";
        out += "[" + jsonNum(t.suits.rankRemaining[r][0], 2) + ","
                   + jsonNum(t.suits.rankRemaining[r][1], 2) + ","
                   + jsonNum(t.suits.rankRemaining[r][2], 2) + ","
                   + jsonNum(t.suits.rankRemaining[r][3], 2) + "]";
    }
    out += "]";
    out += ",\"rankExact\":[";
    for (int r = 0; r < bj::R_COUNT; ++r) {
        if (r > 0) out += ",";
        out += (t.suits.rankExact[r] ? "true" : "false");
    }
    out += "]";
    out += "}";
    out += ",\"initialDeal\":{";
    out += "\"applicable\":" + std::string(t.initialDeal.applicable ? "true" : "false");
    out += ",\"valid\":" + std::string(t.initialDeal.valid ? "true" : "false");
    out += ",\"hasTwoCard\":" + std::string(t.initialDeal.hasTwoCard ? "true" : "false");
    out += ",\"totalRemaining\":" + std::to_string(t.initialDeal.totalRemaining);
    out += ",\"uniform\":" + std::string(t.initialDeal.uniform ? "true" : "false");
    out += ",\"ranks\":" + rankForecastListJson(t.initialDeal.ranks);
    out += ",\"hottest\":" + rankForecastListJson(t.initialDeal.hottest);
    out += ",\"coldest\":" + rankForecastListJson(t.initialDeal.coldest);
    out += ",\"drawLow\":" + dealBucketJson(t.initialDeal.drawLow);
    out += ",\"drawMid\":" + dealBucketJson(t.initialDeal.drawMid);
    out += ",\"drawHigh\":" + dealBucketJson(t.initialDeal.drawHigh);
    out += ",\"playerBj\":" + dealBucketJson(t.initialDeal.playerBj);
    out += ",\"playerHard20\":" + dealBucketJson(t.initialDeal.playerHard20);
    out += ",\"playerPat17_19\":" + dealBucketJson(t.initialDeal.playerPat17_19);
    out += ",\"playerDouble9_11\":" + dealBucketJson(t.initialDeal.playerDouble9_11);
    out += ",\"playerStiff12_16\":" + dealBucketJson(t.initialDeal.playerStiff12_16);
    out += ",\"playerLow4_8\":" + dealBucketJson(t.initialDeal.playerLow4_8);
    out += ",\"playerSoft12_20\":" + dealBucketJson(t.initialDeal.playerSoft12_20);
    out += ",\"playerRankPair\":" + dealBucketJson(t.initialDeal.playerRankPair);
    out += ",\"playerSplitPair\":" + dealBucketJson(t.initialDeal.playerSplitPair);
    out += ",\"playerFreeSplitPair\":" + dealBucketJson(t.initialDeal.playerFreeSplitPair);
    out += ",\"dealerWeak2_6\":" + dealBucketJson(t.initialDeal.dealerWeak2_6);
    out += ",\"dealerMid7_9\":" + dealBucketJson(t.initialDeal.dealerMid7_9);
    out += ",\"dealerTen\":" + dealBucketJson(t.initialDeal.dealerTen);
    out += ",\"dealerAce\":" + dealBucketJson(t.initialDeal.dealerAce);
    out += ",\"dealerStrong10A\":" + dealBucketJson(t.initialDeal.dealerStrong10A);
    out += ",\"dealerBj\":" + dealBucketJson(t.initialDeal.dealerBj);
    out += "}";
    out += ",\"dealerHole\":{";
    out += "\"valid\":" + std::string(t.dealerHole.valid ? "true" : "false");
    out += ",\"preDeal\":" + std::string(t.dealerHole.preDealMode ? "true" : "false");
    out += ",\"americanPeek\":" + std::string(t.dealerHole.americanPeek ? "true" : "false");
    out += ",\"dealerPush22\":" + std::string(t.dealerHole.dealerPush22 ? "true" : "false");
    out += ",\"h17\":" + std::string(t.dealerHole.h17 ? "true" : "false");
    out += ",\"activeUpCol\":" + std::to_string(t.dealerHole.activeUpCol);
    out += ",\"unconditional\":" + dealerHoleViewJson(t.dealerHole.unconditional);
    out += ",\"byUpCard\":[";
    for (size_t col = 0; col < 10; ++col) {
        if (col) out += ",";
        out += dealerHoleViewJson(t.dealerHole.byUpCard[col]);
    }
    out += "]}";
    out += ",\"lastActionSeq\":" + std::to_string(st.lastActionSeq);
    out += ",\"recentCards\":" + recent;
    out += ",\"dealerDraws\":" + rankListJson(st.dealerDraws, 12);
    out += ",\"tableHits\":" + rankListJson(st.tableHits, 12);
    out += "}";
    return out;
}

namespace fs = std::filesystem;

bool isValidScannerModel(const std::string& m) {
    return m == "infinite" || m == "classic";
}

bool isValidSafeFilename(const std::string& s) {
    if (s.empty() || s.size() > 96 || s[0] == '.') return false;
    if (s.find("..") != std::string::npos) return false;
    for (char c : s) {
        bool ok = (c >= 'a' && c <= 'z') ||
                  (c >= 'A' && c <= 'Z') ||
                  (c >= '0' && c <= '9') ||
                  c == '_' || c == '-' || c == '.';
        if (!ok) return false;
    }
    return true;
}

bool isValidProfileId(const std::string& s) {
    if (s.empty() || s.size() > 64) return false;
    if (s[0] == '.' || s[0] == '_') return false;
    for (char c : s) {
        bool ok = (c >= 'a' && c <= 'z') ||
                  (c >= 'A' && c <= 'Z') ||
                  (c >= '0' && c <= '9') ||
                  c == '_' || c == '-';
        if (!ok) return false;
    }
    return true;
}

fs::path scannerModelDir(const std::string& model) {
    return fs::path("./data/scanner") / model;
}

bool ensureScannerDirs(const std::string& model) {
    std::error_code ec;
    fs::path base = scannerModelDir(model);
    fs::create_directories(base / "patches", ec);
    if (ec) return false;
    fs::create_directories(base / "clips", ec);
    return !ec;
}

bool readFileBytes(const fs::path& p, std::string& out) {
    std::ifstream ifs(p, std::ios::binary);
    if (!ifs) return false;
    std::ostringstream oss;
    oss << ifs.rdbuf();
    out = oss.str();
    return ifs.good() || ifs.eof();
}

bool writeFileBytes(const fs::path& p, const std::string& data) {
    std::error_code ec;
    fs::create_directories(p.parent_path(), ec);
    if (ec) return false;
    std::ofstream ofs(p, std::ios::binary | std::ios::trunc);
    if (!ofs) return false;
    ofs.write(data.data(), static_cast<std::streamsize>(data.size()));
    ofs.flush();
    return ofs.good();
}

std::string readActiveProfileId(const std::string& model) {
    std::string content;
    if (!readFileBytes(scannerModelDir(model) / "profiles" / "_active.json", content)) {
        return "";
    }
    std::string activeId;
    if (!jsonGetString(content, "activeProfileId", activeId) || !isValidProfileId(activeId)) {
        return "";
    }
    std::error_code ec;
    if (!fs::is_regular_file(scannerModelDir(model) / "profiles" / (activeId + ".json"), ec)) {
        return "";
    }
    return activeId;
}

bool writeActiveProfileId(const std::string& model, const std::string& activeId) {
    std::string body = activeId.empty()
        ? R"({"activeProfileId":null})"
        : ("{\"activeProfileId\":\"" + jsonEscape(activeId) + "\"}");
    return writeFileBytes(scannerModelDir(model) / "profiles" / "_active.json", body);
}

std::string buildScannerModelSummaryJson(const std::string& model) {
    ensureScannerDirs(model);
    fs::path base = scannerModelDir(model);
    std::error_code ec;
    bool hasConfig = fs::is_regular_file(base / "config.json", ec);
    bool hasDataset = fs::is_regular_file(base / "dataset.json", ec);
    bool hasModel = fs::is_regular_file(base / "model.json", ec);
    uintmax_t modelBytes = hasModel ? fs::file_size(base / "model.json", ec) : 0;
    if (ec) modelBytes = 0;

    long long modelMtime = 0;
    if (hasModel) {
        auto ftime = fs::last_write_time(base / "model.json", ec);
        if (!ec) {
            auto sctp = std::chrono::time_point_cast<std::chrono::seconds>(
                ftime - fs::file_time_type::clock::now() + std::chrono::system_clock::now());
            modelMtime = static_cast<long long>(sctp.time_since_epoch().count());
        }
    }

    size_t patchCount = 0;
    if (fs::is_directory(base / "patches", ec)) {
        for (const auto& entry : fs::directory_iterator(base / "patches", ec)) {
            if (entry.is_regular_file(ec)) ++patchCount;
        }
    }

    size_t clipCount = 0;
    if (fs::is_directory(base / "clips", ec)) {
        for (const auto& entry : fs::directory_iterator(base / "clips", ec)) {
            if (entry.is_regular_file(ec) && entry.path().extension() == ".json") ++clipCount;
        }
    }

    size_t inboxCount = 0;
    if (fs::is_regular_file(base / "inbox.jsonl", ec)) {
        std::ifstream ifs(base / "inbox.jsonl");
        std::string line;
        while (std::getline(ifs, line)) {
            if (!line.empty()) ++inboxCount;
        }
    }

    size_t profileCount = 0;
    if (fs::is_directory(base / "profiles", ec)) {
        for (const auto& entry : fs::directory_iterator(base / "profiles", ec)) {
            if (!entry.is_regular_file(ec)) continue;
            if (entry.path().extension() != ".json") continue;
            std::string stem = entry.path().stem().string();
            if (isValidProfileId(stem)) ++profileCount;
        }
    }

    bool hasOnnx = fs::is_regular_file(base / "onnx" / "model.onnx", ec);
    uintmax_t onnxBytes = hasOnnx ? fs::file_size(base / "onnx" / "model.onnx", ec) : 0;
    if (ec) onnxBytes = 0;
    long long onnxMtime = 0;
    if (hasOnnx) {
        auto ftime = fs::last_write_time(base / "onnx" / "model.onnx", ec);
        if (!ec) {
            auto sctp = std::chrono::time_point_cast<std::chrono::seconds>(
                ftime - fs::file_time_type::clock::now() + std::chrono::system_clock::now());
            onnxMtime = static_cast<long long>(sctp.time_since_epoch().count());
        }
    }
    size_t yoloFrameCount = 0;
    if (fs::is_directory(base / "yolo_frames", ec)) {
        for (const auto& entry : fs::directory_iterator(base / "yolo_frames", ec)) {
            if (!entry.is_regular_file(ec)) continue;
            auto ext = entry.path().extension();
            if (ext == ".png" || ext == ".jpg") ++yoloFrameCount;
        }
    }

    std::string out = "{";
    out += "\"model\":\"" + jsonEscape(model) + "\"";
    out += ",\"hasConfig\":" + std::string(hasConfig ? "true" : "false");
    out += ",\"hasDataset\":" + std::string(hasDataset ? "true" : "false");
    out += ",\"hasModel\":" + std::string(hasModel ? "true" : "false");
    out += ",\"modelBytes\":" + std::to_string(modelBytes);
    out += ",\"modelMtime\":" + std::to_string(modelMtime);
    out += ",\"patchCount\":" + std::to_string(patchCount);
    out += ",\"clipCount\":" + std::to_string(clipCount);
    out += ",\"inboxCount\":" + std::to_string(inboxCount);
    out += ",\"profileCount\":" + std::to_string(profileCount);
    out += ",\"hasOnnx\":" + std::string(hasOnnx ? "true" : "false");
    out += ",\"onnxBytes\":" + std::to_string(onnxBytes);
    out += ",\"onnxMtime\":" + std::to_string(onnxMtime);
    out += ",\"yoloFrameCount\":" + std::to_string(yoloFrameCount);
    out += "}";
    return out;
}

}  // namespace

int main(int argc, char** argv) {
    int port = 8080;
    if (argc > 1) {
        try { port = std::stoi(argv[1]); } catch (...) {}
    }

    httplib::Server server;
    server.set_payload_max_length(64 * 1024 * 1024); // Allow uploading ONNX models up to 64 MB
    server.set_file_extension_and_mimetype_mapping("wasm", "application/wasm");
    server.set_file_extension_and_mimetype_mapping("mjs", "text/javascript");
    server.set_file_extension_and_mimetype_mapping("onnx", "application/octet-stream");
    server.set_base_dir("./static");

    auto state = std::make_shared<SessionState>();
    std::mutex stateMutex;

    server.set_error_handler([](const httplib::Request&, httplib::Response& res) {
        if (res.body.empty()) {
            res.set_content(R"({"error":"not found"})", "application/json");
            if (res.status < 400) res.status = 404;
        }
    });

    server.WebSocket("/ws", [state, &stateMutex](const httplib::Request&,
                                                 httplib::ws::WebSocket& ws) {
        std::string msg;
        while (ws.read(msg)) {
            std::lock_guard<std::mutex> lock(stateMutex);

            std::string type;
            jsonGetString(msg, "type", type);

            if (type == "card_input") {
                std::string value, mode, suitStr;
                int clientId = 0;
                jsonGetString(msg, "value", value);
                jsonGetString(msg, "mode", mode);
                jsonGetString(msg, "suit", suitStr);
                jsonGetInt(msg, "clientId", clientId);
                bj::Rank r = labelToRank(value);
                bj::SuitObs sObs = bj::parseSuitObs(suitStr);
                if (r != bj::R_NONE && state->engine.recordCard(r, sObs)) {
                    bj::SuitObs effSuit = state->engine.lastEffectiveCardSuit();
                    int sIdx = -1;
                    if (mode == "SHARED") {
                        state->sharedHand.push_back(r);
                    } else if (mode == "DEALER") {
                        state->dealerUp = r;
                        state->dealerStack.push_back(r);
                    } else if (mode == "MY_HIT") {
                        if (state->splitActive && state->activeSplitIdx >= 0 &&
                            state->activeSplitIdx < static_cast<int>(state->splitHands.size())) {
                            state->splitHands[state->activeSplitIdx].push_back(r);
                            sIdx = state->activeSplitIdx;
                        } else {
                            state->myHits.push_back(r);
                        }
                    } else if (mode == "DEALER_DRAW") {
                        state->dealerDraws.push_back(r);
                    } else if (mode == "TABLE_HIT") {
                        state->tableHits.push_back(r);
                    }
                    int seq = state->nextActionSeq++;
                    state->lastActionSeq = seq;
                    state->actionLog.push_back({seq, mode, r, effSuit, sIdx, clientId});
                }
            } else if (type == "replace_card") {
                int clientId = 0;
                std::string value, suitStr;
                jsonGetInt(msg, "clientId", clientId);
                jsonGetString(msg, "value", value);
                jsonGetString(msg, "suit", suitStr);
                bj::Rank newR = labelToRank(value);
                bj::SuitObs newS = bj::parseSuitObs(suitStr);
                if (clientId > 0 && newR != bj::R_NONE) {
                    for (int i = static_cast<int>(state->actionLog.size()) - 1; i >= 0; --i) {
                        auto& act = state->actionLog[i];
                        if (act.clientId != clientId) continue;
                        if (act.rank == newR) {
                            if (newS != bj::SuitObs::Unknown && newS != act.suit) {
                                act.suit = state->engine.upgradeCardSuit(act.rank, act.suit, newS);
                            }
                        } else {
                            std::string origMode = act.mode;
                            int origSplitIdx = act.splitIdx;
                            state->removeAction(static_cast<size_t>(i));
                            if (state->engine.recordCard(newR, newS)) {
                                bj::SuitObs effSuit = state->engine.lastEffectiveCardSuit();
                                int sIdx = -1;
                                if (origMode == "SHARED") {
                                    state->sharedHand.push_back(newR);
                                } else if (origMode == "DEALER") {
                                    state->dealerUp = newR;
                                    state->dealerStack.push_back(newR);
                                } else if (origMode == "MY_HIT") {
                                    if (state->splitActive && origSplitIdx >= 0 &&
                                        origSplitIdx < static_cast<int>(state->splitHands.size())) {
                                        state->splitHands[origSplitIdx].push_back(newR);
                                        sIdx = origSplitIdx;
                                    } else {
                                        state->myHits.push_back(newR);
                                    }
                                } else if (origMode == "DEALER_DRAW") {
                                    state->dealerDraws.push_back(newR);
                                } else if (origMode == "TABLE_HIT") {
                                    state->tableHits.push_back(newR);
                                }
                                int seq = state->nextActionSeq++;
                                state->lastActionSeq = seq;
                                state->actionLog.push_back({seq, origMode, newR, effSuit, sIdx, clientId});
                            }
                        }
                        break;
                    }
                }
            } else if (type == "bind_suit") {
                std::string suitStr;
                int seq = 0;
                jsonGetString(msg, "suit", suitStr);
                jsonGetInt(msg, "seq", seq);
                bj::SuitObs newSuit = bj::parseSuitObs(suitStr);
                if (newSuit != bj::SuitObs::Unknown) {
                    for (int i = static_cast<int>(state->actionLog.size()) - 1; i >= 0; --i) {
                        auto& act = state->actionLog[i];
                        if ((seq > 0 && act.seq == seq) ||
                            (seq <= 0 && act.suit == bj::SuitObs::Unknown)) {
                            act.suit = state->engine.upgradeCardSuit(act.rank, act.suit, newSuit);
                            break;
                        }
                    }
                }
            } else if (type == "suit_scan") {
                std::string suitStr;
                jsonGetString(msg, "suit", suitStr);
                bj::SuitObs sObs = bj::parseSuitObs(suitStr);
                state->engine.recordIndependentSuit(sObs);
            } else if (type == "suit_upgrade") {
                std::string fromStr, toStr;
                jsonGetString(msg, "from", fromStr);
                jsonGetString(msg, "to", toStr);
                bj::SuitObs fromObs = bj::parseSuitObs(fromStr);
                bj::SuitObs toObs = bj::parseSuitObs(toStr);
                if (fromObs != bj::SuitObs::Unknown && toObs != bj::SuitObs::Unknown && fromObs != toObs) {
                    if (state->engine.adjustIndependentSuit(fromObs, -1)) {
                        state->engine.recordIndependentSuit(toObs);
                    }
                }
            } else if (type == "suit_undo") {
                state->engine.undoIndependentSuit();
            } else if (type == "suit_adjust") {
                std::string suitStr;
                int delta = 0;
                jsonGetString(msg, "suit", suitStr);
                if (jsonGetInt(msg, "delta", delta) && delta != 0) {
                    state->engine.adjustIndependentSuit(bj::parseSuitObs(suitStr), std::clamp(delta, -8, 8));
                }
            } else if (type == "suit_reset") {
                state->engine.resetSuits();
                for (auto& act : state->actionLog) {
                    act.suit = bj::SuitObs::Unknown;
                }
            } else if (type == "undo") {
                std::string mode;
                int clientId = 0, targetSeq = 0;
                jsonGetString(msg, "mode", mode);
                jsonGetInt(msg, "clientId", clientId);
                jsonGetInt(msg, "seq", targetSeq);
                if (clientId > 0) {
                    for (int i = static_cast<int>(state->actionLog.size()) - 1; i >= 0; --i) {
                        if (state->actionLog[i].clientId == clientId) {
                            state->removeAction(static_cast<size_t>(i));
                            break;
                        }
                    }
                } else if (targetSeq > 0) {
                    for (int i = static_cast<int>(state->actionLog.size()) - 1; i >= 0; --i) {
                        if (state->actionLog[i].seq == targetSeq) {
                            state->removeAction(static_cast<size_t>(i));
                            break;
                        }
                    }
                } else if (mode.empty()) {
                    if (!state->actionLog.empty()) {
                        state->removeAction(state->actionLog.size() - 1);
                    }
                } else {
                    for (int i = static_cast<int>(state->actionLog.size()) - 1; i >= 0; --i) {
                        const auto& act = state->actionLog[i];
                        if (act.mode != mode) continue;
                        if (mode == "MY_HIT" && state->splitActive &&
                            act.splitIdx != state->activeSplitIdx) {
                            continue;
                        }
                        state->removeAction(static_cast<size_t>(i));
                        break;
                    }
                }
            } else if (type == "split_hand") {
                bj::Hand hand = state->activePlayerHand();
                const bj::Rules& rules = state->engine.rules();
                bool allowed = bj::isPair(hand) && (state->splitsUsed < rules.maxSplits) &&
                               (!state->splitActive || bj::cardVal(hand[0]) != 1 || rules.resplitAces) &&
                               !(bj::cardVal(hand[0]) == 10 && rules.freeSplitNoTens && rules.freeBetRestrictSplitTens);
                if (allowed) {
                    const bool freeSpl = rules.freeSplitNoTens && (bj::cardVal(hand[0]) != 10);
                    if (!state->splitActive) {
                        state->splitActive = true;
                        state->splitOriginRank = hand[0];
                        state->splitsUsed = 1;
                        state->splitHands.clear();
                        state->splitHands.push_back({hand[0]});
                        state->splitHands.push_back({hand[1]});
                        state->splitHandIsFree = {false, freeSpl};
                        state->activeSplitIdx = 0;
                    } else {
                        bj::Rank r0 = hand[0];
                        bj::Rank r1 = hand[1];
                        const bool wasFree = (state->activeSplitIdx >= 0 &&
                                              state->activeSplitIdx < static_cast<int>(state->splitHandIsFree.size()))
                                                 ? state->splitHandIsFree[state->activeSplitIdx]
                                                 : false;
                        state->splitHands[state->activeSplitIdx] = {r0};
                        state->splitHands.insert(state->splitHands.begin() + state->activeSplitIdx + 1, {r1});
                        if (state->splitHandIsFree.size() < state->splitHands.size() - 1) {
                            state->splitHandIsFree.resize(state->splitHands.size() - 1, false);
                        }
                        state->splitHandIsFree.insert(
                            state->splitHandIsFree.begin() + state->activeSplitIdx + 1,
                            wasFree || freeSpl);
                        state->splitsUsed++;
                    }
                }
            } else if (type == "split_select") {
                int idx = 0;
                if (jsonGetInt(msg, "index", idx) &&
                    idx >= 0 && idx < static_cast<int>(state->splitHands.size())) {
                    state->activeSplitIdx = idx;
                }
            } else if (type == "split_cancel") {
                if (state->splitActive && state->splitsUsed == 1 &&
                    state->splitHands.size() == 2 &&
                    state->splitHands[0].size() == 1 &&
                    state->splitHands[1].size() == 1) {
                    state->splitActive = false;
                    state->splitHands.clear();
                    state->splitHandIsFree.clear();
                    state->activeSplitIdx = 0;
                    state->splitsUsed = 0;
                    state->splitOriginRank = bj::R_NONE;
                }
            } else if (type == "preset") {
                std::string name;
                jsonGetString(msg, "name", name);
                bj::Rules next = bj::Rules::infinitePreset();
                if (name == "classic") next = bj::Rules::classicPreset(false, 1);
                else if (name == "power") next = bj::Rules::powerPreset();
                else if (name == "freebet") next = bj::Rules::freeBetPreset(true);
                else if (name == "funfun21") next = bj::Rules::funFun21Preset();
                state->betting.penetration = bj::defaultPenetrationForPreset(next.preset);
                if (state->engine.setRules(next)) {
                    state->clearRoundHands(false);
                    state->tableHits.clear();
                    state->actionLog.clear();
                    state->betting.consecSkips = 0;
                }
                state->syncSeatsToBetting();
            } else if (type == "seats") {
                std::string seatStr;
                if (jsonGetString(msg, "state", seatStr) && seatStr.size() == 7) {
                    for (size_t i = 0; i < 7; ++i) {
                        char ch = seatStr[i];
                        state->seats[i] = (ch == '1') ? 1 : ((ch == '2') ? 2 : 0);
                    }
                    state->syncSeatsToBetting();
                }
            } else if (type == "grid_mode") {
                bool preDeal = false;
                if (jsonGetBool(msg, "preDeal", preDeal)) {
                    state->gridPreDeal = preDeal;
                }
            } else if (type == "settings") {
                bj::Rules rules = state->engine.rules();
                std::string preset;
                if (jsonGetString(msg, "preset", preset)) {
                    if (preset == "classic") rules.preset = bj::TablePreset::Classic;
                    else if (preset == "power") rules.preset = bj::TablePreset::Power;
                    else if (preset == "freebet") rules.preset = bj::TablePreset::FreeBet;
                    else if (preset == "funfun21") rules.preset = bj::TablePreset::FunFun21;
                    else rules.preset = bj::TablePreset::Infinite;
                }
                int decks = rules.decks;
                if (jsonGetInt(msg, "decks", decks)) {
                    rules.decks = std::clamp(decks, 1, 8);
                }
                bool b;
                if (jsonGetBool(msg, "h17", b)) rules.dealerHitsSoft17 = b;
                if (jsonGetBool(msg, "das", b)) rules.doubleAfterSplit = b;
                if (jsonGetBool(msg, "enhc", b)) rules.europeanNoHoleCard = b;
                if (jsonGetBool(msg, "lateSurrender", b)) rules.lateSurrender = b;
                if (jsonGetBool(msg, "sixCardCharlie", b)) rules.sixCardCharlie = b;
                if (jsonGetBool(msg, "hitSplitAces", b)) rules.hitSplitAces = b;
                if (jsonGetBool(msg, "resplitAces", b)) rules.resplitAces = b;
                if (jsonGetBool(msg, "noNinesAndTens", b)) rules.noNinesAndTens = b;
                if (jsonGetBool(msg, "noTens", b)) rules.noTens = b;
                if (rules.noNinesAndTens && rules.noTens) rules.noTens = false;
                if (jsonGetBool(msg, "tripleQuadruple", b)) rules.tripleQuadruple = b;
                if (jsonGetBool(msg, "dealerPush22", b)) rules.dealerPush22 = b;
                if (jsonGetBool(msg, "freeDouble", b)) rules.freeDouble9_10_11 = b;
                if (jsonGetBool(msg, "restrictPaidDouble", b)) rules.freeBetRestrictPaidDbl = b;
                if (jsonGetBool(msg, "freeSplit", b)) rules.freeSplitNoTens = b;
                if (jsonGetBool(msg, "restrictSplitTens", b)) rules.freeBetRestrictSplitTens = b;
                if (jsonGetBool(msg, "player21AlwaysWins", b)) rules.player21AlwaysWins = b;
                if (jsonGetBool(msg, "doubleOnAnyCards", b)) rules.doubleOnAnyCards = b;
                if (jsonGetBool(msg, "funFunBonuses", b)) rules.funFunBonuses = b;
                int ms = rules.maxSplits;
                if (jsonGetInt(msg, "maxSplits", ms)) {
                    rules.maxSplits = std::clamp(ms, 1, 3);
                }
                double bjp = rules.blackjackPayout;
                if (jsonGetDouble(msg, "blackjackPayout", bjp)) {
                    rules.blackjackPayout = (bjp < 1.35) ? 1.2 : 1.5;
                }
                if (jsonGetBool(msg, "riskAverse", b)) state->riskAverse = b;
                double dval = 0.0;
                if (jsonGetDouble(msg, "bankroll", dval) && dval >= 0.0) state->betting.bankroll = dval;
                if (jsonGetDouble(msg, "minBet", dval) && dval >= 0.0) state->betting.minBet = dval;
                if (jsonGetDouble(msg, "maxBet", dval) && dval >= 0.0) {
                    state->betting.maxBet = std::max(state->betting.minBet, dval);
                }
                if (jsonGetDouble(msg, "sideBetMin", dval) && dval >= 0.0) {
                    state->betting.sideBetMin = std::clamp(dval, 0.0, 10000.0);
                }
                if (jsonGetDouble(msg, "sideBetMax", dval) && dval >= 0.0) {
                    state->betting.sideBetMax = std::clamp(dval, 0.0, 100000.0);
                }
                if (jsonGetDouble(msg, "penetration", dval)) {
                    state->betting.penetration = std::clamp(dval, 0.25, 0.90);
                }

                if (state->engine.setRules(rules)) {
                    state->clearRoundHands(false);
                    state->tableHits.clear();
                    state->actionLog.clear();
                    state->betting.consecSkips = 0;
                }
                state->syncSeatsToBetting();
            } else if (type == "kelly") {
                double f;
                if (jsonGetDouble(msg, "fraction", f)) {
                    state->betting.kellyFraction = std::clamp(f, 0.0, 1.0);
                }
                double br;
                if (jsonGetDouble(msg, "bankroll", br) && br >= 0.0) {
                    state->betting.bankroll = br;
                }
                double minB;
                if (jsonGetDouble(msg, "minBet", minB) && minB >= 0.0) {
                    state->betting.minBet = minB;
                    if (state->betting.maxBet < minB) state->betting.maxBet = minB;
                }
                double maxB;
                if (jsonGetDouble(msg, "maxBet", maxB) && maxB >= 0.0) {
                    state->betting.maxBet = std::max(state->betting.minBet, maxB);
                }
                double sbMinV;
                if (jsonGetDouble(msg, "sideBetMin", sbMinV) && sbMinV >= 0.0) {
                    state->betting.sideBetMin = std::clamp(sbMinV, 0.0, 10000.0);
                }
                double sbMaxV;
                if (jsonGetDouble(msg, "sideBetMax", sbMaxV) && sbMaxV >= 0.0) {
                    state->betting.sideBetMax = std::clamp(sbMaxV, 0.0, 100000.0);
                }
                double pen;
                if (jsonGetDouble(msg, "penetration", pen)) {
                    state->betting.penetration = std::clamp(pen, 0.25, 0.90);
                }
                std::string bm;
                if (jsonGetString(msg, "bettingMode", bm)) {
                    if (bm == "ramp") state->betting.bettingMode = bj::BettingMode::OptimalRamp;
                    else if (bm == "step") state->betting.bettingMode = bj::BettingMode::MaxEvStep;
                    else state->betting.bettingMode = bj::BettingMode::Kelly;
                }
                std::string sp;
                if (jsonGetString(msg, "skipPolicy", sp)) {
                    if (sp == "1in2") state->betting.skipPolicy = bj::SkipPolicy::OneInTwo;
                    else if (sp == "1in3") state->betting.skipPolicy = bj::SkipPolicy::OneInThree;
                    else if (sp == "wongin") state->betting.skipPolicy = bj::SkipPolicy::WongInOnly;
                    else state->betting.skipPolicy = bj::SkipPolicy::PlayAll;
                    int maxSk = bj::maxConsecSkipsForPolicy(state->betting.skipPolicy);
                    if (maxSk == 0) state->betting.consecSkips = 0;
                    else state->betting.consecSkips = std::min(state->betting.consecSkips, maxSk);
                }
                double cs;
                if (jsonGetDouble(msg, "chipStep", cs) && cs >= 0.0) {
                    state->betting.chipStep = std::clamp(cs, 0.0, 100.0);
                }
                double wo;
                if (jsonGetDouble(msg, "wongOutEdge", wo)) {
                    state->betting.wongOutEdge = std::clamp(wo, -1.0, 0.0);
                }
                bool woa;
                if (jsonGetBool(msg, "wongOutAdaptive", woa)) {
                    state->betting.wongOutAdaptive = woa;
                }
                int dsm;
                if (jsonGetInt(msg, "dynamicSpreadMax", dsm)) {
                    state->betting.dynamicSpreadMax = std::clamp(dsm, 1, 3);
                }
                bool cbi;
                if (jsonGetBool(msg, "combineBustIt", cbi)) {
                    state->betting.combineBustIt = cbi;
                }
                int csk;
                if (jsonGetInt(msg, "consecSkips", csk)) {
                    int maxSk = std::max(0, bj::maxConsecSkipsForPolicy(state->betting.skipPolicy));
                    state->betting.consecSkips = std::clamp(csk, 0, maxSk);
                }
                bool ra;
                if (jsonGetBool(msg, "riskAverse", ra)) {
                    state->riskAverse = ra;
                }
            } else if (type == "micro_preset") {
                double br = 100.0;
                jsonGetDouble(msg, "bankroll", br);
                state->betting.bankroll = std::max(10.0, br);
                state->betting.minBet = 1.0;
                state->betting.maxBet = 5.0;
                state->betting.bettingMode = bj::BettingMode::OptimalRamp;
                state->betting.skipPolicy = bj::SkipPolicy::OneInTwo;
                state->betting.chipStep = 1.0;
                state->betting.kellyFraction = 0.25;  // Balanced Min-RoR / Max-SCORE
                state->betting.wongOutEdge = -0.008;  // Smart Adaptive cold-shoe exit
                state->betting.wongOutAdaptive = true;
                state->betting.combineBustIt = true;
                state->betting.sideBetMin = 0.0;
                state->betting.sideBetMax = 0.0;
                state->betting.consecSkips = 0;
            } else if (type == "round_outcome") {
                std::string result;
                double amount = 0.0;
                if (jsonGetString(msg, "result", result) && jsonGetDouble(msg, "amount", amount) && amount > 1e-6) {
                    const double amt = std::round(amount * 100.0) / 100.0;
                    if (result == "win") {
                        state->betting.bankroll = std::round((state->betting.bankroll + amt) * 100.0) / 100.0;
                    } else if (result == "loss") {
                        state->betting.bankroll = std::round(std::max(0.0, state->betting.bankroll - amt) * 100.0) / 100.0;
                    }
                    state->betting.consecSkips = 0;
                    state->clearRoundHands(true);
                }
            } else if (type == "round_played") {
                state->betting.consecSkips = 0;
                state->clearRoundHands(true);
            } else if (type == "round_skipped") {
                int maxSk = bj::maxConsecSkipsForPolicy(state->betting.skipPolicy);
                if (maxSk > 0 && state->betting.skipPolicy != bj::SkipPolicy::WongInOnly) {
                    state->betting.consecSkips = std::min(maxSk, state->betting.consecSkips + 1);
                }
                state->clearRoundHands(true);
            } else if (type == "round_end") {
                state->betting.consecSkips = 0;
                state->clearRoundHands(true);
            } else if (type == "reset") {
                state->resetAll();
            }

            ws.send(buildTelemetryJson(*state));
        }
    });

    std::mutex scannerMutex;

    server.Get("/api/scanner/models", [&scannerMutex](const httplib::Request&, httplib::Response& res) {
        std::lock_guard<std::mutex> lock(scannerMutex);
        std::string body = "{\"infinite\":" + buildScannerModelSummaryJson("infinite") +
                           ",\"classic\":" + buildScannerModelSummaryJson("classic") + "}";
        res.set_header("Cache-Control", "no-store");
        res.set_content(body, "application/json");
    });

    server.Get("/api/scanner/:model/config", [&scannerMutex](const httplib::Request& req, httplib::Response& res) {
        auto it = req.path_params.find("model");
        const std::string model = (it != req.path_params.end()) ? it->second : "";
        if (!isValidScannerModel(model)) {
            res.status = 400;
            res.set_content(R"({"error":"invalid model"})", "application/json");
            return;
        }
        std::lock_guard<std::mutex> lock(scannerMutex);
        res.set_header("Cache-Control", "no-store");
        std::string content;
        if (!readFileBytes(scannerModelDir(model) / "config.json", content)) {
            res.set_content(R"({"exists":false})", "application/json");
            return;
        }
        res.set_content(content, "application/json");
    });

    server.Put("/api/scanner/:model/config", [&scannerMutex](const httplib::Request& req, httplib::Response& res) {
        auto it = req.path_params.find("model");
        const std::string model = (it != req.path_params.end()) ? it->second : "";
        if (!isValidScannerModel(model)) {
            res.status = 400;
            res.set_content(R"({"error":"invalid model"})", "application/json");
            return;
        }
        std::lock_guard<std::mutex> lock(scannerMutex);
        ensureScannerDirs(model);
        if (!writeFileBytes(scannerModelDir(model) / "config.json", req.body)) {
            res.status = 500;
            res.set_content(R"({"error":"write failed"})", "application/json");
            return;
        }
        res.set_content(R"({"ok":true})", "application/json");
    });

    server.Get("/api/scanner/:model/profiles", [&scannerMutex](const httplib::Request& req, httplib::Response& res) {
        auto it = req.path_params.find("model");
        const std::string model = (it != req.path_params.end()) ? it->second : "";
        if (!isValidScannerModel(model)) {
            res.status = 400;
            res.set_content(R"({"error":"invalid model"})", "application/json");
            return;
        }
        std::lock_guard<std::mutex> lock(scannerMutex);
        res.set_header("Cache-Control", "no-store");
        fs::path profDir = scannerModelDir(model) / "profiles";
        std::vector<std::pair<std::string, fs::path>> files;
        std::error_code ec;
        if (fs::is_directory(profDir, ec)) {
            for (const auto& entry : fs::directory_iterator(profDir, ec)) {
                if (!entry.is_regular_file(ec)) continue;
                if (entry.path().extension() != ".json") continue;
                std::string stem = entry.path().stem().string();
                if (!isValidProfileId(stem)) continue;
                files.emplace_back(stem, entry.path());
            }
        }
        std::sort(files.begin(), files.end(),
                  [](const auto& a, const auto& b) { return a.first < b.first; });

        std::string activeId = readActiveProfileId(model);
        std::string out = "{\"activeProfileId\":";
        out += activeId.empty() ? "null" : ("\"" + jsonEscape(activeId) + "\"");
        out += ",\"profiles\":[";
        bool first = true;
        for (const auto& kv : files) {
            std::string raw;
            if (!readFileBytes(kv.second, raw)) continue;
            size_t pos = raw.find_first_not_of(" \t\r\n");
            if (pos == std::string::npos || raw[pos] != '{') continue;
            if (!first) out += ",";
            out += raw;
            first = false;
        }
        out += "]}";
        res.set_content(out, "application/json");
    });

    server.Put("/api/scanner/:model/profiles/:profileId", [&scannerMutex](const httplib::Request& req, httplib::Response& res) {
        auto itM = req.path_params.find("model");
        auto itP = req.path_params.find("profileId");
        const std::string model = (itM != req.path_params.end()) ? itM->second : "";
        const std::string profileId = (itP != req.path_params.end()) ? itP->second : "";
        if (!isValidScannerModel(model) || !isValidProfileId(profileId)) {
            res.status = 400;
            res.set_content(R"({"error":"invalid model or profile id"})", "application/json");
            return;
        }
        size_t pos = req.body.find_first_not_of(" \t\r\n");
        if (pos == std::string::npos || req.body[pos] != '{') {
            res.status = 400;
            res.set_content(R"({"error":"invalid profile payload"})", "application/json");
            return;
        }
        std::lock_guard<std::mutex> lock(scannerMutex);
        ensureScannerDirs(model);
        if (!writeFileBytes(scannerModelDir(model) / "profiles" / (profileId + ".json"), req.body)) {
            res.status = 500;
            res.set_content(R"({"error":"write failed"})", "application/json");
            return;
        }
        res.set_content("{\"ok\":true,\"id\":\"" + jsonEscape(profileId) + "\"}", "application/json");
    });

    server.Delete("/api/scanner/:model/profiles/:profileId", [&scannerMutex](const httplib::Request& req, httplib::Response& res) {
        auto itM = req.path_params.find("model");
        auto itP = req.path_params.find("profileId");
        const std::string model = (itM != req.path_params.end()) ? itM->second : "";
        const std::string profileId = (itP != req.path_params.end()) ? itP->second : "";
        if (!isValidScannerModel(model) || !isValidProfileId(profileId)) {
            res.status = 400;
            res.set_content(R"({"error":"invalid model or profile id"})", "application/json");
            return;
        }
        std::lock_guard<std::mutex> lock(scannerMutex);
        std::error_code ec;
        fs::remove(scannerModelDir(model) / "profiles" / (profileId + ".json"), ec);
        std::string curActive = readActiveProfileId(model);
        if (curActive.empty()) {
            std::string rawAct;
            if (readFileBytes(scannerModelDir(model) / "profiles" / "_active.json", rawAct)) {
                writeActiveProfileId(model, "");
            }
        }
        std::string out = "{\"ok\":true,\"activeProfileId\":";
        out += curActive.empty() ? "null" : ("\"" + jsonEscape(curActive) + "\"");
        out += "}";
        res.set_content(out, "application/json");
    });

    server.Put("/api/scanner/:model/active-profile", [&scannerMutex](const httplib::Request& req, httplib::Response& res) {
        auto it = req.path_params.find("model");
        const std::string model = (it != req.path_params.end()) ? it->second : "";
        if (!isValidScannerModel(model)) {
            res.status = 400;
            res.set_content(R"({"error":"invalid model"})", "application/json");
            return;
        }
        std::string activeId;
        std::string rawVal;
        bool isStr = false;
        bool hasKey = jsonGetValueRaw(req.body, "activeProfileId", rawVal, isStr);
        if (hasKey && rawVal != "null") {
            if (!isStr || !jsonGetString(req.body, "activeProfileId", activeId)) {
                res.status = 400;
                res.set_content(R"({"error":"invalid activeProfileId"})", "application/json");
                return;
            }
        }
        std::lock_guard<std::mutex> lock(scannerMutex);
        if (!activeId.empty()) {
            if (!isValidProfileId(activeId)) {
                res.status = 400;
                res.set_content(R"({"error":"invalid profile id"})", "application/json");
                return;
            }
            std::error_code ec;
            if (!fs::is_regular_file(scannerModelDir(model) / "profiles" / (activeId + ".json"), ec)) {
                res.status = 404;
                res.set_content(R"({"error":"profile not found"})", "application/json");
                return;
            }
        }
        ensureScannerDirs(model);
        if (!writeActiveProfileId(model, activeId)) {
            res.status = 500;
            res.set_content(R"({"error":"write failed"})", "application/json");
            return;
        }
        std::string out = "{\"ok\":true,\"activeProfileId\":";
        out += activeId.empty() ? "null" : ("\"" + jsonEscape(activeId) + "\"");
        out += "}";
        res.set_content(out, "application/json");
    });

    server.Get("/api/scanner/:model/dataset", [&scannerMutex](const httplib::Request& req, httplib::Response& res) {
        auto it = req.path_params.find("model");
        const std::string model = (it != req.path_params.end()) ? it->second : "";
        if (!isValidScannerModel(model)) {
            res.status = 400;
            res.set_content(R"({"error":"invalid model"})", "application/json");
            return;
        }
        std::lock_guard<std::mutex> lock(scannerMutex);
        res.set_header("Cache-Control", "no-store");
        std::string content;
        if (!readFileBytes(scannerModelDir(model) / "dataset.json", content)) {
            res.set_content(R"({"version":1,"samples":[]})", "application/json");
            return;
        }
        res.set_content(content, "application/json");
    });

    server.Put("/api/scanner/:model/dataset", [&scannerMutex](const httplib::Request& req, httplib::Response& res) {
        auto it = req.path_params.find("model");
        const std::string model = (it != req.path_params.end()) ? it->second : "";
        if (!isValidScannerModel(model)) {
            res.status = 400;
            res.set_content(R"({"error":"invalid model"})", "application/json");
            return;
        }
        std::lock_guard<std::mutex> lock(scannerMutex);
        ensureScannerDirs(model);
        if (!writeFileBytes(scannerModelDir(model) / "dataset.json", req.body)) {
            res.status = 500;
            res.set_content(R"({"error":"write failed"})", "application/json");
            return;
        }
        res.set_content(R"({"ok":true})", "application/json");
    });

    server.Get("/api/scanner/:model/model", [&scannerMutex](const httplib::Request& req, httplib::Response& res) {
        auto it = req.path_params.find("model");
        const std::string model = (it != req.path_params.end()) ? it->second : "";
        if (!isValidScannerModel(model)) {
            res.status = 400;
            res.set_content(R"({"error":"invalid model"})", "application/json");
            return;
        }
        std::lock_guard<std::mutex> lock(scannerMutex);
        res.set_header("Cache-Control", "no-store");
        std::string content;
        if (!readFileBytes(scannerModelDir(model) / "model.json", content)) {
            res.set_content(R"({"trained":false})", "application/json");
            return;
        }
        res.set_content(content, "application/json");
    });

    server.Put("/api/scanner/:model/model", [&scannerMutex](const httplib::Request& req, httplib::Response& res) {
        auto it = req.path_params.find("model");
        const std::string model = (it != req.path_params.end()) ? it->second : "";
        if (!isValidScannerModel(model)) {
            res.status = 400;
            res.set_content(R"({"error":"invalid model"})", "application/json");
            return;
        }
        std::lock_guard<std::mutex> lock(scannerMutex);
        ensureScannerDirs(model);
        if (!writeFileBytes(scannerModelDir(model) / "model.json", req.body)) {
            res.status = 500;
            res.set_content(R"({"error":"write failed"})", "application/json");
            return;
        }
        res.set_content(R"({"ok":true})", "application/json");
    });

    server.Delete("/api/scanner/:model/model", [&scannerMutex](const httplib::Request& req, httplib::Response& res) {
        auto it = req.path_params.find("model");
        const std::string model = (it != req.path_params.end()) ? it->second : "";
        if (!isValidScannerModel(model)) {
            res.status = 400;
            res.set_content(R"({"error":"invalid model"})", "application/json");
            return;
        }
        std::lock_guard<std::mutex> lock(scannerMutex);
        std::error_code ec;
        fs::remove(scannerModelDir(model) / "model.json", ec);
        res.set_content(R"({"ok":true})", "application/json");
    });

    server.Get("/api/scanner/:model/patches/:file", [&scannerMutex](const httplib::Request& req, httplib::Response& res) {
        auto mIt = req.path_params.find("model");
        auto fIt = req.path_params.find("file");
        const std::string model = (mIt != req.path_params.end()) ? mIt->second : "";
        const std::string file = (fIt != req.path_params.end()) ? fIt->second : "";
        if (!isValidScannerModel(model) || !isValidSafeFilename(file)) {
            res.status = 400;
            res.set_content(R"({"error":"invalid path"})", "application/json");
            return;
        }
        std::lock_guard<std::mutex> lock(scannerMutex);
        std::string content;
        if (!readFileBytes(scannerModelDir(model) / "patches" / file, content)) {
            res.status = 404;
            res.set_content(R"({"error":"not found"})", "application/json");
            return;
        }
        std::string mime = "application/octet-stream";
        if (file.size() >= 4 && file.substr(file.size() - 4) == ".png") mime = "image/png";
        else if (file.size() >= 4 && file.substr(file.size() - 4) == ".jpg") mime = "image/jpeg";
        else if (file.size() >= 5 && file.substr(file.size() - 5) == ".webp") mime = "image/webp";
        else if (file.size() >= 5 && file.substr(file.size() - 5) == ".json") mime = "application/json";
        res.set_header("Cache-Control", "public, max-age=86400");
        res.set_content(content, mime);
    });

    server.Put("/api/scanner/:model/patches/:file", [&scannerMutex](const httplib::Request& req, httplib::Response& res) {
        auto mIt = req.path_params.find("model");
        auto fIt = req.path_params.find("file");
        const std::string model = (mIt != req.path_params.end()) ? mIt->second : "";
        const std::string file = (fIt != req.path_params.end()) ? fIt->second : "";
        if (!isValidScannerModel(model) || !isValidSafeFilename(file)) {
            res.status = 400;
            res.set_content(R"({"error":"invalid path"})", "application/json");
            return;
        }
        std::lock_guard<std::mutex> lock(scannerMutex);
        ensureScannerDirs(model);
        if (!writeFileBytes(scannerModelDir(model) / "patches" / file, req.body)) {
            res.status = 500;
            res.set_content(R"({"error":"write failed"})", "application/json");
            return;
        }
        res.set_content(R"({"ok":true})", "application/json");
    });

    server.Delete("/api/scanner/:model/patches/:file", [&scannerMutex](const httplib::Request& req, httplib::Response& res) {
        auto mIt = req.path_params.find("model");
        auto fIt = req.path_params.find("file");
        const std::string model = (mIt != req.path_params.end()) ? mIt->second : "";
        const std::string file = (fIt != req.path_params.end()) ? fIt->second : "";
        if (!isValidScannerModel(model) || !isValidSafeFilename(file)) {
            res.status = 400;
            res.set_content(R"({"error":"invalid path"})", "application/json");
            return;
        }
        std::lock_guard<std::mutex> lock(scannerMutex);
        std::error_code ec;
        fs::remove(scannerModelDir(model) / "patches" / file, ec);
        res.set_content(R"({"ok":true})", "application/json");
    });

    server.Get("/api/scanner/:model/inbox", [&scannerMutex](const httplib::Request& req, httplib::Response& res) {
        auto it = req.path_params.find("model");
        const std::string model = (it != req.path_params.end()) ? it->second : "";
        if (!isValidScannerModel(model)) {
            res.status = 400;
            res.set_content(R"({"error":"invalid model"})", "application/json");
            return;
        }
        std::lock_guard<std::mutex> lock(scannerMutex);
        res.set_header("Cache-Control", "no-store");
        std::ifstream ifs(scannerModelDir(model) / "inbox.jsonl");
        std::string out = "[";
        std::string line;
        bool first = true;
        while (std::getline(ifs, line)) {
            while (!line.empty() && (line.back() == '\r' || line.back() == '\n' || line.back() == ' ')) {
                line.pop_back();
            }
            if (line.empty()) continue;
            if (!first) out += ",";
            out += line;
            first = false;
        }
        out += "]";
        res.set_content(out, "application/json");
    });

    server.Post("/api/scanner/:model/inbox", [&scannerMutex](const httplib::Request& req, httplib::Response& res) {
        auto it = req.path_params.find("model");
        const std::string model = (it != req.path_params.end()) ? it->second : "";
        if (!isValidScannerModel(model)) {
            res.status = 400;
            res.set_content(R"({"error":"invalid model"})", "application/json");
            return;
        }
        std::string clean;
        clean.reserve(req.body.size());
        for (char c : req.body) {
            if (c != '\r' && c != '\n') clean.push_back(c);
        }
        if (clean.empty()) {
            res.status = 400;
            res.set_content(R"({"error":"empty item"})", "application/json");
            return;
        }
        std::lock_guard<std::mutex> lock(scannerMutex);
        ensureScannerDirs(model);
        std::ofstream ofs(scannerModelDir(model) / "inbox.jsonl", std::ios::binary | std::ios::app);
        if (!ofs) {
            res.status = 500;
            res.set_content(R"({"error":"append failed"})", "application/json");
            return;
        }
        ofs << clean << "\n";
        ofs.flush();
        res.set_content(R"({"ok":true})", "application/json");
    });

    server.Delete("/api/scanner/:model/inbox", [&scannerMutex](const httplib::Request& req, httplib::Response& res) {
        auto it = req.path_params.find("model");
        const std::string model = (it != req.path_params.end()) ? it->second : "";
        if (!isValidScannerModel(model)) {
            res.status = 400;
            res.set_content(R"({"error":"invalid model"})", "application/json");
            return;
        }
        std::lock_guard<std::mutex> lock(scannerMutex);
        std::error_code ec;
        fs::remove(scannerModelDir(model) / "inbox.jsonl", ec);
        res.set_content(R"({"ok":true})", "application/json");
    });

    server.Get("/api/scanner/:model/clips", [&scannerMutex](const httplib::Request& req, httplib::Response& res) {
        auto it = req.path_params.find("model");
        const std::string model = (it != req.path_params.end()) ? it->second : "";
        if (!isValidScannerModel(model)) {
            res.status = 400;
            res.set_content(R"({"error":"invalid model"})", "application/json");
            return;
        }
        std::lock_guard<std::mutex> lock(scannerMutex);
        ensureScannerDirs(model);
        res.set_header("Cache-Control", "no-store");
        std::vector<std::string> ids;
        std::error_code ec;
        for (const auto& entry : fs::directory_iterator(scannerModelDir(model) / "clips", ec)) {
            if (entry.is_regular_file(ec) && entry.path().extension() == ".json") {
                ids.push_back(entry.path().stem().string());
            }
        }
        std::sort(ids.begin(), ids.end());
        std::string out = "{\"clips\":[";
        for (size_t i = 0; i < ids.size(); ++i) {
            if (i) out += ",";
            out += "\"" + jsonEscape(ids[i]) + "\"";
        }
        out += "]}";
        res.set_content(out, "application/json");
    });

    server.Get("/api/scanner/:model/clips/:clipId", [&scannerMutex](const httplib::Request& req, httplib::Response& res) {
        auto mIt = req.path_params.find("model");
        auto cIt = req.path_params.find("clipId");
        const std::string model = (mIt != req.path_params.end()) ? mIt->second : "";
        const std::string clipId = (cIt != req.path_params.end()) ? cIt->second : "";
        if (!isValidScannerModel(model) || !isValidSafeFilename(clipId)) {
            res.status = 400;
            res.set_content(R"({"error":"invalid clip"})", "application/json");
            return;
        }
        std::string fname = (clipId.size() >= 5 && clipId.substr(clipId.size() - 5) == ".json")
            ? clipId : (clipId + ".json");
        std::lock_guard<std::mutex> lock(scannerMutex);
        std::string content;
        if (!readFileBytes(scannerModelDir(model) / "clips" / fname, content)) {
            res.status = 404;
            res.set_content(R"({"error":"not found"})", "application/json");
            return;
        }
        res.set_header("Cache-Control", "no-store");
        res.set_content(content, "application/json");
    });

    server.Put("/api/scanner/:model/clips/:clipId", [&scannerMutex](const httplib::Request& req, httplib::Response& res) {
        auto mIt = req.path_params.find("model");
        auto cIt = req.path_params.find("clipId");
        const std::string model = (mIt != req.path_params.end()) ? mIt->second : "";
        const std::string clipId = (cIt != req.path_params.end()) ? cIt->second : "";
        if (!isValidScannerModel(model) || !isValidSafeFilename(clipId)) {
            res.status = 400;
            res.set_content(R"({"error":"invalid clip"})", "application/json");
            return;
        }
        std::string fname = (clipId.size() >= 5 && clipId.substr(clipId.size() - 5) == ".json")
            ? clipId : (clipId + ".json");
        std::lock_guard<std::mutex> lock(scannerMutex);
        ensureScannerDirs(model);
        if (!writeFileBytes(scannerModelDir(model) / "clips" / fname, req.body)) {
            res.status = 500;
            res.set_content(R"({"error":"write failed"})", "application/json");
            return;
        }
        res.set_content(R"({"ok":true})", "application/json");
    });

    server.Delete("/api/scanner/:model/clips/:clipId", [&scannerMutex](const httplib::Request& req, httplib::Response& res) {
        auto mIt = req.path_params.find("model");
        auto cIt = req.path_params.find("clipId");
        const std::string model = (mIt != req.path_params.end()) ? mIt->second : "";
        const std::string clipId = (cIt != req.path_params.end()) ? cIt->second : "";
        if (!isValidScannerModel(model) || !isValidSafeFilename(clipId)) {
            res.status = 400;
            res.set_content(R"({"error":"invalid clip"})", "application/json");
            return;
        }
        std::string fname = (clipId.size() >= 5 && clipId.substr(clipId.size() - 5) == ".json")
            ? clipId : (clipId + ".json");
        std::lock_guard<std::mutex> lock(scannerMutex);
        std::error_code ec;
        fs::remove(scannerModelDir(model) / "clips" / fname, ec);
        res.set_content(R"({"ok":true})", "application/json");
    });

    // --- Third-party ONNX model storage & YOLO training frame export ---
    server.Get("/api/scanner/:model/onnx", [&scannerMutex](const httplib::Request& req, httplib::Response& res) {
        auto it = req.path_params.find("model");
        const std::string model = (it != req.path_params.end()) ? it->second : "";
        if (!isValidScannerModel(model)) {
            res.status = 400;
            res.set_content(R"({"error":"invalid model"})", "application/json");
            return;
        }
        std::lock_guard<std::mutex> lock(scannerMutex);
        res.set_header("Cache-Control", "no-store");
        fs::path onnxDir = scannerModelDir(model) / "onnx";
        fs::path modelPath = onnxDir / "model.onnx";
        std::error_code ec;
        bool hasOnnx = fs::is_regular_file(modelPath, ec);
        uintmax_t onnxBytes = hasOnnx ? fs::file_size(modelPath, ec) : 0;
        if (ec) onnxBytes = 0;
        long long onnxMtime = 0;
        if (hasOnnx) {
            auto ftime = fs::last_write_time(modelPath, ec);
            if (!ec) {
                auto sctp = std::chrono::time_point_cast<std::chrono::seconds>(
                    ftime - fs::file_time_type::clock::now() + std::chrono::system_clock::now());
                onnxMtime = static_cast<long long>(sctp.time_since_epoch().count());
            }
        }
        std::string metaJson = "null";
        std::string rawMeta;
        if (readFileBytes(onnxDir / "meta.json", rawMeta) && !rawMeta.empty()) {
            metaJson = rawMeta;
        }
        std::string out = "{\"hasOnnx\":" + std::string(hasOnnx ? "true" : "false")
            + ",\"onnxBytes\":" + std::to_string(onnxBytes)
            + ",\"onnxMtime\":" + std::to_string(onnxMtime)
            + ",\"meta\":" + metaJson + "}";
        res.set_content(out, "application/json");
    });

    server.Get("/api/scanner/:model/onnx/model.onnx", [&scannerMutex](const httplib::Request& req, httplib::Response& res) {
        auto it = req.path_params.find("model");
        const std::string model = (it != req.path_params.end()) ? it->second : "";
        if (!isValidScannerModel(model)) {
            res.status = 400;
            res.set_content(R"({"error":"invalid model"})", "application/json");
            return;
        }
        std::lock_guard<std::mutex> lock(scannerMutex);
        fs::path modelPath = scannerModelDir(model) / "onnx" / "model.onnx";
        std::string content;
        if (!readFileBytes(modelPath, content) || content.empty()) {
            res.status = 404;
            res.set_content(R"({"error":"onnx model not found"})", "application/json");
            return;
        }
        res.set_header("Cache-Control", "no-store");
        res.set_content(content, "application/octet-stream");
    });

    server.Put("/api/scanner/:model/onnx/model.onnx", [&scannerMutex](const httplib::Request& req, httplib::Response& res) {
        auto it = req.path_params.find("model");
        const std::string model = (it != req.path_params.end()) ? it->second : "";
        if (!isValidScannerModel(model)) {
            res.status = 400;
            res.set_content(R"({"error":"invalid model"})", "application/json");
            return;
        }
        if (req.body.empty()) {
            res.status = 400;
            res.set_content(R"({"error":"empty onnx payload"})", "application/json");
            return;
        }
        std::lock_guard<std::mutex> lock(scannerMutex);
        ensureScannerDirs(model);
        if (!writeFileBytes(scannerModelDir(model) / "onnx" / "model.onnx", req.body)) {
            res.status = 500;
            res.set_content(R"({"error":"write failed"})", "application/json");
            return;
        }
        res.set_content("{\"ok\":true,\"bytes\":" + std::to_string(req.body.size()) + "}", "application/json");
    });

    server.Put("/api/scanner/:model/onnx/meta", [&scannerMutex](const httplib::Request& req, httplib::Response& res) {
        auto it = req.path_params.find("model");
        const std::string model = (it != req.path_params.end()) ? it->second : "";
        if (!isValidScannerModel(model)) {
            res.status = 400;
            res.set_content(R"({"error":"invalid model"})", "application/json");
            return;
        }
        if (req.body.empty()) {
            res.status = 400;
            res.set_content(R"({"error":"empty meta payload"})", "application/json");
            return;
        }
        std::lock_guard<std::mutex> lock(scannerMutex);
        ensureScannerDirs(model);
        if (!writeFileBytes(scannerModelDir(model) / "onnx" / "meta.json", req.body)) {
            res.status = 500;
            res.set_content(R"({"error":"write failed"})", "application/json");
            return;
        }
        res.set_content(R"({"ok":true})", "application/json");
    });

    server.Delete("/api/scanner/:model/onnx", [&scannerMutex](const httplib::Request& req, httplib::Response& res) {
        auto it = req.path_params.find("model");
        const std::string model = (it != req.path_params.end()) ? it->second : "";
        if (!isValidScannerModel(model)) {
            res.status = 400;
            res.set_content(R"({"error":"invalid model"})", "application/json");
            return;
        }
        std::lock_guard<std::mutex> lock(scannerMutex);
        std::error_code ec;
        fs::remove(scannerModelDir(model) / "onnx" / "model.onnx", ec);
        fs::remove(scannerModelDir(model) / "onnx" / "meta.json", ec);
        res.set_content(R"({"ok":true})", "application/json");
    });

    server.Get("/api/scanner/:model/yolo-frames", [&scannerMutex](const httplib::Request& req, httplib::Response& res) {
        auto it = req.path_params.find("model");
        const std::string model = (it != req.path_params.end()) ? it->second : "";
        if (!isValidScannerModel(model)) {
            res.status = 400;
            res.set_content(R"({"error":"invalid model"})", "application/json");
            return;
        }
        std::lock_guard<std::mutex> lock(scannerMutex);
        res.set_header("Cache-Control", "no-store");
        fs::path dir = scannerModelDir(model) / "yolo_frames";
        std::vector<std::string> files;
        std::error_code ec;
        if (fs::is_directory(dir, ec)) {
            for (const auto& entry : fs::directory_iterator(dir, ec)) {
                if (entry.is_regular_file(ec)) {
                    files.push_back(entry.path().filename().string());
                }
            }
        }
        std::sort(files.begin(), files.end());
        size_t imgCount = 0;
        std::string out = "{\"files\":[";
        for (size_t i = 0; i < files.size(); ++i) {
            if (i) out += ",";
            out += "\"" + jsonEscape(files[i]) + "\"";
            if (files[i].size() >= 4 &&
                (files[i].substr(files[i].size() - 4) == ".png" || files[i].substr(files[i].size() - 4) == ".jpg")) {
                ++imgCount;
            }
        }
        out += "],\"imageCount\":" + std::to_string(imgCount) + "}";
        res.set_content(out, "application/json");
    });

    server.Get("/api/scanner/:model/yolo-frames/:file", [&scannerMutex](const httplib::Request& req, httplib::Response& res) {
        auto mIt = req.path_params.find("model");
        auto fIt = req.path_params.find("file");
        const std::string model = (mIt != req.path_params.end()) ? mIt->second : "";
        const std::string file = (fIt != req.path_params.end()) ? fIt->second : "";
        if (!isValidScannerModel(model) || !isValidSafeFilename(file)) {
            res.status = 400;
            res.set_content(R"({"error":"invalid path"})", "application/json");
            return;
        }
        std::lock_guard<std::mutex> lock(scannerMutex);
        std::string content;
        if (!readFileBytes(scannerModelDir(model) / "yolo_frames" / file, content)) {
            res.status = 404;
            res.set_content(R"({"error":"not found"})", "application/json");
            return;
        }
        std::string mime = "application/octet-stream";
        if (file.size() >= 4 && file.substr(file.size() - 4) == ".png") mime = "image/png";
        else if (file.size() >= 4 && file.substr(file.size() - 4) == ".jpg") mime = "image/jpeg";
        else if (file.size() >= 4 && file.substr(file.size() - 4) == ".txt") mime = "text/plain";
        else if (file.size() >= 5 && file.substr(file.size() - 5) == ".json") mime = "application/json";
        res.set_header("Cache-Control", "no-store");
        res.set_content(content, mime);
    });

    server.Put("/api/scanner/:model/yolo-frames/:file", [&scannerMutex](const httplib::Request& req, httplib::Response& res) {
        auto mIt = req.path_params.find("model");
        auto fIt = req.path_params.find("file");
        const std::string model = (mIt != req.path_params.end()) ? mIt->second : "";
        const std::string file = (fIt != req.path_params.end()) ? fIt->second : "";
        if (!isValidScannerModel(model) || !isValidSafeFilename(file)) {
            res.status = 400;
            res.set_content(R"({"error":"invalid path"})", "application/json");
            return;
        }
        std::lock_guard<std::mutex> lock(scannerMutex);
        ensureScannerDirs(model);
        if (!writeFileBytes(scannerModelDir(model) / "yolo_frames" / file, req.body)) {
            res.status = 500;
            res.set_content(R"({"error":"write failed"})", "application/json");
            return;
        }
        res.set_content(R"({"ok":true})", "application/json");
    });

    server.Delete("/api/scanner/:model/yolo-frames/:file", [&scannerMutex](const httplib::Request& req, httplib::Response& res) {
        auto mIt = req.path_params.find("model");
        auto fIt = req.path_params.find("file");
        const std::string model = (mIt != req.path_params.end()) ? mIt->second : "";
        const std::string file = (fIt != req.path_params.end()) ? fIt->second : "";
        if (!isValidScannerModel(model) || !isValidSafeFilename(file)) {
            res.status = 400;
            res.set_content(R"({"error":"invalid path"})", "application/json");
            return;
        }
        std::lock_guard<std::mutex> lock(scannerMutex);
        std::error_code ec;
        fs::remove(scannerModelDir(model) / "yolo_frames" / file, ec);
        res.set_content(R"({"ok":true})", "application/json");
    });

    server.Get("/health", [](const httplib::Request&, httplib::Response& res) {
        res.set_content("ok", "text/plain");
    });

    std::printf("Blackjack CD engine server listening on http://localhost:%d\n", port);
    std::printf("Open http://localhost:%d in your browser.\n", port);
    server.listen("0.0.0.0", port);
    return 0;
}
