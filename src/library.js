// LuaTools Tools - library window (runs in Steam's shared JS context, works on the main window's document).
// Marks games that were added with LuaTools:
//   - game page: an "ADDED VIA LUATOOLS" pill under the Play button, and the review box is hidden (LuaTools games can't be reviewed)
//   - home cards: a "LUATOOLS" pill at the top of the card
//   - left game list: a small purple pill in the status slot left of the game icon; the "Steam Cloud out of date"
//     warning those games often show turns purple instead of yellow
// startLibrary(win) is called once per main-window popup (see build.mjs for the wrapper) and returns a stop function.

// Steam's CSS class names are hashed (".PlayBar" is now "nXL8r1X8zLo-"; changed with the 2026-12 Steam update, which
// moved the client from webpack to Vite). Millennium keeps a map of the readable names, MILLENNIUM_API.classMapList (one
// object per Steam CSS module, readable name -> hashed name). S("...") rewrites every ".Name" of a Steam class in a
// selector (or in CSS text) to ":is(.Name, .hashed, ...)", so the code below keeps its readable selectors and works
// on Steam builds with and without hashing. A name several modules define (InnerContainer, Row, ...) is limited to the
// modules that also define its anchor name (STEAM_CLASSES) so it can't match another part of the UI.
const STEAM_CLASSES = {
  GameListEntryContainer: "", StatusIcon: "", SharedLibrary: "", HoversEnabled: "", CloudError: "", DownloadProgress: "",
  SearchInput: "SearchFilterInput", SearchFilterInput: "SearchByTypePrompt", SearchByTypePrompt: "", SearchFilterInputClear: "",
  FilterTag: "SearchFilterInput", FiltertagSpacer: "SearchFilterInput",
  FilterBucket: "FilterBucketLabel", PlayState: "FilterBucketLabel", FilterBucketLabel: "", FilterBucketBoxes: "",
  Row: "FilterBucketBoxes", AppDetailsMain: "", ReviewContainer: "", Spotlights: "",
  LeftListSizableContainer: "", LibraryItemBox: "", LibraryItemBoxSubscript: "LibraryItemBox", Landscape: "LibraryItemBox", AppPortraitBannerContainer: "",
  PlayBar: "", InnerContainer: "PlayBar", PlayButtonContainer: "",
  ActionRow: "ActionButtonAndStatusPanel", ActionButtonAndStatusPanel: "", PlaySection: "ActionRow",
};
let classMapSize = -1;
const classCache = new Map();
function steamClasses(name) {
  const maps = window.MILLENNIUM_API?.classMapList;
  const size = Array.isArray(maps) ? maps.length : 0;
  if (size !== classMapSize) { classMapSize = size; classCache.clear(); }
  let list = classCache.get(name);
  if (!list) {
    const anchor = STEAM_CLASSES[name];
    list = [name]; // the readable name first: Steam builds that don't hash still use it
    if (size) for (const m of maps) {
      const hashed = m && m[name];
      if (typeof hashed === "string" && hashed && !list.includes(hashed) && (!anchor || m[anchor])) list.push(hashed);
    }
    classCache.set(name, list);
  }
  return list;
}
function S(text) {
  return text.replace(/\.([A-Za-z_][\w]*)/g, (whole, name) => {
    if (!(name in STEAM_CLASSES)) return whole;
    const list = steamClasses(name);
    const esc = (c) => (window.CSS?.escape ? window.CSS.escape(c) : c);
    return list.length === 1 ? whole : ":is(" + list.map((c) => "." + esc(c)).join(",") + ")";
  });
}
function hasSteamClass(el, name) { return steamClasses(name).some((c) => el.classList.contains(c)); }

// How a LuaTools game is recognised. Steam's handling has changed over time, so either case counts:
//  - Steam files it under account 0 (owner 76561197960265728) and shows its own "From your Steam Family library" row,
//    which the CSS turns into the pill (row gets .ltt-shared);
//  - Steam files it under your own account (what it does now). LuaTools fakes the license: no real copy
//    (unMemberCopies 0), purchase time always 1620699127, ownership flag 0x80000. Free-to-play games carry the same
//    stamp but are free, so they are left out. Steam draws no row for these, so a pill row is added.
const NO_OWNER = "76561197960265728";
const FAKE_PURCHASE_TIME = 1620699127;

// The surest sign, whatever license the unlocker fakes: LuaTools keeps Steam\config\stplug-in\<appid>.lua for every
// game it adds (backend LuaToolsAppIds). Read at start and every 2 s.
const stplugin = new Set();
const stpluginDlcOnly = new Set(); // .lua files without the game's own line (DLC ONLY): not LuaTools games
let stpluginLoaded = false; // the first read is done (the collection sync and the Steam Cloud pass wait for it)
async function loadStplugin() {
  try {
    const r = await callBackend("LuaToolsAppIds");
    if (!r || !("ids" in r)) return; // the backend did not answer: keep the last list
    const ids = Array.isArray(r?.ids) ? r.ids.map(Number) : []; // an empty list arrives as {}
    const dlcOnly = Array.isArray(r?.dlcOnly) ? r.dlcOnly.map(Number) : []; // DLC-only .lua files: your own games
    const same = (set, list) => list.length === set.size && list.every((id) => set.has(id));
    if (same(stplugin, ids) && same(stpluginDlcOnly, dlcOnly)) return;
    stplugin.clear();
    ids.forEach((id) => stplugin.add(id));
    stpluginDlcOnly.clear();
    dlcOnly.forEach((id) => stpluginDlcOnly.add(id));
    dlcOnlyState.clear(); // re-read each game's DLC ONLY state
    known.clear(); // answers cached before the list arrived may be wrong now
    listeners.forEach((fn) => fn());
  } catch (e) { /* keep the last list */ } finally {
    if (!stpluginLoaded) { stpluginLoaded = true; scheduleCollectionSync(); }
    cloudOffPass();
  }
}

// Option cloudOffNew: Steam Cloud is turned off ONCE for each LuaTools game the plugin sees for the first time (they have no
// cloud license, so Steam only shows sync errors). "Seen" ids live in localStorage; while the option is off every game
// counts as seen, so only games added after it is turned on are changed. The games already there are done by the settings
// page's button (cloudOffExisting).
// Some games save in another place while cloud is off (Trees Hate You: Steam\userdata\<id>\<appid>\remote with cloud on, LocalLow
// with it off), so turning it off would hide their progress. The backend's CloudCheck decides: safe when nothing is in "remote"
// (games that save in a normal folder, or were never played), or when the saves are (or were just copied) in the local folder.
// Otherwise cloud stays on.
// Cloud goes back ON (cloudOffByUs, only games this plugin turned off) when the game stops being a LuaTools game: removed from
// LuaTools, or trimmed to DLC only (Lua DLC), where the game itself is your own. The list is read every 2 s, and a game must stay
// new for CLOUD_WAIT.on / gone for CLOUD_WAIT.back before it is changed, so a half-written .lua or a failed read changes nothing.
let cloudOffNew = false, cloudOptionsLoaded = false;
const CLOUD_SEEN_KEY = "luatools-tools.cloudSeen";
const CLOUD_OFF_KEY = "luatools-tools.cloudOffByUs";
const CLOUD_PLAYED_KEY = "luatools-tools.cloudPlayed"; // played while cloud was off: may have saves only the local folder has
const CLOUD_TIME_KEY = "luatools-tools.cloudOffAt."; // + appid: when it was turned off (seconds)
const CLOUD_WAIT = { on: 1500, back: 10000 };
const cloudPending = new Map(); // "on:<appid>" / "back:<appid>" -> when it was first noticed
const cloudBusy = new Set(); // appids being changed right now
function cloudRead(key) {
  try { return new Set(JSON.parse(localStorage.getItem(key) || "[]") || []); } catch (e) { return new Set(); }
}
function cloudMark(key, id, on) { // read again each time: changes run side by side
  const set = cloudRead(key);
  if (on) set.add(id); else set.delete(id);
  try { localStorage.setItem(key, JSON.stringify([...set])); } catch (e) { /* ignore */ }
}
function cloudWaited(key, ms) {
  if (!cloudPending.has(key)) cloudPending.set(key, Date.now());
  return Date.now() - cloudPending.get(key) >= ms;
}
// true once Steam reports the wanted state. The details are asked for, so the game's page doesn't have to be opened first.
async function cloudSet(id, enabled) {
  for (let i = 0; i < 3; i++) {
    const d = await freshDetails(id);
    if (d && d.bCloudEnabledForApp === enabled) return true;
    if (d) window.SteamClient?.Apps?.ToggleAppSteamCloudEnabled?.(id, enabled);
    await pause(1000);
  }
  return (await freshDetails(id))?.bCloudEnabledForApp === enabled;
}
const cloudRunning = (id) => !!window.SteamUIStore?.RunningApps?.some?.((a) => Number(a?.appid) === id);
function cloudCheck(id, copy, extra) {
  let account = 0;
  try { account = Number(BigInt(window.App.m_CurrentUser.strSteamID) & 0xffffffffn); } catch (e) { /* not signed in yet */ }
  const title = window.appStore?.GetAppOverviewByAppID?.(id)?.display_name || "";
  return callBackend("CloudCheck", { appid: id, account, copy, title, ...extra });
}
// extra: { folder, choice } from the settings page (backend CloudCheck).
// Answer: { result: "off" | "already" | "left" | "failed" | "later", reason, copied, check }
async function cloudTurnOff(id, extra) {
  cloudBusy.add(id);
  try {
    if (cloudRunning(id)) return { result: "later", reason: "it is running" }; // it may be writing its save: a later pass does it
    const before = await freshDetails(id);
    if (!before) return { result: "later", reason: "Steam gave no answer" }; // the next pass tries again
    let answer = { result: "already" };
    if (before.bCloudEnabledForApp === true) {
      // anyway: the user wants to try it. No save is copied or changed, and cloud on again brings Steam's back.
      const check = extra?.anyway ? { success: true, safe: true, kind: "api", copied: 0 } : await cloudCheck(id, true, { install: before.strInstallFolder || "", ...extra });
      if (!check?.success) return { result: "later", reason: check?.error || "no answer" };
      if (check.safe) {
        try { localStorage.setItem(CLOUD_TIME_KEY + id, String(Math.floor(Date.now() / 1000))); } catch (e) { /* ignore */ }
        cloudMark(CLOUD_PLAYED_KEY, id, false);
        cloudMark(CLOUD_OFF_KEY, id, true);
        const off = await cloudSet(id, false);
        answer = { result: off ? "off" : "failed", reason: off ? "" : "Steam didn't change it", copied: check.copied, check };
        if (!off) console.warn("[LuaTools Tools] could not turn off Steam Cloud for", id);
        else console.log(`[LuaTools Tools] Steam Cloud off for ${id} (${check.kind}${check.copied ? `, ${check.copied} save files copied` : ""})`);
      } else {
        answer = { result: "left", reason: check.reason, check };
        console.log(`[LuaTools Tools] Steam Cloud left on for ${id}: ${check.reason}`);
      }
    }
    cloudMark(CLOUD_SEEN_KEY, id, true);
    cloudPending.delete("on:" + id);
    return answer;
  } catch (e) {
    console.warn("[LuaTools Tools] could not turn off Steam Cloud for", id, e);
    return { result: "failed", reason: String(e?.message || e) };
  } finally { cloudBusy.delete(id); }
}
async function cloudTurnBackOn(id) {
  cloudBusy.add(id);
  try {
    // a game that saves through Steam and was played since: its new saves are in its local folder, and cloud on would hide them
    let leaveOff = false;
    if (cloudRead(CLOUD_PLAYED_KEY).has(id)) {
      const check = await cloudCheck(id, false);
      if (!check?.success) return;
      leaveOff = check.kind !== "auto" && check.kind !== "none";
      if (leaveOff) console.log(`[LuaTools Tools] Steam Cloud stays off for ${id}: it was played with cloud off`);
    }
    if (leaveOff || await cloudSet(id, true)) {
      [CLOUD_OFF_KEY, CLOUD_PLAYED_KEY].forEach((key) => cloudMark(key, id, false));
      cloudMark(CLOUD_SEEN_KEY, id, false); // added again later: treated as a new game
      localStorage.removeItem(CLOUD_TIME_KEY + id);
    }
  } catch (e) { console.warn("[LuaTools Tools] could not turn Steam Cloud back on for", id, e); } finally {
    cloudPending.delete("back:" + id); // when it failed, try again after another wait
    cloudBusy.delete(id);
  }
}

