/**
 * Read-only Ballsdex data for the site owner's own tools, behind its own token.
 *
 * GET /.netlify/functions/owner-data?view=<view>      Authorization: Bearer <OWNER_DATA_TOKEN>
 *   status      link + sync status + collection summary
 *   counts      plain counts per ball and per "special | ball", collector points (from the last sync)
 *   completion  owned / missing balls            &specialId=<id>  &refresh=1
 *   raws        rare non-special balls x tier value
 *   crafting    Kievan Rus' and Dragon progress  &mode=any  &ball=<name>
 *   specials    specials list with prices and market summary
 *   market      sale history of one special      &id=<special id>
 *   ratelimit   Ballsdex API limit usage
 *   api         read-only Ballsdex API v2 GET on an allow-listed path (checked again by the bot)
 *               &path=/trade-board  plus that endpoint's own query parameters (e.g. &special_id=62&limit=50)
 *
 * Nothing here changes data. Env: OWNER_DATA_TOKEN (required, at least 32 characters),
 * OWNER_DATA_USER_ID (optional Discord id, defaults to the owner).
 */

const { botApiFetch } = require("../lib/bot-api");
const { json } = require("../lib/http");
const { safeEqual, describeRequest } = require("../lib/api-key");

const OWNER_ID = "334411435633541121";
const VIEWS = ["status", "counts", "completion", "raws", "crafting", "specials", "market", "ratelimit", "api"];
const API_PATH = /^\/[a-z0-9\-\/]{1,79}$/;

function authorize(event) {
    const token = process.env.OWNER_DATA_TOKEN;
    if (!token || token.length < 32) return json(503, { error: "Owner data access is not configured." });
    const header = String(event.headers?.authorization || event.headers?.Authorization || "");
    const provided = header.startsWith("Bearer ") ? header.slice(7).trim() : "";
    if (!provided || !safeEqual(provided, token)) {
        console.warn("Owner data: rejected request", describeRequest(event));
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
        case "api": {
            if (!API_PATH.test(String(params.path || ""))) return null;
            query.set("path", params.path);
            for (const [key, value] of Object.entries(params)) {
                if (key === "view" || key === "path") continue;
                if (/^[a-z_]{1,30}$/.test(key) && typeof value === "string" && value.length <= 100) query.set(key, value);
            }
            return withQuery(`${base}/api`, query);
        }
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
    const userId = /^\d{17,20}$/.test(process.env.OWNER_DATA_USER_ID || "") ? process.env.OWNER_DATA_USER_ID : OWNER_ID;
    const path = botPath(view, params, userId);
    if (!path) return json(400, { error: view === "market" ? "Missing or invalid id" : view === "api" ? "Missing or invalid path" : "Unknown view", views: VIEWS });

    try {
        const response = await botApiFetch(path);
        const data = await response.json().catch(() => ({}));
        if (response.status >= 500) console.error("Owner data: bot error", response.status, view);
        return json(response.status >= 500 ? 502 : response.status, data);
    } catch (error) {
        console.error("Owner data: bot request failed:", error.message);
        return json(502, { error: "The bot is not responding. Try again in a moment." });
    }
};
