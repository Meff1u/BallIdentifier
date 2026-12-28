/**
 * Collectors — who collects which ball, in every dex (same data as /collectors in the bot).
 * Logged-in users can add themselves as a collector of any ball, or remove themselves. Entries are Verified or
 * Unverified (Ballsdex: checked against the last sync; other dexes: the owner verifies by hand).
 */

import { h, icon, img, fmt, storage, store, timeAgo } from "../core/dom.js";
import { toast, openDialog, confirmDialog } from "../core/ui.js";
import { api, ApiError } from "../core/api.js";
import { getUser, onAuthChange, login, sessionExpired } from "../core/auth.js";
import { getDexList, getDex, compressedArtUrl } from "../core/data.js";
import { createSpecialsPanel } from "./collectors-specials.js";

const PAGE = 48;
const FILTERS = [
    { id: "with", label: "With collectors" },
    { id: "all", label: "All collectibles" },
    { id: "mine", label: "Mine" },
];
const STATUS_FILTERS = [
    { id: "any", label: "Any status" },
    { id: "verified", label: "Verified" },
    { id: "unverified", label: "Unverified" },
];

export function createView() {
    let dex = storage("collectorsDex", "Ballsdex");
    let filter = "with";
    let statusFilter = "any";
    let balls = []; // [{ id, name, rarity, cc }]
    let entries = {}; // ballId -> [collector]
    let viewer = null;
    let shown = PAGE;
    let loadToken = 0;
    let visible = false;
    let refreshTimer = null;

    const dexSelect = h("select.select", { "aria-label": "Dex" });
    const search = h("input.input", { type: "search", placeholder: "Search collectibles", "aria-label": "Search collectibles", autocomplete: "off", spellcheck: false });
    const filterBtns = FILTERS.map((f) => h("button", { type: "button", "aria-pressed": String(f.id === filter), onclick: () => setFilter(f.id) }, f.label));
    const statusBtns = STATUS_FILTERS.map((f) => h("button", { type: "button", "aria-pressed": String(f.id === statusFilter), onclick: () => setStatusFilter(f.id) }, f.label));
    const metaCount = h("span.num");
    const metaHint = h("span");
    const grid = h("div.col-grid", { role: "list" });
    const moreBtn = h("button.btn", { type: "button", hidden: true, onclick: () => ((shown += PAGE), paint()) }, h("span", "Show more"));
    const emptyEl = h("div.empty", { hidden: true }, h("div.empty-icon", icon("users")), h("h2", "No collectors here"), h("p"));

    const ballsPanel = h(
        "div",
        h(
            "div.arts-toolbar.col-toolbar",
            h("div.toolbar-row", h("label.input-icon", icon("search"), search)),
            h("div.toolbar-row", dexSelect),
        ),
        h("div.col-filters", h("div.segmented", { role: "group", "aria-label": "Show" }, filterBtns), h("div.segmented", { role: "group", "aria-label": "Status" }, statusBtns)),
        h("div.arts-meta", metaCount, metaHint),
        grid,
        h("div.col-more", moreBtn),
        emptyEl,
    );
    const specialsPanel = createSpecialsPanel();
    specialsPanel.el.hidden = true;
    const tabBalls = h("a", { href: "/collectors" }, icon("layers", "icon-sm"), "Collectibles");
    const tabSpecials = h("a", { href: "/collectors/specials" }, icon("sparkles", "icon-sm"), "Specials");
    let mode = "balls";

    const el = h(
        "section.view",
        { dataset: { view: "collectors" }, "aria-labelledby": "collectors-title" },
        h("div.page-head", h("h1", { id: "collectors-title" }, "Collectors"), h("p", "Who collects which collectible or special. Collect one yourself? Log in and add yourself to it.")),
        h("div.tabs-bar", h("nav.segmented", { "aria-label": "Collectors sections" }, tabBalls, tabSpecials)),
        ballsPanel,
        specialsPanel.el,
    );

    /* ----- Data ----- */

    async function init() {
        const { dexes } = await getDexList();
        if (!dexes.includes(dex)) dex = dexes[0];
        dexSelect.replaceChildren(...dexes.map((name) => h("option", { value: name, selected: name === dex }, name)));
        await load();
    }

    async function load() {
        const token = ++loadToken;
        grid.replaceChildren(...Array.from({ length: 6 }, () => h("div.skeleton.col-skeleton")));
        emptyEl.hidden = true;
        moreBtn.hidden = true;
        try {
            const [dexData, result] = await Promise.all([getDex(dex), api("collectors", { query: { dex } })]);
            if (token !== loadToken) return;
            balls = Object.entries(dexData)
                .filter(([, data]) => data && data.id !== undefined)
                .map(([name, data]) => ({ id: Number(data.id), name, rarity: data.rarity, cc: data.cc }));
            entries = result.entries || {};
            viewer = result.viewer;
            shown = PAGE;
            paint();
            clearTimeout(refreshTimer);
            // The bot is still looking up some Discord names: refresh once they're ready
            if (result.pendingProfiles > 0) refreshTimer = setTimeout(() => visible && reloadCollectors(), 15000);
        } catch (error) {
            if (token !== loadToken) return;
            grid.replaceChildren();
            emptyEl.hidden = false;
            emptyEl.querySelector("h2").textContent = "Couldn't load collectors";
            emptyEl.querySelector("p").textContent = error.message;
        }
    }

    async function reloadCollectors({ fresh = false } = {}) {
        const token = loadToken;
        try {
            const result = await api("collectors", { query: fresh ? { dex, fresh: "1" } : { dex } });
            if (token !== loadToken) return; // another dex was picked meanwhile
            entries = result.entries || {};
            viewer = result.viewer;
            paint();
            clearTimeout(refreshTimer);
            if (result.pendingProfiles > 0) refreshTimer = setTimeout(() => visible && reloadCollectors(), 15000);
        } catch {
            /* keep what's shown */
        }
    }

    /* ----- Rendering ----- */

    const myId = () => viewer?.id || getUser()?.id || null;
    const collectorsOf = (ball) => entries[ball.id] || [];
    // The collectors shown on the cards: all of them, or only the verified / unverified ones
    const listedOf = (ball) => (statusFilter === "any" ? collectorsOf(ball) : collectorsOf(ball).filter((c) => (c.source === "verified") === (statusFilter === "verified")));
    const isMine = (ball) => Boolean(myId()) && collectorsOf(ball).some((c) => c.id === myId());
    const displayName = (c) => c.name || (c.missing ? "Unknown user" : `User ${c.id.slice(-4)}`);

    function filtered() {
        const query = search.value.trim().toLowerCase();
        let list = balls.filter((ball) => !query || ball.name.toLowerCase().includes(query) || String(ball.id) === query);
        if (filter === "with" || statusFilter !== "any") list = list.filter((ball) => listedOf(ball).length);
        if (filter === "mine") list = list.filter(isMine);
        const byRarity = (a, b) => (a.rarity ?? 9999) - (b.rarity ?? 9999) || a.name.localeCompare(b.name);
        return filter === "all" ? list.sort(byRarity) : list.sort((a, b) => listedOf(b).length - listedOf(a).length || byRarity(a, b));
    }

    function avatarStack(collectors) {
        const head = collectors.slice(0, 5);
        return h(
            "div.col-stack",
            head.map((c) => img(c.avatarUrl, "", "col-avatar", { width: 28, height: 28 })),
            collectors.length > head.length ? h("span.col-more-count", `+${collectors.length - head.length}`) : null,
        );
    }

    function card(ball) {
        const collectors = listedOf(ball);
        const mine = isMine(ball);
        return h(
            "button.col-card",
            { type: "button", role: "listitem", class: mine ? "is-mine" : "", onclick: () => openBall(ball) },
            h("span.col-art", img(compressedArtUrl(dex, ball.name), "", "", { width: 64, height: 64 })),
            h(
                "span.col-body",
                h("span.col-name", ball.name),
                h("span.col-meta", ball.rarity !== undefined ? `T${ball.rarity}` : null, ball.cc ? ` · needs ${ball.cc}` : null, mine ? h("span.badge.badge-accent", "You") : null),
                collectors.length
                    ? h("span.col-who", avatarStack(collectors), h("span", `${fmt(collectors.length)} collector${collectors.length === 1 ? "" : "s"}`))
                    : h("span.col-who.subtle", "No collectors yet"),
            ),
        );
    }

    function paint() {
        const list = filtered();
        const people = new Set(Object.values(entries).flat().filter((c) => statusFilter === "any" || (c.source === "verified") === (statusFilter === "verified")).map((c) => c.id));
        metaCount.textContent = `${fmt(list.length)} ${list.length === 1 ? "collectible" : "collectibles"}`;
        metaHint.textContent = `${fmt(people.size)} collectors in ${dex}`;
        grid.replaceChildren(...list.slice(0, shown).map(card));
        moreBtn.hidden = list.length <= shown;
        emptyEl.hidden = list.length > 0;
        if (!list.length) {
            emptyEl.querySelector("h2").textContent = filter === "mine" ? "You're not a collector here yet" : "No collectors here";
            emptyEl.querySelector("p").textContent = filter === "with" ? "Switch to All collectibles to find one and add yourself." : search.value ? "Try a different spelling." : "Pick a collectible from All collectibles and add yourself.";
        }
        filterBtns.forEach((btn, index) => btn.setAttribute("aria-pressed", String(FILTERS[index].id === filter)));
        statusBtns.forEach((btn, index) => btn.setAttribute("aria-pressed", String(STATUS_FILTERS[index].id === statusFilter)));
        filterBtns[2].hidden = !myId();
    }

    function setStatusFilter(id) {
        statusFilter = id;
        shown = PAGE;
        paint();
    }

    function setFilter(id) {
        filter = id;
        shown = PAGE;
        paint();
    }

    /* ----- Ball dialog ----- */

    function openBall(ball) {
        let dialogRef = null;
        const listEl = h("ul.col-list");
        const actions = h("div.col-actions");
        const adminRow = h("div.col-admin");

        function fill() {
            const collectors = collectorsOf(ball);
            const me = myId();
            listEl.replaceChildren(
                ...(collectors.length
                    ? collectors.map((c) =>
                          h(
                              "li",
                              img(c.avatarUrl, "", "col-avatar col-avatar-lg", { width: 40, height: 40 }),
                              h(
                                  "div.col-person",
                                  // Users with a public profile: their name opens it
                                  c.hasProfile ? h("a", { href: `/u/${c.id}`, onclick: () => dialogRef?.close() }, h("b", displayName(c))) : h("b", displayName(c)),
                                  h("span.subtle", c.username ? `@${c.username}` : c.id),
                              ),
                              h(
                                  "div.col-tags",
                                  c.source === "verified" ? h("span.badge.badge-success", icon("shield-check", "icon-sm"), "Verified") : h("span.badge", { title: c.addedAt ? `Added ${timeAgo(c.addedAt)}` : "" }, "Unverified"),
                                  viewer?.canModerate
                                      ? h(
                                            "button.btn.btn-sm",
                                            { type: "button", "aria-label": c.source === "verified" ? `Make ${displayName(c)} unverified` : `Verify ${displayName(c)}`, onclick: () => setStatus(ball, c) },
                                            icon("shield-check", "icon-sm"),
                                            h("span", c.source === "verified" ? "Make unverified" : "Verify"),
                                        )
                                      : null,
                                  viewer?.canModerate || (c.id === me && c.origin !== "data")
                                      ? h("button.icon-btn", { type: "button", "aria-label": c.id === me ? "Remove me" : `Remove ${displayName(c)}`, onclick: () => remove(ball, c) }, icon("trash-2"))
                                      : null,
                              ),
                          ),
                      )
                    : [h("li.subtle", "Nobody has added themselves yet.")]),
            );

            const mine = collectors.find((c) => c.id === me);
            if (!getUser()) {
                actions.replaceChildren(h("button.btn.btn-discord", { type: "button", onclick: () => login("#/collectors") }, icon("discord"), h("span", "Log in to add yourself")));
            } else if (!mine) {
                const addBtn = h("button.btn.btn-primary", { type: "button", onclick: () => add(ball, addBtn) }, icon("plus"), h("span", "I'm a collector"));
                const needed = Math.ceil(Number(String(ball.cc ?? "").replace(/\D/g, "")) / 2);
                // (replaceChildren turns a null into the text "null", so only real nodes are passed)
                actions.replaceChildren(
                    ...[
                        dex === "Ballsdex"
                            ? h("p.subtle.col-req", `You get Verified if your last Ballsdex sync shows${Number.isFinite(needed) && needed > 0 ? ` at least ${needed} ${ball.name}` : " enough of this collectible"}; otherwise (or without a sync) you're added as Unverified.`)
                            : h("p.subtle.col-req", "You're added as Unverified; the owner can verify you. Max 5 unverified per dex."),
                        addBtn,
                    ].filter(Boolean),
                );
            } else if (mine.origin === "data" && !viewer?.canModerate) {
                actions.replaceChildren(h("p.subtle", icon("shield-check", "icon-sm"), " You're on the verified list for this collectible."));
            } else {
                actions.replaceChildren(h("button.btn.btn-danger", { type: "button", onclick: () => remove(ball, mine) }, icon("trash-2"), h("span", "Remove me")));
            }

            // Owner: add anyone by Discord ID, straight to verified
            if (viewer?.canModerate) {
                const idInput = h("input.input", { type: "text", inputMode: "numeric", placeholder: "Discord user ID", "aria-label": "Discord user ID", autocomplete: "off", spellcheck: false });
                const addIdBtn = h("button.btn", { type: "button" }, icon("shield-check"), h("span", "Add as verified"));
                const submit = async () => {
                    const userId = idInput.value.trim();
                    if (!/^\d{17,20}$/.test(userId)) {
                        toast("That isn't a Discord user ID (17-20 digits).", "error");
                        idInput.focus();
                        return;
                    }
                    addIdBtn.disabled = true;
                    try {
                        await api("collectors", { method: "POST", body: { action: "add", dex, ballId: ball.id, userId } });
                        toast(`Added as a verified collector of ${ball.name}.`, "success");
                        await reloadCollectors({ fresh: true });
                        fill();
                    } catch (error) {
                        handleError(error);
                        addIdBtn.disabled = false;
                    }
                };
                addIdBtn.addEventListener("click", submit);
                idInput.addEventListener("keydown", (event) => {
                    if (event.key === "Enter") submit();
                });
                adminRow.replaceChildren(idInput, addIdBtn);
            }
        }

        async function add(ballToAdd, btn) {
            btn.disabled = true;
            try {
                const result = await api("collectors", { method: "POST", body: { action: "add", dex, ballId: ballToAdd.id } });
                toast(result.status === "verified" ? `You're now a verified collector of ${ballToAdd.name}.` : `You're now an unverified collector of ${ballToAdd.name}.${result.reason ? ` ${result.reason}` : ""}`, "success");
                await reloadCollectors({ fresh: true });
                fill();
            } catch (error) {
                handleError(error);
                btn.disabled = false;
            }
        }

        async function setStatus(ballToChange, collector) {
            const status = collector.source === "verified" ? "unverified" : "verified";
            try {
                await api("collectors", { method: "POST", body: { action: "set-status", dex, ballId: ballToChange.id, userId: collector.id, status } });
                toast(`${displayName(collector)} is now ${status}.`, "success");
                await reloadCollectors({ fresh: true });
                if (dialogRef?.dialog.isConnected) fill();
            } catch (error) {
                handleError(error);
            }
        }

        async function remove(ballToChange, collector) {
            const self = collector.id === myId();
            const ok = await confirmDialog({
                title: self ? "Remove yourself?" : "Remove this collector?",
                message: self ? `You won't be listed as a collector of ${ballToChange.name} anymore.` : `${displayName(collector)} won't be listed as a collector of ${ballToChange.name}.`,
                confirmLabel: "Remove",
                danger: true,
            });
            if (!ok) return;
            try {
                await api("collectors", { method: "POST", body: { action: "remove", dex, ballId: ballToChange.id, userId: collector.id } });
                toast(self ? "Removed." : `${displayName(collector)} removed.`, "success");
                await reloadCollectors({ fresh: true });
                if (dialogRef?.dialog.isConnected) fill();
            } catch (error) {
                handleError(error);
            }
        }

        fill();
        dialogRef = openDialog({
            title: ball.name,
            className: "col-dialog",
            body: [
                h(
                    "div.col-dialog-head",
                    img(compressedArtUrl(dex, ball.name), "", "", { width: 96, height: 96 }),
                    h(
                        "dl.kv",
                        h("div", h("dt", "Dex"), h("dd", dex)),
                        ball.rarity !== undefined ? h("div", h("dt", "Rarity"), h("dd", `T${ball.rarity}`)) : null,
                        ball.cc ? h("div", h("dt", "Collector requirement"), h("dd", ball.cc)) : null,
                        h("div", h("dt", "ID"), h("dd", String(ball.id))),
                    ),
                ),
                listEl,
                adminRow,
                h("p.subtle.col-note", "Verified: from the dex data, confirmed by the owner, or (Ballsdex) checked against a synced collection. Unverified: added by the user without a check."),
            ],
            footer: actions,
        });
    }

    function handleError(error) {
        if (error instanceof ApiError && error.status === 401) {
            sessionExpired();
            toast("Your session expired. Log in again.", "info");
            return;
        }
        toast(error.message, error.status === 429 || error.status === 409 ? "info" : "error");
    }

    /* ----- Events ----- */

    let searchTimer;
    search.addEventListener("input", () => {
        clearTimeout(searchTimer);
        searchTimer = setTimeout(() => {
            shown = PAGE;
            paint();
        }, 120);
    });
    dexSelect.addEventListener("change", () => {
        dex = dexSelect.value;
        store("collectorsDex", dex);
        load();
    });
    onAuthChange(() => {
        if (filter === "mine" && !getUser()) filter = "with";
        if (visible && mode === "balls") reloadCollectors();
    });

    let started = false;
    return {
        el,
        show(params = []) {
            visible = true;
            mode = params[0] === "specials" ? "specials" : "balls";
            ballsPanel.hidden = mode !== "balls";
            specialsPanel.el.hidden = mode !== "specials";
            for (const [tab, on] of [[tabBalls, mode === "balls"], [tabSpecials, mode === "specials"]]) {
                if (on) tab.setAttribute("aria-current", "page");
                else tab.removeAttribute("aria-current");
            }
            if (mode === "specials") {
                clearTimeout(refreshTimer);
                specialsPanel.show();
                return;
            }
            specialsPanel.hide();
            if (!started) {
                started = true;
                init();
            } else {
                reloadCollectors();
            }
        },
        hide() {
            visible = false;
            clearTimeout(refreshTimer);
            specialsPanel.hide();
        },
    };
}
