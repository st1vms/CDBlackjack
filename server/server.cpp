// server.cpp — HTTP + WebSocket server bridging the web UI to the CD engine.
//
// - Serves the static/ directory (index.html, style.css, app.js).
// - Exposes a WebSocket endpoint (/ws) for bidirectional JSON telemetry.
// - Maintains a single CdEngine instance (single-user local tool).
//
// Uses cpp-httplib (single-header). Build with -I third_party and link nothing
// extra (header-only).

#include <httplib.h>

#include <atomic>
#include <cmath>
#include <mutex>
#include <string>
#include <vector>

#include "engine.h"

namespace {

// Map a UI card label ("A","2".."10","J","Q","K") to a bj::Rank.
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

std::string rankToLabel(bj::Rank r) {
    switch (r) {
        case bj::R_ACE: return "A";
        case bj::R_10: return "10";
        case bj::R_J: return "J";
        case bj::R_Q: return "Q";
        case bj::R_K: return "K";
        default: return std::to_string(static_cast<int>(r));
    }
}

// Minimal JSON helpers (avoid a full JSON lib dependency for this small schema).
// We emit JSON by hand and parse the small command objects with simple scanning.

std::string jsonEscape(const std::string& s) {
    std::string out;
    for (char c : s) {
        if (c == '"' || c == '\\') out.push_back('\\');
        out.push_back(c);
    }
    return out;
}

// Format a double as a valid JSON number. Non-finite values become null.
std::string jsonNum(double v) {
    if (!std::isfinite(v)) return "null";
    char buf[32];
    std::snprintf(buf, sizeof(buf), "%.6f", v);
    return buf;
}

// Build the telemetry JSON from a bj::Telemetry.
std::string telemetryToJson(const bj::Telemetry& t) {
    std::string deckArr;
    for (int r = 1; r < bj::R_COUNT; ++r) {
        if (r > 1) deckArr += ",";
        deckArr += std::to_string(t.deck[r]);
    }
    std::string recent;
    for (size_t i = 0; i < t.recentCards.size(); ++i) {
        if (i) recent += ",";
        recent += "\"" + jsonEscape(t.recentCards[i]) + "\"";
    }
    std::string evHit = jsonNum(t.ev.hit);
    std::string evStand = jsonNum(t.ev.stand);
    std::string evDbl = jsonNum(t.ev.dbl);
    std::string evSplit = jsonNum(t.ev.split);
    std::string evSurr = jsonNum(t.ev.surrender);
    std::string bestEv = jsonNum(t.ev.bestEv);
    std::string edge = jsonNum(t.edge);
    std::string kelly = jsonNum(t.kellyBetUnits);
    std::string tc = jsonNum(t.trueCount);
    std::string dr = jsonNum(t.decksRemaining);
    std::string sf21 = jsonNum(t.sideBets.twentyPlus3);
    std::string sap = jsonNum(t.sideBets.anyPair);
    std::string sh3 = jsonNum(t.sideBets.hot3);
    std::string sbp = jsonNum(t.sideBets.bustItProb);
    std::string sbe = jsonNum(t.sideBets.bustIt);

    std::string out;
    out.reserve(1024);
    out += "{\"rc\":";
    out += std::to_string(t.runningCount);
    out += ",\"tc\":";
    out += tc;
    out += ",\"decksRemaining\":";
    out += dr;
    out += ",\"totalRemaining\":";
    out += std::to_string(t.totalRemaining);
    out += ",\"deck\":[";
    out += deckArr;
    out += "],\"ev\":{";
    out += "\"hit\":";
    out += evHit;
    out += ",\"stand\":";
    out += evStand;
    out += ",\"double\":";
    out += evDbl;
    out += ",\"split\":";
    out += evSplit;
    out += ",\"surrender\":";
    out += evSurr;
    out += "},\"best\":\"";
    out += bj::actionName(t.ev.best);
    out += "\",\"bestEv\":";
    out += bestEv;
    out += ",\"edge\":";
    out += edge;
    out += ",\"kellyFraction\":";
    out += jsonNum(t.kellyFraction);
    out += ",\"kellyBetUnits\":";
    out += kelly;
    out += ",\"sideBets\":{";
    out += "\"twentyPlus3\":";
    out += sf21;
    out += ",\"anyPair\":";
    out += sap;
    out += ",\"hot3\":";
    out += sh3;
    out += ",\"bustItProb\":";
    out += sbp;
    out += ",\"bustIt\":";
    out += sbe;
    out += "},\"charlie\":";
    out += (t.charlie ? "true" : "false");
    out += ",\"playerHand\":\"";
    out += jsonEscape(t.playerHand);
    out += "\",\"dealerUp\":\"";
    out += jsonEscape(t.dealerUp);
    out += "\",\"recentCards\":[";
    out += recent;
    out += "],\"tableHits\":";
    out += t.tableHits;
    out += "}";
    return out;
}

// Extract a string field value from a flat JSON object (simple scanner).
// Looks for "key":"value" or "key":value.
bool jsonGetString(const std::string& json, const std::string& key, std::string& out) {
    std::string needle = "\"" + key + "\"";
    size_t pos = json.find(needle);
    if (pos == std::string::npos) return false;
    pos = json.find(':', pos + needle.size());
    if (pos == std::string::npos) return false;
    ++pos;
    // skip whitespace
    while (pos < json.size() && (json[pos] == ' ' || json[pos] == '\t')) ++pos;
    if (pos >= json.size()) return false;
    if (json[pos] == '"') {
        // string value
        ++pos;
        size_t end = json.find('"', pos);
        if (end == std::string::npos) return false;
        out = json.substr(pos, end - pos);
        return true;
    } else {
        // numeric / literal value
        size_t end = pos;
        while (end < json.size() && json[end] != ',' && json[end] != '}' &&
               json[end] != ' ' && json[end] != '\t') {
            ++end;
        }
        out = json.substr(pos, end - pos);
        return true;
    }
}

bool jsonGetInt(const std::string& json, const std::string& key, int& out) {
    std::string s;
    if (!jsonGetString(json, key, s)) return false;
    try { out = std::stoi(s); return true; } catch (...) { return false; }
}

bool jsonGetBool(const std::string& json, const std::string& key, bool& out) {
    std::string s;
    if (!jsonGetString(json, key, s)) return false;
    out = (s == "true" || s == "1");
    return true;
}

bool jsonGetDouble(const std::string& json, const std::string& key, double& out) {
    std::string s;
    if (!jsonGetString(json, key, s)) return false;
    try { out = std::stod(s); return true; } catch (...) { return false; }
}

}  // namespace