// The settings page's button: every LuaTools game in the library, three at a time. onProgress(done, total) after each one.
// Answer: { total, off, already, copied, moved: [{ name, check }], left: [{ id, name, reason, check }] } (left: cloud is still on)
let cloudAllRunning = null;
function cloudOffExisting(onProgress) {
  cloudAllRunning ||= (async () => {
    const overview = (id) => window.appStore?.GetAppOverviewByAppID?.(id);
    const ids = [...stplugin].filter((id) => overview(id));
    const sum = { total: ids.length, off: 0, already: 0, copied: 0, moved: [], left: [] };
    const queue = [...ids];
    let done = 0;
    const worker = async () => {
      while (queue.length) {
        const id = queue.shift();
        const r = cloudBusy.has(id) || luaAdding.has(id) ? { result: "later", reason: "it is being changed right now" } : await cloudTurnOff(id);
        if (r.result === "off") { sum.off++; if (r.copied) sum.copied++; if (r.copied || r.check?.kept || r.check?.found) sum.moved.push({ name: overview(id)?.display_name || String(id), check: r.check }); }
        else if (r.result === "already") sum.already++;
        else sum.left.push({ id, check: r.check, name: overview(id)?.display_name || String(id), reason: r.reason });
        onProgress?.(++done, ids.length);
      }
    };
    await Promise.all([worker(), worker(), worker()]);
    sum.left.sort((a, b) => a.name.localeCompare(b.name));
    return sum;
  })().finally(() => { cloudAllRunning = null; });
  return cloudAllRunning;
}

// The LuaTools games whose saves keep cloud on (same shape as "left" above). Only looks, changes nothing.
async function cloudLeftOn() {
  const left = [];
  for (const id of [...stplugin]) {
    const app = window.appStore?.GetAppOverviewByAppID?.(id);
    let check = app && await cloudCheck(id, false);
    const cannot = () => check?.success && !check.safe && check.reason !== "its saves have to be copied first";
    if (!cannot()) continue;
    const details = await freshDetails(id);
    if (details?.bCloudEnabledForApp !== true) continue; // already off
    if (details.strInstallFolder) check = await cloudCheck(id, false, { install: details.strInstallFolder });
    if (!cannot()) continue; // the button can do it
    left.push({ id, name: app.display_name || String(id), reason: check.reason, check });
  }
  return left.sort((a, b) => a.name.localeCompare(b.name));
}
// one game with the save folder typed on the settings page; answer as cloudTurnOff
async function cloudUseFolder(id, folder, choice) {
  if (cloudBusy.has(id)) return { result: "later", reason: "it is being changed right now" };
  return cloudTurnOff(id, choice === "anyway" ? { anyway: true } : { folder, choice });
}

function cloudOffPass() {
  if (!stpluginLoaded || !cloudOptionsLoaded) return;
  const first = localStorage.getItem(CLOUD_SEEN_KEY) === null;
  if (first && cloudOffNew && !stplugin.size) return; // a failed first read would make every existing game look new later
  const seen = cloudRead(CLOUD_SEEN_KEY);
  const played = cloudRead(CLOUD_PLAYED_KEY);
  // 1. games this plugin turned cloud off for that are no longer LuaTools games (an empty list is more likely a failed read)
  cloudRead(CLOUD_OFF_KEY).forEach((id) => {
    if (stplugin.has(id)) {
      cloudPending.delete("back:" + id);
      const last = window.appStore?.GetAppOverviewByAppID?.(id)?.rt_last_time_played || 0;
      if (!played.has(id) && last > Number(localStorage.getItem(CLOUD_TIME_KEY + id) || 0)) cloudMark(CLOUD_PLAYED_KEY, id, true);
      return;
    }
    if (cloudBusy.has(id) || !cloudWaited("back:" + id, stplugin.size ? CLOUD_WAIT.back : 60000)) return;
    cloudTurnBackOn(id);
  });
  // 2. known without a change: everything while the option is off or on the very first run, and DLC-only games (your own license)
  const known = [...stpluginDlcOnly, ...(cloudOffNew && !first ? [] : stplugin)].filter((id) => !seen.has(id) && !cloudBusy.has(id));
  if (known.length || first) {
    known.forEach((id) => seen.add(id));
    try { localStorage.setItem(CLOUD_SEEN_KEY, JSON.stringify([...seen])); } catch (e) { /* ignore */ }
  }
  // 3. new LuaTools games
  if (!cloudOffNew || first) return;
  stplugin.forEach((id) => {
    if (seen.has(id) || cloudBusy.has(id)) return;
    if (luaAdding.has(id)) return; // Lua DLC is adding it and trims the game itself right after
    if (!window.appStore?.GetAppOverviewByAppID?.(id)) return; // not in the library yet: Steam has no real cloud setting for it
    if (cloudWaited("on:" + id, CLOUD_WAIT.on)) cloudTurnOff(id);
  });
}

// every 2 s (about 6 ms a read), never two reads at once: the backend is busy for a while when it runs a script
function watchStplugin() {
  let reading = false;
  const read = async () => {
    if (reading) return;
    reading = true;
    try { await loadStplugin(); } finally { reading = false; }
  };
  read();
  setInterval(read, 2000);
  setInterval(scheduleCollectionSync, 60000);
}

// LuaTools collection (settings page, off by default): every LuaTools game is put in the chosen Steam collection,
// the ones already in the library and the ones added later, and games known NOT to be LuaTools games are taken out,
// so only LuaTools games stay in it. Uses Steam's own "Add to collection" call (collectionStore.AddOrRemoveApp),
// which saves the collection like a change made by hand. A game whose answer is still pending is left alone.
let collectionOptions = { enabled: false, id: "" };
let collectionTimer = null;

async function loadCollectionOptions() {
  const s = await callBackend("GetSettings");
  if (s?.success) setCollectionOptions(s.options);
}
// also called by the settings page after saving
function setCollectionOptions(options) {
  if (options?.cardStyle) { cardStyle = options.cardStyle === "pill" ? "pill" : "outline"; outlineWidth = Math.max(1, Math.min(6, Number(options.outlineWidth) || 3)); listeners.forEach((fn) => fn()); }
  if (options && "cloudOffNew" in options) { cloudOffNew = !!options.cloudOffNew; cloudOptionsLoaded = true; cloudOffPass(); }
  if (options?.afterUpdate) afterUpdateMode = options.afterUpdate; // the settings page passes the options it saved
  collectionOptions = { enabled: !!options?.collection && !!options?.collectionId, id: options?.collectionId || "" };
  scheduleCollectionSync(0);
}
function scheduleCollectionSync(delay = 2000) {
  if (!collectionOptions.enabled) return;
  if (collectionTimer && delay) return; // one pass already waiting (listeners fire often; this never postpones it)
  clearTimeout(collectionTimer);
  collectionTimer = setTimeout(syncCollection, delay);
}

// true / false, or undefined while Steam hasn't answered (lookUp starts the lookup)
function luaToolsAnswer(appid) {
  if (stplugin.has(Number(appid))) return true;
  try { lookUp(appid); } catch (e) { return undefined; }
  const hit = known.get(appid);
  return hit === true || hit === false ? hit : undefined;
}

// for the collection: dedicated servers, SDKs and other tools (app_type 4) and demos carry the fake license too
// (99 tools on the user's PC, 2026-11-21), so only games (1) and software (2) count, unless LuaTools has their .lua
function collectionAnswer(app) {
  if (stplugin.has(Number(app.appid))) return true;
  if (app.app_type !== 1 && app.app_type !== 2) return false;
  return luaToolsAnswer(app.appid);
}
function luaToolsAppsInLibrary() {
  const all = window.collectionStore?.allAppsCollection?.allApps || [];
  return all.filter((a) => collectionAnswer(a) === true);
}

function syncCollection() {
  collectionTimer = null;
  if (!collectionOptions.enabled || !stpluginLoaded) return null;
  try {
    const store = window.collectionStore;
    const collection = store?.GetCollection?.(collectionOptions.id);
    if (!collection || collection.bIsDynamic || !collection.bAllowsDragAndDrop) return null; // deleted, or not one you fill by hand
    if (!store.allAppsCollection?.allApps?.length) { scheduleCollectionSync(); return null; } // library still loading
    const inside = new Set(collection.allApps.map((a) => a.appid));
    const add = luaToolsAppsInLibrary().map((a) => a.appid).filter((id) => !inside.has(id));
    const remove = collection.allApps.filter((a) => collectionAnswer(a) === false).map((a) => a.appid);
    if (add.length) store.AddOrRemoveApp(add, true, collectionOptions.id);
    if (remove.length) store.AddOrRemoveApp(remove, false, collectionOptions.id);
    if (add.length || remove.length) console.log(`[LuaTools Tools] collection "${collection.displayName}": added ${add.length}, took out ${remove.length}`);
    return { added: add.length, removed: remove.length };
  } catch (e) {
    console.warn("[LuaTools Tools] collection sync failed:", e);
    return null;
  }
}

// started once from exports.default; answers arriving for games (listeners) trigger another pass a little later
function watchCollection() {
  listeners.add(() => scheduleCollectionSync());
  loadCollectionOptions();
}

function isLuaTools(d) {
  if (!d) return false;
  if (stplugin.has(Number(d.unAppID))) return true;
  if (d.strOwnerSteamID === NO_OWNER) return true;
  return d.rtPurchased === FAKE_PURCHASE_TIME && d.unMemberCopies === 0 && !d.bIsFreeApp && (d.eAppOwnershipFlags & 0x80000) !== 0;
}

// React keeps each element's props on a "__reactFiber..." key; walk up to the first one that carries what we need
function fiberProp(el, depth, pick) {
  const key = Object.keys(el).find((k) => k.startsWith("__reactFiber"));
  let fiber = key && el[key];
  for (let i = 0; i < depth && fiber; i++, fiber = fiber.return) {
    const found = fiber.memoizedProps && pick(fiber.memoizedProps);
    if (found !== undefined) return found;
  }
  return undefined;
}
const detailsOf = (el) => fiberProp(el, 60, (p) => (p.details && p.details.unAppID !== undefined ? p.details : undefined)) || null;
const appidOf = (el, depth) => fiberProp(el, depth, (p) => (p.appid !== undefined ? p.appid : p.app && p.app.appid !== undefined ? p.app.appid : undefined)) ?? null;

// Home cards and the left list only know the app id, not the license, so the license is looked up once per app and
// remembered: true / false, or "pending" while Steam answers. Steam's app list already says when each game was bought,
// so every game without the LuaTools purchase time is ruled out at once and only the rest need the slower lookup.
const known = new Map();
const listeners = new Set(); // re-run tagging in every window when an answer arrives

function luaToolsById(appid) {
  try { return lookUp(appid); } catch (e) { return false; } // Steam's stores can throw while still loading
}
function lookUp(appid) {
  if (!appid) return false;
  if (stplugin.has(Number(appid))) return true;
  const hit = known.get(appid);
  if (hit !== undefined) return hit === true;
  const bought = window.appStore?.GetAppOverviewByAppID?.(appid)?.rt_purchased_time;
  if (bought && bought !== FAKE_PURCHASE_TIME) { known.set(appid, false); return false; }
  const cached = window.appDetailsStore?.GetAppDetails?.(appid);
  if (cached) { known.set(appid, isLuaTools(cached)); return known.get(appid); }
  const apps = window.SteamClient?.Apps;
  if (!apps?.RegisterForAppDetails) return false;
  known.set(appid, "pending");
  let handle = null, done = false;
  handle = apps.RegisterForAppDetails(appid, (d) => {
    if (done) return;
    done = true;
    known.set(appid, isLuaTools(d));
    setTimeout(() => handle?.unregister?.(), 0);
    listeners.forEach((fn) => fn());
  });
  return false;
}

// Look up every game with the LuaTools purchase time in the background, a few at a time, so rows scrolled into view
// never wait on Steam. Right after Steam starts the game list isn't ready and asking throws, so it waits and retries.
let prefetched = false;
function prefetch() {
  if (prefetched) return;
  let all = null;
  try { all = window.collectionStore?.allAppsCollection?.allApps; } catch (e) { all = null; }
  if (!all || !all.length) return setTimeout(prefetch, 2000);
  prefetched = true;
  const ids = all.filter((a) => a.rt_purchased_time === FAKE_PURCHASE_TIME && !known.has(a.appid)).map((a) => a.appid);
  (function batch() {
    ids.splice(0, 12).forEach(luaToolsById);
    if (ids.length) setTimeout(batch, 150);
  })();
}

