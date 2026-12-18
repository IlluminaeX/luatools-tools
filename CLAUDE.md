# LuaTools Tools: notes for working on this plugin

**Where things live (since 2026-12-18, user's request):** development happens in `C:\Claude Code\Millenium\Plugins\LuaTools Tools` (this folder: git repo, `backups/`, `src/`). Steam loads the plugin from
`C:\Program Files (x86)\Steam\millennium\plugins\luatools-tools` (the LIVE folder). `node build.mjs` builds and then copies `.millennium`, `backend` and `plugin.json` to the live folder
(`LTT_NO_DEPLOY=1` skips, `LTT_LIVE` changes the target). Edit and commit only here; never edit the live copy. The live folder still holds an old `.git`, `src` and `backups`
from before the move: with Steam closed it can be cleaned to just those three items, so Librarian Extended can update it (it refuses a folder with `.git`). Paths below written as
`../../themes/...`, `../../crashes/` are relative to the LIVE folder (`Steam\millennium\plugins\luatools-tools`) and the data folder is `Steam\millennium\plugins\luatools-tools-tools`.

A Millennium plugin for the Steam client (Windows) that marks games added with **LuaTools** (another Millennium
plugin, folder name `luatools`) and gives them a Play Now box on their store page. It was split out of the
**Vintage Fog** theme (`../../themes/Vintage Fog/`) on 2026-11-20. Before that, this code lived in the theme's
`libraryroot.custom.js/.css` and `webkit.js/.css`. The original code is kept in
`../../themes/Vintage Fog/Backups/luatools-moved-to-plugin/`, which never loads.

## What it does

| Where | What | Code |
|---|---|---|
| Library game page | "ADDED VIA LUATOOLS" pill centred under the Play button | `src/library.js` `tagPlayBar`, `src/library.css` |
| Library game page | hides the "would you recommend this game?" box (LuaTools games can't be reviewed) | `tagPlayBar`, `[data-ltt-hide]` |
| Library home cards | "LUATOOLS" pill at the top of the card, like Steam's "New to Library" banner | `tagCards`, `.ltt-card` |
| Left game list | small purple pill in the status slot; the "Steam Cloud out of date" icon turns purple | `tagListRows`, `[data-ltt]` |
| Store page (`store.steampowered.com/app/<id>`) | box above the purchase options: IN LIBRARY flag, "Added to your library with LuaTools", Play Now (`steam://run/<id>`, installs first if needed) | `src/store.js`, `src/store.css` |
| Library game page | (owned games: UNLOCK DLCS, ONLINE FIX, FIXES only) tools right of the Play button: REMOVE DRM, APPLY/REMOVE GOLDBERG (installed games only), UNLOCK DLCS ▾ menu (Lua DLC / SmokeAPI, installed games only), ONLINE FIX: ON/OFF, FIXES (n) panel (lua.tools fixes, install/revert), REMOVE FROM LUATOOLS (two clicks) | `buildRow`, `syncTools`, `removeDrm`, `toggleGoldberg`, `toggleOnlineFix`, `syncFixPanel`, `installFix`, `revertFix`, `openDlcMenu`, `luaDlc`, `toggleSmoke`, `removeFromLuaTools` in `src/library.js`; backend functions in `backend/main.lua` |
| After a download finishes | Remove DRM runs by itself on LuaTools games (setting: LuaTools games / all games / off) | `watchDownloads`, `autoRemoveDrm` in `src/library.js` |
| Library collections | LuaTools collection (setting, off by default): every LuaTools game goes in a chosen collection, everything else is taken out | `watchCollection`, `syncCollection`, `collectionAnswer` in `src/library.js`; settings section in `src/settings.js` |
| Library Filters pane | "LuaTools games" box (own "LuaTools" section): the game list and collection card pages show only LuaTools games | `tagFilterPane`, `setLuaFilter`, `patchAppFilter`, `syncLuaFilter` in `src/library.js` |
| Game page / after downloads | after a game update undid Goldberg / SmokeAPI / a lua.tools fix: REAPPLY prompt or automatic reapply (setting) | `afterUpdate`, `checkUndone`, `reapplyUndone`, `syncUndone`; backend `AfterUpdateCheck`, `backend/ps/after-update.ps1`, fixes `reapply` |
| Millennium settings > LuaTools Tools | Goldberg identity (avatar, name, Steam ID, language, country), Goldberg options, Remove DRM automatically, tools found | `src/settings.js/.css`; `GetSettings`, `SaveSettings`, `PickAvatar`, `UseSteamAvatar` |

## How a game is detected as LuaTools

- **Library, first rule** (added 2026-11-21): the game has `Steam\config\stplug-in\<appid>.lua` (backend
  `LuaToolsAppIds`, read into `stplugin` at start and every 60 s by `watchStplugin`). This is how LuaTools itself keeps
  track, and it works whatever license the unlocker fakes. A friend's setup showed no pills at all with only the license
  rules below (the store box, which asks LuaTools, did show), so the fake license differs between unlocker versions.
- **Library, older rules** (`isLuaTools` in `src/library.js`): either the owner is account 0 (`strOwnerSteamID === "76561197960265728"`,
  the older behaviour, where Steam shows a "From your Steam Family library" row that becomes the pill), or the license
  LuaTools fakes: `rtPurchased === 1620699127` and `unMemberCopies === 0` and not `bIsFreeApp` and
  `eAppOwnershipFlags & 0x80000`. Game page details come from the React fiber props (`details`). Cards and list rows
  only have an appid, so they use `appStore.GetAppOverviewByAppID` (purchase time rules most games out at once),
  then `appDetailsStore.GetAppDetails`, then `SteamClient.Apps.RegisterForAppDetails`. Answers are cached in `known`,
  and the games stamped with the fake purchase time are prefetched in the background.
- **Store**: `window.__LuaToolsGameAdded === true` (set by LuaTools' own store script), or after about 3 s
  `Millennium.callServerMethod("luatools", "HasLuaToolsForApp", { appid })`, which returns `{ success, exists }`.
  If LuaTools isn't installed or enabled, nothing shows.

## Layout and build

```
plugin.json            name "luatools-tools", common name "LuaTools Tools", Lua backend
backend/main.lua       frontend -> backend calls (globals, one JSON "payload" argument); settings; finds Goldberg/Steamless.
                       Loads only when Steam starts
backend/ps/*.ps1       the work main.lua hands off: download-tool, remove-drm, apply-goldberg, remove-goldberg, pick-avatar,
                       download-avatar, luatools-account, luatools-fixes; common.ps1 has shared helpers, lt-common.ps1
                       the lua.tools session/job helpers. Keep these ASCII (PowerShell 5.1 reads ANSI)
src/backend.js         callBackend(method, data) used by library.js and settings.js
src/library.js/.css    library window code; startLibrary(win) runs per main window and returns stop()
src/settings.js/.css   settings page: settingsPanel() returns { title, icon, content } for exports.default
src/store.js/.css      store page code; startStore()
build.mjs              wraps src/ into .millennium/Dist/index.js (frontend) and webkit.js (web pages)
backups/               copies made before editing (development only; not needed to run the plugin)
```

**The plugin writes nothing into its own folder** (since 2026-11-25, user's request, so the folder can be zipped and
shared): everything it generates lives in the data folder `Steam\millennium\plugins\luatools-tools-tools`, next to the plugin (user's choice; it has no
plugin.json, so Millennium doesn't load it as a plugin; created by the backend on start and by lt-common.ps1) (`DATA_DIR` in main.lua,
`$DataDir` in lt-common.ps1; both honour `LTT_DATA_DIR`, use it for tests so scratch runs never touch the real one).
`move_old_data` (main.lua `on_load`) moves an older version's items from the plugin folder once (os.rename, or
robocopy / move across drives); an item already in the data folder wins and the old copy is left. Contents:

```
jobs/                  background job state (signin.json, fix-<appid>.json, tool-<name>.json) and request copies
lua-tools-session.dat  this plugin's lua.tools session, DPAPI-encrypted (CurrentUser). Never print it
settings.json          Goldberg options and which games got Goldberg (appid -> folder, dlls), the other options
goldberg/ smokeapi/    the settings page's Download buttons (download-tool.ps1, which also unpacks in <tool>.download/
steamless/             here), each with a "version" file (the release tag); used before every other copy
dlc-only/              the full .lua files Lua DLC trimmed, to switch back
removed-lua/           .lua files REMOVE FROM LUATOOLS moved out of stplug-in when LuaTools didn't answer
request-*.json         run()'s request files, deleted after each script
.millennium/Dist/      GENERATED, what Millennium loads. Never edit by hand
```

**After editing anything in `src/`, run `node build.mjs` in this folder.** It needs no npm install. Then restart
Steam: Millennium only loads plugin JS when Steam starts.

The wrapper in `build.mjs` copies the loader shape of Millennium's own build output (taken from the installed
Extendium plugin, Millennium's minified format: `PLUGIN_LIST`, `PluginEntryPointMain`, `default()`, and the frontend
posting IPC message 1 to the backend). Like Millennium's loader, when `default()` returns `{ title, icon, content }` the
wrapper stores it in `MILLENNIUM_SIDEBAR_NAVIGATION_PANELS[pluginName]`, which is the plugin's settings page. If a
Millennium update changes that format, compare with another plugin's `.millennium/Dist/*.js` and adjust `wrap()`.

The frontend runs in Steam's **SharedJSContext**, not inside the library window. It reaches the main window via
`g_PopupManager.GetExistingPopup("SP Desktop_uid0")` and `AddPopupCreatedCallback`, injects `LIBRARY_CSS` as
`<style id="luatools-tools-style">` into that window's document, and observes it with that window's `MutationObserver`.
Steam's stores (`appStore`, `appDetailsStore`, `collectionStore`, `SteamClient`) are globals of SharedJSContext.

## Backend calls and scripts

- Frontend: `callBackend("Name", data)` sends `{ payload: JSON.stringify(data) }`. `folder` is always
  `details.strInstallFolder`, empty when the game isn't installed (then REMOVE DRM and GOLDBERG are hidden; the
  `appStore` overview's `installed` is `null`, not `false`, for those). Job state is kept per appid in `jobs`.
- `run(script, request)` in main.lua writes the request as UTF-8 JSON next to itself and runs `backend\ps\<script>`
  hidden with `utils.exec` (the same pattern as Librarian Extended). Scripts that show a dialog relaunch themselves
  non-hidden (`Restart-Visible`) so the dialog appears. Output JSON escapes non-ASCII as `\uXXXX`.
- Tools are located in main.lua and passed to the scripts. Steamless: this plugin's `steamless/`, then
  `%APPDATA%\LuaToolsGui\steamless`, then SteaMidra's `_internal\third_party\steamless`. Goldberg: this plugin's
  `goldberg/` (gbe_fork release layout `regular|experimental\x64|x86\steam_api(64).dll`, also under `release/`), then
  `%APPDATA%\LuaToolsGui\steamautocrack\Goldberg` (has a `version` file), then SteaMidra's `third_party\gbe_fork`
  (experimental DLLs only, flat).

### Remove DRM (Steamless)

- No file picker: every `*.exe` under the install folder (not `*.unpacked.exe`) is checked by reading only its PE
  section table (`Get-PeSections`); the ones with a `.bind` section (SteamStub, all variants) are unpacked. LuaTools
  picks one exe by itself and sometimes picks the launcher instead of the `-Win64-Shipping.exe` that has the DRM.
- Steamless runs with no flags (LuaTools passes none either) and `<exe>.unpacked.exe` is swapped in, keeping `<exe>.bak`.
  Steamless drops the `.bind` section, so a second run finds nothing.
- Results: `{success, files: [{file (relative), backup, variant}], failed: [{file, error}], scanned}`,
  `{notPacked, scanned}` (no exe has `.bind`), `{error}` (not installed, Steamless missing).
- **Automatic after downloads** (`watchDownloads`/`autoRemoveDrm` in `src/library.js`, started once in `build.mjs`'s
  `exports.default`): `SteamClient.Downloads.RegisterForDownloadItems` calls back with one list per PC,
  `[{remote_client_id, item_data: [{appid, completed, completed_time, update_result, ...}]}]` (not the flat items
  `downloadsStore.m_DownloadItems` holds). An item counts when `completed`, `update_result === 0`, its `completed_time`
  is newer than the plugin's start and than what was seen for that appid. After 3 s it reads settings.json's
  `options.autoDrm` (`"luatools"` default, `"all"`, `"off"`), gets fresh details with `RegisterForAppDetails` (the cache can
  still say not installed), needs an install folder here, and for "luatools" `isLuaTools(details)`. Updates count too:
  they put the DRM'd exe back. Tested with a fake download list in SharedJSContext (removeDrm stubbed).
- Auto runs show "After download: ..." on the game page, and a Steam notification (`notify`) through Millennium's
  toaster `window.__TOASTER_INSTANCE.toast({ title, body, logo, duration, playSound })` in SharedJSContext (`logo` is a
  React element: the game icon from `icon_hash`). Only when DRM was removed (quiet, 6 s) or something failed (sound,
  10 s); nothing when no exe has SteamStub. The toast shows one line of body, so keep it short. Toasts render in the
  `notificationtoasts_undefined_desktop` CEF target (screenshot that to check one).

### Goldberg (gbe_fork), copied from SteaMidra's `sff/fix_game/goldberg_applier.py` + `config_generator.py`

- Regular mode only (steam_api DLL swap), for every `steam_api*.dll` under the folder. A Goldberg DLL contains the
  text `steam_settings`, a Valve one doesn't (`Test-GoldbergDll`). The `.bak` is always the game's current real DLL:
  it's (re)written from a real DLL, never from a Goldberg one. This matters because an old `.bak` from before a game
  update breaks the game when restored (seen with Avatar Legends: "sprbin is the wrong version").
- `steam_settings\` next to each DLL: `steam_appid.txt`, `steam_interfaces.txt` (regex over the real DLL, Goldberg's
  interface list), `configs.app.ini` (`unlock_all`), `configs.main.ini`, `configs.overlay.ini` (experimental +
  overlay only), `achievements.json` from `SteamClient.Apps.GetMyAchievementsForApp(appid)` (icons downloaded into
  `achievement_images\` only when the overlay is on). `luatools-tools.txt` marks folders this plugin made; in other
  folders (SteaMidra's) only missing files are added and REMOVE GOLDBERG leaves the folder.
- Identity is global, not per game: `%APPDATA%\GSE Saves\settings\configs.user.ini` (`[user::general]` account_name,
  account_steamid, language, ip_country), `configs.main.ini` (`enable_account_avatar=1`), `account_avatar.png|jpg`.
  main.lua edits these ini files in place (`ini_set` keeps comments and other keys).
- `GoldbergStatus` = this plugin recorded applying it (settings.json `applied`) and a recorded DLL's `.bak` exists.
- The overlay exists only in the experimental build (it has imgui); experimental also blocks non-LAN connections.

### Online fix

- ONLINE FIX toggles `-onlinefix` in the game's launch options with `SteamClient.Apps.SetAppLaunchOptions(appid, text)`
  (works while Steam runs, unlike SteaMidra's localconfig.vdf edit, which needs Steam closed). Current options come from
  `details.strLaunchOptions`; `launchOpts` holds what was just set until the details catch up. Other options are kept.
- Nothing else is needed: OpenSteamTools (LuaTools' unlocker, loaded by Steam's `xinput1_4.dll` from the Steam folder,
  config `opensteamtool.toml`) contains `-onlinefix` and runs the game as Spacewar (480). LumaCore does the same, but on
  this PC it isn't loaded (checked 2026-11-21 via `Get-Process steam`'s modules: OpenSteamTool.dll, no LumaCore.dll).
  The user confirmed `-onlinefix` works with only LuaTools installed.
- Not tested by clicking (user's settings): the add/remove logic was tested offline, the reads live.

### Remove from LuaTools

- First the LuaTools app removes it (`LuaToolsApp` `{action: "remove"}` = `/remove/<id>`, what LuaTools' own remove
  button does), then `{action: "has"}` checks it's gone. Only if the app doesn't answer, `RemoveFromLuaTools` moves
  `Steam\config\stplug-in\<appid>.lua` to the data folder's `removed-lua\<appid>-<time>.lua`.

### The LuaTools app (`LuaToolsApp` in main.lua)

- The LuaTools app (.NET, `%LOCALAPPDATA%\LuaTools\current`, started by `winmm.dll` in the Steam folder) serves HTTP on
  127.0.0.1:6767. Its store script reaches it through a CDP bridge that exists only on store pages:
  **`Millennium.callServerMethod("luatools", ...)` from SharedJSContext fails ("plugin not running: luatools")**. So
  the library goes through `LuaToolsApp(payload {action, appid, name?, source?})`, which POSTs with Millennium's
  `require("http")` (`http.request(url, {method, data, headers, timeout})` -> `{status, body}` or `nil, err`).
- Routes (GET or POST): `add`=/add/<id> body `{name}` (starts the source check), `status`=/add-status/<id>,
  `pick`=/add-source/<id> body `{source: <source.name>}` (400 "source is required" without it; a query string gets 411),
  `cancel`=/cancel/<id>, `remove`=/remove/<id>, `has`=/has/<id> (`{success, exists}`). Other routes the app has:
  /download/<id>, /download-status/<id>, /check-sources/<id>, /restart-steam, /open/fix/<id>.
- `/add-status` answers `{success, appid, checking, fastFetch, sourcesLoaded, sources[], installStatus, installFailed,
  error, installed}`; a source is `{name, displayName, status, available, canDownload, locked, needsKey, stats,
  downloading, progress, indeterminate}`. Bodies are sent as `{}` when empty (Lua `json.encode({})` gives `[]`).
- Probing with app id 0 is harmless (no `0.lua` is written; `/cancel/0` says "Nothing to cancel"). Never start a real
  add (a real app id) while testing without the user's OK.

### Unlock DLCs (SmokeAPI)

- Shown on EVERY installed Steam game, not only LuaTools ones (user's request 2026-11-21): `tagPlayBar` builds the row
  for any game; non-LuaTools rows get `data-plain` (`dataset.kind` "plain"/"lt"), where CSS hides the pill (visibility,
  keeps the layout) and every tool except `.ltt-dlc-btn`, `.ltt-fix-btn` (ONLINE FIX) and `.ltt-fixes-btn` (FIXES).
  Since 2026-11-25 (user's request) owned games also get ONLINE FIX (always, installed or not) and FIXES (lua.tools is
  asked for every installed game). Since 2026-11-26 (user's request) installed owned games ALWAYS show all three:
  UNLOCK DLCS even without DLC on Steam, FIXES as "FIXES (0)" when lua.tools has none (the panel says so).
  Not installed: nothing (SPACEWAR is installed-only too). LuaTools rows: DLC button only with DLC; FIXES shows on every installed game, "FIXES (0)" when lua.tools has none (changed 2026-12-17, user report).
- `backend/ps/smokeapi.ps1` (`SmokeApi` in main.lua, `{action: status|install|remove, folder}`), the SmokeAPI item of the UNLOCK DLCS menu
  (`checkSmoke`, `toggleSmoke` in library.js). Proxy mode like SteaMidra/CreamInstaller: every `steam_api(64).dll`
  becomes `steam_api(64)_o.dll` and SmokeAPI takes its name. No config file: SmokeAPI's defaults unlock every DLC
  (SteaMidra's `extra_dlcs` shape `{dlcid: {}}` doesn't match SmokeAPI's documented `{appid: {dlcs: {...}}}`, so it isn't copied).
- Source (`smokeapi_source`): this plugin's `smokeapi\`, then SteaMidra's `%LOCALAPPDATA%\SteaMidra\_internal\sff\dlc_unlockers\resources\SmokeAPI`.
  Those DLLs are byte-identical to FroggMaster/CreamInstaller's `Resources/SmokeAPI` (v4.1.3 = acidicoala's latest, checked 2026-11-21).
- A SmokeAPI DLL is recognised by its version info ProductName `SmokeAPI` (`Test-SmokeApiDll`, common.ps1).
- `_o` is always the CURRENT real DLL: if a game update put a real DLL back (status `stale`), install moves it over the
  old `_o`; remove then deletes a stale `_o` instead of restoring it.
- Refused when a steam_api DLL is Goldberg, when a `.luatools-fix` record lists a steam_api DLL, or when `OnlineFix64.dll`
  is in the folder. Goldberg apply and fix install refuse while SmokeAPI is in place.
- It only unlocks ownership inside the game; DLC with its own depots still needs its files (the game's .lua + Steam).
- Tested 2026-11-21 on a scratch folder (copy of a real Valve steam_api64.dll): install, refresh, status, remove,
  update/stale case, Goldberg and fix conflicts. Not yet clicked in Steam.

### UNLOCK DLCS menu: Lua DLC and SmokeAPI

- Shown only on installed games Steam lists DLC for: `details.vecDLC` (falls back to `appDetailsStore`), the list behind
  the game page's DLC tab, `[{unAppID, strName, strState, ...}]`, `[]` for games without DLC and non-Steam shortcuts
  (checked 2026-11-21 on 40 installed games). Also shown while Lua DLC or SmokeAPI is on, so they can be turned off.
- One button `ltt-dlc-btn` ("UNLOCK DLCS ▾", "DLCS: LUA / SMOKEAPI / LUA + SMOKEAPI" while on, filled with
  `data-on`) opens `openDlcMenu`: a `.ltt-menu` appended to the window's body at the button's rect (position: fixed,
  since the play bar clips), closed by a click elsewhere, Escape, scroll or resize. Items: Lua DLC (`luaDlc`) and
  SmokeAPI (`toggleSmoke`), each with an ON tag and a one-line description. User's request 2026-11-21; it replaced
  the separate DLC ONLY button.

### Lua DLC (DLC through LuaTools, your own license for the game)

- `LuaDlcOnly` in main.lua (`{appid, action: status|on|off}`); `checkDlcOnly`, `luaDlc`, `addLuaDlc`, `trimAfterAdd`,
  `luaToolsAddPopup` in library.js. Rewrites `stplug-in<appid>.lua` to keep only DLC lines so Steam keeps the user's
  real license for the game (presence, official achievements) while LuaTools' unlocker adds the DLC. Full file kept in
  the data folder's `dlc-only\<appid>.lua`; picking Lua DLC again restores it byte for byte. Takes effect after a Steam restart. Untested
  in Steam (whether OpenSteamTool leaves the real license alone).
- Lines are sorted by the section headers the .lua makers write (`section_of`): Hubcap "MAIN APPLICATION / MAIN APP
  DEPOTS / SHARED DEPOTS / EMPTY DEPOTS" and Luie "Main AppID / Main Depots / Shared Depots" are dropped; "DLCS WITH(OUT)
  DEDICATED DEPOTS", "DLC's", "UNRELEASED DLCS" kept; lines outside a known section kept; a line adding the game's own
  id always dropped. Checked 2026-11-21 on 1721470 (Poppy, DLC depots with keys), 1262560 (NFS), 2069250 (Luie).
- `ownLicense`: not account 0 and not (fake purchase time on a paid game); free games carry the fake time too, so they
  count as owned. Trimming an existing full .lua on a game without a license of your own needs a second pick within 5 s.
- No .lua yet (`addLuaDlc`): does exactly what LuaTools' store button does (its `startLuaToolsAdd`, saved from the store
  page via CDP): `luaToolsAddPopup` rebuilds its "Select Download Source" popup (LuaTools' default "original" theme
  colours, inline SVG icons instead of Font Awesome) and polls `status` every 350 ms with the same rules: spinner
  "Checking availability…" while `checking` with no sources; source rows with badges Downloading… / Needs key
  (#ffc107, `needsKey && locked`) / Not found (#ff6b6b, `!available`) / Available (#5cb85c) plus ` (stats)`; clickable
  only when `canDownload` and not `fastFetch`; a download shows "Downloading from X…" and a progress bar; `installed ||
  installStatus` = "Game Added!"; Cancel sends `cancel`. On "added" it calls `trimAfterAdd` (waits up to 30 s for the
  .lua, then `LuaDlcOnly on`) with the Close button disabled until done, and shows the result in the popup, so the full
  .lua is never loaded by a Steam restart.
- Detection: `LuaToolsAppIds` returns `{ids, dlcOnly}`; only files that add the game itself (`adds_main_app`) count
  as LuaTools games, so a DLC-only game shows as one of your own (plain row: UNLOCK DLCS, ONLINE FIX, FIXES).
- Tested 2026-11-21 live in Steam with a fake `callBackend` (scratchpad `luadlc-test.mjs`): checking, source list,
  pick, progress, Game Added + trim note, Close, Cancel, and the menu (item, outside click, toggle). `LuaToolsApp` was
  tested under fengari with a stub http. A real add from the library is not tested yet (needs a Steam restart).

### lua.tools fixes (FIXES panel) and the plugin's own lua.tools sign-in

- List: public `https://lua.tools/api/denuvo/fixes?appid=<id>` (only entries with `hasFix`). A game lua.tools has no
  entry for answers **404**, which the script turns into an empty list (checked 2026-11-26: 2305840 -> 404 -> FIXES (0)).
  Other failures are `state: "err"`: the button reads "FIXES ▾" and the panel shows the error. Download:
  `/api/denuvo/download?fix=<id>&slot=fix` with `Authorization: Bearer <access token>` returns `{url}` (401 unsigned).
- Sign-in (`luatools-account.ps1`, settings page): Supabase at `db.lua.tools`, Discord provider, PKCE, redirect
  `http://localhost:53789/callback` (the address lua.tools allows; the app uses it too, so the port can be busy).
  Token exchange `/auth/v1/token?grant_type=pkce`, refresh `grant_type=refresh_token` (rotates the refresh token) with
  the `apikey` header = the public anon key, read at runtime from `%LOCALAPPDATA%\LuaTools\current\LuaTools.dll`
  (UTF-16 JWT with role `anon`). **Never read or reuse the app's `%APPDATA%\LuaToolsGui\auth.dat`**: the plugin has
  its own session. Never print tokens or the anon key.
- Long work runs detached (`Start-Detached`: same script, hidden, `LTT_DETACHED=1`, request copied to `jobs\`), and
  writes `jobs\<name>.json`; the page polls `LuaToolsJob` (main.lua reads the file directly). Names: `signin`, `fix-<appid>`.
- Record format = LuaTools app's, so both can revert each other's fixes: `<game>\.luatools-fix\<fixId, ':'->'_'>.json`
  `{appId, fixId, appliedAt, files:[{relativePath, action: added|modified, backupPath "<safeId>/<rel>.bak", hashBefore,
  hashAfter}]}` (SHA-256), backups in `<game>\.luatools-fix\<safeId>\`, index `%APPDATA%\LuaToolsGui\applied-fixes.json`
  `{entries:[{appId, fixId, gameName, installDir, appliedAt, fileCount}]}`. Zip paths are relative to the game folder
  (a single top folder the game doesn't have is stripped). A failed install is undone newest-first.
- Revert: files whose hash differs from `hashAfter` are conflicts (second click within 5 s = force). Files that can't be
  read (Defender blocks online-fix DLLs copied to Temp) are reverted anyway and reported as `unchecked`.
  `OnlineFix.ini` is never a conflict: online-fix.me's `OnlineFix64.dll` rewrites it on the first launch, adding a
  `[Hashes]` section (per-game values, not reproducible) that is its "already ran" marker; without it the fix shows its
  popup and opens online-fix.me in the browser once.
- Install never extracts `OnlineFix*.url` (online-fix.me's web shortcut). It isn't in the record either.
- **StubDRM64.dll**: online-fix.me fixes that ship it need the game's SteamStub exe; with a DRM-free exe the controller
  stops working (Avatar Legends). When an installed fix's record has `StubDRM64.dll`, `Restore-DrmExes` (common.ps1)
  puts back every exe Remove DRM unpacked: the exe has no `.bind`, and its `<exe>.bak` / `<exe>.<time>.bak` has `.bind`
  and the same PE build stamp (`Get-PeStamp`; Steamless keeps it, checked on 6 real pairs), so a .bak from an older game
  version is never restored. The DRM-free exe is kept as `<exe>.nodrm.bak`. These exe swaps are NOT in the fix record,
  so reverting the fix leaves the DRM exe. Job result: `restoredDrm: [relative paths]` or `drmError`.
  `remove-drm.ps1` refuses (`{stubDrm: true, error}`) while any `StubDRM64.dll` is in the folder; the auto run stays quiet.
- Fixed 2026-11-21: a fix that only adds files never created `.luatools-fix\`, so writing the record failed.
- Millennium's Lua `json.encode` turns an empty array into `{}`: frontend code must check `Array.isArray` on every
  list from the backend (an empty `applied` once left the FIXES panel stuck on "Loading…").
- Signing in or out on the settings page calls `fixAccountChanged(signedIn)` (library.js; both files share one bundle),
  so INSTALL buttons update without a restart.
- Test hooks: `LTT_TEST_ZIP` (local zip instead of the download, no sign-in needed) and `LTT_TEST_INDEX` (a copy of the
  index). Tested 2026-11-21 on a scratch folder of text files: install, already-applied refusal, list, revert, and a
  failed install (locked file) undone. The real sign-in, Bearer download and the UI are not tested yet.

### Downloading the tools (settings page > Tools found > Download / Update)

- `DownloadTool(payload {tool})` in main.lua runs `backend/ps/download-tool.ps1` detached (job `tool-<name>`, read
  through `LuaToolsJob`); `GetSettings` returns `downloaded: {goldberg, smokeapi, steamless}` = the plugin's own
  copies' tags (or false), so the button reads Update instead of Download.
- Sources (GitHub `releases/latest`): gbe_fork `Detanup01/gbe_fork` `emu-win-release-vs22.7z` (vs22 first, any
  `emu-win-release*.7z` otherwise; ~13 MB), SmokeAPI `acidicoala/SmokeAPI` `SmokeAPI-v*.zip` (~7 MB), Steamless
  `atom0s/Steamless` zip (~0.6 MB). Same tag as the `version` file = "Already the latest", nothing downloaded.
- Placed so main.lua's finders see them: `goldberg\regular|experimental\x64|x86\...` (the folder holding `regular\`),
  `smokeapi\steam_api(64).dll` (any DLL whose ProductName is SmokeAPI; a name with 64 is the 64-bit one), and
  `steamless\` = the folder with `Steamless.CLI.exe` and `Plugins\`. Checked before swapping (Goldberg DLL test,
  SmokeAPI ProductName, Steamless Plugins folder). The new copy is unpacked in `<tool>.download\` and swapped in only
  then, so a failed download keeps the old copy. The size must match the asset's.
- .zip: .NET ZipFile (refuses paths outside the folder). .7z: `%SystemRoot%\System32\tar.exe` (bsdtar with liblzma;
  Windows 11 has it, this PC: bsdtar 3.8.9), then 7-Zip, else an error asking to install 7-Zip.
- Tested 2026-11-21 offline in a scratch plugin copy (`LTT_TEST_RELEASE` + `LTT_TEST_ARCHIVE` hooks) with archives
  built from LuaTools' and SteaMidra's copies: all three installed (SmokeAPI byte-identical), same tag = up to date, a
  wrong archive refused with the old copy kept, no `.download` folder left; Windows' tar alone unpacked the .7z.
  The live GitHub download was not run.
- **Windows Security** quarantined the user's first real gbe_fork download (2026-11-21, `Trojan:Win32/Suschil!rfn`, a
  reputation-based "!rfn" detection, on the downloaded .7z in %TEMP%); tar then said "Failed to open". Since then the
  archive goes into `<tool>.download\` in the data folder (an exclusion the user sets for `plugins\luatools-tools-tools` covers it; before 2026-11-25 this was the plugin folder), the
  script waits 1.5 s before unpacking and again after the swap, and on failure `Find-Quarantine` looks for a
  `Get-MpThreatDetection` entry since the start on those paths and reports it by name with how to allow it (the old copy
  is put back if the new DLLs vanish). The plugin never changes Windows Security itself.
- Native tools' stderr must not throw: common.ps1 sets `$ErrorActionPreference = 'Stop'`, so `Expand-Any` sets it to
  Continue and keeps their output in `$null` (the first version reported tar's stderr as the error).

### Testing the backend without Steam

- PowerShell scripts: run them directly with a request JSON on scratch copies (a game folder with a copied real
  `steam_api64.dll`; an exe with a `.bind` section, e.g. `Drawful 2.exe`, for Steamless), never on real game files.
  Swap the dialog for a fixed path to test the dialog scripts. In Git Bash, write test files with an editor, not
  heredocs: backslashes in heredocs got mangled several times.
- main.lua: there is no Lua on this PC. It was tested under fengari (npm, Lua 5.3 in JS) with stub `json`, `fs`,
  `utils`, `logger`, `millennium` modules and `io.open` backed by Node's fs. Millennium runs LuaJIT (5.1), so avoid
  5.3-only syntax (`//`, `goto`, `utf8`, `math.type`). The stub `json.decode` exits the whole run on non-JSON input,
  like the real one.
- **Millennium's `json.decode` is native: an empty string (and likely other non-JSON) crashes the backend process with
  an Access Violation that `pcall` can't catch** (2026-11-20: GoldbergStatus read the not-yet-existing settings.json
  and Steam showed "LuaTools Tools stopped unexpectedly"). Always go through `decode_json()`, which only passes text
  shaped like a JSON object/array. Crash reports land in `../../crashes/luatools-tools-<time>/` (no plugin log file
  on disk; Millennium's "View Logs" is in memory).
- Keep backend answers well under 512 KB (Librarian Extended's chunk size): the avatar preview is only sent up to
  360 KB.

### LuaTools collection

- Options `collection` (bool, default false) and `collectionId` (Steam collection id, e.g. `uc-...`) in settings.json;
  SaveSettings turns `collection` off when the id is empty. `watchCollection` (started in `exports.default`) reads them,
  the settings page calls `setCollectionOptions` after saving.
- `syncCollection` runs after the first stplug-in list, every 60 s, and (throttled to one pass per 2 s) whenever a
  license answer arrives. It adds every app `collectionAnswer` says is LuaTools and takes out every app it says is
  not; a still-pending answer is left alone. Uses Steam's own `collectionStore.AddOrRemoveApp(appids, add, id)` (the
  library's "Add to" menu), which saves the collection. Dynamic and system collections are refused.
- `collectionAnswer`: a `.lua` in stplug-in always counts; otherwise only app_type 1 (game) or 2 (software) with the
  license rules. 99 tools (dedicated servers, SDKs, "Are You Ready for Valve Index?") and a demo carry LuaTools' fake
  license on the user's PC (2026-11-21), so app_type 4/8 never count.
- Settings page: the list shows collections you fill by hand (not Favorites, Hidden or system ones) plus "New
  collection…", made on Save with `collectionStore.NewUnsavedCollection(name, undefined, apps)` + `Save()` (Steam's own
  create path) with the LuaTools games already in it; a name in use is refused. Picking an existing collection shows
  how many games will be taken out, and Save needs a second click then.
- Tested 2026-11-21 as a dry run in Steam (`AddOrRemoveApp` recorded, nothing saved): 125 to add; Local Co-Op would
  lose 30, Non-Steam its one shortcut. The settings section was mounted in a scratch panel. A real save wasn't done.

### Library Filters: "LuaTools games"

- Steam's filter pane under the library search box (`.AdvancedSearchPane`, buckets `.FilterBucket.PlayState` etc.)
  is React; `tagFilterPane` adds its own section `[data-ltt-bucket]` (label "LuaTools", since 2026-11-26; before, the box
  sat inside Play state) as the last child of `.FilterArea` (a 2-column grid of Player / Play state / Hardware /
  Feature, so it lands under Player): a shallow copy of the Play state bucket without its `PlayState` classes, a copy
  of its label and an empty `.FilterBucketBoxes`. Its one row is a clone of Play state's first `.Row` (label
  "LuaTools games"), and the plugin handles its clicks itself (stopPropagation, so React never sees them). Ticked =
  `.DialogCheckbox.Active` + `aria-checked`. The same buckets appear in the collection pages' filter dialog; every
  `.FilterArea` with a Play state bucket gets the section. Not seen in Steam yet (needs a restart).
- Filters: `uiStore.collectionsAppFilter` (= `currentAppFilter` when no search runs) is what the left list AND the
  collection card pages (`visibleApps.filter(collectionsAppFilter.Matches)`) use. Steam's own boxes in this pane don't
  edit it: they start a "search by type" (`StartSearchByType(new filter)`, left list only, "Search results"), and
  `ResetSearch()` ends it. The Home page is never filtered.
- The plugin sets `m_filterSpec.lttLuaTools` (a counter, 0 = off) on the library filter and on a running search by
  type. `m_filterSpec` is a MobX observable object (adding a key is observable), so the list and grids redraw. The
  base filter class (Steam's `iu`, found by walking the prototype chain to the last own `MatchesImpl`) is patched:
  `MatchesImpl` / `MatchesScoredImpl` also need `collectionAnswer(app) === true` while the key is set, `bIsEmpty` is
  false then. Ticking also opens the My games card page:
  `SteamUIStore.WindowStore.GetWindowInstanceFromWindow(win).Navigator.Collection("my-games")`.
- Like Steam's boxes it also runs as a search by type (`syncLuaFilter` starts one with the key when none runs), so the
  search box (`.SearchInput > .SearchFilterInput`) shows a tag: `tagSearchBox` adds "LuaTools games x" before
  `.SearchByTypePrompt` (or `.SearchFilterInputClear`), and library.css hides that "Search by type" prompt while the
  tag is there (`:has`), as Steam does for its own tags (before 2026-11-26 the tag wrapped onto a second line under
  the prompt). `tagFilterPane` runs in its own try block, so a failing play-bar pass no longer skips the tag (the
  "sometimes no tag" report). It uses Steam's FilterTag / FiltertagSpacer classes (taken from a Steam tag when one is there,
  kept in localStorage `luatools-tools.filterTagClasses`). Clicking it unticks. When the search ends while the filter
  is on (`searchHadKey`: Steam's clear-all X, Escape), that counts as the user clearing it, and the filter goes off.
- Steam saves the filter (localStorage `collectionFilter`) WITH the key but its constructor drops unknown keys on load,
  so the plugin remembers the choice in SharedJSContext localStorage `luatools-tools.libraryFilter` and
  `syncLuaFilter` (every library pass) puts the key back. New LuaTools answers bump the counter (`bumpLuaFilter`).
- Tested 2026-11-21 on a detached filter of the same class (405 -> 122 games, own games excluded, scored search too)
  and the box's look in the open pane. Turning it on in the real library was not tested (it changes the user's library
  filter; the user's own click is the test).

### After a game update (reapply)

- An update puts Valve's files back: Goldberg's and SmokeAPI's `steam_api` DLLs, and the files lua.tools fixes replaced.
  Online fix (launch option) and Lua DLC (.lua) are not affected; Remove DRM has its own `autoDrm` setting.
- `AfterUpdateCheck(payload {appid, folder})` (main.lua): `goldberg` = `goldberg_state` stale (a recorded DLL with a .bak
  no longer contains `steam_settings`; `GoldbergStatus` also returns `stale`) + `after-update.ps1` (read-only):
  `smoke` = a `steam_api*_o.dll` exists and its `steam_api*.dll` is Valve's again (`Test-ValveSteamApi`: ProductName "Steam Client API"; Goldberg says "GSE Client API", so another tool's _o layout, e.g. the 5K folder, never counts; smokeapi.ps1 `stale` uses the same test), `fixes` = records whose files are gone
  or differ from `hashAfter` (`OnlineFix.ini` skipped, unreadable files not counted).
- Option `afterUpdate` in settings.json: "ask" (default) | "auto" | "off". Runs for EVERY game, not only LuaTools ones
  (SmokeAPI is used on games you own). `watchDownloads` runs `autoRemoveDrm` then `afterUpdate` after each finished
  download; the game page checks once per session (`syncUndone`, needs `afterUpdateMode !== "off"`).
- `reapplyUndone`: fixes first (they refuse to install over SmokeAPI), then `ApplyGoldberg` (rewrites the .bak from the
  current real DLL), then `SmokeApi install` (handles the stale case), then checks again.
- Fix reapply = `LuaToolsFixes {action: install, reapply: true}`: allowed while applied; a file still equal to its old
  `hashAfter` keeps its old record entry and original backup (never undone on failure); a file the update replaced is
  backed up again (the new game version), so REVERT later restores the current game version. Old entries the archive
  lacks stay in the record. On failure the backup folder is kept.
- Tested 2026-11-21: after-update.ps1 + fix reapply + revert on a scratch folder (LTT_TEST_ZIP), the SmokeAPI case
  with a copied real DLL, main.lua under fengari, and the prompt / REAPPLY / "ask" notification live in Steam with
  every file-changing backend call faked. A real update was not tested.

### Play bar placement

- The pill is centred under the Play button and the tools start 7px right of it, from `--ltt-play` = the measured
  `.PlayButtonContainer` width, set on the row in `tagPlayBar` (164px in Steam's default look, 218px with the launch
  dropdown arrow / Vintage Fog, which made the old fixed 171px overlap it). On plain rows the buttons start at the Play button's
  left edge (`left: 0`, user's request 2026-11-26), in the pill's place. `data-tools` (set in `syncTools`) still says
  how many show, but no CSS uses it now. Steam keeps two `.PlayBar .InnerContainer`s, so there are two rows.

## Steam's hashed CSS class names (2026-12 Steam update)

The Dec 2026 Steam update (client moved from webpack to Vite) turned every library class into a hash: `.PlayBar` is
now `nXL8r1X8zLo-`, and nothing the plugin selected matched any more (no pills, no game page tools, no filter
section; the backend and the Steam APIs it calls were fine, checked: download callback, `RegisterForAppDetails`,
stores, collections). Fix in `src/library.js`: **write selectors with readable names and wrap them in `S("...")`**.
`S` rewrites each ".Name" listed in `STEAM_CLASSES` to `:is(.Name, .hash, ...)` using Millennium's own map,
`MILLENNIUM_API.classMapList` (one object per Steam CSS module, readable -> hashed). The literal name stays in the list,
so an unhashed Steam still works. The CSS goes through `S(LIBRARY_CSS)` too. `steamClasses(name)` / `hasSteamClass(el, name)`
are for `classList` use. A name several modules define (InnerContainer, Row, Landscape) is limited to modules that also
define its anchor name in `STEAM_CLASSES`. **A new Steam class used in a selector or in library.css must be added to
`STEAM_CLASSES`.** To check after a Steam update: `MILLENNIUM_API.classMap.<Name>` in SharedJSContext, then look for it in
the main window. Classes that are still literal (`DialogCheckbox`, `DialogToggle_Label`, `Focusable`, `Active`, `SVGIcon_*`) are not mapped.
Steam removed `SearchFilterInputClear` (the search tag falls back to the prompt position). If Millennium drops
`classMapList`, the console warns "Steam class map has no entry for PlayBar".
Live test of this fix (2026-12-16): game page pill + tools, list pills, home cards, filter section, FIXES count.
Not clicked: the search-box tag (needs ticking the user's filter).

## Testing live (Steam's CEF remote debugging is on: http://localhost:8080/json/list)

- Targets: `SharedJSContext` (where the frontend runs), `Steam` (the main window document), and the store tab page.
- To test library changes without a restart, evaluate the built `index.js` in SharedJSContext wrapped in
  `(function(){ ... })()`, with the `PLUGIN_LIST` lines and the `MILLENNIUM_BACKEND_IPC.postMessage` line removed, and
  keep the stop function so you can call it afterwards. Check the main window for `.ltt-card`, `[data-ltt]`, `.ltt-row`.
  **Only when the test copy draws the same rows as the running build.** The running plugin keeps its own instance, so
  both sync the same `.ltt-row`; if they disagree (e.g. `data-tools` 2 vs 3, a button's text), their
  MutationObservers keep overwriting each other and Steam's UI freezes until a restart (happened 2026-11-26).
  Otherwise test after a restart, or stop the running instance first.
- **Steam running but no window** (2026-11-25): a broken web cache (`%LOCALAPPDATA%\Steam\htmlcache`, 1 GB): Steam's
  page stalled at "Loading Millennium SDK" and reloaded every minute. Renaming htmlcache fixed it; only
  `htmlcache\Default\Local Storage` (plugins' localStorage settings) was copied back. Not this plugin.
- Store: evaluate the built `webkit.js` the same way in the store tab while it shows a LuaTools game's page.
- A test game known to be LuaTools: appid 3364070 (The Jackbox Party Pack 11).
- Hidden windows can't be screenshotted unless you first send `Page.setWebLifecycleState {state:"active"}`.

## Rules from the user

- Don't restart Steam without asking. Don't toggle the user's settings or filters.
- Never click Play / Play Now / purchase / Add via LuaTools / Restart Steam buttons. Hover only.
- Back up a file before editing it (put copies in a `backups/` folder here, not next to the live file).
- Keep the plugin self-contained: no dependency on Vintage Fog's `--vf-*` variables. The store box deliberately reuses
  Steam's own classes (`game_area_play_stats`, `ds_owned_flag`, `game_area_already_owned_btn`, `btnv6_lightblue_blue`)
  so any theme styles it like Steam's owned box.
- Vintage Fog still styles LuaTools' own store header buttons (`a.luatools-button`, `a.luatools-restart-button` in
  `webkit.css`). That is theme styling of the LuaTools plugin's UI, not this plugin.

## Added 2026-12-16 (Discord issues)

- **Tooltips**: the plugin's elements use `data-ltt-tip`, not `title` (native tooltips looked foreign). `installTooltips(doc)`
  (library.js, started per window) shows a `.ltt-tip` div with Steam's own `TextToolTip` class after 450 ms hover.
- **Pill** is as wide as the Play button (`min-width: var(--ltt-play)`), also with the dropdown arrow.
- **Non-Steam shortcuts** (app_type 1073741824 / id >= 2^31) get no tools row at all (none of them apply).
- **READD VIA LUATOOLS** (`readdViaLuaTools`): LuaTools games only; opens the same source popup as Lua DLC's add, no trimming.
  Not clicked in testing (it would start a real add).
- **Round buttons**: every plugin button is 999px. Vintage Fog forces `border-radius: 8px !important` with high
  specificity, so the rule at the end of library.css / settings.css repeats the class and uses `html body`.

## Added 2026-12-17 (search-box tag)

- `filterTagClasses` (library.js) now prefers Steam's CURRENT class names from Millennium's map over the copy kept in
  localStorage `luatools-tools.filterTagClasses` (that copy can name classes from before a Steam update; the tag then drew
  unstyled with a 256px x when LuaTools games was the only filter). library.css also sizes the tag's svg (10px) itself.
  Checked on a mock tag (stale classes: 256px x; Steam's classes or the CSS fallback: 10px). Not checked by ticking the real filter.
- Re-ticking LuaTools games after clearing it (user report 2026-12-18): switching the key off leaves Steam's search ACTIVE
  but `BIsSearchByTypeActive()` false (empty filter), so `typeSearchFilter` returned null, nothing was stamped, no search
  was reset or started. `typeSearchFilter` now also returns `currentAppFilter` for an active search with no text.
  Checked live in that stuck state: setting the key makes `BIsSearchByTypeActive()` true and the filter non-empty.

## Big Picture filter card (2026-12-18, `src/bigpicture.js`)

- Big Picture is its own popup (`g_PopupManager` name `SP BPM_uid0`, title "Steam Big Picture Mode"); `build.mjs` `attach`
  starts `startBigPicture(win)` for names matching /BPM/ (and `startLibrary` for the desktop window as before). Same Steam
  class names as the desktop pane, but the controller only reaches elements React registered through Steam's Focusable
  components, so the desktop DOM clone can't be used there.
- The card is rendered by React in our own root (`SP_REACTDOM.createRoot(host)`, host `display: contents` inserted before
  Steam's first card, only when missing): Steam's own card component ("PanelGroup", taken from the fiber of a live card: first
  fiber with an object type with `.render`, `flow-children`, no `onOKButton`/`onActivate`) and `MILLENNIUM_API.Focusable` rows
  (`focusClassName: "gpfocuswithin"`, `noFocusRing`, `onClick` + `onActivate` debounced 300 ms), the row's checkbox markup copied from
  Steam's row. The root is wrapped in every React context found on the card's fiber chain (tag 10); the navigation context must
  be the card's PARENT node (`m_element` contains the card but isn't it). After mounting, our node is moved in the parent's
  `m_rgChildren` to the card's DOM position (`placeNavNode`), because nodes register last. `setLuaFilter(on, win, true)` skips
  the desktop "My games" navigation.
- Checked live over CDP on the open Library Filters page (card renders, same nav parent as Steam's cards, order Tags / LuaTools /
  Players, row has onClick/onActivate/focusClassName). NOT checked: the controller itself, toggling (the user's filter), and the
  highlight. Needs a real controller: A enters, d-pad moves, row goes white, A toggles, B exits.

## Big Picture game page (2026-12-18, `src/bigpicture.js` `GameTools`)

- Under the Play row of a BPM game page (`PlaySection` > `ActionRow`): the ADDED VIA LUATOOLS pill (LuaTools games; Steam's own
  "From your Steam Family library" row gets `data-ltt-replaced` and is hidden) and the tools, same rules as the desktop row
  (`syncTools`): REMOVE DRM, GOLDBERG, UNLOCK DLCS (opens LUA DLC / SMOKEAPI buttons), SPACEWAR, FIXES (list with INSTALL / REVERT),
  READD, REMOVE (two clicks). State maps (`jobs`, `smoke`, `fixLists`...) are library.js's, re-rendered through `listeners`.
  Not in BPM: the REAPPLY prompt, tooltips. READD / Lua DLC's "add" open the same DOM source popup, which is mouse-only.
- Controller: buttons are `MILLENNIUM_API.Focusable` under Steam's nav tree. **The Panel component is NOT found like the filter
  card's** (there the first fiber with `.render` + `flow-children` is right; on the game page that finds the page's own
  component and the row never gets a nav parent): use the function component right above the element's own nav-context fiber
  (`panelOf`). Checked live: row node's parent = PlaySection node, placed right after the ActionRow node, buttons under the line node.
  The real controller (d-pad, A, highlight) is not tested.
- `BIGPICTURE_CSS` + `S(LIBRARY_CSS)` are injected in the BPM document as `#luatools-tools-bp-style`.

## ADD VIA LUATOOLS on Big Picture store pages (2026-12-18, `src/store.js` `bigPictureAdd`)

- In Big Picture the store page is a normal CEF browser target (`store.steampowered.com`, html class `GamepadMode`,
  `window.__LUATOOLS_IS_BIG_PICTURE__ === true`), so webkit.js runs there. No LuaTools button showed on it (LuaTools' globals
  `__LuaToolsButtonInserted` stayed false on ELDEN RING), so the plugin adds its own: `#game_area_purchase` is hidden in Big Picture (height 0), so the button goes above the hero
  (`#carouselContainerWrapper`), right-aligned 8px from the screen edge (margin computed in `toEdge`), no box of its own, styled like LuaLoader's
  purple button (dark purple fill, light outline, glow). It is a focusable `<a tabindex=0 role=button>` "+ Add via LuaTools" (Enter / controller A), only when the LuaTools app answers `/has/<id>`
  with `exists: false`, the game isn't owned and `__LuaToolsGameAdded` isn't true.
- **A store page can `fetch` the LuaTools app directly** (`http://127.0.0.1:6767/<route>/<id>`, POST, JSON; CORS allows it, checked
  from the store tab: `/has/0` -> `{success:true,exists:false}`). `luaToolsApp(payload)` in store.js maps the same actions as
  main.lua's `LuaToolsApp` (add, status=add-status, pick=add-source, cancel, remove, has).
- The source popup moved to `src/addpopup.js` + `src/addpopup.css`, included in both bundles (index.js and webkit.js); the
  caller defines `luaToolsApp(payload)` (library.js: through `callBackend("LuaToolsApp")`). Sources and Cancel are focusable
  (tabindex, Enter) so the controller reaches them on web pages.
- Checked live on a test copy in the ELDEN RING BPM store tab (button drawn, focus works). NOT clicked (it would start a real add),
  so the popup on the store page and the controller on it are untested.

### Add popup and the controller on Big Picture store pages (2026-12-18, `src/addpopup.js`)

- Steam's web gamepad nav (`legacyWebFocusNavController`) sends `vgp_onbuttondown` / `vgp_onbuttonup` events (`detail.button`: 1 A, 2 B,
  9 up, 10 down, 11 left, 12 right) to the focused element; `DispatchVirtualButtonClick(button)` simulates a press (used for tests).
  DOM focus alone doesn't move its cursor (`gpfocus` class), and `GPOnShowingModalWindow` only marks a modal, it doesn't fence the nav.
- While the popup is open it captures those events (capture phase on `window`, plus `keydown`) and handles them itself: up/down move
  `.ltt-sel` (and real focus) between clickable sources and Cancel/Close, A clicks, B clicks Cancel/Close (so back doesn't leave the
  store page), left/right are swallowed. A 120 ms timer pulls focus back into the popup and strips `gpfocus` from the page behind it.
- Checked with simulated presses against a fake LuaTools app (`window.fetch` replaced, never a real add). Not checked with a real controller.
- Releases: v1.0, v1.1 (GitHub, zip made with `git archive`, no `.git`). Librarian Extended refuses to update a folder that has `.git`.