int main(int argc, char** argv) {
    int port = 8080;
    if (argc > 1) {
        try { port = std::stoi(argv[1]); } catch (...) {}
    }

    httplib::Server server;
    server.set_base_dir("./static");

    // Shared engine state (single-user).
    auto engine = std::make_shared<bj::CdEngine>(bj::Rules{});
    std::mutex engineMutex;
    // Infinite Blackjack card routing: each typed card is tagged with a mode.
    //   SHARED    -> base/shared player hand
    //   DEALER    -> dealer up-card
    //   MY_HIT    -> personal hit path (added to the evaluated hand)
    //   TABLE_HIT -> removed from the shoe only (other players' draws)
    std::vector<bj::Rank> sharedHand;   // base hand (SHARED cards)
    std::vector<bj::Rank> myHits;       // personal hit path (MY_HIT cards)
    bj::Rank dealerUp = bj::R_NONE;     // dealer up-card (DEALER)
    // Per-mode undo stacks (LIFO). Undo pops the most-recently-used mode.
    std::vector<bj::Rank> sharedStack;
    std::vector<bj::Rank> dealerStack;
    std::vector<bj::Rank> myHitStack;
    std::vector<bj::Rank> tableHitStack;
    int lastMode = -1;  // index into mode order for undo (0..3)
    double kellyFraction = 0.25;  // default Quarter-Kelly

    // Serve the SPA fallback: any non-/ws GET returns index.html.
    server.set_error_handler([](const httplib::Request&, httplib::Response& res) {
        res.set_content(R"({"error":"not found"})", "application/json");
        res.status = 404;
    });

    // WebSocket endpoint. cpp-httplib invokes this handler once per connection;
    // we pump ws.read() in a loop to receive each message.
    server.WebSocket("/ws", [engine, &sharedHand, &myHits, &dealerUp,
                             &sharedStack, &dealerStack, &myHitStack,
                             &tableHitStack, &lastMode, &kellyFraction,
                             &engineMutex](const httplib::Request&,
                                           httplib::ws::WebSocket& ws) {
        std::string msg;
        while (ws.read(msg)) {
            std::lock_guard<std::mutex> lock(engineMutex);

            std::string type;
            jsonGetString(msg, "type", type);

            if (type == "card_input") {
                std::string value, mode;
                jsonGetString(msg, "value", value);
                jsonGetString(msg, "mode", mode);
                bj::Rank r = labelToRank(value);
                if (r != bj::R_NONE) {
                    // Every physical card is removed from the shoe so the
                    // running count / true count / composition stay accurate.
                    if (engine->recordCard(r)) {
                        if (mode == "SHARED") {
                            sharedHand.push_back(r);
                            sharedStack.push_back(r);
                            lastMode = 0;
                        } else if (mode == "DEALER") {
                            dealerUp = r;
                            dealerStack.push_back(r);
                            lastMode = 1;
                        } else if (mode == "MY_HIT") {
                            myHits.push_back(r);
                            myHitStack.push_back(r);
                            lastMode = 2;
                        } else if (mode == "TABLE_HIT") {
                            // Shoe depletion only; does not touch the hand.
                            tableHitStack.push_back(r);
                            lastMode = 3;
                        }
                    }
                }
            } else if (type == "undo") {
                // Undo the last card of a specific mode (default: the
                // most-recently-used mode). This lets the user clear cards
                // from any mode, not just the one they typed last.
                std::string mode;
                jsonGetString(msg, "mode", mode);
                int m = lastMode;
                if (mode == "SHARED") m = 0;
                else if (mode == "DEALER") m = 1;
                else if (mode == "MY_HIT") m = 2;
                else if (mode == "TABLE_HIT") m = 3;
                if (m >= 0) {
                    std::vector<bj::Rank>* stack = nullptr;
                    if (m == 0) stack = &sharedStack;
                    else if (m == 1) stack = &dealerStack;
                    else if (m == 2) stack = &myHitStack;
                    else stack = &tableHitStack;
                    if (!stack->empty()) {
                        stack->pop_back();
                        engine->undoCard();  // restore the card to the shoe
                        if (m == 0) {
                            if (!sharedHand.empty()) sharedHand.pop_back();
                        } else if (m == 1) {
                            if (dealerStack.empty()) dealerUp = bj::R_NONE;
                        } else if (m == 2) {
                            if (!myHits.empty()) myHits.pop_back();
                        }
                        // lastMode stays; next undo repeats the same mode.
                    }
                }
            } else if (type == "settings") {
                bj::Rules rules = engine->rules();
                int decks;
                if (jsonGetInt(msg, "decks", decks)) rules.decks = decks;
                bool h17, das, enhc, ls;
                if (jsonGetBool(msg, "h17", h17)) rules.dealerHitsSoft17 = h17;
                if (jsonGetBool(msg, "das", das)) rules.doubleAfterSplit = das;
                if (jsonGetBool(msg, "enhc", enhc)) rules.europeanNoHoleCard = enhc;
                if (jsonGetBool(msg, "lateSurrender", ls)) rules.lateSurrender = ls;
                engine->setRules(rules);
            } else if (type == "kelly") {
                double f;
                if (jsonGetDouble(msg, "fraction", f)) kellyFraction = f;
            } else if (type == "round_end") {
                // Round completed: clear the current hand from active
                // evaluation while keeping the depleted shoe state intact.
                //
                // The shoe (engine's recorded-card state) is deliberately
                // left untouched — every card dealt this round (base hand,
                // dealer, my hits, and table/other hits) stays removed from
                // the shoe so the running count, true count, and composition
                // remain accurate for the next round.
                //
                // We only drop the *evaluation* state: the base hand, the
                // personal hit path, and the dealer up-card. The undo stacks
                // for those modes are cleared too, so a later Backspace/'u'
                // cannot resurrect a card from the finished round.
                sharedHand.clear();
                myHits.clear();
                dealerUp = bj::R_NONE;
                sharedStack.clear();
                myHitStack.clear();
                dealerStack.clear();
                lastMode = -1;
            } else if (type == "reset") {
                engine->resetDeck();
                sharedHand.clear();
                myHits.clear();
                dealerUp = bj::R_NONE;
                sharedStack.clear();
                dealerStack.clear();
                myHitStack.clear();
                tableHitStack.clear();
                lastMode = -1;
            }

            // Push telemetry back. The evaluated hand is the shared base hand
            // plus the personal hit path.
            bj::Hand hand;
            hand.reserve(sharedHand.size() + myHits.size());
            for (bj::Rank r : sharedHand) hand.push_back(r);
            for (bj::Rank r : myHits) hand.push_back(r);
            bj::Rank up = (dealerUp == bj::R_NONE) ? bj::R_2 : dealerUp;
            bj::Telemetry t = engine->telemetry(hand, up);
            // When there is no dealer card, report an empty string so the UI
            // can distinguish "no card yet" from a real 2.
            if (dealerUp == bj::R_NONE) t.dealerUp = "";
            // Side bets are evaluated from the player's first two cards + the
            // dealer up-card. Passing only the first two cards (instead of the
            // full hand) keeps the side-bet logic correct and avoids any
            // ambiguity; the dealer-outcome tree is shared with evaluate().
            bj::Hand firstTwo;
            firstTwo.reserve(2);
            for (size_t i = 0; i < 2 && i < hand.size(); ++i) firstTwo.push_back(hand[i]);
            t.sideBets = engine->sideBets(firstTwo, up);
            t.kellyFraction = kellyFraction;
            // Recompute Kelly bet with the UI's fraction.
            double edge = std::max(0.0, t.ev.bestEv);
            t.kellyBetUnits = bj::CdEngine::kellyFraction(edge, 1.0, kellyFraction);
            // Build the last-10 table hits JSON array for the UI.
            {
                std::string th = "[";
                size_t start = tableHitStack.size() > 10 ? tableHitStack.size() - 10 : 0;
                for (size_t i = start; i < tableHitStack.size(); ++i) {
                    if (i > start) th += ",";
                    th += "\"" + rankToLabel(tableHitStack[i]) + "\"";
                }
                th += "]";
                t.tableHits = th;
            }
            ws.send(telemetryToJson(t));
        }
    });

    // Health check.
    server.Get("/health", [](const httplib::Request&, httplib::Response& res) {
        res.set_content("ok", "text/plain");
    });

    std::printf("Blackjack CD engine server listening on http://localhost:%d\n", port);
    std::printf("Open http://localhost:%d in your browser.\n", port);
    server.listen("0.0.0.0", port);
    return 0;
}
