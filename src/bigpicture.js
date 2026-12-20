// Big Picture mode: the "LuaTools games" card on the Library Filters page, with working controller navigation.
// On the desktop the card is a DOM clone (library.js tagFilterPane). Big Picture's gamepad navigation only knows elements
// React registered through Steam's own Focusable components, so a clone can't be reached with a controller. Here the card
// is rendered by React instead, with Steam's own card component (the "PanelGroup": A goes in, B comes out, d-pad moves
// between boxes) and MILLENNIUM_API.Focusable rows, inside a React root that gets Steam's contexts copied from a live card.
// Where Steam's pieces are found: the card component and the contexts come from the React fiber of one of Steam's own cards.
// look of the game page row in Big Picture: bigger than the desktop buttons, and the controller's focus looks like hover
const BIGPICTURE_CSS = `
.SharedLibrary[data-ltt-replaced] { display: none !important; }
.ltt-bp-row { display: flex; flex-direction: column; gap: 10px; padding: 6px 0 0 0; box-sizing: border-box; }
.ltt-bp-line { display: flex; flex-wrap: wrap; align-items: center; gap: 10px; }
.ltt-bp-row .ltt-pill { min-width: 0; font-size: 14px; line-height: 20px; padding: 5px 18px; }
.ltt-bp-row .ltt-tool-btn { display: inline-flex; align-items: center; height: 36px; padding: 0 18px; font-size: 14px; line-height: 1; border-radius: 999px; }
.ltt-bp-row .ltt-tool-btn.ltt-on { background: var(--ltt-pill); color: var(--ltt-pill-text); box-shadow: var(--ltt-pill-edge); }
.ltt-bp-row .ltt-tool-btn.ltt-armed { border-color: #e07a70; background: rgb(224 122 112 / 0.2); color: #ffc4bd; }
.ltt-bp-row .ltt-tool-btn.ltt-off { opacity: .55; }
.ltt-bp-row .ltt-tool-btn:hover, .ltt-bp-row .ltt-tool-btn.gpfocus, .ltt-bp-row .ltt-tool-btn.gpfocuswithin {
  background: var(--ltt-pill); color: var(--ltt-pill-text); box-shadow: var(--ltt-pill-edge), 0 0 0 3px #fff; outline: none; }
.ltt-bp-fixes { display: flex; flex-direction: column; gap: 8px; }
.ltt-bp-fixes .ltt-fix-title { font-size: 15px; font-weight: 700; }
.ltt-bp-fixes .ltt-fixes-note, .ltt-bp-msg { font-size: 14px; opacity: .85; overflow-wrap: anywhere; }
.ltt-bp-msg[data-kind="ok"] { color: #c9b6f5; }
.ltt-bp-msg[data-kind="err"] { color: #ff9a8f; }
[data-ltt-tile] { position: relative; }
[data-ltt-tile] > .ltt-card { font-family: "Motiva Sans", Helvetica, sans-serif; color: #1a1209; }
`;