// Game page tools, right of the Play button on installed LuaTools games:
//  - REMOVE DRM: finds every exe in the install folder that has SteamStub (a ".bind" PE section) and runs Steamless on
//    each. The original is kept as <exe>.bak.
//  - APPLY GOLDBERG / REMOVE GOLDBERG: puts the Goldberg emulator (gbe_fork) in place of the game's steam_api DLLs,
//    with the options from the plugin's settings page and the game's achievements as Steam lists them, or undoes that.
// State is kept per app, not on the buttons, so it survives Steam redrawing the page or switching games mid-job.
// marks one library card / tile: a purple outline on the card itself (library.css [data-ltt-lua], follows Steam's hover tilt)
// or the LUATOOLS pill beside it, by the "card style" setting. The card's parent gets data-ltt-tile for the pill.
function cardMark(doc, box, parent, wanted) {
  const outline = cardStyle !== "pill";
  if (box.hasAttribute("data-ltt-lua") !== (wanted && outline)) box.toggleAttribute("data-ltt-lua", wanted && outline);
  // the outline is an element inside the card (Steam uses the card's own ::after, in Big Picture too)
  const ring = box.querySelector(":scope > .ltt-outline");
  let ringEl = ring;
  if (wanted && outline && !ring) { ringEl = doc.createElement("span"); ringEl.className = "ltt-outline"; box.appendChild(ringEl); }
  else if ((!wanted || !outline) && ring) { ring.remove(); ringEl = null; }
  // Big Picture hangs the date bar (LibraryItemBoxSubscript) 24px below the card box: the outline has to reach it.
  // An attribute on the outline, not a class on the card (Steam rewrites the card classes on controller focus).
  if (ringEl) {
    const sub = !!box.querySelector(S(":scope > .LibraryItemBoxSubscript"));
    if (ringEl.hasAttribute("data-sub") !== sub) ringEl.toggleAttribute("data-sub", sub);
  }
  let pill = parent.querySelector(":scope > .ltt-card");
  if (wanted && !outline && !pill) {
    pill = doc.createElement("span");
    pill.className = "ltt-card";
    pill.textContent = "LUATOOLS";
    parent.appendChild(pill);
    parent.setAttribute("data-ltt-tile", "");
  } else if ((!wanted || outline) && pill) {
    pill.remove();
    pill = null;
    parent.removeAttribute("data-ltt-tile");
  }
  if (pill) {
    pill.toggleAttribute("data-wide", hasSteamClass(box, "Landscape"));
    pill.toggleAttribute("data-under-banner", !hasSteamClass(box, "Landscape") && !!parent.querySelector(S(":scope > .AppPortraitBannerContainer")));
  }
}

const jobs = new Map(); // appid -> { busy: "drm" | "gbe" | undefined, kind: "ok" | "info" | "err", text }
const goldberg = new Map(); // appid -> true / false (applied?) or "pending" while the backend answers

function setJob(appid, state) {
  jobs.set(appid, state);
  listeners.forEach((fn) => fn());
}

function gameInfo(appid, box) {
  const id = Number(appid);
  const details = (box && detailsOf(box)) || window.appDetailsStore?.GetAppDetails?.(id);
  return { folder: details?.strInstallFolder || "", title: window.appStore?.GetAppOverviewByAppID?.(id)?.display_name || "" };
}

// folder: given by the download watcher (fresh details), else taken from the page.
// auto: run by the download watcher; the game page message then starts with "After download:"
async function removeDrm(appid, box, folder, auto) {
  if (jobs.get(appid)?.busy) return null;
  folder ||= gameInfo(appid, box).folder;
  const prefix = auto ? "After download: " : "";
  setJob(appid, { busy: "drm", kind: "info", text: `${prefix}Looking for the exe with SteamStub DRM…` });
  const r = await callBackend("RemoveDrm", { folder });
  const files = Array.isArray(r.files) ? r.files : [];
  const failed = Array.isArray(r.failed) ? r.failed : [];
  if (r.success) {
    const done = files.map((f) => f.file + (f.variant ? ` (${f.variant})` : "")).join(", ");
    const also = failed.length ? `. Failed: ${failed.map((f) => `${f.file}: ${f.error}`).join("; ")}` : "";
    setJob(appid, { kind: failed.length ? "err" : "ok", text: `${prefix}DRM removed from ${done}. Original kept as .bak${also}` });
  } else if (r.notPacked) {
    setJob(appid, { kind: "info", text: `${prefix}None of the ${r.scanned} exe files has SteamStub DRM, nothing to remove` });
  } else if (r.stubDrm) {
    setJob(appid, { kind: "info", text: `${prefix}${r.error}` });
  } else {
    setJob(appid, { kind: "err", text: `${prefix}${r.error || "Steamless failed."}` });
  }
  return r;
}

// A Steam notification (bottom right, also when the Steam window is closed), through the toaster Millennium puts in
// SharedJSContext. It shows one short line; the full message is on the game's page.
function notify(appid, title, body, isError) {
  try {
    const toaster = window.__TOASTER_INSTANCE;
    if (!toaster?.toast) return;
    const hash = window.appStore?.GetAppOverviewByAppID?.(Number(appid))?.icon_hash;
    const React = window.SP_REACT;
    const logo = hash && React ? React.createElement("img", {
      src: `https://cdn.cloudflare.steamstatic.com/steamcommunity/public/images/apps/${appid}/${hash}.jpg`,
      style: { width: "100%", height: "100%", borderRadius: "4px" },
    }) : undefined;
    toaster.toast({ title, body, logo, duration: isError ? 10000 : 6000, playSound: !!isError });
  } catch (e) {
    console.warn("[LuaTools Tools] notification failed:", e);
  }
}

// Remove DRM automatically when Steam finishes installing or updating a game (settings: autoDrm "luatools" | "all" |
// "off"). Steam's download list (the same one its Downloads page and "download complete" notice use) gives each item
// completed + completed_time; a completed_time newer than what was there when this started means it just finished.
// An update puts Valve's DRM'd exe back, so updates count too. Games without SteamStub are scanned and left alone.
function freshDetails(appid) {
  // the cached details can still say "not installed" right after the install, so ask Steam again
  return new Promise((resolve) => {
    const apps = window.SteamClient?.Apps;
    let handle = null, done = false;
    const finish = (d) => {
      if (done) return;
      done = true;
      setTimeout(() => handle?.unregister?.(), 0);
      resolve(d || window.appDetailsStore?.GetAppDetails?.(appid) || null);
    };
    try { handle = apps?.RegisterForAppDetails?.(appid, finish); } catch (e) { /* falls back to the cache */ }
    setTimeout(() => finish(null), 5000);
  });
}

function watchDownloads() {
  const downloads = window.SteamClient?.Downloads;
  if (!downloads?.RegisterForDownloadItems) return () => {};
  const seen = new Map(); // appid -> completed_time already handled
  const started = Math.floor(Date.now() / 1000); // downloads that finished before this are left alone
  // the callback gets one list per PC: [{ remote_client_id, item_data: [{ appid, completed, completed_time, ... }] }].
  // Only games with an install folder here are touched (autoRemoveDrm), so another PC's downloads do nothing.
  const handle = downloads.RegisterForDownloadItems((_active, clients) => {
    const items = (Array.isArray(clients) ? clients : []).flatMap((c) => (Array.isArray(c?.item_data) ? c.item_data : [c]));
    for (const item of items) {
      if (!item?.appid || !item.completed || !item.completed_time) continue;
      const before = seen.get(item.appid);
      if (before !== undefined && before >= item.completed_time) continue;
      seen.set(item.appid, item.completed_time);
      if (item.completed_time < started || item.update_result !== 0) continue;
      // let Steam finish moving files into place; then Remove DRM, then put back what an update undid
      setTimeout(async () => { await autoRemoveDrm(item.appid); await afterUpdate(item.appid); }, 3000);
    }
  });
  return () => handle?.unregister?.();
}

async function autoRemoveDrm(appid) {
  const settings = await callBackend("GetSettings");
  const mode = settings?.options?.autoDrm || "luatools";
  if (mode === "off") return;
  const details = await freshDetails(appid);
  const folder = details?.strInstallFolder || "";
  if (!folder) return;
  if (mode !== "all" && !isLuaTools(details)) return;
  const name = window.appStore?.GetAppOverviewByAppID?.(appid)?.display_name || `app ${appid}`;
  const r = await removeDrm(String(appid), null, folder, true);
  if (!r) return; // already running for this game
  console.log(`[LuaTools Tools] auto Remove DRM after download of ${name}:`, r);
  // a notification when DRM was removed or something went wrong; quiet when the game has no SteamStub
  const removed = Array.isArray(r.files) ? r.files.length : 0;
  const failed = Array.isArray(r.failed) ? r.failed.length : 0;
  if (r.success && !failed) notify(appid, name, removed > 1 ? `SteamStub DRM removed from ${removed} exe files` : "SteamStub DRM removed");
  else if (r.success) notify(appid, name, `DRM removed from ${removed}, failed on ${failed}. See the game's page`, true);
  else if (!r.notPacked && !r.stubDrm) notify(appid, name, `Remove DRM failed: ${r.error || "Steamless failed."}`, true);
}

function checkGoldberg(appid) {
  if (goldberg.has(appid)) return;
  goldberg.set(appid, "pending");
  callBackend("GoldbergStatus", { appid }).then((r) => {
    goldberg.set(appid, !!r.applied);
    listeners.forEach((fn) => fn());
  });
}

// the game's achievements as the Steam client lists them, in the shape apply-goldberg.ps1 turns into achievements.json
async function achievementsOf(appid) {
  try {
    const raw = await window.SteamClient?.Apps?.GetMyAchievementsForApp?.(String(appid));
    const list = (typeof raw === "string" ? JSON.parse(raw) : raw)?.data?.rgAchievements || [];
    return list.filter((a) => a && a.strID).map((a) => ({
      name: a.strID, displayName: a.strName || a.strID, description: a.strDescription || "", hidden: !!a.bHidden, image: a.strImage || "",
    }));
  } catch (e) {
    return [];
  }
}

async function toggleGoldberg(appid, box) {
  if (jobs.get(appid)?.busy) return;
  const { folder } = gameInfo(appid, box);
  if (goldberg.get(appid) === true) {
    setJob(appid, { busy: "gbe", kind: "info", text: "Removing Goldberg and restoring the game's steam_api DLL" });
    const r = await callBackend("RemoveGoldberg", { appid, folder });
    if (r.success || /not applied/.test(r.error || "")) goldberg.set(appid, false);
    if (r.success) {
      const what = r.restored ? `restored the game's own steam_api DLL${r.restored > 1 ? "s" : ""}` : "removed its settings";
      setJob(appid, { kind: r.warnings?.length ? "info" : "ok", text: [`Goldberg removed, ${what}`, ...(r.warnings || [])].join(". ") });
    } else {
      setJob(appid, { kind: "err", text: r.error || "Removing Goldberg failed." });
    }
    return;
  }
  setJob(appid, { busy: "gbe", kind: "info", text: "Applying Goldberg" });
  const achievements = await achievementsOf(appid);
  const r = await callBackend("ApplyGoldberg", { appid, folder, achievements });
  if (r.success) {
    goldberg.set(appid, true);
    const parts = [`${r.build || "regular"} build${r.version ? " " + r.version.replace(/^release-/, "") : ""}`];
    if (r.achievements) parts.push(`${r.achievements} achievements`);
    if (r.overlay) parts.push("Shift+Tab overlay");
    const done = `Goldberg applied (${parts.join(", ")}). Original DLL kept as .bak`;
    setJob(appid, { kind: r.warnings?.length ? "info" : "ok", text: [done, ...(r.warnings || [])].join(". ") });
  } else {
    setJob(appid, { kind: "err", text: r.error || "Applying Goldberg failed." });
  }
}

// UNLOCK DLCS: SmokeAPI (proxy mode) in place of the game's steam_api(64).dll, the game's own kept as steam_api(64)_o.dll.
// It makes the game see every DLC as owned; DLC that is its own download still needs the files (the game's .lua).
// Refused while Goldberg or a fix has replaced steam_api. Status is read from the folder, once per game per session.
const smoke = new Map(); // appid -> true / false, or "pending" while the backend answers

function checkSmoke(appid, folder) {
  if (smoke.has(appid) || !folder) return;
  smoke.set(appid, "pending");
  callBackend("SmokeApi", { action: "status", folder }).then((r) => {
    smoke.set(appid, !!r?.installed);
    listeners.forEach((fn) => fn());
  });
}

async function toggleSmoke(appid, box) {
  if (jobs.get(appid)?.busy) return;
  const { folder } = gameInfo(appid, box);
  const list = (v) => (Array.isArray(v) ? v : []);
  if (smoke.get(appid) === true) {
    setJob(appid, { busy: "dlc", kind: "info", text: "Removing the DLC unlocker and restoring the game's steam_api DLL" });
    const r = await callBackend("SmokeApi", { action: "remove", folder });
    if (r.success) {
      smoke.set(appid, false);
      setJob(appid, { kind: list(r.warnings).length ? "info" : "ok", text: [`DLC unlocker removed${r.restored ? ", the game's own steam_api DLL is back" : ""}`, ...list(r.warnings)].join(". ") });
    } else {
      setJob(appid, { kind: "err", text: r.error || "Removing the DLC unlocker failed." });
    }
    return;
  }
  setJob(appid, { busy: "dlc", kind: "info", text: "Installing the DLC unlocker (SmokeAPI)" });
  const r = await callBackend("SmokeApi", { action: "install", folder });
  if (r.success) {
    smoke.set(appid, true);
    const files = list(r.files).join(", ");
    setJob(appid, { kind: list(r.warnings).length ? "info" : "ok", text: [`DLCs unlocked with SmokeAPI (${files}; the original is kept as _o.dll). DLC that is its own download still needs its files`, ...list(r.warnings)].join(". ") });
  } else {
    setJob(appid, { kind: "err", text: r.error || "Installing the DLC unlocker failed." });
  }
}

