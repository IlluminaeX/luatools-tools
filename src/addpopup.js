// Shared by the library window (library.js) and store pages (store.js, Big Picture). The caller defines
// luaToolsApp(payload) -> Promise<answer>: in the library it goes through the backend, on store pages straight to the
// LuaTools app over HTTP.
// LuaTools' "Select Download Source" popup, rebuilt in the library window and driven the way its store script drives
// it: /add starts the check, /add-status is polled, a clickable source sends /add-source, Cancel sends /cancel.
// onAdded runs once LuaTools reports the game added (with a setter for the popup's last line). Resolves "added",
// "cancelled" or "failed" when the popup closes.
const LT_ICONS = {
  cloud: '<svg viewBox="0 0 24 24" width="20" height="20" fill="currentColor"><path d="M19.35 10.04A7.49 7.49 0 0 0 12 4C9.11 4 6.6 5.64 5.35 8.04A5.994 5.994 0 0 0 0 14c0 3.31 2.69 6 6 6h13c2.76 0 5-2.24 5-5 0-2.64-2.05-4.78-4.65-4.96zM17 13l-5 5-5-5h3V9h4v4h3z"/></svg>',
  check: '<svg viewBox="0 0 24 24" width="14" height="14" fill="currentColor"><path d="M12 2a10 10 0 1 0 0 20 10 10 0 0 0 0-20zm-2 15-5-5 1.41-1.41L10 14.17l7.59-7.59L19 8l-9 9z"/></svg>',
  cross: '<svg viewBox="0 0 24 24" width="14" height="14" fill="currentColor"><path d="M12 2a10 10 0 1 0 0 20 10 10 0 0 0 0-20zm5 13.59L15.59 17 12 13.41 8.41 17 7 15.59 10.59 12 7 8.41 8.41 7 12 10.59 15.59 7 17 8.41 13.41 12 17 15.59z"/></svg>',
  lock: '<svg viewBox="0 0 24 24" width="14" height="14" fill="currentColor"><path d="M18 8h-1V6A5 5 0 0 0 7 6v2H6a2 2 0 0 0-2 2v10a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V10a2 2 0 0 0-2-2zM9 6a3 3 0 0 1 6 0v2H9V6zm3 11a2 2 0 1 1 0-4 2 2 0 0 1 0 4z"/></svg>',
};