function startBigPicture(win) {
  const doc = win.document;
  const h = (...args) => window.SP_REACT.createElement(...args);
  let host = null, root = null, sig = "", timer = null, lastToggle = 0, observer = null;

  const fiberOf = (el) => { const k = Object.keys(el).find((x) => x.startsWith("__reactFiber")); return k ? el[k] : null; };
  const cleanClasses = (el) => [...el.classList].filter((c) => !FOCUS_CLASSES.includes(c));

  function unmount() {
    try { root?.unmount(); } catch (e) { /* already gone */ }
    root = null;
    host?.remove();
    host = null;
    sig = "";
  }

  // what a Steam card gives us: its component, and the React contexts around it (navigation tree, focus, theme...)
  function fromSteamCard(card) {
    let group = null;
    const contexts = new Map();
    for (let f = fiberOf(card); f; f = f.return) {
      const props = f.memoizedProps || {};
      if (!group && f.type && typeof f.type === "object" && f.type.render && props["flow-children"] && !props.onOKButton && !props.onActivate) group = f.type;
      if (f.tag !== 10 || !f.type) continue;
      const value = props.value;
      if (value && typeof value === "object" && typeof value.AddChild === "function" && "m_element" in value) {
        // the navigation tree: our card has to hang under the card's PARENT node, not under Steam's card itself
        if (value.m_element === card || !value.m_element?.contains?.(card)) continue;
      }
      if (!contexts.has(f.type)) contexts.set(f.type, value);
    }
    return { group, contexts: [...contexts] };
  }

  // Steam's row: its classes, its checkbox markup, and the text it reads out for the A button
  function fromSteamRow(row) {
    let describe;
    for (let f = fiberOf(row); f && !describe; f = f.return) if (f.memoizedProps?.onActivate && f.memoizedProps.onOKActionDescription) describe = f.memoizedProps.onOKActionDescription;
    const clone = row.cloneNode(true);
    [clone, ...clone.querySelectorAll("*")].forEach((n) => n.classList.remove(...FOCUS_CLASSES));
    return { className: cleanClasses(row).join(" "), html: clone.innerHTML, describe };
  }

  function rowHtml(html, on) {
    const box = doc.createElement("div");
    box.innerHTML = html;
    const label = box.querySelector(".DialogToggle_Label span") || box.querySelector(".DialogToggle_Label");
    if (label) label.textContent = "LuaTools games";
    box.querySelector('[role="checkbox"]')?.setAttribute("aria-checked", String(on));
    box.querySelector(".DialogCheckbox")?.classList.toggle("Active", on);
    return box.innerHTML;
  }

  // Steam's navigation node of a card element (the nearest context whose node belongs to that element)
  function navNode(el) {
    for (let f = fiberOf(el); f; f = f.return) {
      const v = f.tag === 10 && f.memoizedProps?.value;
      if (v && typeof v === "object" && typeof v.AddChild === "function" && v.m_element === el) return v;
    }
    return null;
  }
  // a node registers last in its parent's list; move it to where its card sits on the page, so the d-pad order follows
  // what is drawn (right before Steam's card we were inserted in front of)
  function placeNavNode(card) {
    try {
      const mine = host?.firstElementChild && navNode(host.firstElementChild);
      const next = navNode(card);
      const list = mine?.m_Parent?.m_rgChildren;
      if (!mine || !next || !Array.isArray(list) || next.m_Parent !== mine.m_Parent) return;
      const from = list.indexOf(mine), to = list.indexOf(next);
      if (from < 0 || to < 0 || from === to - 1) return;
      list.splice(from, 1);
      list.splice(list.indexOf(next), 0, mine);
    } catch (e) { /* the order stays as registered */ }
  }

  function render(card, steamRow) {
    const { group, contexts } = fromSteamCard(card);
    const Focusable = window.MILLENNIUM_API?.Focusable;
    if (!group || !Focusable || !window.SP_REACTDOM?.createRoot) return false;
    const label = card.querySelector(S(":scope > .FilterBucketLabel"));
    const boxes = card.querySelector(S(":scope > .FilterBucketBoxes"));
    if (!label || !boxes) return false;
    const parts = fromSteamRow(steamRow);
    const bucketClasses = new Set(steamClasses("FilterBucket"));
    const on = filterWanted();
    const toggle = () => {
      const now = Date.now();
      if (now - lastToggle < 300) return; // a press can arrive as both onClick and onActivate
      lastToggle = now;
      setLuaFilter(!filterWanted(), win, true);
      sig = "";
      schedule();
    };
    let tree = h(group, { className: cleanClasses(card).filter((c) => bucketClasses.has(c)).join(" "), "flow-children": "column", "aria-labelledby": "ltt-filter-title" },
      h("div", { id: "ltt-filter-title", className: label.className }, "LuaTools"),
      h("div", { className: boxes.className, tabIndex: -1 },
        h(Focusable, { className: parts.className, onClick: toggle, onActivate: toggle, onOKActionDescription: parts.describe, focusClassName: "gpfocuswithin", noFocusRing: true },
          h("div", { style: { display: "contents" }, dangerouslySetInnerHTML: { __html: rowHtml(parts.html, on) } }))));
    for (let i = contexts.length - 1; i >= 0; i--) tree = h(contexts[i][0], { value: contexts[i][1] }, tree); // nearest context innermost
    if (!root) root = window.SP_REACTDOM.createRoot(host);
    root.render(tree);
    setTimeout(() => placeNavNode(card), 150); // after React mounted it and the node registered
    return true;
  }

  function pass() {
    timer = null;
    try {
      // the grid that holds Steam's cards: the one with the most, our own host excluded
      let area = null;
      doc.querySelectorAll(S(".FilterBucket")).forEach((b) => {
        const p = b.parentElement;
        if (!p || p.closest("[data-ltt-bp-host]") || p.hasAttribute("data-ltt-bp-host")) return;
        if (!area || p.children.length > area.children.length) area = p;
      });
      const card = area && [...area.children].find((c) => hasSteamClass(c, "FilterBucket") && !c.hasAttribute("data-ltt-bp-host"));
      const steamRow = card?.querySelector(S(".FilterBucketBoxes .Row")) || card?.querySelector(S(".Row"));
      if (!card || !steamRow) { if (host && !host.isConnected) unmount(); return; }
      const next = String(filterWanted());
      if (host?.isConnected && host.parentElement === area && sig === next) return;
      if (host && (!host.isConnected || host.parentElement !== area)) unmount(); // Steam redrew the page
      if (!host) {
        host = doc.createElement("div");
        host.setAttribute("data-ltt-bp-host", "");
        host.style.display = "contents"; // so the card itself is the grid item
        area.insertBefore(host, card); // only when missing: never re-appended every pass (another plugin's card would fight us)
      }
      if (render(card, steamRow)) sig = next;
    } catch (e) { console.warn("[LuaTools Tools] Big Picture filter card:", e); }
  }
  function schedule() { clearTimeout(timer); timer = setTimeout(pass, 150); }

  // ---- game page: the "ADDED VIA LUATOOLS" pill and the tools (REMOVE DRM, GOLDBERG, UNLOCK DLCS, SPACEWAR, FIXES, READD,
  // REMOVE), under the Play button row. Same rules as the desktop row (library.js syncTools), drawn with Steam's Focusable
  // so the controller reaches them. The state (jobs, smoke, goldberg, fixLists...) is library.js's, shared with the desktop.
  let gHost = null, gRoot = null, gTimer = null, gLatest = null, gStyle = null, gPress = 0, gChecked = 0;
  const dlcOpen = new Set(); // appids whose DLC choices are showing

  const findActionRow = () => [...doc.querySelectorAll(S(".ActionRow"))].find((r) => r.parentElement && hasSteamClass(r.parentElement, "PlaySection")) || null;
  const press = (fn) => () => { const n = Date.now(); if (n - gPress < 300) return; gPress = n; fn(); }; // a press can arrive as onClick and onActivate

  function GameTools() {
    const R = window.SP_REACT, Focusable = window.MILLENNIUM_API.Focusable, Panel = gLatest?.group;
    const [, setTick] = R.useState(0);
    R.useEffect(() => { const fn = () => setTick((t) => t + 1); listeners.add(fn); return () => listeners.delete(fn); }, []);
    if (!gLatest) return null;
    const { appid, lt, details, box } = gLatest;
    const folder = details.strInstallFolder || "";
    const overview = window.appStore?.GetAppOverviewByAppID?.(Number(appid));
    const installed = !!folder && (!overview || !!overview.installed);
    const s = jobs.get(appid) || {}, busy = !!s.busy;
    const applied = goldberg.get(appid);
    const armed = confirming.has(appid) && Date.now() - confirming.get(appid) <= CONFIRM_MS;
    const fixOn = hasOnlineFix(currentLaunchOptions(appid, details));
    const dlcList = details.vecDLC ?? window.appDetailsStore?.GetAppDetails?.(Number(appid))?.vecDLC;
    const smokeOn = smoke.get(appid) === true, loOn = dlcOnlyState.get(appid)?.dlcOnly === true;
    const showDlc = installed && (!lt || (Array.isArray(dlcList) && dlcList.length > 0) || smokeOn || loOn);
    const fixList = fixLists.get(appid);
    const fixCount = fixList?.state === "ok" ? fixList.fixes.length : null;
    const fixesOpen = installed && fixOpen.has(appid);
    const dlcShown = showDlc && dlcOpen.has(appid);
    const btn = (key, label, o = {}) => h(Focusable, {
      key, className: "ltt-tool-btn" + (o.on ? " ltt-on" : "") + (o.armed ? " ltt-armed" : "") + (o.disabled ? " ltt-off" : ""),
      onClick: press(() => { if (!o.disabled) o.run(); }), onActivate: press(() => { if (!o.disabled) o.run(); }),
      onOKActionDescription: o.describe || label, focusClassName: "gpfocus", noFocusRing: true,
    }, label);
    const rerun = () => listeners.forEach((fn) => fn());
    const line1 = [];
    if (lt) line1.push(h("span", { key: "pill", className: "ltt-pill" }, "ADDED VIA LUATOOLS"));
    if (lt && installed) {
      line1.push(btn("drm", s.busy === "drm" ? "REMOVING DRM…" : "REMOVE DRM", { disabled: busy, run: () => removeDrm(appid, box) }));
      line1.push(btn("gbe", s.busy === "gbe" ? (applied === true ? "REMOVING…" : "APPLYING…") : applied === true ? "REMOVE GOLDBERG" : "APPLY GOLDBERG", { on: applied === true, disabled: busy || applied === "pending", run: () => toggleGoldberg(appid, box) }));
    }
    if (showDlc) {
      const using = [loOn && "LUA", smokeOn && "SMOKEAPI"].filter(Boolean).join(" + ");
      line1.push(btn("dlc", s.busy === "dlc" ? "WORKING…" : s.busy === "dlconly" ? "SWITCHING…" : s.busy === "luaadd" ? "ADDING VIA LUATOOLS…" : `${using ? `DLCS: ${using}` : "UNLOCK DLCS"} ${dlcShown ? "▴" : "▾"}`,
        { on: !!using || dlcShown, disabled: busy, run: () => { if (dlcOpen.has(appid)) dlcOpen.delete(appid); else dlcOpen.add(appid); rerun(); } }));
    }
    if (installed) {
      line1.push(btn("fix", "SPACEWAR", { on: fixOn, disabled: busy, run: () => toggleOnlineFix(appid, box), describe: "Turn -onlinefix on or off (the game runs as Spacewar so Steam multiplayer works)" }));
      const arrow = fixesOpen ? " ▴" : " ▾";
      line1.push(btn("fixes", fixCount !== null ? `FIXES (${fixCount})${arrow}` : fixList?.state === "err" ? `FIXES${arrow}` : "FIXES…", {
        on: fixesOpen, run: () => { if (fixOpen.has(appid)) fixOpen.delete(appid); else fixOpen.add(appid); if (fixLists.get(appid)?.state === "err") loadFixes(appid, folder); rerun(); },
      }));
    }
    if (lt) {
      line1.push(btn("readd", s.busy === "luaadd" ? "ADDING…" : "READD", { disabled: busy, run: () => readdViaLuaTools(appid, box), describe: "Add this game through LuaTools again" }));
      line1.push(btn("lua", s.busy === "lua" ? "REMOVING…" : armed ? "CONFIRM REMOVE" : "REMOVE", { armed, disabled: busy, run: () => removeFromLuaTools(appid), describe: armed ? "Confirm removing this game from LuaTools" : "Remove this game from LuaTools" }));
    }
    const lines = [];
    if (line1.length) lines.push(h(Panel, { key: "l1", className: "ltt-bp-line", "flow-children": "row" }, ...line1));
    if (dlcShown) {
      lines.push(h(Panel, { key: "dlc", className: "ltt-bp-line", "flow-children": "row" },
        btn("lua-dlc", loOn ? "LUA DLC: ON" : "LUA DLC", { on: loOn, disabled: busy || !dlcOnlyState.get(appid) || dlcOnlyState.get(appid) === "pending", run: () => luaDlc(appid, box), describe: "Keep only the DLC lines in this game's .lua, so the game stays on your own license" }),
        btn("smoke", smokeOn ? "SMOKEAPI: ON" : "SMOKEAPI", { on: smokeOn, disabled: busy || smoke.get(appid) === "pending", run: () => toggleSmoke(appid, box), describe: "Swap the game's steam_api DLL so it sees every DLC as owned" })));
    }
    if (fixesOpen) {
      const rows = [];
      if (!fixList || fixList.state === "loading") rows.push(h("div", { key: "n", className: "ltt-fixes-note" }, "Loading…"));
      else if (fixList.state === "err") rows.push(h("div", { key: "n", className: "ltt-fixes-note" }, fixList.error));
      else if (!fixList.fixes.length) rows.push(h("div", { key: "n", className: "ltt-fixes-note" }, "lua.tools has no fixes for this game."));
      else if (!fixList.signedIn) rows.push(h("div", { key: "n", className: "ltt-fixes-note" }, "Sign in under Settings > LuaTools Tools to install"));
      for (const fix of fixList?.fixes || []) {
        const isApplied = fixList.applied?.has(fix.id);
        const here = s.busy === "fix" && s.fixId === fix.id;
        rows.push(h(Panel, { key: "f" + fix.id, className: "ltt-bp-line", "flow-children": "row" },
          h("span", { className: "ltt-fix-title" }, fix.title || fix.file || "Fix"),
          isApplied ? h("span", { className: "ltt-fix-applied" }, "APPLIED") : null,
          btn("fx" + fix.id, here ? (isApplied ? "REVERTING…" : "INSTALLING…") : isApplied ? "REVERT" : "INSTALL",
            { disabled: busy || (!isApplied && !fixList.signedIn), run: () => (isApplied ? revertFix : installFix)(appid, fix, folder) })));
      }
      lines.push(h("div", { key: "fixes", className: "ltt-bp-fixes" }, ...rows));
    }
    if (s.text) lines.push(h("div", { key: "msg", className: "ltt-bp-msg", "data-kind": s.kind || "" }, s.text));
    if (!lines.length) return null;
    return h(Panel, { className: "ltt-bp-row", "flow-children": "column" }, ...lines);
  }

  function placeAfter(row) {
    try {
      const mine = gHost?.firstElementChild && navNode(gHost.firstElementChild), prev = navNode(row);
      const list = mine?.m_Parent?.m_rgChildren;
      if (!mine || !prev || !Array.isArray(list) || prev.m_Parent !== mine.m_Parent) return;
      const from = list.indexOf(mine), to = list.indexOf(prev);
      if (from < 0 || to < 0 || from === to + 1) return;
      list.splice(from, 1);
      list.splice(list.indexOf(prev) + 1, 0, mine);
    } catch (e) { /* the order stays as registered */ }
  }

  // the component Steam wraps an element's navigation node in (its Panel): the function right above that node's context
  function panelOf(el) {
    for (let f = fiberOf(el); f; f = f.return) {
      const v = f.tag === 10 && f.memoizedProps?.value;
      if (v && typeof v === "object" && typeof v.AddChild === "function" && v.m_element === el) {
        const up = f.return;
        return up && up.tag === 0 && typeof up.type === "function" ? up.type : null;
      }
    }
    return null;
  }

  function gameUnmount() {
    try { gRoot?.unmount(); } catch (e) { /* already gone */ }
    gRoot = null;
    gHost?.remove();
    gHost = null;
    gLatest = null;
    doc.querySelectorAll("[data-ltt-replaced]").forEach((e) => e.removeAttribute("data-ltt-replaced"));
  }

  function gamePass() {
    gTimer = null;
    try {
      const actionRow = findActionRow();
      const details = actionRow && detailsOf(actionRow);
      const nonSteam = !!details && (details.unAppID >= 2147483648 || window.appStore?.GetAppOverviewByAppID?.(details.unAppID)?.app_type === 1073741824);
      if (!details || !(details.unAppID > 0) || nonSteam) { if (gHost) gameUnmount(); return; }
      const appid = String(details.unAppID), lt = isLuaTools(details);
      doc.querySelectorAll(S(".SharedLibrary")).forEach((e) => { if (e.hasAttribute("data-ltt-replaced") !== lt) e.toggleAttribute("data-ltt-replaced", lt); });
      const folder = details.strInstallFolder || "";
      const overview = window.appStore?.GetAppOverviewByAppID?.(Number(appid));
      if (folder && (!overview || overview.installed)) {
        checkGoldberg(appid); checkSmoke(appid, folder); checkDlcOnly(appid);
        if (!fixLists.has(appid)) loadFixes(appid, folder);
      }
      const { contexts } = fromSteamCard(actionRow);
      const group = panelOf(actionRow); // the page's own components also carry flow-children, so the card lookup picked the wrong one
      if (!group || !window.MILLENNIUM_API?.Focusable || !window.SP_REACTDOM?.createRoot) return;
      if (gHost && (!gHost.isConnected || gHost.parentElement !== actionRow.parentElement || gLatest?.appid !== appid)) gameUnmount();
      gLatest = { appid, lt, details, box: actionRow, group };
      if (!gHost) {
        gHost = doc.createElement("div");
        gHost.setAttribute("data-ltt-bp-game", "");
        gHost.style.display = "contents";
        actionRow.after(gHost);
      } else if (actionRow.nextElementSibling !== gHost) actionRow.after(gHost);
      let tree = h(GameTools);
      for (let i = contexts.length - 1; i >= 0; i--) tree = h(contexts[i][0], { value: contexts[i][1] }, tree);
      if (!gRoot) gRoot = window.SP_REACTDOM.createRoot(gHost);
      gRoot.render(tree);
      setTimeout(() => placeAfter(actionRow), 150);
    } catch (e) { console.warn("[LuaTools Tools] Big Picture game page:", e); }
  }
  function scheduleGame() { clearTimeout(gTimer); gTimer = setTimeout(gamePass, 150); }
  // cheap check on every DOM change (at most every 300 ms): is our row still there for the page shown?
  function gameCheck() {
    const now = Date.now();
    if (now - gChecked < 300) return;
    gChecked = now;
    const ar = findActionRow();
    if (!ar) { if (gHost) scheduleGame(); return; }
    if (!gHost?.isConnected || ar.nextElementSibling !== gHost || String(detailsOf(ar)?.unAppID) !== gLatest?.appid) scheduleGame();
  }

  // library tiles (home, game lists): the same "LUATOOLS" pill the desktop cards get (library.js tagCards). Big Picture's
  // tiles use the same LibraryItemBox class; their parent isn't positioned, so it gets data-ltt-tile (BIGPICTURE_CSS)
  let tileTimer = null, tileLast = 0;
  function tagTiles() {
    tileTimer = null;
    tileLast = Date.now();
    try {
      doc.querySelectorAll(S(".LibraryItemBox")).forEach((box) => {
        const parent = box.parentElement;
        if (!parent) return;
        const wanted = luaToolsById(appidOf(box, 12));
        let pill = parent.querySelector(":scope > .ltt-card");
        if (wanted && !pill) {
          pill = doc.createElement("span");
          pill.className = "ltt-card";
          pill.textContent = "LUATOOLS";
          parent.appendChild(pill);
          parent.setAttribute("data-ltt-tile", "");
        } else if (!wanted && pill) {
          pill.remove();
          pill = null;
          parent.removeAttribute("data-ltt-tile");
        }
        if (pill) {
          const wide = hasSteamClass(box, "Landscape");
          pill.toggleAttribute("data-wide", wide);
          pill.toggleAttribute("data-under-banner", !wide && !!parent.querySelector(S(":scope > .AppPortraitBannerContainer")));
        }
      });
    } catch (e) { console.warn("[LuaTools Tools] Big Picture tiles:", e); }
  }
  // on every DOM change, at most every 250 ms (tiles are recycled while scrolling)
  function scheduleTiles() {
    if (tileTimer) return;
    tileTimer = setTimeout(tagTiles, Math.max(0, 250 - (Date.now() - tileLast)));
  }
  const onAnswer = () => scheduleTiles(); // a license answer arrived
  listeners.add(onAnswer);

  (function start() {
    if (!doc.body || !doc.head) return setTimeout(start, 300);
    gStyle = doc.createElement("style");
    gStyle.id = "luatools-tools-bp-style";
    gStyle.textContent = S(LIBRARY_CSS) + BIGPICTURE_CSS;
    doc.getElementById("luatools-tools-bp-style")?.remove();
    doc.head.appendChild(gStyle);
    observer = new win.MutationObserver(() => {
      if (!host?.isConnected || sig !== String(filterWanted())) schedule();
      gameCheck();
      scheduleTiles();
    });
    observer.observe(doc.body, { childList: true, subtree: true });
    schedule();
    scheduleGame();
    scheduleTiles();
  })();

  return function stop() {
    observer?.disconnect();
    clearTimeout(timer);
    clearTimeout(gTimer);
    clearTimeout(tileTimer);
    listeners.delete(onAnswer);
    doc.querySelectorAll(".ltt-card").forEach((p) => p.remove());
    doc.querySelectorAll("[data-ltt-tile]").forEach((e) => e.removeAttribute("data-ltt-tile"));
    unmount();
    gameUnmount();
    gStyle?.remove();
  };
}