// Lua DLC (UNLOCK DLCS menu): the game's stplug-in .lua keeps only its DLC lines, so Steam keeps using your real
// license for the game itself (friends see it, official achievements) while LuaTools' unlocker adds the DLC and Steam
// downloads it. Without a .lua yet, it runs LuaTools' own Add via LuaTools (the same source picker its store button
// shows, through the LuaTools app) and trims the file as soon as LuaTools has written it, before Steam ever loads it.
// The full .lua is kept in the luatools-tools-tools folder (dlc-only); clicking Lua DLC again puts it back. Needs a Steam restart.
const dlcOnlyState = new Map(); // appid -> { hasLua, dlcOnly } or "pending"
const dlcOnlyArmed = new Map(); // appid -> time of the first click on a game without a license of your own
const luaAdding = new Set(); // appids with the LuaTools source picker open
// Steam shows a license of your own: anything but account 0 or LuaTools' fake purchase on a paid game (free games
// carry the same purchase time, so they count as yours)
const ownLicense = (d) => !!d && d.strOwnerSteamID !== NO_OWNER && !(d.rtPurchased === FAKE_PURCHASE_TIME && !d.bIsFreeApp);

function checkDlcOnly(appid) {
  if (dlcOnlyState.has(appid)) return;
  dlcOnlyState.set(appid, "pending");
  callBackend("LuaDlcOnly", { appid, action: "status" }).then((r) => {
    dlcOnlyState.set(appid, { hasLua: !!r?.hasLua, dlcOnly: !!r?.dlcOnly });
    listeners.forEach((fn) => fn());
  });
}

const pause = (ms) => new Promise((res) => setTimeout(res, ms));

// trims the .lua LuaTools just wrote; waits for the file first (LuaTools reports "added" as it writes it)
async function trimAfterAdd(appid) {
  for (let i = 0; i < 30; i++) {
    const st = await callBackend("LuaDlcOnly", { appid, action: "status" });
    if (st?.dlcOnly) return { success: true, already: true };
    if (st?.hasLua) {
      const r = await callBackend("LuaDlcOnly", { appid, action: "on" });
      dlcOnlyState.set(appid, { hasLua: true, dlcOnly: !!r.success });
      loadStplugin();
      return r;
    }
    await pause(1000);
  }
  return { success: false, error: `LuaTools said the game was added, but ${appid}.lua didn't show up in stplug-in` };
}

async function luaDlc(appid, box) {
  if (jobs.get(appid)?.busy) return;
  const lo = dlcOnlyState.get(appid);
  if (!lo || lo === "pending") return;
  if (!lo.hasLua) { await addLuaDlc(appid, box); return; }
  const on = lo.dlcOnly === true;
  // a game without a license of your own would leave the library: the first click only arms it
  if (!on && !ownLicense(detailsOf(box)) && !(Date.now() - (dlcOnlyArmed.get(appid) || 0) <= CONFIRM_MS)) {
    dlcOnlyArmed.set(appid, Date.now());
    setJob(appid, { kind: "err", text: "Steam doesn't show a license of your own for this game: with Lua DLC it leaves your library after the restart. Pick Lua DLC again within 5 s if you really own it" });
    setTimeout(() => listeners.forEach((fn) => fn()), CONFIRM_MS + 50);
    return;
  }
  dlcOnlyArmed.delete(appid);
  setJob(appid, { busy: "dlconly", kind: "info", text: on ? "Putting the full .lua back" : "Keeping only the DLC lines in the game's .lua" });
  const r = await callBackend("LuaDlcOnly", { appid, action: on ? "off" : "on" });
  if (r.success) {
    dlcOnlyState.set(appid, { hasLua: true, dlcOnly: !on });
    setJob(appid, { kind: "ok", text: on
      ? "Full .lua put back (the game is added by LuaTools again). Restart Steam to apply"
      : `Lua DLC: kept ${r.kept} DLC lines, removed the game's own ${r.dropped} (full file kept in the luatools-tools-tools folder (dlc-only)). Restart Steam to apply; Steam should then download the DLC with your own license` });
    loadStplugin(); // the game's LuaTools status follows the file
  } else {
    setJob(appid, { kind: "err", text: r.error || "Lua DLC failed." });
  }
}

// No .lua yet: LuaTools' Add via LuaTools, from the library page, then the trim
async function addLuaDlc(appid, box) {
  const win = box?.ownerDocument?.defaultView;
  if (!win || luaAdding.has(appid)) return;
  luaAdding.add(appid);
  setJob(appid, { busy: "luaadd", kind: "info", text: "Adding the DLC through LuaTools…" });
  const name = window.appStore?.GetAppOverviewByAppID?.(Number(appid))?.display_name || "";
  let trimmed = null;
  const result = await luaToolsAddPopup(win.document, appid, name, async (setNote) => {
    setNote("Keeping only the DLC lines…");
    trimmed = await trimAfterAdd(appid);
    setNote(trimmed.success
      ? trimmed.already ? "The .lua was already DLC only. Restart Steam to get the DLC." : `Kept ${trimmed.kept} DLC lines and removed the game itself, so Steam keeps your own license. Restart Steam to get the DLC.`
      : `DLC only failed: ${trimmed.error || "unknown error"}. Don't restart Steam, or LuaTools adds the whole game.`, !trimmed.success);
  });
  luaAdding.delete(appid);
  if (trimmed) {
    setJob(appid, trimmed.success
      ? { kind: "ok", text: trimmed.already ? "The .lua is already DLC only. Restart Steam to apply" : `LuaTools added the game and Lua DLC was applied: kept ${trimmed.kept} DLC lines, removed the game's own ${trimmed.dropped}. Restart Steam to apply` }
      : { kind: "err", text: `LuaTools added the game, but DLC only failed: ${trimmed.error || "unknown error"}. Don't restart Steam until it's fixed, or the full game is added` });
  } else if (result === "failed") {
    setJob(appid, { kind: "err", text: "LuaTools couldn't add the game, nothing changed" });
  } else {
    jobs.delete(appid);
    listeners.forEach((fn) => fn());
  }
}

// READD VIA LUATOOLS (LuaTools games): the same Add via LuaTools popup, without any trimming, for a game that stopped
// working or to pick up DLC released since. LuaTools writes the .lua again; Steam applies it after a restart.
async function readdViaLuaTools(appid, box) {
  const win = box?.ownerDocument?.defaultView;
  if (!win || luaAdding.has(appid) || jobs.get(appid)?.busy) return;
  luaAdding.add(appid);
  setJob(appid, { busy: "luaadd", kind: "info", text: "Adding the game through LuaTools again…" });
  const name = window.appStore?.GetAppOverviewByAppID?.(Number(appid))?.display_name || "";
  let added = false;
  const result = await luaToolsAddPopup(win.document, appid, name, async (setNote) => {
    added = true;
    setNote("Added again. Restart Steam to apply it (new DLC shows up then).");
  });
  luaAdding.delete(appid);
  if (added) { loadStplugin(); setJob(appid, { kind: "ok", text: "LuaTools added the game again. Restart Steam to apply it" }); }
  else if (result === "failed") setJob(appid, { kind: "err", text: "LuaTools couldn't add the game, nothing changed" });
  else { jobs.delete(appid); listeners.forEach((fn) => fn()); }
}

// the add popup (luaToolsAddPopup, LT_ICONS) is in addpopup.js, shared with the store page script
const luaToolsApp = (payload) => callBackend("LuaToolsApp", payload); // how the popup reaches the LuaTools app from the library

// UNLOCK DLCS ▾: a small menu under the button with Lua DLC and SmokeAPI. It lives in the window's body (the play
// bar clips), and closes on a click elsewhere, Escape, scrolling or resizing.
let dlcMenu = null; // { appid, close }

function openDlcMenu(button, appid, box) {
  const wasOpen = dlcMenu?.appid === appid;
  dlcMenu?.close();
  if (wasOpen) return;
  const doc = button.ownerDocument, win = doc.defaultView;
  const node = (tag, cls, text) => { const e = doc.createElement(tag); if (cls) e.className = cls; if (text !== undefined) e.textContent = text; return e; };
  const lo = dlcOnlyState.get(appid);
  const loOn = lo?.dlcOnly === true;
  const smokeState = smoke.get(appid);
  const armed = Date.now() - (dlcOnlyArmed.get(appid) || 0) <= CONFIRM_MS;
  const items = [
    {
      label: armed ? "Lua DLC: confirm" : "Lua DLC", on: loOn, disabled: !lo || lo === "pending",
      desc: loOn ? "On: the .lua only adds DLC. Click to put the full .lua back"
        : lo?.hasLua === false ? "Add via LuaTools (pick a source), then keep only the DLC lines, so the game stays on your own license"
          : "Keep only the DLC lines in this game's .lua, so the game stays on your own license",
      run: () => luaDlc(appid, box),
    },
    {
      label: "SmokeAPI", on: smokeState === true, disabled: smokeState === "pending",
      desc: smokeState === true ? "On: click to remove it and put the game's steam_api DLL back"
        : "Swap the game's steam_api DLL so it sees every DLC as owned (DLC with its own download still needs its files)",
      run: () => toggleSmoke(appid, box),
    },
  ];
  const menu = node("div", "ltt-menu");
  for (const item of items) {
    const entry = node("button", "ltt-menu-item");
    entry.type = "button";
    entry.disabled = !!item.disabled;
    const head = node("div", "ltt-menu-head");
    head.append(node("span", "ltt-menu-label", item.label));
    if (item.on) head.append(node("span", "ltt-menu-on", "ON"));
    entry.append(head, node("div", "ltt-menu-desc", item.desc));
    entry.addEventListener("click", (e) => { e.stopPropagation(); close(); item.run(); });
    menu.append(entry);
  }
  const rect = button.getBoundingClientRect();
  menu.style.left = `${Math.round(rect.left)}px`;
  menu.style.top = `${Math.round(rect.bottom + 6)}px`;
  doc.body.append(menu);
  const width = menu.offsetWidth;
  if (rect.left + width > win.innerWidth - 8) menu.style.left = `${Math.max(8, Math.round(win.innerWidth - 8 - width))}px`;
  const onDown = (e) => { if (!menu.contains(e.target) && !button.contains(e.target)) close(); };
  const onKey = (e) => { if (e.key === "Escape") close(); };
  const onScroll = (e) => { if (!menu.contains(e.target)) close(); };
  doc.addEventListener("mousedown", onDown, true);
  doc.addEventListener("keydown", onKey, true);
  win.addEventListener("scroll", onScroll, true);
  win.addEventListener("resize", close);
  function close() {
    if (dlcMenu?.close !== close) return;
    dlcMenu = null;
    doc.removeEventListener("mousedown", onDown, true);
    doc.removeEventListener("keydown", onKey, true);
    win.removeEventListener("scroll", onScroll, true);
    win.removeEventListener("resize", close);
    menu.remove();
    listeners.forEach((fn) => fn());
  }
  dlcMenu = { appid, close };
  listeners.forEach((fn) => fn());
}

// REMOVE FROM LUATOOLS: the first click arms it for a few seconds (the button reads CONFIRM REMOVE), the second has the
// LuaTools app remove the game (as its own store button does). If LuaTools doesn't answer, <appid>.lua is moved out of
// Steam\config\stplug-in into the luatools-tools-tools folder (removed-lua) instead. Steam drops the game on its next start.
const CONFIRM_MS = 5000;
const confirming = new Map(); // appid -> time the first click happened