// "View in Library" on store pages (also used by store.js for LuaTools' own popup): Steam opens the game's library page.
// A game that was just added takes some seconds to get there, and until then Steam ignores the link without a word. When it
// works the store page gets hidden, so the link is sent again every 1.5 s while the page stays visible, for 20 s. Resolves true
// when the library opened, false when the game never showed up, null when the popup was closed meanwhile.
const WAITING_FOR_LIBRARY = "Waiting for it to show up in your library…";
const NOT_IN_LIBRARY = "It isn't in your library yet. Try again in a moment, or restart Steam if it doesn't show up.";
const openInLibrary = async (appid, popup, say) => {
  const start = Date.now();
  while (Date.now() - start < 20000) {
    window.location.href = "steam://nav/games/details/" + Number(appid);
    await new Promise((r) => setTimeout(r, 1500));
    if (document.visibilityState === "hidden") return true;
    if (!popup.isConnected) return null;
    say(WAITING_FOR_LIBRARY);
  }
  say(NOT_IN_LIBRARY);
  return false;
};
function luaToolsAddPopup(doc, appid, name, onAdded) {
  return new Promise((resolve) => {
    doc.querySelector(".ltt-lt-overlay")?.remove();
    const node = (tag, cls, text) => { const e = doc.createElement(tag); if (cls) e.className = cls; if (text !== undefined) e.textContent = text; return e; };
    const overlay = node("div", "ltt-lt-overlay");
    const modal = node("div", "ltt-lt-modal");
    const title = node("div", "ltt-lt-title");
    const titleIcon = node("span", "ltt-lt-title-icon");
    titleIcon.innerHTML = LT_ICONS.cloud;
    const titleText = node("span", "", "Select Download Source");
    title.append(titleIcon, titleText);
    const list = node("div", "ltt-lt-list");
    const status = node("div", "ltt-lt-status");
    const setStatus = (text, spin) => status.replaceChildren(...(spin ? [node("span", "ltt-lt-spin")] : []), node("span", "", text));
    setStatus("Checking availability…", true);
    const wrap = node("div", "ltt-lt-progress");
    const bar = node("div", "ltt-lt-bar");
    wrap.append(bar);
    const percent = node("div", "ltt-lt-percent", "0%");
    const note = node("div", "ltt-lt-note");
    note.hidden = true;
    const buttons = node("div", "ltt-lt-buttons");
    const button = node("button", "ltt-lt-btn", "Cancel");
    button.type = "button";
    // store pages only: in the library the popup opens from the game's own page
    const viewButton = node("button", "ltt-lt-btn", "View in Library");
    viewButton.type = "button";
    viewButton.hidden = true;
    buttons.append(viewButton, button);
    modal.append(title, list, status, wrap, percent, note, buttons);
    overlay.append(modal);
    doc.body.append(overlay);
    const win = doc.defaultView || window;
    doc.documentElement.classList.add("ltt-popup-open");

    let focusedSource = false, closed = false, finished = false, failed = false, picking = false, renderKey = "";
    const close = (result) => {
      if (closed) return;
      closed = true;
      stopPad();
      doc.documentElement.classList.remove("ltt-popup-open");
      overlay.remove();
      resolve(result);
    };
    viewButton.addEventListener("click", async (e) => {
      e.stopPropagation();
      if (viewButton.disabled) return;
      viewButton.disabled = true;
      const opened = await openInLibrary(appid, overlay, (text) => setStatus(text, text === WAITING_FOR_LIBRARY));
      viewButton.disabled = false;
      if (opened) close("added");
    });
    button.addEventListener("click", (e) => {
      e.stopPropagation();
      if (finished) { close("added"); return; }
      if (failed) { close("failed"); return; }
      luaToolsApp({ action: "cancel", appid });
      close("cancelled");
    });
    // Controller (Steam's web gamepad navigation sends vgp_onbuttondown / vgp_onbuttonup events to the page): while the popup
    // is open it takes every button itself, so focus can't leave it. Up / down move between the sources and the button,
    // A presses, B (back) presses Cancel / Close. Buttons: 1 A, 2 B, 9 up, 10 down, 11 left, 12 right.
    let sel = button;
    const select = (el) => {
      sel?.classList.remove("ltt-sel");
      sel = el;
      el.classList.add("ltt-sel");
      try { el.focus(); } catch (e) {} // Steam sends its button events to the focused element, so the real focus must stay in the popup
    };
    const choices = () => [...list.querySelectorAll("[data-clickable]"), ...(viewButton.hidden ? [] : [viewButton]), button];
    const onPad = (ev) => {
      ev.stopImmediatePropagation();
      ev.preventDefault();
      if (ev.type !== "vgp_onbuttondown" && ev.type !== "keydown") return;
      const b = ev.type === "keydown" ? ({ ArrowUp: 9, ArrowDown: 10, ArrowLeft: 11, ArrowRight: 12, Enter: 1, " ": 1, Escape: 2 })[ev.key] : ev.detail?.button;
      const all = choices();
      let i = all.indexOf(sel);
      if (i < 0) i = all.length - 1;
      const inButtons = buttons.contains(all[i]); // the two buttons sit side by side, so left / right move there too
      if (b === 9 || (b === 11 && inButtons && buttons.contains(all[i - 1]))) select(all[Math.max(0, i - 1)]);
      else if (b === 10 || (b === 12 && inButtons)) select(all[Math.min(all.length - 1, i + 1)]);
      else if (b === 1) (all[i] || button).click();
      else if (b === 2) button.click();
    };
    const padEvents = ["vgp_onbuttondown", "vgp_onbuttonup"];
    padEvents.forEach((t) => win.addEventListener(t, onPad, true));
    win.addEventListener("keydown", onPad, true);
    const stopPad = () => { clearInterval(keepFocus); padEvents.forEach((t) => win.removeEventListener(t, onPad, true)); win.removeEventListener("keydown", onPad, true); };
    select(button);
    // a re-render or state change can remove the focused row; with focus on the page body the next press would be lost
    const keepFocus = setInterval(() => { doc.querySelectorAll(".gpfocus").forEach((e) => { if (!overlay.contains(e)) e.classList.remove("gpfocus"); }); if (!closed && !overlay.contains(doc.activeElement)) select(sel && sel.isConnected ? sel : button); }, 120);
    doc.addEventListener("focusout", () => setTimeout(() => { if (!closed && !overlay.contains(doc.activeElement)) select(sel && sel.isConnected ? sel : button); }, 0), true);

    const showProgress = (pct) => {
      wrap.style.display = pct === undefined ? "none" : "block";
      percent.style.display = pct === undefined ? "none" : "block";
      if (pct === undefined) return;
      bar.style.width = (pct === null ? 100 : pct) + "%";
      bar.toggleAttribute("data-indeterminate", pct === null);
      percent.textContent = pct === null ? "…" : pct + "%";
    };
    showProgress(undefined);

    const renderSources = (sources, clickable) => {
      const key = sources.map((s) => [s.name, s.status, s.locked, s.downloading, s.stats || ""].join(":")).join("|") + ":" + clickable;
      if (key === renderKey) return; // no flicker, no lost clicks
      renderKey = key;
      list.replaceChildren(...sources.map((s) => {
        const item = node("div", "ltt-lt-item");
        item.append(node("div", "ltt-lt-name", s.displayName || s.name));
        let badge, icon, color;
        if (s.downloading) { badge = "Downloading…"; icon = null; color = "#66c0f4"; }
        else if (s.needsKey && s.locked) { badge = "Needs key"; icon = "lock"; color = "#ffc107"; }
        else if (!s.available) { badge = "Not found"; icon = "cross"; color = "#ff6b6b"; }
        else { badge = "Available"; icon = "check"; color = "#5cb85c"; }
        const right = node("div", "ltt-lt-badge");
        right.style.color = color;
        const mark = node("span", icon ? "ltt-lt-icon" : "ltt-lt-spin");
        if (icon) mark.innerHTML = LT_ICONS[icon];
        right.append(mark, node("span", "", badge + (s.stats ? ` (${s.stats})` : "")));
        item.append(right);
        if (clickable && s.canDownload && !s.downloading) {
          item.setAttribute("data-clickable", "");
          item.tabIndex = 0;
          item.setAttribute("role", "button");
          item.addEventListener("keydown", (e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); item.click(); } });
          item.addEventListener("click", () => {
            if (picking) return;
            picking = true;
            renderKey = "";
            setStatus("Starting download…");
            luaToolsApp({ action: "pick", appid, source: s.name });
          });
        }
        return item;
      }));
      if (clickable && !focusedSource) { const first = list.querySelector("[data-clickable]"); if (first) { focusedSource = true; select(first); } }
    };

    const fail = (text) => {
      failed = true;
      setStatus(text);
      showProgress(undefined);
      button.textContent = "Close";
    };

    (async () => {
      const started = await luaToolsApp({ action: "add", appid, name });
      if (!started?.success) { fail(`Failed: ${started?.error || "the LuaTools app didn't answer. Is LuaTools running?"}`); return; }
      let misses = 0, idleSince = 0, restarts = 0;
      while (!closed) {
        await new Promise((r) => setTimeout(r, 350));
        if (closed) return;
        const st = await luaToolsApp({ action: "status", appid });
        if (closed) return;
        if (!st || st.success === false) {
          if (++misses >= 20) { fail(`Failed: ${st?.error || "the LuaTools app stopped answering"}`); return; }
          continue;
        }
        misses = 0;
        const sources = Array.isArray(st.sources) ? st.sources : [];
        if (st.installed || st.installStatus) {
          finished = true;
          titleText.textContent = "Game Added!";
          setStatus(st.installStatus || "The game has been added successfully.");
          showProgress(undefined);
          button.textContent = "Close";
          if (sources.length) { renderKey = ""; renderSources(sources.map((s) => ({ ...s, downloading: false })), false); }
          if (onAdded) {
            button.disabled = true; // the trim runs first, so Steam can't be restarted with the full .lua
            note.hidden = false;
            await onAdded((text, isError) => { note.textContent = text; note.toggleAttribute("data-err", !!isError); });
            button.disabled = false;
          }
          viewButton.hidden = window.location.hostname !== "store.steampowered.com";
          return;
        }
        if (st.error) {
          setStatus(`Failed: ${st.error}`);
          showProgress(undefined);
          picking = false;
          renderKey = "";
          if (sources.length) renderSources(sources, !st.fastFetch);
          continue;
        }
        // The LuaTools app sometimes answers "not checking, nothing loaded" for good (its check was lost), and the spinner then
        // never ends (refreshing the page used to be the only way out). Ask it to start the check again, then give up.
        if (!st.checking && !st.sourcesLoaded && !sources.length) {
          idleSince = idleSince || Date.now();
          if (Date.now() - idleSince > 6000) {
            if (restarts < 2) { restarts++; idleSince = Date.now(); await luaToolsApp({ action: "add", appid, name }); }
            else { fail("Failed: LuaTools did not start checking sources. Close this and try again."); return; }
          }
        } else idleSince = 0;
        if (st.checking && !sources.length) continue; // still "Checking availability…"
        const dl = sources.find((s) => s.downloading);
        if (dl) {
          if (st.fastFetch) titleText.textContent = "Downloading…";
          setStatus(`Downloading from ${dl.displayName || dl.name}…`);
          showProgress(dl.indeterminate ? null : Math.max(0, Math.min(100, Math.floor(dl.progress || 0))));
          renderSources(sources, false);
          continue;
        }
        if (st.sourcesLoaded && sources.length) {
          if (st.fastFetch) {
            titleText.textContent = "Downloading…";
            setStatus("Starting download…");
            renderSources(sources, false);
          } else {
            if (!picking) status.replaceChildren(); // the title already says "Select Download Source"
            renderSources(sources, true);
          }
        }
      }
    })();
  });
}
