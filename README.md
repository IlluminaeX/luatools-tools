# LuaTools Tools

A Millennium plugin for games you added with LuaTools: it marks them in your library and gives them a few tools.

- **Library:** a light purple "ADDED VIA LUATOOLS" pill under the Play button, a purple outline (or a "LUATOOLS"
  pill, your choice on the settings page) on cards and Big Picture tiles, and a
  small purple pill in the left game list. The review prompt is hidden on those games, since they can't be reviewed.
  A game counts as a LuaTools game when LuaTools has its `<appid>.lua` in `Steam\config\stplug-in` and that file adds
  the game itself (a Lua DLC file doesn't), or Steam shows
  the license LuaTools fakes).
- **Library Filters:** a "LuaTools games" box in its own LuaTools section of the filter pane under the library search
  box. Ticked, the game list and every collection page (the card grids) show only LuaTools games, and the My games
  card page opens. Nothing is put in a collection. It stays on after a restart until you untick it.
- **Store:** on the store page of a game LuaTools added, a box like Steam's "in your library" one, with a Play Now
  button (it installs the game first if needed). On other games' pages, if LuaTools' own "Add via LuaTools" button is
  missing, the plugin adds one. LuaTools' "Game Added!" popup gets a **View in Library** button, and a source check that
  hangs on "Checking availability..." is started again.