async function removeFromLuaTools(appid) {
  if (jobs.get(appid)?.busy) return;
  const armed = confirming.get(appid);
  if (!armed || Date.now() - armed > CONFIRM_MS) {
    const clicked = Date.now();
    confirming.set(appid, clicked);
    setJob(appid, { kind: "info", text: `Click CONFIRM REMOVE to take ${appid}.lua out of Steam's stplug-in folder` });
    setTimeout(() => { // not confirmed in time: back to normal
      if (confirming.get(appid) !== clicked) return;
      confirming.delete(appid);
      if (/CONFIRM REMOVE/.test(jobs.get(appid)?.text || "")) jobs.delete(appid);
      listeners.forEach((fn) => fn());
    }, CONFIRM_MS + 50);
    return;
  }
  confirming.delete(appid);
  setJob(appid, { busy: "lua", kind: "info", text: "Asking LuaTools to remove the game" });
  // first the way LuaTools' own "Remove via LuaTools" store button does it (its app does the removal), then a check
  // that it's gone; only when LuaTools can't be reached does this plugin move <appid>.lua out of stplug-in itself
  const removed = await callBackend("LuaToolsApp", { action: "remove", appid });
  if (removed?.success) {
    const check = await callBackend("LuaToolsApp", { action: "has", appid });
    if (!check?.success || check.exists !== true) {
      setJob(appid, { kind: "ok", text: "LuaTools removed the game. Restart Steam to take it out of your library" });
      return;
    }
  }
  const r = await callBackend("RemoveFromLuaTools", { appid });
  if (r.success) {
    setJob(appid, { kind: "ok", text: `LuaTools didn't answer, so ${r.file} was moved to the luatools-tools-tools folder (removed-lua). Restart Steam to take the game out of your library` });
  } else {
    setJob(appid, { kind: r.missing ? "info" : "err", text: r.error || "Removing failed." });
  }
}

// ONLINE FIX: adds or removes "-onlinefix" in the game's Steam launch options, the switch SteaMidra's "LC Online Fix"
// sets. OpenSteamTools (LuaTools' unlocker) and LumaCore both read it and run the game as Spacewar (480) for Steam
// networking. Steam's own SetAppLaunchOptions changes it while Steam runs; other launch options are kept.
const ONLINE_FIX = "-onlinefix";
const launchOpts = new Map(); // appid -> launch options just set, until the page's details catch up
const hasOnlineFix = (opts) => (opts || "").split(/\s+/).includes(ONLINE_FIX);

function currentLaunchOptions(appid, details) {
  const fromSteam = details?.strLaunchOptions ?? window.appDetailsStore?.GetAppDetails?.(Number(appid))?.strLaunchOptions ?? "";
  if (launchOpts.has(appid)) {
    if (launchOpts.get(appid) === fromSteam) launchOpts.delete(appid);
    else return launchOpts.get(appid);
  }
  return fromSteam;
}

function toggleOnlineFix(appid, box) {
  if (jobs.get(appid)?.busy) return;
  const before = currentLaunchOptions(appid, box && detailsOf(box));
  const on = !hasOnlineFix(before);
  const words = before.split(/\s+/).filter((w) => w && w !== ONLINE_FIX);
  const after = (on ? [...words, ONLINE_FIX] : words).join(" ");
  try {
    window.SteamClient.Apps.SetAppLaunchOptions(Number(appid), after);
  } catch (e) {
    setJob(appid, { kind: "err", text: `Could not change the launch options: ${e?.message || e}` });
    return;
  }
  launchOpts.set(appid, after);
  setJob(appid, on
    ? { kind: "ok", text: "Online fix on: the game runs as Spacewar (480) for Steam multiplayer. Everyone you play with needs it too" }
    : { kind: "info", text: "Online fix off" });
}

// FIXES: the fixes lua.tools lists for the game (online fixes, generic cracks), installed and reverted by the backend
// the way the LuaTools app does it (same .luatools-fix records), so either can revert the other's. Installing needs
// the plugin's lua.tools sign-in (settings page); listing doesn't. Installs run in the background (LuaToolsJob).
const fixLists = new Map(); // appid -> { state: "loading" | "ok" | "err", fixes, applied: Set, signedIn, error }
const fixOpen = new Set(); // appids whose panel is open
const fixForce = new Map(); // appid -> { fixId, time }: revert found changed files, a second click reverts anyway

async function loadFixes(appid, folder) {
  fixLists.set(appid, { ...(fixLists.get(appid) || {}), state: "loading" });
  listeners.forEach((fn) => fn());
  // Millennium's Lua json.encode turns an empty array into {}, so lists are only trusted when they are arrays
  const list = (v) => (Array.isArray(v) ? v : []);
  let r;
  try { r = await callBackend("LuaToolsFixes", { action: "list", appid, folder }); } catch (e) { r = { error: String(e?.message || e) }; }
  fixLists.set(appid, r?.success
    ? { state: "ok", fixes: list(r.fixes), applied: new Set(list(r.applied)), signedIn: !!r.signedIn }
    : { state: "err", fixes: [], applied: new Set(), error: r?.error || "Could not reach lua.tools." });
  listeners.forEach((fn) => fn());
}

// called by the settings page when the lua.tools sign-in changes, so INSTALL updates without a restart
function fixAccountChanged(signedIn) {
  let changed = false;
  for (const list of fixLists.values()) {
    if (list.state === "ok" && list.signedIn !== signedIn) { list.signedIn = signedIn; changed = true; }
  }
  if (changed) listeners.forEach((fn) => fn());
}

const megabytes = (n) => (n / 1048576).toFixed(1);

// runs one fix install (or reapply) and waits for it; onStep gets the progress line. Never checks or sets busy itself.
async function runFixJob(appid, fix, folder, reapply, onStep) {
  const gameName = window.appStore?.GetAppOverviewByAppID?.(Number(appid))?.display_name || "";
  const r = await callBackend("LuaToolsFixes", { action: "install", appid, folder, fixId: fix.id, gameName, reapply: !!reapply });
  if (!r.success) return { ok: false, error: r.error || "Could not start the install." };
  for (let i = 0; i < 3600; i++) { // up to an hour for very large fixes
    await pause(1000);
    const job = await callBackend("LuaToolsJob", { name: `fix-${appid}` });
    if (job.state === "done") return { ok: true, job };
    if (job.state === "error") return { ok: false, error: job.error || "The install failed." };
    onStep(job.step === "Downloading" && job.total > 0
      ? `Downloading ${fix.title}: ${megabytes(job.bytes)} / ${megabytes(job.total)} MB`
      : `${job.step || "Starting"}…`);
  }
  return { ok: false, error: "The install is taking too long; check the game folder." };
}

async function installFix(appid, fix, folder) {
  if (jobs.get(appid)?.busy) return;
  setJob(appid, { busy: "fix", fixId: fix.id, kind: "info", text: `Installing ${fix.title}…` });
  const r = await runFixJob(appid, fix, folder, false, (text) => setJob(appid, { busy: "fix", fixId: fix.id, kind: "info", text }));
  if (!r.ok) { setJob(appid, { kind: "err", text: r.error }); return; }
  const job = r.job;
  // fixes with StubDRM64.dll need the SteamStub exe, so the backend put back exes Remove DRM had unpacked
  const restored = Array.isArray(job.restoredDrm) ? job.restoredDrm : [];
  const drm = job.drmError ? `. ${job.drmError}` : restored.length ? `. It needs the DRM exe, so ${restored.join(", ")} was put back from its .bak (the DRM-free one is kept as .nodrm.bak)` : "";
  setJob(appid, { kind: job.drmError ? "err" : "ok", text: `${fix.title} installed (${job.files} files)${drm}` });
  loadFixes(appid, folder);
}

async function revertFix(appid, fix, folder) {
  if (jobs.get(appid)?.busy) return;
  const armed = fixForce.get(appid);
  const force = !!armed && armed.fixId === fix.id && Date.now() - armed.time <= CONFIRM_MS;
  fixForce.delete(appid);
  setJob(appid, { busy: "fix", fixId: fix.id, kind: "info", text: `Reverting ${fix.title}…` });
  const r = await callBackend("LuaToolsFixes", { action: "revert", appid, folder, fixId: fix.id, force });
  if (r.success) {
    setJob(appid, { kind: "ok", text: `${fix.title} reverted: ${r.restored} files put back, ${r.deleted} removed` });
    loadFixes(appid, folder);
  } else if (r.conflicts) {
    fixForce.set(appid, { fixId: fix.id, time: Date.now() });
    setJob(appid, { kind: "err", text: `${r.error} Click REVERT again within 5 s to revert anyway` });
  } else {
    setJob(appid, { kind: "err", text: r.error || "The revert failed." });
  }
}

// AFTER AN UPDATE: a game update puts Valve's files back, which undoes Goldberg and SmokeAPI (the steam_api DLL) and
// lua.tools fixes (the files they replaced). Setting afterUpdate (settings page): "auto" puts them back by itself when
// the download finishes, "ask" (default) shows REAPPLY on the game page and a notification, "off" does nothing.
// The game page also checks once per Steam session, for updates that happened while the plugin wasn't running.
// Online fix (a launch option) and Lua DLC (the .lua) aren't touched by updates; Remove DRM has its own setting.
let afterUpdateMode = "ask";
let cardStyle = "outline", outlineWidth = 3; // settings: LuaTools cards get an outline or the LUATOOLS pill
const undone = new Map(); // appid -> "pending" | { goldberg, smoke, fixes: [{ fixId, changed }] }
const undoneDismissed = new Set(); // appids whose REAPPLY prompt was dismissed this session

const anyUndone = (u) => !!u && u !== "pending" && (u.goldberg || u.smoke || u.fixes.length > 0);
function fixTitle(appid, fixId) {
  return fixLists.get(appid)?.fixes?.find?.((f) => f.id === fixId)?.title || "a lua.tools fix"; // the list loads with the game page
}
function undoneNames(appid, u) {
  return [...u.fixes.map((f) => fixTitle(appid, f.fixId)), u.goldberg && "Goldberg", u.smoke && "SmokeAPI"].filter(Boolean).join(", ");
}

async function checkUndone(appid, folder) {
  undone.set(appid, "pending");
  let r = null;
  try { r = await callBackend("AfterUpdateCheck", { appid, folder }); } catch (e) { r = null; }
  // Millennium's Lua json.encode turns an empty array into {}, so lists are only trusted when they are arrays
  const u = { goldberg: !!r?.goldberg, smoke: !!r?.smoke, fixes: (Array.isArray(r?.fixes) ? r.fixes : []).filter((f) => f && f.fixId) };
  undone.set(appid, u);
  listeners.forEach((fn) => fn());
  return u;
}

// puts back everything the update undid: fixes first (they refuse to install over SmokeAPI), then Goldberg, SmokeAPI
async function reapplyUndone(appid, folder, auto) {
  const u = undone.get(appid);
  if (!anyUndone(u) || jobs.get(appid)?.busy) return null;
  const prefix = auto ? "After update: " : "";
  const step = (text) => setJob(appid, { busy: "reapply", kind: "info", text: prefix + text });
  const done = [], failed = [];
  for (const f of u.fixes) {
    const title = fixTitle(appid, f.fixId);
    step(`Putting ${title} back…`);
    const r = await runFixJob(appid, { id: f.fixId, title }, folder, true, step);
    if (r.ok) done.push(title); else failed.push(`${title}: ${r.error}`);
  }
  if (u.goldberg) {
    step("Putting Goldberg back…");
    const r = await callBackend("ApplyGoldberg", { appid, folder, achievements: await achievementsOf(appid) });
    if (r.success) { goldberg.set(appid, true); done.push("Goldberg"); } else failed.push(`Goldberg: ${r.error || "failed"}`);
  }
  if (u.smoke) {
    step("Putting SmokeAPI back…");
    const r = await callBackend("SmokeApi", { action: "install", folder });
    if (r.success) { smoke.set(appid, true); done.push("SmokeAPI"); } else failed.push(`SmokeAPI: ${r.error || "failed"}`);
  }
  if (u.fixes.length) loadFixes(appid, folder);
  await checkUndone(appid, folder); // what is still undone (a failed one keeps its REAPPLY)
  const text = [done.length && `Put back after the game update: ${done.join(", ")}`, failed.length && `Failed: ${failed.join("; ")}`].filter(Boolean).join(". ");
  setJob(appid, { kind: failed.length ? "err" : "ok", text: prefix + text });
  return { done, failed };
}

// called by the download watcher (after Remove DRM) when an install or update of a game finishes
async function afterUpdate(appid) {
  const settings = await callBackend("GetSettings");
  afterUpdateMode = settings?.options?.afterUpdate || afterUpdateMode;
  if (afterUpdateMode === "off") return;
  const details = await freshDetails(appid);
  const folder = details?.strInstallFolder || "";
  if (!folder) return;
  const key = String(appid);
  const u = await checkUndone(key, folder);
  if (!anyUndone(u)) return;
  undoneDismissed.delete(key);
  const name = window.appStore?.GetAppOverviewByAppID?.(appid)?.display_name || `app ${appid}`;
  if (afterUpdateMode !== "auto") {
    notify(appid, name, `Update undid ${undoneNames(key, u)}`); // one line shows; REAPPLY is on the game's page
    return;
  }
  const r = await reapplyUndone(key, folder, true);
  if (!r) return;
  console.log(`[LuaTools Tools] after the update of ${name}:`, r);
  if (r.failed.length) notify(appid, name, `Reapply failed: see the game's page`, true);
  else notify(appid, name, `Reapplied ${r.done.join(", ")}`);
}

