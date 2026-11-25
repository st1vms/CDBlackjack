// server.cpp — HTTP + WebSocket server bridging the web UI to the CD engine.
//
// - Serves the static/ directory (index.html, style.css, app.js, instructions.html).
// - Exposes a WebSocket endpoint (/ws) for bidirectional JSON telemetry.
// - Maintains a synchronized SessionState for single-user real-time table play.

#include <httplib.h>

#include <algorithm>
#include <array>
#include <cmath>
#include <cstdio>
#include <memory>
#include <mutex>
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
    std::string mode;
    bj::Rank rank;
    int splitIdx = -1;
};

struct OutcomeEntry {
    double prevBankroll = 0.0;
    double delta = 0.0;
    bool isWin = true;
    int prevConsecSkips = 0;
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

    std::vector<CardAction> actionLog;
    std::vector<OutcomeEntry> outcomeHistory;
    double sessionPnl = 0.0;
    int sessionWins = 0;
    int sessionLosses = 0;

    bj::BettingConfig betting{5000.0, 0.25, 5.0, 100.0, 0.50, 1, 0};
    // 7-seat table map: index 0 = Seat 1 (rightmost / first dealt), index 6 = Seat 7 (leftmost / last dealt).
    // 0 = neutral (empty), 1 = player (green), 2 = other player (blue).
    std::array<int, 7> seats{1, 0, 0, 0, 0, 0, 0};
    bool riskAverse = false;
    bool gridPreDeal = false;  // false = Post-Deal (Streamed), true = Pre-Deal (Next Hand)