- **Game page tools** (right of the Play button on LuaTools games; games you own or didn't add with LuaTools always
  get UNLOCK DLCS, ONLINE FIX and FIXES while installed, and ONLINE FIX when not installed):
  - **REMOVE DRM** (installed games): checks every .exe in the game's folder (subfolders too) for SteamStub and runs
    [Steamless](https://github.com/atom0s/Steamless) on each one that has it, so the right exe is found even when it's
    e.g. `Binaries\Win64\<Game>-Win64-Shipping.exe` rather than the launcher. The original is kept next to it
    as `<name>.exe.bak` (a timestamped .bak if one is already there). To undo, delete the exe and rename the .bak back.
    A .bak only matches the game version it was made from: after a game update, don't restore an old one.
    It also runs by itself when Steam finishes installing or updating a LuaTools game. On the settings page this can
    be switched to all games, or off. A Steam notification says when it removed DRM or failed; games without
    SteamStub get no notification.
  - **UNLOCK DLCS ▾** (every installed game that has DLC on Steam, also ones you own or didn't add with LuaTools; on
    those it is the only button shown, centred under the Play button) opens a menu with two ways to unlock DLC. The button reads DLCS: LUA / SMOKEAPI while one is on.
    - **Lua DLC**: gets the DLC through LuaTools while Steam keeps your own license for the game (friends see it,
      achievements are official). If the game has no LuaTools `.lua` yet, it opens the same "Select Download Source"
      popup as LuaTools' Add via LuaTools store button (the LuaTools app does the add), and as soon as the game is
      added it keeps only the DLC lines of the `.lua`, before Steam ever loads it. If the game already has a `.lua`,
      it trims that one. The full file is kept in the plugin's `dlc-only` data folder; picking Lua DLC again puts it
      back. Restart Steam after. On a game Steam doesn't show as yours it asks for a second click. Experimental.
    - **SmokeAPI**: puts [SmokeAPI](https://github.com/acidicoala/SmokeAPI) in place of the game's `steam_api.dll` /
      `steam_api64.dll`, so the game sees every DLC as owned. The game's own DLL is kept as `steam_api_o.dll` /
      `steam_api64_o.dll`, and picking SmokeAPI again puts it back. It only unlocks: DLC that is its own download still
      needs its files. It won't install over Goldberg or a fix that replaced `steam_api`, and those won't install
      over it. Uses SteaMidra's copy of SmokeAPI, or the one the settings page downloads.
  - **ONLINE FIX: ON / OFF**: adds or removes `-onlinefix` in the game's Steam launch options (what SteaMidra's
    "LC Online Fix" does), without closing Steam. LuaTools' OpenSteamTools then runs the game as Spacewar (480) so
    Steam multiplayer works; everyone you play with needs it on too. Your other launch options are kept.
  - **FIXES (n)** (installed games that have fixes on [lua.tools/fixes](https://lua.tools/fixes)): opens a list of
    the game's lua.tools fixes (online-fix.me and others) with INSTALL / REVERT. INSTALL downloads the fix in the
    background and extracts it into the game folder, keeping a backup of every file it replaces. REVERT puts those
    back and deletes the files the fix added; if a fix file changed since, it asks for a second click. It uses
    LuaTools' own record format (`<game>\.luatools-fix\`, `%APPDATA%\LuaToolsGui\applied-fixes.json`), so a fix
    installed here can be reverted in the LuaTools app and the other way round. Downloading needs the plugin to be
    signed in to lua.tools (settings page); the list doesn't. The online-fix.me web shortcut (`OnlineFix.url`) is
    left out. If a fix adds `StubDRM64.dll`, it needs the game's original exe with its DRM (a DRM-free exe breaks
    controllers), so any exe REMOVE DRM unpacked is put back from its `.bak`. The DRM-free copy is kept as
    `.nodrm.bak`. REMOVE DRM won't run on that game while `StubDRM64.dll` is there.
  - **APPLY GOLDBERG / REMOVE GOLDBERG** (installed games): replaces the game's `steam_api.dll` / `steam_api64.dll`
    with the [Goldberg emulator (gbe_fork)](https://github.com/Detanup01/gbe_fork), like SteaMidra does. The game's own
    DLL is kept as `.bak`, and a `steam_settings` folder is added with the app id, DLC unlock, and the game's
    achievements as Steam lists them. REMOVE GOLDBERG puts the original DLL back and deletes that folder.
  - **REMOVE FROM LUATOOLS**: click, then CONFIRM REMOVE. The LuaTools app removes the game the way its own remove
    button does (the LuaTools app must be running). If LuaTools doesn't answer, the plugin moves `Steam\config\stplug-in\<appid>.lua` into its
    `removed-lua` data folder instead (not deleted). Either way, restart Steam to take the game out of your library.
- **Where the plugin keeps its data**: `Steam\millennium\plugins\luatools-tools-tools`, next to the plugin (settings, the lua.tools sign-in, downloaded
  tools, kept `.lua` files, background job state). Nothing is written into the plugin's own folder, so it can be
  zipped and shared as it is. Data an older version left in the plugin folder is moved there when Steam starts. If
  Windows Security flags a tool download, an exclusion for that folder covers it.
- **Settings page** (Millennium settings > LuaTools Tools):
  - Goldberg identity: profile picture (your own image or your Steam picture), username, Steam ID, language and
    country. These are gbe_fork's global settings in `%APPDATA%\GSE Saves\settings`, shared by every game that uses
    Goldberg, including the ones SteaMidra set up.
  - Goldberg options for APPLY GOLDBERG: regular or experimental build, the Shift+Tab overlay (experimental only),
    unlock all DLC, achievements, offline mode.
  - After a game update: a game update puts the game's own files back, which undoes Goldberg, SmokeAPI and
    lua.tools fixes. **Ask first** (default): a Steam notification, and a "The last game update undid ..." line with
    REAPPLY / DISMISS on the game's page. **Put them back automatically**: done right after the update, with a
    notification. **Off**. The game's page also checks once per Steam session. A fix is reapplied with the same
    backups for files the update didn't touch, and new backups (the updated game files) for the ones it replaced, so a
    later REVERT gives you the current game version. Reapplying a fix needs the lua.tools sign-in.
  - LuaTools collection (off by default): puts every LuaTools game in a Steam collection you pick or make, both the
    ones in your library and the ones you add later, and keeps every other game out of it. Picking a collection that
    already has other games in it says how many will be taken out, and Save needs a second click.
  - Steam Cloud: a switch (off by default) turns Steam Cloud off for each game you add with LuaTools from then on, and a
    button does it for the LuaTools games you already have. Most games save in a normal folder, so nothing changes for them.
    Some save only in Steam's own folder: the plugin looks for the game's local folder and copies their saves there, or leaves cloud on
    when it can't find it. If a different save is already there, the newest one is used and a replaced one is backed up. Games left on are
    listed with a box: paste the game's save folder and press Submit (a folder you paste asks before replacing a save),
    or press "Turn off anyway" to try the game without cloud: no save is touched, and turning cloud back on brings Steam's save back. Cloud goes back on when you
    remove the game from LuaTools, unless that would hide saves made while it was off.
  - Store pages: hide the "Added Games" popup LuaTools shows on the store after a Steam restart (off by default).
  - Which Goldberg and Steamless copies were found.
  - lua.tools account: "Sign in with Discord" opens lua.tools' Discord sign-in in your browser. The plugin keeps its
    own sign-in (encrypted for your Windows user in `lua-tools-session.dat`), separate from the LuaTools app's.
    The LuaTools app must be installed (the plugin reads lua.tools' public sign-in key from it).

Goldberg, SmokeAPI and Steamless are not bundled. On the settings page, under Tools found, each has a **Download**
button: the plugin gets the latest release from the tool's official GitHub page (gbe_fork, SmokeAPI, Steamless),
unpacks it into its own `goldberg`, `smokeapi` or `steamless` folder and uses that copy from then on. The button then
reads **Update**. Without a download, the plugin uses the copies LuaTools (SteamAutoCrack) or SteaMidra downloaded.
The Goldberg download is a .7z, which Windows 11 opens by itself; older Windows 10 needs 7-Zip installed.

Needs the LuaTools plugin for the store box. Enable LuaTools Tools in Millennium's plugin list, then restart Steam.

Developer notes are in `CLAUDE.md`. Edit `src/`, then run `node build.mjs`.