// the game page's prompt under the tools: "The last game update undid X." REAPPLY / DISMISS
function syncUndone(row, appid, folder, installed, busy) {
  let box = row.querySelector(":scope > .ltt-undone");
  if (installed && afterUpdateMode !== "off" && !undone.has(appid)) checkUndone(appid, folder);
  const u = undone.get(appid);
  const show = installed && afterUpdateMode !== "off" && anyUndone(u) && !undoneDismissed.has(appid) && jobs.get(appid)?.busy !== "reapply";
  if (!show) { if (box && !box.hidden) box.hidden = true; return; }
  const doc = row.ownerDocument;
  if (!box) {
    box = doc.createElement("div");
    box.className = "ltt-undone";
    const text = doc.createElement("span");
    text.className = "ltt-undone-text";
    const again = makeButton(doc, "ltt-undone-btn", "Put back what the game update undid, with the same settings as before", () => reapplyUndone(appid, folder, false));
    again.textContent = "REAPPLY";
    const later = makeButton(doc, "ltt-undone-skip", "Hide this until the next update", () => { undoneDismissed.add(appid); listeners.forEach((fn) => fn()); });
    later.textContent = "DISMISS";
    box.append(text, again, later);
    row.insertBefore(box, row.querySelector(":scope > .ltt-tool-msg"));
  }
  if (box.hidden) box.hidden = false;
  setText(box.querySelector(".ltt-undone-text"), `The last game update undid ${undoneNames(appid, u)}.`);
  box.querySelectorAll("button").forEach((b) => { if (b.disabled !== busy) b.disabled = busy; });
}