    void syncSeatsToBetting() {
        if (engine.rules().preset == bj::TablePreset::Infinite) {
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
        if (!engine.restoreCard(act.rank)) return false;
        actionLog.erase(actionLog.begin() + static_cast<std::ptrdiff_t>(idx));

        if (act.mode == "SHARED") {
            for (auto it = sharedHand.rbegin(); it != sharedHand.rend(); ++it) {
                if (*it == act.rank) {
                    sharedHand.erase(std::next(it).base());
                    break;
                }
            }
        } else if (act.mode == "DEALER") {
            if (!dealerStack.empty()) dealerStack.pop_back();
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
    opts.splitOriginRank = st.splitOriginRank;
    opts.splitsUsed = st.splitsUsed;
    opts.riskAverse = st.riskAverse;
    opts.riskBetFraction = 0.0;  // engine fills actual Play-All betFraction

    bj::Telemetry t = st.engine.telemetry(hand, st.dealerUp, st.betting, opts);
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
        splitHandsJson += "{\"cards\":\"" + jsonEscape(lbl) + "\",\"total\":" +
                          std::to_string(sht.total) + ",\"soft\":" +
                          (sht.isSoft ? "true" : "false") + "}";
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
    out += ",\"split\":" + jsonNum(t.ev.split);
    out += ",\"surrender\":" + jsonNum(t.ev.surrender);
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
    out += ",\"bustIt\":" + sideBetJson(t.sideBets.bustIt, bankroll);
    out += ",\"hot3\":" + sideBetJson(t.sideBets.hot3, bankroll);
    out += ",\"twentyOnePlus3\":" + sideBetJson(t.sideBets.twentyOnePlus3, bankroll);
    out += ",\"liveDealerBustProb\":" + jsonNum(t.sideBets.liveDealerBustProb);
    out += ",\"liveBustItEv\":" + jsonNum(t.sideBets.liveBustItEv);
    out += ",\"bestId\":\"" + jsonEscape(t.sideBets.bestSideBetId) + "\"";
    out += ",\"bestName\":\"" + jsonEscape(t.sideBets.bestSideBetName) + "\"";
    out += ",\"bestEv\":" + jsonNum(t.sideBets.bestSideBetEv);
    out += ",\"bestKelly\":" + jsonNum(t.sideBets.bestSideBetKelly);
    out += ",\"bestKellyAmount\":" + jsonNum(t.sideBets.bestSideBetKelly * bankroll, 2);
    bool sbOverrideSkip = t.preRound.bustItOverrideSkip ||
                          (t.preRound.shouldSkip && t.sideBets.anySideBetProfitable &&
                           t.sideBets.bestSideBetKelly > 0.0 &&
                           ((t.preRound.edge + t.sideBets.bestSideBetEv) > 0.005));
    out += ",\"anyProfitable\":" + std::string(t.sideBets.anySideBetProfitable ? "true" : "false");
    out += ",\"overrideSkip\":" + std::string(sbOverrideSkip ? "true" : "false");
    out += ",\"combinedEv\":" + jsonNum(t.preRound.edge + t.sideBets.bestSideBetEv, 4);
    out += "}";

    out += ",\"kellyFraction\":" + jsonNum(st.betting.kellyFraction, 2);
    out += ",\"bankroll\":" + jsonNum(st.betting.bankroll, 2);
    out += ",\"minBet\":" + jsonNum(st.betting.minBet, 2);
    out += ",\"maxBet\":" + jsonNum(st.betting.maxBet, 2);
    out += ",\"penetration\":" + jsonNum(st.betting.penetration, 2);
    out += ",\"bettingMode\":\"" + std::string(bj::bettingModeName(st.betting.bettingMode)) + "\"";
    out += ",\"skipPolicy\":\"" + std::string(bj::skipPolicyName(st.betting.skipPolicy)) + "\"";
    out += ",\"chipStep\":" + jsonNum(st.betting.chipStep, 2);
    out += ",\"wongOutEdge\":" + jsonNum(st.betting.wongOutEdge, 4);
    out += ",\"wongOutAdaptive\":" + std::string(st.betting.wongOutAdaptive ? "true" : "false");
    out += ",\"dynamicSpreadMax\":" + std::to_string(st.betting.dynamicSpreadMax);
    out += ",\"combineBustIt\":" + std::string(st.betting.combineBustIt ? "true" : "false");
    out += ",\"consecSkips\":" + std::to_string(st.betting.consecSkips);
    out += ",\"session\":{";
    out += "\"pnl\":" + jsonNum(st.sessionPnl, 2);
    out += ",\"wins\":" + std::to_string(st.sessionWins);
    out += ",\"losses\":" + std::to_string(st.sessionLosses);
    out += ",\"canUndo\":" + std::string(!st.outcomeHistory.empty() ? "true" : "false");
    out += "}";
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
    out += "}";

    out += ",\"split\":{";
    out += "\"active\":" + std::string(st.splitActive ? "true" : "false");
    out += ",\"activeIdx\":" + std::to_string(st.activeSplitIdx);
    out += ",\"canSplit\":" + std::string(
        bj::isPair(hand) && (st.splitsUsed < r.maxSplits) &&
        (!st.splitActive || bj::cardVal(hand[0]) != 1 || r.resplitAces)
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
    out += ",\"preDeal\":" + std::string(grid.preDealMode ? "true" : "false");
    out += ",\"deviationCount\":" + std::to_string(grid.deviationCount);
    out += ",\"activeDeviations\":" + activeDevsJson(grid.activeDeviations);
    out += ",\"hard\":" + gridRowsJson(grid.hard);
    out += ",\"soft\":" + gridRowsJson(grid.soft);
    out += ",\"pairs\":" + gridRowsJson(grid.pairs);
    out += ",\"charlie\":" + gridRowsJson(grid.charlie);
    out += "}";
    out += ",\"recentCards\":" + recent;
    out += ",\"dealerDraws\":" + rankListJson(st.dealerDraws, 12);
    out += ",\"tableHits\":" + rankListJson(st.tableHits, 12);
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
    server.set_base_dir("./static");

    auto state = std::make_shared<SessionState>();
    std::mutex stateMutex;

    server.set_error_handler([](const httplib::Request&, httplib::Response& res) {
        res.set_content(R"({"error":"not found"})", "application/json");
        res.status = 404;
    });

    server.WebSocket("/ws", [state, &stateMutex](const httplib::Request&,
                                                 httplib::ws::WebSocket& ws) {
        std::string msg;
        while (ws.read(msg)) {
            std::lock_guard<std::mutex> lock(stateMutex);

            std::string type;
            jsonGetString(msg, "type", type);

            if (type == "card_input") {
                std::string value, mode;
                jsonGetString(msg, "value", value);
                jsonGetString(msg, "mode", mode);
                bj::Rank r = labelToRank(value);
                if (r != bj::R_NONE && state->engine.recordCard(r)) {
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
                    state->actionLog.push_back({mode, r, sIdx});
                }
            } else if (type == "undo") {
                std::string mode;
                jsonGetString(msg, "mode", mode);
                if (mode.empty()) {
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
                               (!state->splitActive || bj::cardVal(hand[0]) != 1 || rules.resplitAces);
                if (allowed) {
                    if (!state->splitActive) {
                        state->splitActive = true;
                        state->splitOriginRank = hand[0];
                        state->splitsUsed = 1;
                        state->splitHands.clear();
                        state->splitHands.push_back({hand[0]});
                        state->splitHands.push_back({hand[1]});
                        state->activeSplitIdx = 0;
                    } else {
                        bj::Rank r0 = hand[0];
                        bj::Rank r1 = hand[1];
                        state->splitHands[state->activeSplitIdx] = {r0};
                        state->splitHands.insert(state->splitHands.begin() + state->activeSplitIdx + 1, {r1});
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
                    state->activeSplitIdx = 0;
                    state->splitsUsed = 0;
                    state->splitOriginRank = bj::R_NONE;
                }
            } else if (type == "preset") {
                std::string name;
                jsonGetString(msg, "name", name);
                bj::Rules next = (name == "classic")
                    ? bj::Rules::classicPreset(false, 1)
                    : bj::Rules::infinitePreset();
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
                state->betting.consecSkips = 0;
            } else if (type == "round_outcome") {
                std::string result;
                double amount = 0.0;
                if (jsonGetString(msg, "result", result) && jsonGetDouble(msg, "amount", amount) && amount > 1e-6) {
                    const double prevBr = state->betting.bankroll;
                    const int prevSk = state->betting.consecSkips;
                    if (result == "win") {
                        const double delta = std::round(amount * 100.0) / 100.0;
                        state->betting.bankroll = std::round((prevBr + delta) * 100.0) / 100.0;
                        state->sessionPnl = std::round((state->sessionPnl + delta) * 100.0) / 100.0;
                        state->sessionWins++;
                        state->outcomeHistory.push_back({prevBr, delta, true, prevSk});
                    } else if (result == "loss") {
                        const double lossAmt = std::min(prevBr, std::round(amount * 100.0) / 100.0);
                        const double delta = -lossAmt;
                        state->betting.bankroll = std::round(std::max(0.0, prevBr - lossAmt) * 100.0) / 100.0;
                        state->sessionPnl = std::round((state->sessionPnl + delta) * 100.0) / 100.0;
                        state->sessionLosses++;
                        state->outcomeHistory.push_back({prevBr, delta, false, prevSk});
                    }
                    if (state->outcomeHistory.size() > 200) {
                        state->outcomeHistory.erase(state->outcomeHistory.begin());
                    }
                    state->betting.consecSkips = 0;
                    state->clearRoundHands(true);
                }
            } else if (type == "undo_outcome") {
                if (!state->outcomeHistory.empty()) {
                    const OutcomeEntry last = state->outcomeHistory.back();
                    state->outcomeHistory.pop_back();
                    state->betting.bankroll = last.prevBankroll;
                    state->betting.consecSkips = last.prevConsecSkips;
                    state->sessionPnl = std::round((state->sessionPnl - last.delta) * 100.0) / 100.0;
                    if (last.isWin && state->sessionWins > 0) state->sessionWins--;
                    else if (!last.isWin && state->sessionLosses > 0) state->sessionLosses--;
                }
            } else if (type == "reset_session") {
                state->outcomeHistory.clear();
                state->sessionPnl = 0.0;
                state->sessionWins = 0;
                state->sessionLosses = 0;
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

    server.Get("/health", [](const httplib::Request&, httplib::Response& res) {
        res.set_content("ok", "text/plain");
    });

    std::printf("Blackjack CD engine server listening on http://localhost:%d\n", port);
    std::printf("Open http://localhost:%d in your browser.\n", port);
    server.listen("0.0.0.0", port);
    return 0;
}
