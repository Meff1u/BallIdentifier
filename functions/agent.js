/**
 * Read-only Ballsdex data for the owner's trading agent (Claude project), behind its own token.
 *
 * GET /.netlify/functions/agent?view=<view>      Authorization: Bearer <AGENT_API_TOKEN>
 *   status      link + sync status + collection summary
 *   counts      plain counts per ball and per "special | ball", collector points (from the last sync)
 *   completion  owned / missing balls            &specialId=<id>  &refresh=1
 *   raws        rare non-special balls x tier value
 *   crafting    Kievan Rus' and Dragon progress  &mode=any  &ball=<name>
 *   specials    specials list with prices and market summary
 *   market      sale history of one special      &id=<special id>
 *   ratelimit   Ballsdex API limit usage
 *
 * Nothing here changes data. Env: AGENT_API_TOKEN (required, at least 32 characters),
 * AGENT_USER_ID (optional Discord id, defaults to the owner).
 */

const { botApiFetch } = require("../lib/bot-api");
const { json } = require("../lib/http");
const { safeEqual, describeRequest } = require("../lib/api-key");

const OWNER_ID = "334411435633541121";
const VIEWS = ["status", "counts", "completion", "raws", "crafting", "specials", "market", "ratelimit"];

function authorize(event) {
    const token = process.env.AGENT_API_TOKEN;
    if (!token || token.length < 32) return json(503, { error: "Agent access is not configured." });
    const header = String(event.headers?.authorization || event.headers?.Authorization || "");
    const provided = header.startsWith("Bearer ") ? header.slice(7).trim() : "";
    if (!provided || !safeEqual(provided, token)) {
        console.warn("Agent: rejected request", describeRequest(event));
        return json(401, { error: "Unauthorized" });
    }
    return null;
}

const withQuery = (path, query) => (query.toString() ? `${path}?${query}` : path);

function botPath(view, params, userId) {
    const base = `/api/users/${userId}/ballsdex`;
    const query = new URLSearchParams();
    switch (view) {
        case "status":
            return base;
        case "counts":
            return `${base}/counts`;
        case "completion":
            if (/^\d{1,6}$/.test(String(params.specialId || ""))) query.set("specialId", params.specialId);
            if (params.refresh === "1") query.set("refresh", "1");
            return withQuery(`${base}/completion`, query);
        case "raws":
            return `${base}/raws`;
        case "crafting":
            if (params.mode === "any") query.set("mode", "any");
            if (typeof params.ball === "string" && params.ball) query.set("ball", params.ball.slice(0, 100));
            return withQuery(`${base}/crafting`, query);
        case "specials":
            return "/api/specials";
        case "market":
            return /^\d{1,6}$/.test(String(params.id || "")) ? `/api/specials/${params.id}/market` : null;
        case "ratelimit":
            return `${base}/ratelimit`;
        default:
            return null;
    }
}

exports.handler = async (event) => {
    if (event.httpMethod !== "GET") return json(405, { error: "Method not allowed" });
    const denied = authorize(event);
    if (denied) return denied;

    const params = event.queryStringParameters || {};
    const view = String(params.view || "");
    const userId = /^\d{17,20}$/.test(process.env.AGENT_USER_ID || "") ? process.env.AGENT_USER_ID : OWNER_ID;
    const path = botPath(view, params, userId);
    if (!path) return json(400, { error: view === "market" ? "Missing or invalid id" : "Unknown view", views: VIEWS });

    try {
        const response = await botApiFetch(path);
        const data = await response.json().catch(() => ({}));
        if (response.status >= 500) console.error("Agent: bot error", response.status, view);
        return json(response.status >= 500 ? 502 : response.status, data);
    } catch (error) {
        console.error("Agent: bot request failed:", error.message);
        return json(502, { error: "The bot is not responding. Try again in a moment." });
    }
};