const plainText = (s) => String(s || "").replace(/[`*_]/g, "");

// the panel under the play bar; rebuilt only when what it shows changes
function syncFixPanel(row, appid, folder) {
  let panel = row.querySelector(":scope > .ltt-fixes");
  if (!fixOpen.has(appid)) { if (panel) panel.remove(); return; }
  const doc = row.ownerDocument;
  if (!panel) { panel = doc.createElement("div"); panel.className = "ltt-fixes"; row.insertBefore(panel, row.querySelector(":scope > .ltt-tool-msg")); }
  const list = fixLists.get(appid) || { state: "loading" };
  const job = jobs.get(appid) || {};
  const key = JSON.stringify([list.state, list.error, list.signedIn, (list.fixes || []).map((f) => f.id), [...(list.applied || [])], job.busy, job.fixId]);
  if (panel.dataset.key === key) return;
  panel.dataset.key = key;
  const node = (tag, cls, text) => { const e = doc.createElement(tag); if (cls) e.className = cls; if (text !== undefined) e.textContent = text; return e; };
  const head = node("div", "ltt-fixes-head");
  head.append(node("b", "", "Fixes from lua.tools"));
  if (list.state === "ok" && !list.signedIn) head.append(node("span", "ltt-fixes-note", "Sign in under Settings › LuaTools Tools to install"));
  const items = [head];
  if (list.state === "loading") items.push(node("div", "ltt-fixes-note", "Loading…"));
  else if (list.state === "err") items.push(node("div", "ltt-fixes-note", list.error));
  else if (!list.fixes.length) items.push(node("div", "ltt-fixes-note", "lua.tools has no fixes for this game."));
  for (const fix of list.fixes || []) {
    const item = node("div", "ltt-fix");
    const top = node("div", "ltt-fix-top");
    for (const tag of fix.tags || []) {
      const pill = node("span", "ltt-fix-tag", tag.name);
      if (/^#[0-9a-f]{3,8}$/i.test(tag.color || "")) pill.style.setProperty("--tag", tag.color);
      top.append(pill);
    }
    top.append(node("span", "ltt-fix-title", fix.title || fix.file || "Fix"));
    if (fix.date) top.append(node("span", "ltt-fix-date", new Date(fix.date).toLocaleDateString()));
    const applied = list.applied?.has(fix.id);
    if (applied) top.append(node("span", "ltt-fix-applied", "APPLIED"));
    const busyHere = job.busy === "fix" && job.fixId === fix.id;
    const button = node("button", "ltt-tool-btn ltt-fix-action", busyHere ? (applied ? "REVERTING…" : "INSTALLING…") : applied ? "REVERT" : "INSTALL");
    button.type = "button";
    button.disabled = !!job.busy || (!applied && !list.signedIn);
    button.dataset.lttTip = applied ? "Put back the files this fix replaced and delete the ones it added" : list.signedIn ? `Download ${fix.file || "the fix"} from lua.tools and extract it into the game folder (replaced files are kept in .luatools-fix)` : "Sign in to lua.tools on the plugin's settings page first";
    button.addEventListener("click", (e) => { e.stopPropagation(); (applied ? revertFix : installFix)(appid, fix, folder); });
    top.append(button);
    item.append(top);
    if (fix.description) item.append(node("div", "ltt-fix-desc", plainText(fix.description)));
    items.push(item);
  }
  panel.replaceChildren(...items);
}

function makeButton(doc, className, title, onClick) {
  const button = doc.createElement("button");
  button.className = "ltt-tool-btn " + className;
  button.type = "button";
  button.dataset.lttTip = title;
  button.addEventListener("click", (e) => { e.stopPropagation(); onClick(); });
  return button;
}

function buildRow(doc, box, appid) {
  const row = doc.createElement("div");
  row.className = "ltt-row";
  row.dataset.appid = appid;
  const pill = doc.createElement("span");
  pill.className = "ltt-pill";
  pill.textContent = "ADDED VIA LUATOOLS";
  const group = doc.createElement("div");
  group.className = "ltt-tools";
  group.hidden = true;
  const drmButton = makeButton(doc, "ltt-drm-btn", "Remove SteamStub DRM with Steamless from whichever exe in the game folder has it (often <Game>-Win64-Shipping.exe, not the launcher). The original is kept as .exe.bak",
    () => removeDrm(appid, box));
  const gbeButton = makeButton(doc, "ltt-gbe-btn", "", () => toggleGoldberg(appid, box));
  const dlcButton = makeButton(doc, "ltt-dlc-btn", "Unlock this game's DLC: Lua DLC (through LuaTools, keeping your own license for the game) or SmokeAPI (the game sees every DLC as owned)", () => openDlcMenu(dlcButton, appid, box));
  const fixButton = makeButton(doc, "ltt-fix-btn", "", () => toggleOnlineFix(appid, box));
  const fixesButton = makeButton(doc, "ltt-fixes-btn", "Online fixes and cracks lua.tools has for this game", () => {
    if (fixOpen.has(appid)) fixOpen.delete(appid); else fixOpen.add(appid);
    if (fixLists.get(appid)?.state === "err") loadFixes(appid, gameInfo(appid, box).folder); // try again
    listeners.forEach((fn) => fn());
  });
  const luaButton = makeButton(doc, "ltt-lua-btn", `Remove this game from LuaTools, the way LuaTools' own remove button does (if LuaTools doesn't answer, ${appid}.lua is moved out of Steam\\config\\stplug-in into the luatools-tools-tools folder (removed-lua)). Takes effect when Steam restarts`,
    () => removeFromLuaTools(appid));
  const readdButton = makeButton(doc, "ltt-readd-btn", "Add this game through LuaTools again (pick a source as when you first added it): use it when something isn't working, or to get DLC added since. Takes effect when Steam restarts",
    () => readdViaLuaTools(appid, box));
  const msg = doc.createElement("span");
  msg.className = "ltt-tool-msg";
  group.append(drmButton, gbeButton, dlcButton, fixButton, fixesButton, readdButton, luaButton);
  msg.hidden = true;
  row.append(pill, group, msg); // the message line sits under the tools (and under the FIXES panel when it is open)
  return row;
}

function setText(el, text) {
  if (el.textContent !== text) el.textContent = text;
}

// brings the buttons and message in line with the app's state; only touches the DOM when something changed,
// since every change re-runs this through the MutationObserver
function syncTools(row, details) {
  const appid = row.dataset.appid;
  const group = row.querySelector(".ltt-tools");
  const overview = window.appStore?.GetAppOverviewByAppID?.(Number(appid));
  const installed = !!details.strInstallFolder && (!overview || !!overview.installed); // Steam reports null, not false
  if (group.hidden) group.hidden = false;
  const drmButton = group.querySelector(".ltt-drm-btn");
  const gbeButton = group.querySelector(".ltt-gbe-btn");
  const luaButton = group.querySelector(".ltt-lua-btn");
  const msg = row.querySelector(":scope > .ltt-tool-msg");
  // Remove DRM and Goldberg work on the installed files; Remove from LuaTools works either way
  if (drmButton.hidden === installed) drmButton.hidden = !installed;
  if (gbeButton.hidden === installed) gbeButton.hidden = !installed;
  if (installed) checkGoldberg(appid);
  const s = jobs.get(appid) || {};
  const applied = goldberg.get(appid);
  const armed = confirming.has(appid) && Date.now() - confirming.get(appid) <= CONFIRM_MS;
  setText(luaButton, s.busy === "lua" ? "REMOVING…" : armed ? "CONFIRM REMOVE" : "REMOVE");
  luaButton.toggleAttribute("data-armed", armed);
  if (luaButton.disabled !== !!s.busy) luaButton.disabled = !!s.busy;
  const readdButton = group.querySelector(".ltt-readd-btn");
  setText(readdButton, s.busy === "luaadd" ? "ADDING…" : "READD");
  if (readdButton.disabled !== !!s.busy) readdButton.disabled = !!s.busy;
  setText(drmButton, s.busy === "drm" ? "REMOVING DRM…" : "REMOVE DRM");
  setText(gbeButton, s.busy === "gbe" ? (applied === true ? "REMOVING…" : "APPLYING…") : applied === true ? "REMOVE GOLDBERG" : "APPLY GOLDBERG");
  gbeButton.toggleAttribute("data-on", applied === true);
  const gbeTitle = applied === true
    ? "Put the game's own steam_api DLL back and delete the steam_settings folder this plugin made"
    : "Replace the game's steam_api DLL with the Goldberg emulator (gbe_fork), using the options on the plugin's settings page. The original is kept as .bak";
  if (gbeButton.dataset.lttTip !== gbeTitle) gbeButton.dataset.lttTip = gbeTitle;
  const busy = !!s.busy;
  if (drmButton.disabled !== busy) drmButton.disabled = busy;
  // online fix: works whether or not the game is installed (it's only a launch option)
  const fixButton = group.querySelector(".ltt-fix-btn");
  const fixOn = hasOnlineFix(currentLaunchOptions(appid, details));
  setText(fixButton, "SPACEWAR");
  if (fixButton.hidden === installed) fixButton.hidden = !installed; // installed games only
  fixButton.toggleAttribute("data-on", fixOn);
  const fixTitle = fixOn
    ? "Remove -onlinefix from the launch options: the game runs under its own app ID again"
    : "Add -onlinefix to the launch options (like SteaMidra's LC Online Fix): LuaTools' OpenSteamTools (or LumaCore) runs the game as Spacewar (480) so Steam multiplayer works. Everyone you play with needs it on too";
  if (fixButton.dataset.lttTip !== fixTitle) fixButton.dataset.lttTip = fixTitle;
  if (fixButton.disabled !== busy) fixButton.disabled = busy;
  // lua.tools fixes: installed games only; the list is asked for once per game per Steam session
  const fixesButton = group.querySelector(".ltt-fixes-btn");
  // not a LuaTools game (a game of your own): no pill, and only UNLOCK DLCS, ONLINE FIX and FIXES show (library.css)
  const plain = row.hasAttribute("data-plain");
  // UNLOCK DLCS: on owned (plain) games always while installed (user's request 2026-11-26); on LuaTools games only
  // when Steam lists DLC (vecDLC, the list behind the game page's DLC tab), or while Lua DLC or SmokeAPI is on so it
  // can be turned off
  const dlcList = details.vecDLC ?? window.appDetailsStore?.GetAppDetails?.(Number(appid))?.vecDLC;
  const dlcOn = smoke.get(appid) === true || dlcOnlyState.get(appid)?.dlcOnly === true;
  const showDlc = installed && (plain || (Array.isArray(dlcList) && dlcList.length > 0) || dlcOn);
  if (installed && !fixLists.has(appid)) loadFixes(appid, details.strInstallFolder);
  const fixList = fixLists.get(appid);
  const fixCount = fixList?.state === "ok" ? fixList.fixes.length : null;
  // FIXES: on owned games always while installed, "FIXES (0)" when lua.tools has none (the panel says so); on
  // LuaTools games hidden when there are none
  const showFixes = installed; // every installed game, LuaTools or not, "FIXES (0)" when lua.tools has none
  // plain rows: one button (not installed: only ONLINE FIX) is centred under the Play button (the pill's place), more
  // start right of it like on LuaTools rows (data-tools = how many show)
  const toolCount = String(1 + (showDlc ? 1 : 0) + (showFixes ? 1 : 0));
  if (plain && row.dataset.tools !== toolCount) row.dataset.tools = toolCount;
  if (fixesButton.hidden === showFixes) fixesButton.hidden = !showFixes;
  // loading: "FIXES…"; lua.tools unreachable: "FIXES ▾" (the panel shows the error; a 404 already counts as no fixes)
  const arrow = fixOpen.has(appid) ? " ▴" : " ▾";
  setText(fixesButton, fixCount !== null ? `FIXES (${fixCount})${arrow}` : fixList?.state === "err" ? `FIXES${arrow}` : "FIXES…");
  fixesButton.toggleAttribute("data-on", fixOpen.has(appid));
  if (!installed) fixOpen.delete(appid);
  syncFixPanel(row, appid, details.strInstallFolder);
  // DLC unlocker (SmokeAPI): installed games only, like Goldberg
  const dlcButton = group.querySelector(".ltt-dlc-btn");
  if (dlcButton.hidden === showDlc) dlcButton.hidden = !showDlc;
  if (!showDlc && dlcMenu?.appid === appid) dlcMenu.close();
  if (installed) checkSmoke(appid, details.strInstallFolder);
  if (installed) checkDlcOnly(appid);
  // UNLOCK DLCS ▾ (Lua DLC / SmokeAPI): says which is on, and what is running
  const smokeOn = smoke.get(appid) === true;
  const loOn = dlcOnlyState.get(appid)?.dlcOnly === true;
  const using = [loOn && "LUA", smokeOn && "SMOKEAPI"].filter(Boolean).join(" + ");
  const menuOpen = dlcMenu?.appid === appid;
  setText(dlcButton, s.busy === "dlc" ? (smokeOn ? "REMOVING SMOKEAPI…" : "INSTALLING SMOKEAPI…")
    : s.busy === "dlconly" ? "SWITCHING…" : s.busy === "luaadd" ? "ADDING VIA LUATOOLS…"
      : `${using ? `DLCS: ${using}` : "UNLOCK DLCS"} ${menuOpen ? "▴" : "▾"}`);
  dlcButton.toggleAttribute("data-on", !!using || menuOpen);
  if (dlcButton.disabled !== busy) dlcButton.disabled = busy;
  if (busy && menuOpen) dlcMenu.close();
  const gbeDisabled = busy || applied === "pending";
  if (gbeButton.disabled !== gbeDisabled) gbeButton.disabled = gbeDisabled;
  const text = s.text || "";
  syncUndone(row, appid, details.strInstallFolder, installed, busy); // every game: SmokeAPI is used on games of your own too
  if (msg.textContent !== text) { msg.textContent = text; msg.dataset.lttTip = text; }
  if (msg.hidden !== !text) msg.hidden = !text;
  if ((msg.dataset.kind || "") !== (s.kind || "")) msg.dataset.kind = s.kind || "";
}

// Library Filters > "LuaTools games" (in the Play state column of the pane under the search box): shows only LuaTools
// games in the game list and on collection pages (cards), and opens the My games card page, without putting the games
// in a collection. Steam's library filter (uiStore.collectionsAppFilter, the one the game list and collection pages use
// when no search runs; a MobX object) gets the plugin's key in its m_filterSpec, which is observable, so everything
// redraws when it changes. A "search by type" Steam's own boxes start gets the key too. The filter class (the base of
// every library filter) is patched: MatchesImpl / MatchesScoredImpl also require a LuaTools game while the key is set,
// and bIsEmpty is false then. The key holds a counter that goes up when new LuaTools answers arrive, so games looked up
// later show up too. Steam saves the filter with the key, but drops unknown keys when it loads it, so the plugin
// remembers the choice itself (SharedJSContext localStorage) and puts the key back after a restart.
const FILTER_KEY = "lttLuaTools";
const FILTER_STORE = "luatools-tools.libraryFilter";
let filterCount = 1;
let filterBumpTimer = null;

const filterOn = (filter) => !!filter?.m_filterSpec?.[FILTER_KEY]; // reading it lets MobX track it
const libraryFilter = () => window.uiStore?.collectionsAppFilter || null;
// the search that is a by-type search (Steam's boxes), or an active search with no text: after the plugin's filter is
// switched off Steam keeps it active but no longer calls it by type, and the next tick then found no search to put the
// key in ("LuaTools games" only worked again after another filter was ticked first)
const typeSearchFilter = () => {
  const ui = window.uiStore;
  if (!ui) return null;
  if (ui.BIsSearchByTypeActive?.()) return ui.currentAppFilter;
  return ui.BIsSearchActive?.() && !ui.currentAppFilter?.m_filterSpec?.strSearchText ? ui.currentAppFilter : null;
};
function filterWanted() {
  try { return window.localStorage?.getItem(FILTER_STORE) === "1"; } catch (e) { return false; }
}
function rememberFilter(on) {
  try { if (on) window.localStorage.setItem(FILTER_STORE, "1"); else window.localStorage.removeItem(FILTER_STORE); } catch (e) { /* not remembered */ }
}

function filterBase() {
  let proto = libraryFilter() && Object.getPrototypeOf(libraryFilter());
  let base = null;
  while (proto && proto !== Object.prototype) {
    if (Object.prototype.hasOwnProperty.call(proto, "MatchesImpl")) base = proto;
    proto = Object.getPrototypeOf(proto);
  }
  return base; // the class every library filter extends
}

function patchAppFilter() {
  const base = filterBase();
  if (!base) return null;
  if (base.__lttFilter) return base;
  const matches = base.MatchesImpl, scored = base.MatchesScoredImpl;
  const empty = Object.getOwnPropertyDescriptor(base, "bIsEmpty");
  if (typeof matches !== "function" || typeof scored !== "function" || !empty?.get) return null;
  base.MatchesImpl = function (app) {
    return matches.call(this, app) && (!filterOn(this) || collectionAnswer(app) === true);
  };
  base.MatchesScoredImpl = function (app) {
    const score = scored.call(this, app);
    return score && (!filterOn(this) || collectionAnswer(app) === true) ? score : 0;
  };
  Object.defineProperty(base, "bIsEmpty", { ...empty, get() { return !filterOn(this) && empty.get.call(this); } });
  base.__lttFilter = { matches, scored, empty };
  return base;
}

function stampFilter(filter, on) {
  const spec = filter?.m_filterSpec;
  if (!spec) return;
  const want = on ? filterCount : 0;
  if ((spec[FILTER_KEY] || 0) !== want) spec[FILTER_KEY] = want;
}
// every pass: the library filter (and a running search by type) carry the key exactly while it is wanted
// Like Steam's own boxes, the filter also runs as a "search by type", so the search box shows its tag
// ("LuaTools games x", tagSearchBox). When that search ends while the filter is on (the tag's x, Steam's clear-all X,
// Escape), the user cleared it: the filter is turned off. searchHadKey remembers the last pass's search.
let searchHadKey = false;
function syncLuaFilter() {
  const base = patchAppFilter();
  const ui = window.uiStore;
  if (!base || !ui) return;
  let on = filterWanted();
  if (on && searchHadKey && !ui.BIsSearchActive?.()) { rememberFilter(false); on = false; }
  stampFilter(libraryFilter(), on);
  if (on && !ui.BIsSearchActive?.()) {
    try {
      const search = new base.constructor(); // what Steam's pane makes for a first ticked box
      stampFilter(search, true);
      ui.StartSearchByType(search);
    } catch (e) { /* the library isn't ready yet; the next pass tries again */ }
  } else {
    stampFilter(typeSearchFilter(), on);
  }
  searchHadKey = filterOn(typeSearchFilter());
}

function setLuaFilter(on, win, noNavigate) {
  if (!patchAppFilter()) return;
  rememberFilter(on);
  searchHadKey = false; // this change is the user's own, not a cleared search
  syncLuaFilter();
  const search = typeSearchFilter();
  if (!on && search?.bIsEmpty) window.uiStore.ResetSearch(); // nothing else ticked: leave the search, like Steam's boxes
  if (on && !noNavigate) {
    // the cards: Steam's My games collection page, which now shows only LuaTools games
    try {
      const store = window.SteamUIStore?.WindowStore;
      (store?.GetWindowInstanceFromWindow?.(win) || store?.MainWindowInstance)?.Navigator?.Collection?.("my-games");
    } catch (e) { /* the game list is filtered anyway */ }
  }
}

// a game's answer arrived: let the list and cards pick it up (at most twice a second)
function bumpLuaFilter() {
  if (filterBumpTimer || !filterWanted()) return;
  filterBumpTimer = setTimeout(() => {
    filterBumpTimer = null;
    filterCount++;
    syncLuaFilter();
  }, 500);
}

// the checkbox: a copy of the pane's first Play state row, so it looks like Steam's (and the theme's) own boxes.
// React doesn't know the copy, so clicks are handled here and kept from reaching React.
// the tag in the search box, next to Steam's own ("Unplayed x"): a copy of one of them, or the same classes when
// LuaTools games is the only filter (Steam's CSS-module names, kept from the last Steam tag seen)
const TAG_CLASSES_STORE = "luatools-tools.filterTagClasses";
function filterTagClasses(doc) {
  // Steam's current names (Millennium's class map) come first: a copy kept from before a Steam update names classes that
  // no longer exist, and the tag then drew unstyled (a huge x) when LuaTools games was the only filter
  const mapped = steamClasses("FilterTag").filter((c) => c !== "FilterTag");
  const mappedSpacer = steamClasses("FiltertagSpacer").filter((c) => c !== "FiltertagSpacer");
  if (mapped.length) return { tag: mapped.join(" ") + " Focusable", spacer: mappedSpacer.join(" ") };
  const seen = doc.querySelector(S(".SearchFilterInput > .FilterTag:not([data-ltt-tag])"));
  const spacer = seen?.querySelector(S(".FiltertagSpacer"));
  if (seen && spacer) {
    const found = { tag: seen.className, spacer: spacer.className };
    try { window.localStorage.setItem(TAG_CLASSES_STORE, JSON.stringify(found)); } catch (e) { /* not kept */ }
    return found;
  }
  try { const kept = JSON.parse(window.localStorage.getItem(TAG_CLASSES_STORE) || "null"); if (kept?.tag) return kept; } catch (e) { /* defaults */ }
  return { tag: steamClasses("FilterTag").join(" ") + " Focusable", spacer: steamClasses("FiltertagSpacer").join(" ") }; // Steam's names from Millennium's map
}
function tagSearchBox(doc) {
  const input = doc.querySelector(S(".SearchInput > .SearchFilterInput"));
  const on = filterOn(typeSearchFilter());
  doc.querySelectorAll("[data-ltt-tag]").forEach((tag) => { if (!on || tag.parentElement !== input) tag.remove(); });
  if (!on || !input || input.querySelector(":scope > [data-ltt-tag]")) return;
  const classes = filterTagClasses(doc);
  const tag = doc.createElement("div");
  tag.className = classes.tag;
  tag.setAttribute("data-ltt-tag", "");
  tag.tabIndex = 0;
  tag.dataset.lttTip = "Only games added with LuaTools (LuaTools Tools). Click to remove";
  const spacer = () => { const el = doc.createElement("div"); el.className = classes.spacer; return el; };
  const label = doc.createElement("div");
  label.textContent = "LuaTools games";
  const x = doc.createElement("div");
  x.innerHTML = '<svg version="1.1" xmlns="http://www.w3.org/2000/svg" class="SVGIcon_Button SVGIcon_X_Line" width="256px" height="256px" viewBox="0 0 256 256"><line fill="none" stroke="#FFFFFF" stroke-width="45" stroke-miterlimit="10" x1="212" y1="212" x2="44" y2="44"></line><line fill="none" stroke="#FFFFFF" stroke-width="45" stroke-miterlimit="10" x1="44" y1="212" x2="212" y2="44"></line></svg>';
  tag.append(spacer(), label, x, spacer());
  const remove = (e) => {
    e.preventDefault();
    e.stopPropagation();
    setLuaFilter(false, doc.defaultView);
    doc.querySelectorAll("[data-ltt-filter]").forEach(syncFilterBox);
    tagSearchBox(doc);
  };
  tag.addEventListener("click", remove);
  tag.addEventListener("keydown", (e) => { if (e.key === "Enter" || e.key === " ") remove(e); });
  // after Steam's own tags, in the place of its "Search by type" prompt (library.css hides the prompt while the tag is
  // there, as Steam does for its own tags), before the clear-all X
  const clear = input.querySelector(S(":scope > .SearchFilterInputClear"));
  const prompt = input.querySelector(S(":scope > .SearchByTypePrompt"));
  input.insertBefore(tag, prompt || clear || null);
}

// clones of Steam elements carry the runtime focus classes Steam adds to elements it has registered; the pane's own
// sections don't have them, so a clone lit up as one block on hover. Taken off the clone itself only: Steam's own checkbox keeps Focusable on its inner .tool-tip-source div, which is
// what gives the box its slight hover highlight (stripping it there removed that, 2026-12-18).
const FOCUS_CLASSES = ["Focusable", "gpfocus", "gpfocuswithin"];
function stripFocus(el) {
  el.classList.remove(...FOCUS_CLASSES);
}

function tagFilterPane(doc) {
  syncLuaFilter();
  tagSearchBox(doc);
  // its own section ("LuaTools", after Steam's four), built from copies of the Play state section (user's request
  // 2026-11-26: not inside Play state). The pane is a 2-column grid, so it lands under Player / Hardware.
  doc.querySelectorAll(S(".FilterBucket.PlayState")).forEach((playState) => {
    const area = playState.parentElement;
    const label = playState.querySelector(S(":scope > .FilterBucketLabel"));
    const steamBoxes = playState.querySelector(S(":scope > .FilterBucketBoxes"));
    if (!area || !label || !steamBoxes) return;
    let bucket = area.querySelector(":scope > [data-ltt-bucket]");
    if (!bucket) {
      bucket = playState.cloneNode(false);
      bucket.classList.remove(...steamClasses("PlayState"));
      stripFocus(bucket);
      bucket.setAttribute("data-ltt-bucket", "");
      const title = label.cloneNode(true);
      title.textContent = "LuaTools";
      stripFocus(title);
      bucket.append(title, steamBoxes.cloneNode(false));
    }
    if (bucket.parentElement !== area) area.appendChild(bucket); // only when missing: another plugin's section also wants to be last, and re-appending every pass made them swap forever
    const boxes = bucket.querySelector(S(":scope > .FilterBucketBoxes"));
    let row = boxes.querySelector(":scope > [data-ltt-filter]");
    if (!row) {
      const model = steamBoxes.querySelector(S(":scope > .Row"));
      if (!model) return;
      row = model.cloneNode(true);
      stripFocus(row);
      row.setAttribute("data-ltt-filter", "");
      const label = row.querySelector(".DialogToggle_Label span") || row.querySelector(".DialogToggle_Label");
      if (label) label.textContent = "LuaTools games";
      row.dataset.lttTip = "Only games added with LuaTools, in the game list and on collection pages (LuaTools Tools)";
      const toggle = (e) => {
        e.preventDefault();
        e.stopPropagation();
        setLuaFilter(!filterWanted(), doc.defaultView);
        syncFilterBox(row);
      };
      row.addEventListener("click", toggle);
      row.addEventListener("keydown", (e) => { if (e.key === "Enter" || e.key === " ") toggle(e); });
      boxes.appendChild(row);
    }
    syncFilterBox(row);
  });
}
function syncFilterBox(row) {
  const on = filterWanted();
  const box = row.querySelector('[role="checkbox"]');
  if (box && box.getAttribute("aria-checked") !== String(on)) box.setAttribute("aria-checked", String(on));
  const check = row.querySelector(".DialogCheckbox");
  if (check && check.classList.contains("Active") !== on) check.classList.toggle("Active", on);
}

// Tooltips in Steam's own look (the browser's "title" tooltip looked foreign): any element with data-ltt-tip gets one
// after a short hover, placed under it (above when there is no room). Steam's tooltips are drawn by its components, which
// the plugin's elements can't use, so this is the plugin takes Steam's TextToolTip class (library.css .ltt-tip is only the fallback look).
function installTooltips(doc) {
  const win = doc.defaultView;
  let tip = null, owner = null, timer = null;
  const hide = () => { clearTimeout(timer); timer = null; owner = null; tip?.remove(); tip = null; };
  const show = (el) => {
    const text = el.dataset.lttTip;
    if (!text) return;
    tip?.remove();
    tip = doc.createElement("div");
    tip.className = ["ltt-tip", ...steamClasses("TextToolTip")].join(" "); // Steam's own tooltip class, so the theme styles it too
    tip.textContent = text;
    doc.body.appendChild(tip);
    const r = el.getBoundingClientRect();
    const t = tip.getBoundingClientRect();
    let left = Math.min(Math.max(8, r.left + r.width / 2 - t.width / 2), win.innerWidth - t.width - 8);
    let top = r.bottom + 8;
    if (top + t.height > win.innerHeight - 8) top = Math.max(8, r.top - t.height - 8);
    tip.style.left = left + "px";
    tip.style.top = top + "px";
  };
  const over = (e) => {
    const el = e.target.closest?.("[data-ltt-tip]");
    if (el === owner) return;
    hide();
    if (!el || !el.dataset.lttTip) return;
    owner = el;
    timer = setTimeout(() => { timer = null; if (owner?.isConnected) show(owner); }, 450);
  };
  const opts = { capture: true, passive: true };
  doc.addEventListener("mouseover", over, opts);
  doc.addEventListener("mousedown", hide, opts);
  doc.addEventListener("scroll", hide, opts);
  win.addEventListener("blur", hide);
  return () => {
    hide();
    doc.removeEventListener("mouseover", over, opts);
    doc.removeEventListener("mousedown", hide, opts);
    doc.removeEventListener("scroll", hide, opts);
    win.removeEventListener("blur", hide);
  };
}

function startLibrary(win) {
  const doc = win.document;
  const QUIET_MS = 120, MAX_WAIT_MS = 400;
  let timer = null, firstChange = 0, list = null;

  // left list: the list reuses rows for other games while scrolling, so this runs on every change, before the next paint
  function tagListRows() {
    if (!list || !list.isConnected) list = doc.querySelector(S(".LeftListSizableContainer"));
    if (!list) return;
    list.querySelectorAll(S(".GameListEntryContainer")).forEach((row) => {
      const wanted = luaToolsById(appidOf(row, 6));
      if (wanted !== row.hasAttribute("data-ltt")) row.toggleAttribute("data-ltt", wanted);
    });
  }

  // home cards: the card clips what sticks out, so the pill goes next to the card, in its parent.
  // Centred; on tall cards it sits under Steam's "New to Library" banner when there is one.
  function tagCards() {
    doc.documentElement.style.setProperty("--ltt-ow", outlineWidth + "px");
    doc.querySelectorAll(S(".LibraryItemBox")).forEach((box) => {
      const wanted = luaToolsById(appidOf(box, 12));
      const parent = box.parentElement;
      if (!parent) return;
      cardMark(doc, box, parent, wanted);
    });
  }

  // game page: cheap (only looks at the play bar), so it also runs on every change and the pill shows with the page
  function tagPlayBar() {
    doc.querySelectorAll(S(".SharedLibrary")).forEach((row) => {
      row.classList.toggle("ltt-shared", isLuaTools(detailsOf(row)));
    });
    // Steam draws its library row at the bottom of the play bar, and draws nothing there when the game is "yours".
    // The plugin's row holds the pill and, on the same line right of the Play button, the game tools. Steam's own
    // "From your Steam Family library" row (games filed under account 0) would put a second pill on a line of its own
    // above the tools, so on LuaTools pages it is hidden ([data-ltt-replaced]) and the row's pill is used instead.
    let luaToolsPage = false;
    doc.querySelectorAll(S(".PlayBar .InnerContainer")).forEach((box) => {
      const details = detailsOf(box);
      const lt = isLuaTools(details);
      if (lt) luaToolsPage = true;
      let own = box.querySelector(":scope > .ltt-row");
      // every Steam game gets the row: LuaTools games with the pill and all tools, other games only UNLOCK DLCS,
      // ONLINE FIX and FIXES
      // (data-plain, see library.css)
      // non-Steam shortcuts (app_type 1073741824; their ids are above 2^31): none of the tools apply, so no row
      const nonSteam = !!details && (details.unAppID >= 2147483648 || window.appStore?.GetAppOverviewByAppID?.(details.unAppID)?.app_type === 1073741824);
      const appid = details && details.unAppID > 0 && !nonSteam ? String(details.unAppID) : "";
      const kind = lt ? "lt" : "plain";
      if (own && (own.dataset.appid !== appid || own.dataset.kind !== kind)) { own.remove(); own = null; } // React reuses the play bar for other games
      const shared = box.querySelector(S(".SharedLibrary"));
      if (shared && shared.hasAttribute("data-ltt-replaced") !== lt) shared.toggleAttribute("data-ltt-replaced", lt);
      if (!appid) return;
      if (!own) {
        own = buildRow(doc, box, appid);
        own.dataset.kind = kind;
        own.toggleAttribute("data-plain", !lt);
        box.appendChild(own);
      }
      syncTools(own, details);
      // the pill and tools are placed from the Play button's width (164px in Steam's default look, wider with a
      // dropdown arrow or a theme), so nothing overlaps it
      const play = box.querySelector(S(".PlayButtonContainer"))?.offsetWidth;
      const width = play > 0 ? `${play}px` : "";
      if (own.style.getPropertyValue("--ltt-play") !== width) {
        if (width) own.style.setProperty("--ltt-play", width); else own.style.removeProperty("--ltt-play");
      }
    });
    // the "would you recommend this game?" box: hidden with its wrapper (it carries the gap below it), and the
    // spotlight column too when the box is all it holds
    doc.querySelectorAll(S(".AppDetailsMain .ReviewContainer")).forEach((review) => {
      const wrapper = review.parentElement;
      const column = review.closest(S(".Spotlights"));
      if (wrapper && wrapper.hasAttribute("data-ltt-hide") !== luaToolsPage) wrapper.toggleAttribute("data-ltt-hide", luaToolsPage);
      const hideColumn = luaToolsPage && !!column && column.children.length === 1;
      if (column && column.hasAttribute("data-ltt-hide") !== hideColumn) column.toggleAttribute("data-ltt-hide", hideColumn);
    });
  }

  function run() {
    timer = null;
    firstChange = 0;
    try { tagCards(); tagListRows(); tagPlayBar(); } catch (e) { /* half-loaded data; the next change tries again */ }
    try { tagFilterPane(doc); } catch (e) { /* on its own, so a failing pass above never skips the filter or its tag */ }
  }
  // the heavier card pass waits for a short pause (never longer than MAX_WAIT_MS), so it never runs while you scroll
  function schedule() {
    const now = Date.now();
    if (!firstChange) firstChange = now;
    clearTimeout(timer);
    timer = setTimeout(run, Math.max(0, Math.min(QUIET_MS, firstChange + MAX_WAIT_MS - now)));
  }

  const style = doc.createElement("style");
  style.id = "luatools-tools-style";
  style.textContent = S(LIBRARY_CSS);
  let observer = null;
  let removeTooltips = null;
  const onAnswer = () => { tagListRows(); schedule(); bumpLuaFilter(); };

  (function start() {
    if (!doc.body || !doc.head) return setTimeout(start, 300);
    doc.getElementById("luatools-tools-style")?.remove();
    doc.head.appendChild(style);
    if (!steamClasses("PlayBar").length || steamClasses("PlayBar").length < 2) console.warn("[LuaTools Tools] Millennium's Steam class map has no entry for PlayBar: the game page tools need either unhashed class names or MILLENNIUM_API.classMapList");
    observer = new win.MutationObserver(() => {
      tagListRows();
      try { tagPlayBar(); } catch (e) { /* Steam's data can be half-loaded; the scheduled pass tries again */ }
      try { tagFilterPane(doc); } catch (e) { /* the scheduled pass tries again */ }
      schedule();
    });
    removeTooltips = installTooltips(doc);
    observer.observe(doc.body, { childList: true, subtree: true });
    listeners.add(onAnswer);
    run();
    setTimeout(prefetch, 1500);
  })();

  return function stop() {
    observer?.disconnect();
    removeTooltips?.();
    listeners.delete(onAnswer);
    clearTimeout(timer);
    style.remove();
    doc.querySelectorAll(".ltt-outline").forEach((e) => e.remove());
    doc.querySelectorAll("[data-ltt-lua]").forEach((e) => e.removeAttribute("data-ltt-lua"));
    doc.querySelectorAll("[data-ltt-tile]").forEach((e) => e.removeAttribute("data-ltt-tile"));
    doc.querySelectorAll(".ltt-card, .ltt-row, [data-ltt-filter], [data-ltt-bucket], [data-ltt-tag]").forEach((e) => e.remove());
    doc.querySelectorAll("[data-ltt], [data-ltt-hide]").forEach((e) => { e.removeAttribute("data-ltt"); e.removeAttribute("data-ltt-hide"); });
    doc.querySelectorAll(".ltt-shared").forEach((e) => e.classList.remove("ltt-shared"));
    doc.querySelectorAll("[data-ltt-replaced]").forEach((e) => e.removeAttribute("data-ltt-replaced"));
  };
}
