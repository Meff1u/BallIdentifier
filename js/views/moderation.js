/**
 * Moderation (owner only): Ballsdex sync status with a cancel button, bot health,
 * database and disk usage, a manual dex data refresh, the supported dexes (add / on-off / delete) and the latest important logs.
 * Opened from the profile menu.
 */

import { h, icon, img, fmt, timeAgo, formatDuration } from "../core/dom.js";
import { toast, confirmDialog } from "../core/ui.js";
import { api, ApiError } from "../core/api.js";
import { getUser, onAuthChange, sessionReady, loadSession, sessionExpired } from "../core/auth.js";
import { createDexesCard } from "./moderation-dexes.js";
import { createDeployCard } from "./moderation-deploy.js";
import { createUsersCard } from "./moderation-users.js";

export const OWNER_ID = "334411435633541121";

/** " · about 3m 20s left" while balls are being fetched (the bot's etaMs), or a note until there is enough data */
function etaText({ phase, etaMs, total } = {}) {
    if (phase !== "balls" || !total) return "";
    if (!Number.isFinite(etaMs)) return " · estimating the time left…";
    const seconds = Math.max(1, Math.round(etaMs / 1000));
    return ` · about ${seconds < 60 ? `${seconds}s` : formatDuration(Math.round(seconds / 5) * 5000)} left`;
}
const LOG_TABS = [
    ["ERRORS", "Errors"],
    ["BALLSDEX", "Ballsdex"],
    ["CATCH_STATS", "Catch stats"],
    ["COLLECTORS", "Collectors"],
    ["API", "API"],
    ["VOTES", "Votes"],
    ["SPECIALS", "Specials"],
    ["SYSTEM", "System"],
];

