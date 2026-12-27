// LuaTools Tools - store pages (runs inside store.steampowered.com pages as Millennium's webkit script).
// Steam shows its own "in your library / Play Now" box only for games you bought, so a game added through LuaTools
// still shows the purchase boxes. When LuaTools says the game is added, a box like Steam's owned one goes above them:
// an "IN LIBRARY" flag, "Added to your library with LuaTools", and a Play Now button that installs the game first if
// needed (steam://install/<appid>) or starts it (steam://run/<appid>).
//
// Detection, in order:
//  1. LuaTools' own store-page script sets window.__LuaToolsGameAdded = true once it has checked the game;
//  2. after ~3 s without that, ask the LuaTools plugin directly: Millennium.callServerMethod("luatools",
//     "HasLuaToolsForApp", { appid }) -> { success, exists }.
// If the LuaTools plugin isn't installed or enabled, neither answers and nothing is shown.
// how addpopup.js reaches the LuaTools app from a store page: straight over HTTP (must be top level, the popup calls it)
const APP_ROUTES = { add: "add", status: "add-status", pick: "add-source", cancel: "cancel", remove: "remove", has: "has" };
const luaToolsApp = async (payload) => {
  const route = APP_ROUTES[payload.action];
  const body = {};
  if (payload.action === "add") body.name = String(payload.name || "");
  if (payload.action === "pick") body.source = String(payload.source || "");
  try {
    const response = await fetch("http://127.0.0.1:6767/" + route + "/" + Number(payload.appid), { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
    return await response.json();
  } catch (e) {
    return { success: false, unreachable: true, error: "The LuaTools app didn't answer. Is LuaTools running?" };
  }
};
// Option hideAddedPopup: LuaTools' "Added Games" popup (once per Steam start, any store page). It is kept invisible until the
// option is known, so it never flashes; when hidden, its own Dismiss is pressed, so LuaTools empties the list as usual.
async function hideAddedGames() {
  if (location.hostname !== "store.steampowered.com") return;
  const POPUP = ".luatools-loadedapps-overlay";
  const style = document.createElement("style");
  style.textContent = POPUP + " { display: none !important; }";
  document.documentElement.append(style);
  let hide = false;
  try {
    const answer = await Promise.race([
      window.Millennium.callServerMethod("luatools-tools", "StoreOptions", {}),
      new Promise((resolve) => setTimeout(resolve, 3000, null)),
    ]);
    hide = (typeof answer === "string" ? JSON.parse(answer) : answer)?.hideAddedPopup === true;
  } catch (e) { /* no answer: leave LuaTools' popup alone */ }
  if (!hide) { style.remove(); return; }
  const dismiss = () => document.querySelector(POPUP + " a.luatools-btn")?.click();
  dismiss();
  new MutationObserver(dismiss).observe(document.body, { childList: true }); // LuaTools adds it straight to the body
}

function startStore() {
  const match = location.hostname === "store.steampowered.com" && location.pathname.match(/^\/app\/(\d+)/);
  if (!match) return;
  const appid = Number(match[1]);
  const BOX_ID = "ltt-play-now";

  // LuaTools' own "Select Download Source" popup sometimes spins on "Checking availability..." for good: the app answers
  // "not checking, nothing loaded" (its check got lost), and only reloading the page started it again. Every second, look
  // for that popup; after 8 s ask the app, and if it really is idle send the add request again (twice), then show an error.
  let stuckSince = 0, stuckTries = 0, stuckBusy = false;
  setInterval(async () => {
    const overlay = document.querySelector(".luatools-overlay");
    const statusBox = overlay && overlay.querySelector(".luatools-status");
    const list = overlay && overlay.querySelector(".luatools-api-list");
    if (!statusBox || !statusBox.querySelector(".fa-spinner") || (list && list.children.length)) { stuckSince = 0; if (!overlay) stuckTries = 0; return; }
    if (!stuckSince) stuckSince = Date.now();
    if (Date.now() - stuckSince < 8000 || stuckBusy) return;
    stuckBusy = true;
    try {
      const st = await luaToolsApp({ action: "status", appid });
      if (!st || st.success === false || st.checking || st.sourcesLoaded || st.installed || st.installStatus || (Array.isArray(st.sources) && st.sources.length)) { stuckSince = Date.now(); return; }
      if (stuckTries < 2) {
        stuckTries++;
        stuckSince = Date.now();
        const nameEl = document.getElementById("appHubAppName");
        await luaToolsApp({ action: "add", appid, name: nameEl ? nameEl.textContent.trim() : "" });
      } else {
        const span = statusBox.querySelector("span");
        statusBox.querySelector(".fa-spinner").style.display = "none";
        if (span) span.textContent = "LuaTools did not start checking sources. Close this and try again.";
        stuckSince = 0;
      }
    } finally { stuckBusy = false; }
  }, 1000);

  let asked = false;
  function askLuaTools() {
    if (asked) return;
    const mill = window.Millennium;
    if (!mill || typeof mill.callServerMethod !== "function") return;
    asked = true;
    Promise.resolve()
      .then(() => mill.callServerMethod("luatools", "HasLuaToolsForApp", { appid }))
      .then((r) => (typeof r === "string" ? JSON.parse(r) : r))
      .then((r) => { if (r && r.success && r.exists === true) insert(); })
      .catch(() => {});
  }

  function insert() {
    if (document.getElementById(BOX_ID)) return;
    // Steam already shows its own Play Now box for games you own
    if (document.querySelector(".game_area_already_owned")) return;
    const purchase = document.getElementById("game_area_purchase");
    if (!purchase) return;

    if (!document.getElementById("luatools-tools-style")) {
      const style = document.createElement("style");
      style.id = "luatools-tools-style";
      style.textContent = STORE_CSS;
      document.head.appendChild(style);
    }

    // Steam's own class names (game_area_play_stats, ds_owned_flag, game_area_already_owned_btn, btnv6_lightblue_blue)
    // are used on purpose, so whatever theme styles Steam's owned box styles this one the same way
    const box = document.createElement("div");
    box.id = BOX_ID;
    box.className = "game_area_play_stats";

    const row = document.createElement("div");
    row.className = "ltt-play-now-row";

    const text = document.createElement("div");
    text.className = "ltt-play-now-text";
    const flag = document.createElement("span");
    flag.className = "ds_owned_flag ds_flag ltt-play-now-flag";
    flag.textContent = "IN LIBRARY";
    const line = document.createElement("span");
    line.className = "already_in_library ltt-play-now-line"; // Steam's class: themes colour it like the owned line
    line.textContent = "Added to your library with LuaTools";
    text.append(flag, line);

    const btnWrap = document.createElement("div");
    btnWrap.className = "game_area_already_owned_btn";
    const btn = document.createElement("a");
    btn.className = "btnv6_lightblue_blue btnv6_border_2px btn_medium";
    btn.href = "steam://run/" + appid;
    // steam://run tries to start the game first: for a LuaTools game Steam then waits about 5 s for an ownership ticket it
    // never gets, and only after that opens the install popup. steam://install opens the popup right away, so it is used when
    // the game isn't installed. No clear answer from the backend within 1 s: steam://run, as before.
    btn.addEventListener("click", async (e) => {
      e.preventDefault();
      if (btn.dataset.busy) return;
      btn.dataset.busy = "1";
      let action = "run";
      try {
        const raw = await Promise.race([
          window.Millennium.callServerMethod("luatools-tools", "IsInstalled", { payload: JSON.stringify({ appid }) }),
          new Promise((resolve) => setTimeout(resolve, 1000, null)),
        ]);
        const answer = typeof raw === "string" ? JSON.parse(raw) : raw;
        if (answer?.success === true && answer.installed === false) action = "install";
      } catch (err) { /* no answer: steam://run */ }
      delete btn.dataset.busy;
      window.location.href = "steam://" + action + "/" + appid;
    });
    const label = document.createElement("span");
    label.textContent = "Play Now";
    btn.appendChild(label);
    btnWrap.appendChild(btn);

    row.append(text, btnWrap);
    box.appendChild(row);
    purchase.parentNode.insertBefore(box, purchase);
  }

  // ---- Big Picture: ADD VIA LUATOOLS ----
  // The store page in Big Picture has no LuaTools button of its own that the controller can use, so this one is added above
  // the purchase options of every game that isn't added yet. It runs the same source popup as READD in the library, talking
  // to the LuaTools app (127.0.0.1:6767) straight from the page; the d-pad reaches it because it is a focusable link.
  const BP_ID = "ltt-bp-add";
  const isBigPicture = () => window.__LUATOOLS_IS_BIG_PICTURE__ === true || document.documentElement.classList.contains("GamepadMode");
  let bpChecked = false;
  async function bigPictureAdd() {
    if (bpChecked || !isBigPicture() || document.getElementById(BP_ID)) return;
    if (window.__LuaToolsGameAdded === true || document.getElementById(BOX_ID) || document.querySelector(".game_area_already_owned")) return;
    const purchase = document.getElementById("game_area_purchase");
    // the purchase box is hidden in Big Picture (height 0) and the page below the hero needs a long scroll, so the button goes
    // above the hero (carousel) at the top of the page; the purchase area is only the fallback
    const anchor = document.getElementById("carouselContainerWrapper") || purchase;
    if (!anchor) return;
    bpChecked = true;
    const has = await luaToolsApp({ action: "has", appid });
    if (!has || has.success !== true || has.exists === true) return; // LuaTools not running, or the game is already added
    if (!document.getElementById("luatools-tools-style")) {
      const style = document.createElement("style");
      style.id = "luatools-tools-style";
      style.textContent = STORE_CSS;
      document.head.appendChild(style);
    }
    const box = document.createElement("div");
    box.id = BP_ID;
    box.className = "ltt-bp-add";
    const btn = document.createElement("a");
    btn.className = "ltt-bp-add-btn";
    btn.tabIndex = 0;
    btn.setAttribute("role", "button");
    const icon = document.createElement("span");
    icon.className = "ltt-bp-add-icon";
    icon.textContent = "+";
    const label = document.createElement("span");
    label.textContent = "Add via LuaTools";
    btn.append(icon, label);
    const note = document.createElement("span");
    note.className = "ltt-bp-add-note";
    let busy = false;
    const start = async () => {
      if (busy) return;
      busy = true;
      const name = (document.querySelector("#appHubAppName, .apphub_AppName")?.textContent || "").trim();
      let added = false;
      await luaToolsAddPopup(document, String(appid), name, async (setNote) => {
        added = true;
        setNote("Added. Restart Steam to apply it.");
      });
      busy = false;
      if (added) { label.textContent = "Added via LuaTools"; note.textContent = "Restart Steam to apply it"; btn.setAttribute("aria-disabled", "true"); btn.dataset.done = ""; }
    };
    btn.addEventListener("click", (e) => { e.preventDefault(); if (!btn.dataset.done) start(); });
    btn.addEventListener("keydown", (e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); btn.click(); } });
    box.append(btn, note);
    anchor.parentNode.insertBefore(box, anchor);
    // pushed to the right edge of the screen, past the page content column
    const toEdge = () => { const gap = document.documentElement.clientWidth - 8 - btn.getBoundingClientRect().right; box.style.marginRight = (parseFloat(box.style.marginRight) || 0) - gap + "px"; };
    toEdge();
    window.addEventListener("resize", toEdge);
    setTimeout(toEdge, 1500);
  }

  // ---- "View in Library" next to Close in LuaTools' own popup, once the game is added ----
  // Finished = LuaTools replaced the title (its cloud icon is gone) and the app says installed; no text is compared, since
  // LuaTools translates its popup. The button is a copy of LuaTools' own, so it follows LuaTools' theme.
  let viewBusy = false;
  setInterval(async () => {
    const overlay = document.querySelector(".luatools-overlay");
    const close = overlay && overlay.querySelector(".luatools-hide-btn");
    const title = overlay && overlay.querySelector(".luatools-title");
    if (!close || !title || title.querySelector("i") || overlay.querySelector(".ltt-view-btn") || viewBusy) return;
    viewBusy = true;
    try {
      const st = await luaToolsApp({ action: "status", appid });
      if (!st || !(st.installed || st.installStatus) || !close.isConnected || overlay.querySelector(".ltt-view-btn")) return;
      const view = close.cloneNode(false);
      view.classList.remove("luatools-hide-btn");
      view.classList.add("ltt-view-btn");
      const label = document.createElement("span");
      label.textContent = "View in Library";
      view.append(label);
      view.addEventListener("click", async (e) => {
        e.preventDefault();
        if (view.dataset.busy) return;
        view.dataset.busy = "1";
        const status = overlay.querySelector(".luatools-status");
        const opened = await openInLibrary(appid, overlay, (text) => { if (status) status.textContent = text; });
        delete view.dataset.busy;
        if (opened) close.click();
      });
      close.before(view);
      window.GamepadNav?.scanElements?.();
    } finally { viewBusy = false; }
  }, 500);

  // ---- always-there ADD VIA LUATOOLS button (desktop store pages) ----
  // LuaTools' own button (next to Community Hub) sometimes never appears or vanishes when Steam redraws that bar. When none
  // has been there for 3 s, this one takes its place with the same look (Steam's blue button classes) and does the same job
  // (always "Add via LuaTools", also for a game that is already added, where it adds it again like LuaTools' own button);
  // it is removed again the moment LuaTools' own button is back, so there are never two.
  const FALLBACK_ID = "ltt-lt-fallback";
  let missingSince = 0, fbState = null, fbAt = 0, fbBusy = false;
  const ownLuaToolsButton = () => document.querySelector("a.luatools-button, a.btn_medium.luatools");
  async function fallbackButton() {
    if (isBigPicture() || fbBusy) return;
    const bar = document.querySelector(".apphub_OtherSiteInfo");
    const mine = document.getElementById(FALLBACK_ID);
    if (!bar || ownLuaToolsButton() || document.querySelector(".luatools-overlay")) {
      missingSince = 0;
      if (mine && ownLuaToolsButton()) mine.remove();
      return;
    }
    if (!missingSince) missingSince = Date.now();
    if (Date.now() - missingSince < 3000) return;
    if (!fbState || Date.now() - fbAt > 5000) {
      fbBusy = true;
      try { const has = await luaToolsApp({ action: "has", appid }); fbState = has && has.success === true ? (has.exists ? "added" : "new") : null; fbAt = Date.now(); } finally { fbBusy = false; }
    }
    if (!fbState) { if (mine) mine.remove(); return; } // LuaTools app not running: nothing to offer
    if (document.querySelector(".game_area_already_owned")) { if (mine) mine.remove(); return; }
    let btn = mine;
    if (!btn) {
      btn = document.createElement("a");
      btn.id = FALLBACK_ID;
      btn.className = "btnv6_blue_hoverfade btn_medium";
      btn.href = "#";
      btn.appendChild(document.createElement("span"));
      btn.addEventListener("click", async (e) => {
        e.preventDefault();
        if (btn.dataset.busy) return;
        const name = (document.querySelector("#appHubAppName, .apphub_AppName")?.textContent || "").trim();
        btn.dataset.busy = "1";
        await luaToolsAddPopup(document, String(appid), name, async (setNote) => { setNote("Added. Restart Steam to apply it."); });
        delete btn.dataset.busy; fbAt = 0;
      });
    }
    btn.firstChild.textContent = "Add via LuaTools";
    if (!btn.isConnected) bar.insertBefore(btn, bar.firstChild.nextSibling && bar.querySelector(".luatools-restart-button") || null);
  }
  setInterval(() => { fallbackButton().catch(() => {}); }, 1000);

  // LuaTools loads after the page, so keep checking for a short while (every 0.5 s, up to ~20 s)
  let tries = 0;
  const timer = setInterval(() => {
    tries++;
    bigPictureAdd();
    if (window.__LuaToolsGameAdded === true) insert();
    else if (tries >= 6) askLuaTools();
    if (document.getElementById(BOX_ID) || tries > 40) clearInterval(timer);
  }, 500);
}