export function createView() {
    let visible = false;
    let data = null;
    let logTab = "ERRORS";
    let resources = null;
    let resourcesError = "";

    const body = h("div.mod-body");
    // Kept between refreshes (it has its own data and open dialogs)
    const dexes = createDexesCard({
        handleError: (error) => handleError(error),
        onChange: () => {
            deployCard.load();
            loadOverview();
        },
    });
    const deployCard = createDeployCard({ handleError: (error) => handleError(error) });
    const users = createUsersCard({ handleError: (error) => handleError(error) });
    const el = h(
        "section.view",
        { dataset: { view: "moderation" }, "aria-labelledby": "mod-title" },
        h("div.page-head", h("h1", { id: "mod-title" }, "Moderation"), h("p", "Owner tools: sync status, bot health, users, dexes and recent logs. Everything loads when you open the page; use the refresh button on a tile to update it. Changes you make refresh the affected tiles.")),
        body,
    );

    /** Refresh button of the tiles fed by the overview request (sync, bot, logs). */
    function refreshOverviewButton() {
        const button = h("button.btn.btn-ghost.btn-sm", { type: "button" }, icon("refresh-cw", "icon-sm"), h("span", "Refresh"));
        button.addEventListener("click", () => {
            button.disabled = true;
            loadOverview().finally(() => {
                button.disabled = false;
            });
        });
        return button;
    }

    function person(id) {
        const p = data?.people?.[id] || { id };
        return h(
            "span.mod-person",
            img(p.avatarUrl || "https://cdn.discordapp.com/embed/avatars/0.png", "", "col-avatar", { width: 28, height: 28 }),
            h("span", h("b", p.name || "Unknown user"), h("span.subtle", p.username ? ` @${p.username} · ${id}` : ` ${id}`)),
        );
    }

    /** Switches that stop everyone but the owner from syncing (the Ballsdex tab shows them a note). */
    function switchesBlock(switches = {}) {
        const toggle = (key, title, hint) => {
            const input = h("input", { type: "checkbox", checked: !switches[key] });
            input.addEventListener("change", async () => {
                input.disabled = true;
                try {
                    const result = await api("admin", { method: "POST", body: { action: "sync-switches", [key]: !input.checked } });
                    data.sync.switches = result.switches;
                    toast(`${title} ${result.switches[key] ? "turned off for everyone" : "turned back on"}.`, result.switches[key] ? "info" : "success");
                } catch (error) {
                    input.checked = !input.checked;
                    handleError(error);
                } finally {
                    input.disabled = false;
                }
            });
            return h("label.switch.mod-switch", h("span", h("b", title), h("small.hint", hint)), input);
        };
        return h(
            "div.mod-switches",
            toggle("syncDisabled", "Syncing", "Off: nobody can start a sync, and paused ones wait until it's back on. A sync that's running now finishes."),
            toggle("fastSyncDisabled", "Fast Sync", "Off: nobody can import a /player settings export."),
            h("p.subtle", "You can still use both yourself while they're off."),
        );
    }

    function syncCard() {
        const sync = data.sync;
        const active = sync.active;
        const card = h("section.card.panel.mod-card", h("h2", icon("refresh-cw"), "Ballsdex sync"), switchesBlock(sync.switches));
        if (!active) {
            card.append(h("p.mod-state", h("span.badge", "Idle"), " No sync is running."));
        } else {
            const progress = active.progress || {};
            const ratio = progress.total ? Math.min(1, progress.fetched / progress.total) : null;
            const fill = h("div.meter-fill");
            if (ratio !== null) fill.style.width = `${Math.round(ratio * 100)}%`;
            const cancelBtn = h("button.btn.btn-danger.btn-sm", { type: "button", disabled: active.cancelRequested }, icon("circle-stop", "icon-sm"), h("span", active.cancelRequested ? "Cancelling…" : "Cancel sync"));
            cancelBtn.addEventListener("click", async () => {
                const ok = await confirmDialog({
                    title: "Cancel this sync?",
                    message: "It stops after the current page. The user gets a notification and can start again in 5 minutes.",
                    confirmLabel: "Cancel sync",
                    danger: true,
                });
                if (!ok) return;
                cancelBtn.disabled = true;
                try {
                    await api("admin", { method: "POST", body: { action: "cancel-sync" } });
                    toast("Sync cancelled.", "success");
                    loadOverview();
                } catch (error) {
                    handleError(error);
                    cancelBtn.disabled = false;
                }
            });
            card.append(
                h("p.mod-state", h("span.badge.badge-accent", "Running"), active.resumed ? h("span.badge", "Resumed after restart") : null),
                person(active.userId),
                h(
                    "div.meter",
                    h("div.meter-head", h("span", progress.phase === "saving" ? "Saving" : "Balls fetched"), h("span.num", `${fmt(progress.fetched || 0)}${progress.total ? ` / ${fmt(progress.total)}` : ""}`)),
                    h("div.meter-track", { class: ratio === null ? "is-indeterminate" : "" }, fill),
                ),
                h("p.subtle", `Started ${active.startedAt ? timeAgo(active.startedAt) : "just now"}`, etaText(progress)),
                h("div.mod-actions", cancelBtn),
            );
        }
        const queue = [
            ...sync.waiting.map((id) => [id, "Waiting for the slot"]),
            ...sync.resumeQueue.map((id) => [id, "Queued to resume"]),
            ...(sync.paused || []).map((entry) => [entry.userId, `Paused at ${fmt(entry.fetched || 0)} balls${{ ballsdex: " (Ballsdex isn't responding)", database: " (database isn't responding)" }[entry.reason] || ""} · continues ${timeAgo(entry.resumeAt)}`]),
        ];
        if (queue.length) {
            card.append(h("h3", "Waiting"), h("ul.mod-list", queue.map(([id, why]) => h("li", person(id), h("span.badge", why)))));
        }
        card.append(
            h("dl.kv.mod-kv", h("div", h("dt", "Linked accounts"), h("dd", fmt(sync.linkedAccounts))), h("div", h("dt", "Synced in the last 24 h"), h("dd", fmt(sync.syncedLast24h))), h("div", h("dt", "Synced all time"), h("dd", fmt(sync.syncedAllTime)))),
            h("div.mod-actions", refreshOverviewButton()),
        );
        return card;
    }

    function botCard() {
        const bot = data.bot;
        const refreshBtn = h("button.btn.btn-sm", { type: "button" }, icon("refresh-cw", "icon-sm"), h("span", "Reload dex data now"));
        refreshBtn.addEventListener("click", async () => {
            refreshBtn.disabled = true;
            try {
                await api("admin", { method: "POST", body: { action: "refresh-data" } });
                toast("Dex data reloaded.", "success");
                loadOverview();
            } catch (error) {
                handleError(error);
            } finally {
                refreshBtn.disabled = false;
            }
        });
        return h(
            "section.card.panel.mod-card",
            h("h2", icon("bot"), "Bot"),
            h(
                "dl.kv.mod-kv",
                h("div", h("dt", "Uptime"), h("dd.text", formatDuration(bot.uptimeMs))),
                h("div", h("dt", "Ping"), h("dd", `${fmt(bot.pingMs)} ms`)),
                h("div", h("dt", "Servers"), h("dd", fmt(bot.guilds))),
                h("div", h("dt", "Memory"), h("dd", `${fmt(bot.memoryMb)} MB`)),
                h("div", h("dt", "Database"), h("dd.text", { class: bot.database === "ok" ? "mod-ok" : "mod-bad" }, bot.database === "ok" ? "Connected" : "Unavailable")),
                h("div", h("dt", "Active upvoters"), h("dd", fmt(bot.upvoters))),
            ),
            h(
                "p.subtle",
                `Dex data loaded ${bot.lastDataRefresh ? timeAgo(bot.lastDataRefresh) : "—"}: `,
                Object.entries(bot.dexes || {})
                    .map(([key, count]) => `${key} ${fmt(count)}`)
                    .join(" · "),
            ),
            h("div.mod-actions", refreshBtn, refreshOverviewButton()),
        );
    }

    function bytes(value) {
        if (!Number.isFinite(value)) return "unknown";
        const units = ["B", "KB", "MB", "GB", "TB"];
        let i = 0;
        let n = value;
        while (n >= 1024 && i < units.length - 1) {
            n /= 1024;
            i++;
        }
        return `${n >= 100 || i === 0 ? Math.round(n) : n.toFixed(1)} ${units[i]}`;
    }

    /** Usage bar only when both numbers are real; otherwise the value and an "unknown" note. */
    function usageRow(label, used, total, note) {
        const known = Number.isFinite(used) && Number.isFinite(total) && total > 0;
        const fill = h("div.meter-fill");
        if (known) fill.style.width = `${Math.min(100, Math.round((used / total) * 100))}%`;
        return h(
            "div.meter",
            h("div.meter-head", h("span", label), h("span.num", known ? `${bytes(used)} / ${bytes(total)} (${Math.round((used / total) * 100)}%)` : `${bytes(used)} used · capacity unknown`)),
            known ? h("div.meter-track", fill) : null,
            note ? h("p.subtle", note) : null,
        );
    }

    function resourcesCard() {
        const refreshBtn = h("button.btn.btn-sm", { type: "button" }, icon("refresh-cw", "icon-sm"), h("span", "Refresh"));
        refreshBtn.addEventListener("click", loadResources);
        const card = h("section.card.panel.mod-card", h("h2", icon("server"), "Resources"));
        if (!resources) {
            card.append(h("p.subtle", resourcesError || "Loading…"), h("div.mod-actions", refreshBtn));
            return card;
        }
        const db = resources.database || {};
        const disk = resources.disk || {};
        if (!db.available) card.append(h("p.subtle", "Database: usage unavailable right now."));
        else {
            card.append(
                h("h3", "Database"),
                usageRow("Data stored", db.storageBytes ?? db.dataBytes, db.capacityBytes, db.capacitySource === "configured" ? "Capacity is the quota set in the bot's .env (DB_STORAGE_LIMIT_MB)." : "The database doesn't report its quota. Set DB_STORAGE_LIMIT_MB in the bot's .env to show it."),
                h("dl.kv.mod-kv", h("div", h("dt", "Data size"), h("dd.text", bytes(db.dataBytes))), h("div", h("dt", "Indexes"), h("dd.text", bytes(db.indexBytes))), h("div", h("dt", "Collections"), h("dd", fmt(db.collections))), h("div", h("dt", "Documents"), h("dd", fmt(db.objects)))),
                ...(db.clusterDiskBytes ? [h("p.subtle", `The server reports ${bytes(db.clusterDiskUsedBytes)} used of ${bytes(db.clusterDiskBytes)} on its disk (shared by everything on it).`)] : []),
            );
        }
        card.append(h("h3", "Bot disk"));
        if (disk.totalBytes === null || disk.totalBytes === undefined) card.append(h("p.subtle", "The disk size can't be read here."));
        else card.append(usageRow("Disk (the whole server disk, not only the bot)", disk.usedBytes, disk.totalBytes));
        if (Number.isFinite(disk.botDataBytes)) card.append(h("p.subtle", `Bot data folder: ${bytes(disk.botDataBytes)}${disk.botDataComplete ? "" : " (partial count)"}.`));
        card.append(h("p.subtle", `Checked ${timeAgo(resources.checkedAt)}.`), h("div.mod-actions", refreshBtn));
        return card;
    }

    async function loadResources() {
        try {
            resources = await api("admin", { query: { view: "resources" } });
            resourcesError = "";
        } catch (error) {
            if (error instanceof ApiError && error.status === 401) return handleError(error);
            resourcesError = "Couldn't load the usage.";
        }
        render();
    }

    function logsCard() {
        const logs = data.logs || {};
        const tabs = LOG_TABS.map(([id, label]) =>
            h(
                "button",
                {
                    type: "button",
                    "aria-pressed": String(id === logTab),
                    onclick: () => {
                        logTab = id;
                        render();
                    },
                },
                label,
                logs[id]?.length ? h("span.mod-count", String(logs[id].length)) : null,
            ),
        );
        const lines = logs[logTab] || [];
        return h(
            "section.card.panel.mod-card.mod-logs",
            h("h2", icon("list"), "Recent logs"),
            h("div.segmented.mod-tabs", { role: "group", "aria-label": "Log category" }, tabs),
            lines.length
                ? h("ol.mod-log", lines.map((line) => h("li", h("time", { dateTime: line.at, title: new Date(line.at).toLocaleString("en-GB") }, timeAgo(line.at)), h("span", line.text))))
                : h("p.subtle", "Nothing since the bot started."),
            h("p.subtle", "Kept in memory since the last restart. Everything is also in the log threads on Discord."),
            h("div.mod-actions", refreshOverviewButton()),
        );
    }

    function render() {
        if (!data) return;
        body.replaceChildren(h("div.mod-grid", syncCard(), botCard()), resourcesCard(), users.el, dexes.el, deployCard.el, logsCard());
    }

    function handleError(error) {
        if (error instanceof ApiError && error.status === 401) {
            sessionExpired();
            return;
        }
        toast(error.message, "error");
    }

    /** Opening the page: the session and owner check, then every tile loads once. */
    async function loadAll() {
        if (!visible) return;
        if (!sessionReady()) {
            await loadSession();
        }
        if (getUser()?.id !== OWNER_ID) {
            body.replaceChildren(h("div.card.empty", h("div.empty-icon", icon("lock", "icon-lg")), h("h2", "Owner only"), h("p", "This page is only for the BallIdentifier owner.")));
            return;
        }
        if (!data) body.replaceChildren(h("div.skeleton", { style: { height: "240px" } }));
        dexes.load();
        users.load();
        loadResources();
        deployCard.load();
        await loadOverview();
    }

    /** Sync status, bot health and logs (one request; the tiles using it have their own refresh buttons). */
    async function loadOverview() {
        try {
            data = await api("admin");
            render();
        } catch (error) {
            if (!data) body.replaceChildren(h("div.card.empty", h("h2", "Couldn't load"), h("p", error.message)));
            else if (!(error instanceof ApiError && error.status === 429)) handleError(error);
        }
    }

    onAuthChange(() => {
        data = null;
        if (visible) loadAll();
    });

    return {
        el,
        show() {
            visible = true;
            loadAll();
        },
        hide() {
            visible = false;
        },
    };
}
