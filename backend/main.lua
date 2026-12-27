-- LuaTools Tools - backend.
-- The library window and store pages are handled by the frontend; the backend does what a web page can't: running
-- Steamless (Remove DRM), applying / removing Goldberg (gbe_fork), and reading / writing the settings page's values.
-- The work is done by the PowerShell scripts in backend\ps\ (one JSON request file in, one JSON line out).
-- Frontend calls: Millennium.callServerMethod("luatools-tools", "Name", { payload = "<json>" }). Each function takes
-- one JSON argument: with several arguments Millennium passes them by alphabetical key, not by name.
local json = require("json")
local logger = require("logger")
local millennium = require("millennium")
local fs = require("fs")
local utils = require("utils")

local BACKEND_DIR = utils.get_backend_path()
local PLUGIN_DIR = fs.parent_path(BACKEND_DIR)
local APPDATA = os.getenv("APPDATA") or ""
local LOCALAPPDATA = os.getenv("LOCALAPPDATA") or ""
-- Everything the plugin writes (settings, lua.tools session, jobs, kept .lua files, downloaded tools) lives in
-- the data folder Steam\millennium\plugins\luatools-tools-tools, next to the plugin (not a plugin itself: it has no
-- plugin.json), so the plugin folder can be copied or shared as it is. backend\ps\lt-common.ps1 works out the same
-- folder ($DataDir). LTT_DATA_DIR overrides it (tests).
local DATA_DIR = os.getenv("LTT_DATA_DIR") or fs.join(fs.parent_path(PLUGIN_DIR), "luatools-tools-tools")
local SETTINGS_FILE = fs.join(DATA_DIR, "settings.json")
-- gbe_fork's global settings: the identity every game using the emulator shares (SteaMidra writes the same files)
local GSE_DIR = APPDATA .. "\\GSE Saves\\settings"

---------------------------------------------------------------------------------------------------------- files ---

local function read_file(path)
    local file = io.open(path, "rb")
    if not file then return nil end
    local content = file:read("*a")
    file:close()
    return content
end

local function write_file(path, content)
    local file = io.open(path, "wb")
    if not file then return false end
    file:write(content)
    file:close()
    return true
end

local function exists(path)
    local file = io.open(path, "rb")
    if file then file:close() return true end
    return false
end

local function first_existing(paths)
    for _, path in ipairs(paths) do
        if exists(path) then return path end
    end
    return nil
end

local B64 = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/"
local function base64(data)
    local out = {}
    for i = 1, #data, 3 do
        local a, b, c = data:byte(i, i + 2)
        local n = a * 65536 + (b or 0) * 256 + (c or 0)
        local s = {}
        for k = 3, 0, -1 do
            local v = math.floor(n / 64 ^ k) % 64
            s[#s + 1] = B64:sub(v + 1, v + 1)
        end
        if not b then s[3], s[4] = "=", "=" elseif not c then s[4] = "=" end
        out[#out + 1] = table.concat(s)
    end
    return table.concat(out)
end

-- Millennium's json.decode is native code: given an empty string (or other non-JSON) it can crash the whole backend
-- process with an access violation, which pcall can't catch. So it only ever gets text that looks like an object/array.
local function decode_json(text)
    if type(text) ~= "string" then return nil end
    local body = text:match("^%s*(.-)%s*$")
    local first, last = body:sub(1, 1), body:sub(-1)
    if not ((first == "{" and last == "}") or (first == "[" and last == "]")) then return nil end
    local ok, value = pcall(json.decode, body)
    if ok and type(value) == "table" then return value end
    return nil
end

------------------------------------------------------------------------------------------------------- settings ---

-- options used when Goldberg is applied; "applied" remembers which games got it (appid -> { folder, dlls }).
-- autoDrm: remove SteamStub DRM when a download finishes, for "luatools" games only, "all" games, or "off"
-- collection / collectionId: keep every LuaTools game in that Steam collection (library.js syncCollection), off by default
local DEFAULT_OPTIONS = { build = "regular", overlay = false, unlockDlc = true, achievements = true, offline = false, autoDrm = "luatools", collection = false, collectionId = "", afterUpdate = "ask", cardStyle = "outline", outlineWidth = 3, cloudOffNew = false, hideAddedPopup = false }
local AUTO_DRM = { off = true, luatools = true, all = true }
-- afterUpdate: when a game update undoes Goldberg, SmokeAPI or a lua.tools fix, put it back by itself ("auto"),
-- ask on the game page and in a notification ("ask"), or do nothing ("off")
local AFTER_UPDATE = { auto = true, ask = true, off = true }

local function load_settings()
    local data = decode_json(read_file(SETTINGS_FILE)) or {} -- the file doesn't exist until the first save
    if type(data.options) ~= "table" then data.options = {} end
    for key, value in pairs(DEFAULT_OPTIONS) do
        if type(data.options[key]) ~= type(value) then data.options[key] = value end
    end
    if not AUTO_DRM[data.options.autoDrm] then data.options.autoDrm = DEFAULT_OPTIONS.autoDrm end
    if not AFTER_UPDATE[data.options.afterUpdate] then data.options.afterUpdate = DEFAULT_OPTIONS.afterUpdate end
    if data.options.cardStyle ~= "pill" then data.options.cardStyle = "outline" end
    data.options.outlineWidth = math.max(1, math.min(6, math.floor(data.options.outlineWidth + 0.5)))
    if type(data.applied) ~= "table" then data.applied = {} end
    if type(data.saveFolders) ~= "table" then data.saveFolders = {} end -- appid -> save folder the user gave (CloudCheck)
    return data
end

local function save_settings(data)
    return write_file(SETTINGS_FILE, json.encode(data))
end

-- minimal ini editing that keeps comments and every key it doesn't touch
local function ini_get(text, section, key)
    local current = nil
    for line in (text or ""):gmatch("[^\r\n]*") do
        local name = line:match("^%s*%[(.-)%]%s*$")
        if name then current = name
        elseif current == section then
            local k, v = line:match("^%s*([^#;=]-)%s*=%s*(.-)%s*$")
            if k == key then return v end
        end
    end
    return nil
end

local function ini_set(text, section, key, value)
    local lines = {}
    for line in ((text or "") .. "\n"):gmatch("(.-)\r?\n") do lines[#lines + 1] = line end
    while #lines > 0 and lines[#lines] == "" do table.remove(lines) end
    local current, section_end, done = nil, nil, false
    for i, line in ipairs(lines) do
        local name = line:match("^%s*%[(.-)%]%s*$")
        if name then current = name
        elseif current == section then
            section_end = i
            local k = line:match("^%s*([^#;=]-)%s*=")
            if k == key then lines[i] = key .. "=" .. value; done = true; break end
        end
        if name == section then section_end = i end
    end
    if not done then
        if section_end then
            table.insert(lines, section_end + 1, key .. "=" .. value)
        else
            if #lines > 0 then lines[#lines + 1] = "" end
            lines[#lines + 1] = "[" .. section .. "]"
            lines[#lines + 1] = key .. "=" .. value
        end
    end
    return table.concat(lines, "\r\n") .. "\r\n"
end

-- writes a file in the GSE settings folder, creating the folder the first time (gbe_fork makes it on first run)
local function write_gse(path, content)
    if write_file(path, content) then return true end
    utils.exec('cmd /c mkdir "' .. GSE_DIR .. '"')
    return write_file(path, content)
end

local function avatar_path()
    return first_existing({ GSE_DIR .. "\\account_avatar.png", GSE_DIR .. "\\account_avatar.jpg", GSE_DIR .. "\\account_avatar.jpeg" })
end

-------------------------------------------------------------------------------------------------------- tools ---

-- Goldberg: a gbe_fork release put in this plugin's "goldberg" folder, then the copy LuaTools' SteamAutoCrack
-- downloaded (regular + experimental), then SteaMidra's (experimental only, all DLLs in one folder)
local function goldberg_source()
    local roots = {
        { dir = fs.join(DATA_DIR, "goldberg"), name = "this plugin's goldberg folder" },
        { dir = fs.join(DATA_DIR, "goldberg", "release"), name = "this plugin's goldberg folder" },
        { dir = APPDATA .. "\\LuaToolsGui\\steamautocrack\\Goldberg", name = "LuaTools (SteamAutoCrack)" },
        { dir = "C:\\Apps\\App Files\\SteaMidra v6.3.1 (online-fix version)\\_internal\\third_party\\gbe_fork", name = "SteaMidra", flat = true },
    }
    for _, root in ipairs(roots) do
        local emu = {}
        for _, build in ipairs({ "regular", "experimental" }) do
            for arch, dll in pairs({ x64 = "steam_api64.dll", x86 = "steam_api.dll" }) do
                local path = root.flat and (build == "experimental" and root.dir .. "\\" .. dll or nil)
                    or (root.dir .. "\\" .. build .. "\\" .. arch .. "\\" .. dll)
                if path and exists(path) then emu[build .. "_" .. arch] = path end
            end
        end
        if next(emu) then
            local version = (read_file(root.dir .. "\\version") or ""):gsub("%s+$", "")
            return { emu = emu, dir = root.dir, name = root.name, version = version,
                regular = emu.regular_x64 ~= nil or emu.regular_x86 ~= nil,
                experimental = emu.experimental_x64 ~= nil or emu.experimental_x86 ~= nil }
        end
    end
    return nil
end

local function steamless_source()
    return first_existing({
        fs.join(DATA_DIR, "steamless", "Steamless.CLI.exe"),
        APPDATA .. "\\LuaToolsGui\\steamless\\Steamless.CLI.exe",
        "C:\\Apps\\App Files\\SteaMidra v6.3.1 (online-fix version)\\_internal\\third_party\\steamless\\Steamless.CLI.exe",
    })
end

-- SmokeAPI (DLC unlocker): a folder with a SmokeAPI release's steam_api.dll and steam_api64.dll. This plugin's
-- "smokeapi" folder first, then SteaMidra's bundled copy (the same files CreamInstaller ships, v4.1.3 as of 2026-11).
local function smokeapi_source()
    for _, dir in ipairs({
        fs.join(DATA_DIR, "smokeapi"),
        LOCALAPPDATA .. "\\SteaMidra\\_internal\\sff\\dlc_unlockers\\resources\\SmokeAPI",
        "C:\\Apps\\App Files\\SteaMidra v6.3.1 (online-fix version)\\_internal\\sff\\dlc_unlockers\\resources\\SmokeAPI",
    }) do
        if exists(fs.join(dir, "steam_api64.dll")) or exists(fs.join(dir, "steam_api.dll")) then return dir end
    end
    return nil
end

-- release tag of a tool this plugin downloaded into its own folder (download-tool.ps1 writes "version"), or false
local function own_version(folder)
    local tag = (read_file(fs.join(DATA_DIR, folder, "version")) or ""):gsub("%s+$", "")
    return tag ~= "" and tag or false
end

------------------------------------------------------------------------------------------------------ scripts ---

local run_counter = 0

-- runs backend\ps\<script> hidden with a JSON request and returns its answer as a table. The request goes through a
-- UTF-8 file rather than the command line, so paths with any characters arrive intact.
local function run(script, request)
    run_counter = run_counter + 1
    local input = fs.join(DATA_DIR, "request-" .. tostring(os.time()) .. "-" .. run_counter .. ".json")
    if not write_file(input, json.encode(request)) then
        return { success = false, error = "Could not write temporary files." }
    end
    local output = utils.exec('powershell -NoProfile -NonInteractive -STA -WindowStyle Hidden -ExecutionPolicy Bypass -File "'
        .. fs.join(BACKEND_DIR, "ps", script) .. '" "' .. input .. '"')
    os.remove(input)
    local result = decode_json(output)
    if not result then
        logger:error(script .. " returned: " .. tostring(output))
        return { success = false, error = "The " .. script .. " script did not respond." }
    end
    return result
end

local function decode(payload)
    return decode_json(payload)
end

local function text(value)
    return type(value) == "string" and value or ""
end

------------------------------------------------------------------------------------------------- frontend calls ---

-- Remove DRM: a file picker in the game folder, then Steamless on the exe picked. Payload: { folder, title }
function RemoveDrm(payload)
    local request = decode(payload)
    if not request then return json.encode({ success = false, error = "Invalid request." }) end
    local result = run("remove-drm.ps1", { folder = text(request.folder), steamless = steamless_source() or "" })
    if result.success then
        for _, f in ipairs(type(result.files) == "table" and result.files or {}) do
            logger:info("Steamless removed DRM from " .. tostring(f.file) .. " (original kept as " .. tostring(f.backup) .. ")")
        end
    elseif result.notPacked then
        logger:info("Steamless: none of the " .. tostring(result.scanned) .. " exe files in " .. text(request.folder) .. " has SteamStub DRM")
    else
        logger:info("Steamless: " .. tostring(result.error))
    end
    return json.encode(result)
end

-- everything the settings page shows
-- the few options store pages need (store.js); GetSettings also holds the Goldberg identity, which web pages don't need
function StoreOptions()
    return json.encode({ success = true, hideAddedPopup = load_settings().options.hideAddedPopup })
end

function GetSettings()
    local settings = load_settings()
    local user = read_file(GSE_DIR .. "\\configs.user.ini") or ""
    local avatar = avatar_path()
    -- the preview travels inline as base64; bigger pictures are still used by Goldberg, just not previewed (Librarian
    -- Extended sends 512 KB per call, so answers stay under that)
    local avatar_url, avatar_too_big = "", false
    if avatar then
        local data = read_file(avatar)
        if data and #data <= 360 * 1024 then
            avatar_url = "data:image/" .. (avatar:match("%.png$") and "png" or "jpeg") .. ";base64," .. base64(data)
        elseif data then
            avatar_too_big = true
        end
    end
    local goldberg = goldberg_source()
    return json.encode({
        success = true,
        identity = {
            name = ini_get(user, "user::general", "account_name") or "",
            steamid = ini_get(user, "user::general", "account_steamid") or "",
            language = ini_get(user, "user::general", "language") or "english",
            country = ini_get(user, "user::general", "ip_country") or "US",
            avatar = avatar_url,
            avatarTooBig = avatar_too_big,
        },
        options = settings.options,
        paths = { gse = GSE_DIR },
        tools = {
            goldberg = goldberg and { dir = goldberg.dir, name = goldberg.name, version = goldberg.version,
                regular = goldberg.regular, experimental = goldberg.experimental } or false,
            steamless = steamless_source() or false,
            smokeapi = smokeapi_source() or false,
        },
        -- the copies this plugin downloaded itself (settings page: Download / Update), by their release tag
        downloaded = {
            goldberg = own_version("goldberg"), smokeapi = own_version("smokeapi"), steamless = own_version("steamless"),
        },
    })
end

-- Payload: { identity = { name, steamid, language, country }, options = { ... } }
function SaveSettings(payload)
    local request = decode(payload)
    if not request then return json.encode({ success = false, error = "Invalid request." }) end
    local id = type(request.identity) == "table" and request.identity or {}
    local name = text(id.name):gsub("[%c=]", ""):sub(1, 64)
    local steamid = text(id.steamid)
    local language = text(id.language):lower()
    local country = text(id.country):upper()
    if name == "" then return json.encode({ success = false, error = "Enter a username." }) end
    if steamid ~= "" and not steamid:match("^7656119%d%d%d%d%d%d%d%d%d%d$") then
        return json.encode({ success = false, error = "The Steam ID must be a 17-digit Steam64 ID starting with 7656119." })
    end
    if not language:match("^[a-z]+$") then language = "english" end
    if not country:match("^%u%u$") then return json.encode({ success = false, error = "The country must be a 2-letter code like US." }) end

    local path = GSE_DIR .. "\\configs.user.ini"
    local user = read_file(path) or ""
    user = ini_set(user, "user::general", "account_name", name)
    if steamid ~= "" then user = ini_set(user, "user::general", "account_steamid", steamid) end
    user = ini_set(user, "user::general", "language", language)
    user = ini_set(user, "user::general", "ip_country", country)
    if not write_gse(path, user) then return json.encode({ success = false, error = "Could not write " .. path }) end

    local settings = load_settings()
    if type(request.options) == "table" then
        for key, value in pairs(DEFAULT_OPTIONS) do
            local new = request.options[key]
            if type(new) == type(value) then settings.options[key] = new end
        end
        if settings.options.build ~= "experimental" then settings.options.build = "regular" end
        if not AUTO_DRM[settings.options.autoDrm] then settings.options.autoDrm = DEFAULT_OPTIONS.autoDrm end
        if not AFTER_UPDATE[settings.options.afterUpdate] then settings.options.afterUpdate = DEFAULT_OPTIONS.afterUpdate end
        if settings.options.cardStyle ~= "pill" then settings.options.cardStyle = "outline" end
        settings.options.outlineWidth = math.max(1, math.min(6, math.floor(settings.options.outlineWidth + 0.5)))
        settings.options.collectionId = settings.options.collectionId:gsub("%c", ""):sub(1, 128)
        if settings.options.collectionId == "" then settings.options.collection = false end
    end
    if not save_settings(settings) then return json.encode({ success = false, error = "Could not write " .. SETTINGS_FILE }) end
    return json.encode({ success = true })
end

-- the avatar is only used when configs.main.ini allows it
local function enable_avatar()
    local path = GSE_DIR .. "\\configs.main.ini"
    write_gse(path, ini_set(read_file(path) or "", "main::general", "enable_account_avatar", "1"))
end

function PickAvatar()
    local result = run("pick-avatar.ps1", { dir = GSE_DIR })
    if result.success then enable_avatar() end
    return json.encode(result)
end

-- Payload: { url } of your Steam profile picture; only Steam's avatar servers are accepted
function UseSteamAvatar(payload)
    local request = decode(payload)
    local url = request and text(request.url) or ""
    if not url:match("^https://avatars%.[%w%.%-]*steamstatic%.com/[%w_%-%./]+$") then
        return json.encode({ success = false, error = "That is not a Steam avatar link." })
    end
    local result = run("download-avatar.ps1", { url = url, dir = GSE_DIR })
    if result.success then enable_avatar() end
    return json.encode(result)
end

-- Payload: { appid }. Applied = this plugin applied it and a backup of a DLL is still there.
-- applied: this plugin applied Goldberg and a recorded DLL still has its .bak. stale: a recorded DLL is no longer a
-- Goldberg one (a Goldberg DLL contains the text "steam_settings", Valve's doesn't): a game update put the real one back
local function goldberg_state(appid)
    local record = load_settings().applied[tostring(appid)]
    local applied, stale = false, false
    if type(record) == "table" and type(record.dlls) == "table" then
        for _, dll in ipairs(record.dlls) do
            if exists(dll .. ".bak") then
                applied = true
                local data = read_file(dll)
                if data and not data:find("steam_settings", 1, true) then stale = true end
            end
        end
    end
    return applied, stale
end

function GoldbergStatus(payload)
    local request = decode(payload)
    local applied, stale = false, false
    if request then applied, stale = goldberg_state(request.appid) end
    return json.encode({ success = true, applied = applied, stale = stale })
end

-- Payload: { appid, folder, achievements = [{ name, displayName, description, hidden, image }] }
function ApplyGoldberg(payload)
    local request = decode(payload)
    if not request then return json.encode({ success = false, error = "Invalid request." }) end
    local goldberg = goldberg_source()
    if not goldberg then
        return json.encode({ success = false, error = "Goldberg (gbe_fork) was not found. Open SteaMidra or LuaTools' SteamAutoCrack once so it downloads it, or press Download next to Goldberg on the plugin's settings page." })
    end
    local settings = load_settings()
    local appid = tostring(tonumber(request.appid) or 0)
    local result = run("apply-goldberg.ps1", {
        appid = appid, folder = text(request.folder),
        achievements = type(request.achievements) == "table" and request.achievements or {},
        options = settings.options, emu = goldberg.emu,
    })
    if result.success then
        settings.applied[appid] = { folder = text(request.folder), dlls = result.dlls }
        save_settings(settings)
        result.version = goldberg.version
        logger:info("Goldberg applied to " .. text(request.folder) .. " (" .. tostring(result.build) .. ")")
    else
        logger:info("Goldberg: " .. tostring(result.error))
    end
    return json.encode(result)
end

-- Payload: { appid, folder }
function RemoveGoldberg(payload)
    local request = decode(payload)
    if not request then return json.encode({ success = false, error = "Invalid request." }) end
    local result = run("remove-goldberg.ps1", { folder = text(request.folder) })
    if result.success or (result.error or ""):match("not applied") then
        local settings = load_settings()
        settings.applied[tostring(tonumber(request.appid) or 0)] = nil
        save_settings(settings)
        logger:info("Goldberg removed from " .. text(request.folder))
    end
    return json.encode(result)
end

-- DLC unlocker (SmokeAPI, proxy mode). Payload: { action = "status" | "install" | "remove", folder }
function SmokeApi(payload)
    local request = decode(payload)
    if not request then return json.encode({ success = false, error = "Invalid request." }) end
    local action = request.action
    if action ~= "status" and action ~= "install" and action ~= "remove" then return json.encode({ success = false, error = "Unknown action." }) end
    local result = run("smokeapi.ps1", { action = action, folder = text(request.folder), smokeapi = smokeapi_source() or "" })
    if action ~= "status" then
        logger:info("SmokeAPI " .. action .. " in " .. text(request.folder) .. ": " .. (result.success and "done" or tostring(result.error)))
    end
    return json.encode(result)
end

-- Remove from LuaTools: LuaTools adds a game by putting <appid>.lua in Steam\config\stplug-in, which Steam loads when it
-- starts. The file is moved to the data folder's removed-lua folder (not deleted), so it can be put back by hand.
-- Payload: { appid }
local STEAM_DIR = fs.parent_path(fs.parent_path(fs.parent_path(PLUGIN_DIR))) -- plugins -> millennium -> Steam

local STPLUGIN_DIR = fs.join(STEAM_DIR, "config", "stplug-in")
local DLC_ONLY_DIR = fs.join(DATA_DIR, "dlc-only") -- full .lua files kept by DLC ONLY, to switch back

-- the id of an addappid(...) / addtoken(...) line, or nil (commented-out lines don't count)
local function line_id(line)
    if line:match("^%s*%-%-") then return nil end
    local id = line:match("^%s*addappid%s*%(%s*(%d+)") or line:match("^%s*addtoken%s*%(%s*(%d+)")
    return id and tonumber(id) or nil
end

-- does the .lua add the game itself (addappid(<appid>...))? A DLC-only file doesn't.
local function adds_main_app(text_, appid)
    for line in (text_ .. "\n"):gmatch("([^\n]*)\n") do
        if line_id(line) == appid and line:match("^%s*addappid") then return true end
    end
    return false
end

-- Section headers the .lua makers write (Hubcap: "-- MAIN APPLICATION", "-- MAIN APP DEPOTS", "-- SHARED DEPOTS
-- (from other apps)", "-- DLCS WITH(OUT) DEDICATED DEPOTS", "-- EMPTY DEPOTS ..."; Luie: "-- Main AppID",
-- "-- Main Depots", "-- DLC's ...", "-- Shared Depots ..."). Returns "drop", "keep" or nil (not a header).
local function section_of(line)
    local h = line:match("^%s*%-%-%s*(.-)%s*$")
    if not h then return nil end
    h = h:lower()
    if h:match("^main application") or h:match("^main appid") or h:match("^main app depots") or h:match("^main depots")
        or h:match("^shared depots") or h:match("^empty depots") then return "drop" end
    if h:match("^dlcs? ") or h:match("^dlc's") or h:match("^unreleased dlcs") then return "keep" end
    return nil
end

-- DLC ONLY: keeps the DLC lines and drops the game's own lines (main app, its depots, shared depots), so Steam keeps
-- using your real license for the game while LuaTools' unlocker adds the DLC. Lines outside a known section are kept,
-- except one that adds the game's own app id.
local function dlc_only_text(full, appid)
    local out, kept, dropped, section = {}, 0, 0, "keep"
    for line in (full .. "\n"):gmatch("([^\n]*)\n") do
        local s = section_of(line)
        if s then section = s end
        local id = line_id(line)
        local is_manifest = line:match("^%s*%-?%-?%s*setManifestid") ~= nil
        if section == "drop" or id == appid then
            if id then dropped = dropped + 1 end
            -- drop the lines and their setManifestid notes; keep the comment headers so the file stays readable
            if not id and not is_manifest then table.insert(out, line) end
        else
            if id then kept = kept + 1 end
            table.insert(out, line)
        end
    end
    while #out > 0 and out[#out] == "" do table.remove(out) end
    return "-- DLC ONLY (LuaTools Tools): the game's own lines were removed so Steam keeps using your real license.\n"
        .. "-- The full file is kept in Steam\\millennium\\plugins\\luatools-tools-tools\\dlc-only; DLC ONLY: ON on the game page puts it back.\n"
        .. table.concat(out, "\n") .. "\n", kept, dropped
end

-- The app ids LuaTools adds: every <digits>.lua in Steam\config\stplug-in that adds the game itself. The library
-- counts these as LuaTools games whatever license the unlocker fakes (it differs between unlocker versions).
-- DLC-only files (no main app line) are listed separately: those games are your own.
-- Answer: { ids = { 123, ... }, dlcOnly = { 456, ... } }
function LuaToolsAppIds()
    local ids, dlc_only = {}, {}
    local ok, entries = pcall(fs.list, STPLUGIN_DIR)
    if ok and type(entries) == "table" then
        for _, entry in ipairs(entries) do
            local id = entry.is_file and tostring(entry.name or ""):lower():match("^(%d+)%.lua$")
            if id then
                local content = read_file(fs.join(STPLUGIN_DIR, entry.name)) or ""
                if adds_main_app(content, tonumber(id)) then table.insert(ids, tonumber(id))
                else table.insert(dlc_only, tonumber(id)) end
            end
        end
    end
    return json.encode({ ids = ids, dlcOnly = dlc_only })
end

-- Whether Steam has the game on a drive (an appmanifest in any library folder), for the store page's Play Now button.
-- Payload: { appid }. Answer: { success, installed }
function IsInstalled(payload)
    local request = decode(payload)
    local appid = request and tonumber(request.appid)
    if not appid or appid <= 0 or appid % 1 ~= 0 then return json.encode({ success = false, error = "Unknown app id." }) end
    local name = string.format("appmanifest_%d.acf", appid)
    if exists(fs.join(STEAM_DIR, "steamapps", name)) then return json.encode({ success = true, installed = true }) end
    local folders = read_file(fs.join(STEAM_DIR, "steamapps", "libraryfolders.vdf"))
    if not folders then return json.encode({ success = false, error = "Steam's list of library folders could not be read." }) end
    for path in folders:gmatch('"path"%s+"([^"]+)"') do
        if exists(fs.join((path:gsub("\\\\", "\\")), "steamapps", name)) then return json.encode({ success = true, installed = true }) end
    end
    return json.encode({ success = true, installed = false })
end

-- DLC ONLY for games you own. Payload: { appid, action = "status" | "on" | "off" }
--  status: { success, hasLua, dlcOnly, backup }
--  on    : full .lua -> dlc-only\<appid>.lua, stplug-in\<appid>.lua rewritten with the DLC lines only. { success, kept, dropped }
--  off   : the full .lua put back. { success }
-- Takes effect when Steam restarts (LuaTools' unlocker reads stplug-in at start).
function LuaDlcOnly(payload)
    local request = decode(payload)
    local appid = request and tonumber(request.appid)
    if not appid or appid <= 0 or appid % 1 ~= 0 then return json.encode({ success = false, error = "Unknown app id." }) end
    local name = string.format("%d.lua", appid)
    local live = fs.join(STPLUGIN_DIR, name)
    local backup = fs.join(DLC_ONLY_DIR, name)
    local content = read_file(live)
    local action = request.action
    if action == "status" then
        return json.encode({ success = true, hasLua = content ~= nil, dlcOnly = content ~= nil and not adds_main_app(content, appid), backup = exists(backup) })
    elseif action == "on" then
        if not content then return json.encode({ success = false, error = "This game has no .lua in Steam\\config\\stplug-in. Add it with LuaTools first (that brings the DLC lines and their keys)." }) end
        if not adds_main_app(content, appid) then return json.encode({ success = false, error = "The .lua is already DLC only." }) end
        local trimmed, kept, dropped = dlc_only_text(content, appid)
        if kept == 0 then return json.encode({ success = false, error = "The .lua has no DLC lines, so there is nothing to keep. Nothing was changed." }) end
        fs.create_directories(DLC_ONLY_DIR)
        if not write_file(backup, content) then return json.encode({ success = false, error = "Could not keep a copy of the full .lua. Nothing was changed." }) end
        if not write_file(live, trimmed) then return json.encode({ success = false, error = "Could not rewrite the .lua (is it open somewhere?)." }) end
        logger:info("DLC ONLY on for " .. tostring(appid) .. ": kept " .. kept .. " lines, removed " .. dropped)
        return json.encode({ success = true, kept = kept, dropped = dropped })
    elseif action == "off" then
        local full = read_file(backup)
        if not full then return json.encode({ success = false, error = "The full .lua was not found in dlc-only folder in Steam\\millennium\\plugins\\luatools-tools-tools. Re-add the game with LuaTools to get it back." }) end
        if not write_file(live, full) then return json.encode({ success = false, error = "Could not write the .lua (is it open somewhere?)." }) end
        os.remove(backup)
        logger:info("DLC ONLY off for " .. tostring(appid) .. ": full .lua restored")
        return json.encode({ success = true })
    end
    return json.encode({ success = false, error = "Unknown action." })
end
-------------------------------------------------------------------------------------------- Steam Cloud saves ---
-- Two kinds of Steam Cloud games (library.js cloudTurnOff):
--  "auto": the game saves in a normal folder and Steam only copies from it (appinfo ufs > savefiles). Cloud can go off freely.
--  "api" : the game saves through Steam, into userdata\<account>\<appid>\remote. With cloud off it looks somewhere else, and
--          Steam records nowhere where that is, so LOCAL_SAVES lists only places checked on a real game.
-- keeps_local: the game writes its own local copy next to the Steam one all the time (Jackbox games: same text, other line ends;
-- checked 2026-12-26 on 12 games, where they differed the local one was the newer), so an equal or newer local file is the save.
-- Altf42 keeps the same files there (seen 2026-12-26; one has no .sav in the cloud), Avatar Legends in its game folder ("install"; its exe
-- says "using local savedata only" without cloud), Isaac see isaac_place.
local LOCAL_SAVES = {
    [4171850] = { dir = "LocalLow\\tykenn games\\Trees Hate You" },
    [2187230] = { dir = "Local\\ALTF42\\Saved\\SaveGames", ext = ".sav" },
    [2424420] = { install = "save" },
    [250900] = { isaac = true },
    -- Wallpaper Engine: everything is in its own config.json, remote has one small stats file (played with cloud off 2026-12-26).
    [431960] = { nothing = true },
    -- Deleted Wiki: the save is its own database here, one folder per Steam account; Steam's folder only gets a copy, also with cloud off
    -- (its code, and the user played it with cloud off 2026-12-26). Nothing to copy.
    [5204830] = { database = "Roaming\\Deleted Wiki" },
}
for appid, folder in pairs({
    [397460] = "The Jackbox Party Pack 2", [434170] = "The Jackbox Party Pack 3", [610180] = "The Jackbox Party Pack 4",
    [774461] = "The Jackbox Party Pack 5", [1005300] = "The Jackbox Party Pack 6", [1211630] = "The Jackbox Party Pack 7",
    [1552350] = "The Jackbox Party Pack 8", [1850960] = "The Jackbox Party Pack 9", [2216830] = "The Jackbox Party Pack 10",
    [3364070] = "The Jackbox Party Pack 11", [4199960] = "The Jackbox Party Pack 12", [2652000] = "The Jackbox Naughty Pack",
    [442070] = "Drawful 2", [5054700] = "Fakin It XL",
}) do LOCAL_SAVES[appid] = { dir = "Local\\Jackbox Games\\" .. folder, keeps_local = true } end

local function u32(data, at) -- little endian, "at" counts from 1
    local a, b, c, d = data:byte(at, at + 3)
    return d and a + b * 256 + c * 65536 + d * 16777216 or nil
end

-- Reads one app's data (Valve's binary KeyValues): entries of a type byte, the number of the entry's name and a value; type 0 is a
-- section, 8 ends one. Answer: the kind, from the appinfo > ufs section (quota, savefiles).
local function cloud_section(data, names)
    local pos, depth, path = 1, 0, {}
    local quota, folders = false, false
    while pos <= #data do
        local kind = data:byte(pos)
        pos = pos + 1
        if kind == 8 then
            depth = depth - 1
            if depth <= 0 then break end
        else
            local key = u32(data, pos)
            if not key then return "unknown" end
            local name = names[key]
            pos = pos + 4
            if kind == 0 then
                depth = depth + 1
                path[depth] = name
                if depth == 4 and path[2] == "ufs" and path[3] == "savefiles" then folders = true end
            elseif kind == 1 then
                local stop = data:find("\0", pos, true)
                if not stop then return "unknown" end
                if depth == 2 and path[2] == "ufs" and name == "quota" then quota = (tonumber(data:sub(pos, stop - 1)) or 0) ~= 0 end
                pos = stop + 1
            elseif kind == 2 or kind == 3 or kind == 4 or kind == 6 then
                if kind == 2 and depth == 2 and path[2] == "ufs" and name == "quota" then quota = u32(data, pos) ~= 0 end
                pos = pos + 4
            elseif kind == 7 or kind == 10 then
                if depth == 2 and path[2] == "ufs" and name == "quota" then quota = data:sub(pos, pos + 7) ~= ("\0"):rep(8) end
                pos = pos + 8
            else
                return "unknown" -- a type this reader doesn't know
            end
        end
    end
    if path[1] ~= "appinfo" then return "unknown" end
    if folders then return "auto" end
    return quota and "api" or "none"
end

-- "auto" | "api" | "none" | "unknown". Steam\appcache\appinfo\appinfo_XX.vdf (Steam's 2026 format): a 44 byte header (0x0756442A;
-- at 16: app count, index size, string count, strings size), an index of 80 bytes an app (id, offset, size), the key names,
-- then the data (see cloud_section).
local function cloud_kind(appid)
    local dir = fs.join(STEAM_DIR, "appcache", "appinfo")
    for i = 0, 255 do
        local file = io.open(dir .. string.format("\\appinfo_%02x.vdf", i), "rb")
        if file then
            local head = file:read(44) or ""
            local count, index_size, strings_size = u32(head, 17), u32(head, 21), u32(head, 29)
            if #head == 44 and u32(head, 1) == 0x0756442A and count > 0 and index_size == count * 80 then
                local index = file:read(index_size) or ""
                for n = 0, count - 1 do
                    if u32(index, n * 80 + 1) == appid then
                        local names = file:read(strings_size) or ""
                        local offset, size = u32(index, n * 80 + 5), u32(index, n * 80 + 9)
                        file:seek("set", 44 + index_size + strings_size + offset + 20) -- 20: the app's checksum
                        local data = file:read(size - 20) or ""
                        file:close()
                        local list = {}
                        local at = 0
                        for name in names:gmatch("(%Z*)%z") do list[at] = name; at = at + 1 end
                        return cloud_section(data, list)
                    end
                end
            end
            file:close()
        end
    end
    return "unknown"
end

-- every file under dir as a path relative to it; nil when a folder can't be read
local function files_under(dir, prefix, found)
    found = found or {}
    local ok, entries = pcall(fs.list, dir)
    if not ok or type(entries) ~= "table" then return nil end
    for _, entry in ipairs(entries) do
        local name = tostring(entry.name or "")
        if entry.is_directory then
            if not files_under(dir .. "\\" .. name, (prefix or "") .. name .. "\\", found) then return nil end
        elseif entry.is_file and name:lower() ~= "steam_autocloud.vdf" then
            found[#found + 1] = (prefix or "") .. name
        end
    end
    return found
end

local function modified(path)
    local ok, time = pcall(fs.last_write_time, path)
    return ok and tonumber(time) or nil
end

-- A save folder the user typed on the settings page, e.g. %LOCALAPPDATA%\Game\Saved\SaveGames. Answer: the full path, or nil + why not.
local function save_folder(typed)
    local path = text(typed):gsub("[\"%c]", ""):gsub("/", "\\"):match("^%s*(.-)%s*$")
    local unknown
    path = path:gsub("%%([^%%\\]+)%%", function(name)
        local value = os.getenv(name)
        if not value or value == "" then unknown = name end
        return value or ""
    end)
    if unknown then return nil, "%" .. unknown .. "% isn't a folder name Windows knows." end
    path = path:gsub("(.)\\+", "%1\\"):gsub("\\$", "")
    if path == "" then return nil, "Paste the game's save folder first." end
    if not path:match("^%a:\\[^\\]") or path:sub(3):find('[:*?<>|%%]') then return nil, "That isn't a full folder path (like %LOCALAPPDATA%\\Game\\Saved)." end
    if (path .. "\\"):find("\\%.%.?\\") then return nil, "Use the full path, without \"..\"." end
    local low = path:lower()
    local profile = (os.getenv("USERPROFILE") or "?"):lower()
    local windows = (os.getenv("SystemRoot") or "C:\\Windows"):lower()
    for _, wide in ipairs({ profile, profile .. "\\appdata", profile .. "\\appdata\\local", profile .. "\\appdata\\locallow", profile .. "\\appdata\\roaming",
        profile .. "\\documents", profile .. "\\documents\\my games", profile .. "\\saved games", profile .. "\\desktop", LOCALAPPDATA:lower(), APPDATA:lower() }) do
        if low == wide then return nil, "That folder holds many programs' files. Paste the game's own save folder inside it." end
    end
    local steam = STEAM_DIR:gsub("/", "\\"):lower()
    if (low .. "\\"):find(windows .. "\\", 1, true) == 1 then return nil, "That's a Windows system folder." end
    if low == steam or (low .. "\\"):find(steam .. "\\userdata\\", 1, true) == 1 then return nil, "That's Steam's own folder. Paste the folder the game uses without Steam Cloud." end
    if fs.exists(path) and exists(path) then return nil, "That's a file. Paste the folder it is in." end
    return path
end

-- ---- finding a game's local save folder by itself ----
-- The game's folder is looked for by its name in the usual places and in its install folder, then the folder in it that holds files
-- named like the saves in remote. Both have to fit, and only one folder may: otherwise nothing is guessed.
local function plain(name) return (tostring(name or ""):lower():gsub("[^%w]", "")) end

local function folders_in(dir)
    local ok, entries = pcall(fs.list, dir)
    local list = {}
    for _, entry in ipairs(ok and type(entries) == "table" and entries or {}) do
        if entry.is_directory then list[#list + 1] = tostring(entry.name or "") end
    end
    return list
end

local function find_saves(files, title, install)
    local wanted, top = {}, 0
    for _, name in ipairs(files) do
        if not name:find("\\", 1, true) then
            top = top + 1
            wanted[name:lower()] = true
            if not name:find(".", 1, true) then wanted[name:lower() .. ".sav"] = true end
        end
    end
    if top == 0 then return nil end
    local game = plain(title):gsub("^the", "")
    local places = {}
    if install and install:match("^%a:\\[^\\]+\\") then places[1] = install end
    local profile = os.getenv("USERPROFILE")
    if #game >= 4 and profile then
        local function fits(name)
            local folder = plain(name):gsub("^the", "")
            if #folder < 4 then return false end
            return folder:find(game, 1, true) ~= nil or (#folder >= 6 and game:find(folder, 1, true) ~= nil)
        end
        local local_, documents = profile .. "\\AppData\\", { profile .. "\\Documents", (os.getenv("OneDrive") or profile) .. "\\Documents" }
        local roots = { local_ .. "Local", local_ .. "LocalLow", local_ .. "Roaming", profile .. "\\Saved Games", documents[1], documents[1] .. "\\My Games" }
        if documents[2] ~= documents[1] then roots[7], roots[8] = documents[2], documents[2] .. "\\My Games" end
        for i, root in ipairs(roots) do
            for _, name in ipairs(folders_in(root)) do
                if fits(name) then places[#places + 1] = root .. "\\" .. name
                elseif i <= 3 and name ~= "Temp" and name ~= "Packages" and name ~= "Microsoft" then -- <maker>\<game>
                    for _, inner in ipairs(folders_in(root .. "\\" .. name)) do
                        if fits(inner) then places[#places + 1] = root .. "\\" .. name .. "\\" .. inner end
                    end
                end
            end
        end
    end
    local best, best_count, tie, looked = nil, 0, false, 0
    local seen = {}
    local function walk(dir, depth)
        if looked > 600 or seen[dir:lower()] then return end
        seen[dir:lower()] = true
        looked = looked + 1
        local ok, entries = pcall(fs.list, dir)
        if not ok or type(entries) ~= "table" then return end
        local count = 0
        for _, entry in ipairs(entries) do
            local name = tostring(entry.name or ""):lower()
            if entry.is_file and wanted[name] then count = count + 1 end
            if entry.is_directory and not entry.is_symlink and depth < 5 and not name:find("backup", 1, true) and not name:find("cache", 1, true) and name:sub(1, 1) ~= "." then
                walk(dir .. "\\" .. entry.name, depth + 1)
            end
        end
        if count > best_count then best, best_count, tie = dir, count, false
        elseif count > 0 and count == best_count then tie = true end
    end
    for _, place in ipairs(places) do walk(place, 0) end
    if best and not tie and looked <= 600 and best_count * 2 >= top then return best end
    return nil
end

-- The Binding of Isaac: with cloud off it reads Documents\My Games\<its version's folder>, without the prefix its cloud files carry,
-- and only when options.ini there says SteamCloud=0 (the game's own switch). savedatapath.txt in the game folder tells where that is.
local function isaac_place(install)
    local about = install and read_file(install .. "\\savedatapath.txt")
    local current = about and about:match("Save Data Path:%s*([^\r\n]+)")
    local base = current and current:gsub("/", "\\"):gsub("\\+$", ""):match("^(%a:\\.*)\\[^\\]+$")
    if not base then return nil, "install the game and start it once, then try again" end
    local versions = { { "rep+", "Repentance+" }, { "rep_", "Repentance" }, { "abp_", "Afterbirth+" }, { "ab_", "Afterbirth" }, { "", "Rebirth" } }
    return {
        dir = base,
        path = function(name)
            for _, v in ipairs(versions) do
                if name:sub(1, #v[1]) == v[1] then return base .. "\\Binding of Isaac " .. v[2] .. "\\" .. name:sub(#v[1] + 1) end
            end
        end,
        -- before the switch: every version with saves needs its options.ini
        ready = function(paths)
            for _, path in ipairs(paths) do
                if not (read_file(path:match("^(.*)\\") .. "\\options.ini") or ""):find("SteamCloud=%d") then
                    return "start the game once so it makes its options.ini, then try again"
                end
            end
        end,
        finish = function(paths)
            for _, path in ipairs(paths) do
                local file = path:match("^(.*)\\") .. "\\options.ini"
                local options = read_file(file) or ""
                local new = options:gsub("SteamCloud=%d", "SteamCloud=0")
                if new ~= options and not (write_file(file, new) and read_file(file) == new) then return "could not change its options.ini" end
            end
        end,
    }
end

-- May Steam Cloud go off for this game without hiding a save?
-- Payload { appid, account (32-bit Steam account id), copy (bool), folder (typed by the user), choice, title, install (the
-- game's name and install folder, to find its saves) }.
-- Answer { success, kind, safe, saves (files in remote), copied, folder, found (by itself), kept (local save is newer), backup, reason, ask }. copy = true also puts the saves in the game's
-- local folder: a folder typed now, one typed before (settings.json saveFolders), one from LOCAL_SAVES or one find_saves finds.
-- In a folder the plugin knows or found, the newest save wins (user's wish) and a replaced one is backed up. remote is never changed, so
-- turning cloud on again always brings the old save back. "ask" says what only the user can decide; "choice" is their answer:
--   ask "create"   the folder doesn't exist                     -> "create"
--   ask "names"    its files have other names than the saves    -> "copy" (add the saves) | "keep" (copy nothing)
--   ask "conflict" a different save is there (localNewer)       -> "keep" (copy nothing) | "steam" (replace; the old ones are kept in
--                  the data folder's save-backups\<appid>-<time>)
function CloudCheck(payload)
    local request = decode(payload)
    local appid = request and tonumber(request.appid)
    local account = request and tonumber(request.account)
    if not appid or appid <= 0 or appid % 1 ~= 0 or not account or account <= 0 or account % 1 ~= 0 then
        return json.encode({ success = false, error = "Unknown game or account." })
    end
    local id = string.format("%d", appid)
    local typed
    if type(request.folder) == "string" then
        local why
        typed, why = save_folder(request.folder)
        if not typed then return json.encode({ success = false, error = why }) end
    end
    local answer = { success = true, kind = cloud_kind(appid), safe = false, saves = 0, copied = 0 }
    local choice = request.copy and request.choice or nil
    local function finish(reason, ask)
        answer.reason, answer.ask = reason, ask
        answer.safe = reason == nil
        if answer.safe and typed and request.copy then
            local settings = load_settings()
            settings.saveFolders[id] = typed
            if not save_settings(settings) then logger:info("Could not remember the save folder of " .. id) end
        end
        return json.encode(answer)
    end
    local remote = fs.join(STEAM_DIR, "userdata", string.format("%d", account), id, "remote")
    if not fs.exists(remote) then return finish() end
    local files = files_under(remote)
    if not files then return finish("could not read the save folder") end
    answer.saves = #files
    if #files == 0 then return finish() end

    local place = LOCAL_SAVES[appid]
    local appdata = LOCALAPPDATA:match("^(.*)\\[^\\]+$")
    local target = typed or load_settings().saveFolders[id]
    local given = target ~= nil -- by the user: they decide when saves differ
    local install = text(request.install):gsub("/", "\\"):gsub("\\+$", "")
    if not install:match("^%a:\\") then install = nil end
    if given then place = {}
    elseif place and place.isaac then
        local why
        place, why = isaac_place(install)
        if not place then return finish(why) end
        target = place.dir
    elseif place and place.nothing then return finish()
    elseif place and place.database and appdata then
        answer.folder = appdata .. "\\" .. place.database
        -- the account as a SteamID64, as text: too big for a Lua number
        local own = answer.folder .. "\\steam-76561" .. string.format("%.0f", 197960265728 + account)
        if #folders_in(own .. "\\IndexedDB") > 0 then return finish() end
        return finish("start the game once with Steam Cloud on so it makes its own save, then try again")
    elseif place and place.install then
        if not install then return finish("it saves in its game folder, so install it first") end
        target = install .. "\\" .. place.install
    elseif place and appdata then target = appdata .. "\\" .. place.dir
    else
        place = {}
        target = find_saves(files, request.title, install)
        if not target then return finish("its saves are in Steam's folder and its local folder isn't known") end
        answer.found = true
    end
    answer.folder = target
    local function local_path(name)
        if place.path then return place.path(name) end
        local path = target .. "\\" .. name
        if not name:match("%.[^\\]*$") and (place.ext or (not fs.exists(path) and fs.exists(path .. ".sav"))) then return path .. ".sav" end
        return path
    end
    local paths = {}
    for i, name in ipairs(files) do paths[i] = local_path(name) end
    if place.ready then
        local why = place.ready(paths)
        if why then return finish(why) end
    end

    local missing, different, found = {}, {}, 0
    local newest_here, newest_steam = 0, 0 -- the save as a whole: files of two saves are never mixed
    for _, name in ipairs(files) do
        local from, to = remote .. "\\" .. name, local_path(name)
        if not fs.exists(to) then
            missing[#missing + 1] = name
        else
            found = found + 1
            local here, there = read_file(to), read_file(from)
            if not here or not there then return finish("could not read its saves (is the game running?)") end
            local time_here, time_steam = modified(to), modified(from)
            if here ~= there and not (place.keeps_local and here:gsub("%s+", "") == there:gsub("%s+", "")) then
                if not time_here or not time_steam then return finish("could not tell which save is newer") end
                different[#different + 1] = name
                newest_here, newest_steam = math.max(newest_here, time_here), math.max(newest_steam, time_steam)
            end
        end
    end
    if #different > 0 and given and choice ~= "keep" and choice ~= "steam" then
        answer.localNewer = newest_here >= newest_steam
        return finish("a different save is already in its local folder", "conflict")
    end
    if given and choice == "keep" then return finish() end
    if #different > 0 and not given and newest_here >= newest_steam then
        answer.kept, different, missing = true, {}, {}
    end
    if #missing == 0 and #different == 0 and not place.finish then return finish() end
    if not fs.exists(target) then
        if given and choice ~= "create" then return finish("that folder doesn't exist", "create") end
    elseif found == 0 and choice ~= "copy" and given then
        local ok, entries = pcall(fs.list, target)
        for _, entry in ipairs(ok and type(entries) == "table" and entries or {}) do
            local name = tostring(entry.name or "")
            if entry.is_file and not name:lower():match("%.log$") then
                answer.example, answer.expected = name, files[1]
                return finish("the files there have other names than its saves", "names")
            end
        end
    end
    if not request.copy then return finish("its saves have to be copied first") end

    local made, replaced = {}, {}
    local function undo()
        for _, path in ipairs(made) do os.remove(path) end
        for path, content in pairs(replaced) do write_file(path, content) end
    end
    local function put(path, content)
        pcall(fs.create_directories, path:match("^(.*)\\[^\\]+$"))
        write_file(path, content)
        return read_file(path) == content
    end
    if #different > 0 then
        local kept = fs.join(DATA_DIR, "save-backups", id .. "-" .. os.date("%Y%m%d-%H%M%S")):gsub("/", "\\")
        for _, name in ipairs(different) do
            local content = read_file(local_path(name))
            if not content or not put(kept .. "\\" .. name, content) then return finish("could not back up the save that is there, so nothing was changed") end
        end
        answer.backup = kept
        for _, name in ipairs(different) do
            local to = local_path(name)
            local content = read_file(remote .. "\\" .. name)
            replaced[to] = read_file(to)
            if not content or not replaced[to] or not put(to, content) then undo() return finish("could not copy its saves") end
        end
    end
    for _, name in ipairs(missing) do
        local to = local_path(name)
        local content = read_file(remote .. "\\" .. name)
        if not content or fs.exists(to) then undo() return finish("could not copy its saves") end
        made[#made + 1] = to
        if not put(to, content) then undo() return finish("could not copy its saves") end
    end
    if place.finish then
        local why = place.finish(paths)
        if why then undo() return finish(why) end
    end
    answer.copied = #missing + #different
    logger:info("Steam Cloud: copied " .. answer.copied .. " save file(s) of " .. id .. " to " .. target)
    return finish()
end

function RemoveFromLuaTools(payload)
    local request = decode(payload)
    local appid = request and tonumber(request.appid)
    if not appid or appid <= 0 or appid % 1 ~= 0 then return json.encode({ success = false, error = "Unknown app id." }) end
    local name = string.format("%d.lua", appid)
    local source = fs.join(STEAM_DIR, "config", "stplug-in", name)
    if not exists(source) then
        return json.encode({ success = false, missing = true, error = name .. " is not in Steam\\config\\stplug-in, so LuaTools isn't adding this game." })
    end
    local dir = fs.join(DATA_DIR, "removed-lua")
    local target = fs.join(dir, string.format("%d-%s.lua", appid, os.date("%Y%m%d-%H%M%S")))
    local ok, err = os.rename(source, target)
    if not ok then
        utils.exec('cmd /c mkdir "' .. dir .. '"')
        ok, err = os.rename(source, target)
    end
    if not ok then return json.encode({ success = false, error = "Could not move " .. name .. ": " .. tostring(err) }) end
    logger:info("Removed " .. name .. " from stplug-in (kept as " .. target .. ")")
    return json.encode({ success = true, file = name, kept = target })
end

-------------------------------------------------------------------------------------------- LuaTools app ---
-- The LuaTools app (LuaTools.exe) serves its store-page actions on 127.0.0.1:6767. Its store script reaches them
-- through a CDP bridge that only exists on store pages (callServerMethod("luatools", ...) fails in SharedJSContext),
-- so the library page goes through here. Routes as the app has them: /add/<id> {name} starts the source check,
-- /add-status/<id> is polled, /add-source/<id> {source} picks one, /cancel/<id>, /remove/<id>, /has/<id>.
local LUATOOLS_APP = "http://127.0.0.1:6767/"
local APP_ROUTES = { add = "add", status = "add-status", pick = "add-source", cancel = "cancel", remove = "remove", has = "has" }

-- Payload: { action = "add" | "status" | "pick" | "cancel" | "remove" | "has", appid, name?, source? }
function LuaToolsApp(payload)
    local request = decode(payload) or {}
    local appid = tonumber(request.appid)
    local route = APP_ROUTES[request.action or ""]
    if not route then return json.encode({ success = false, error = "Unknown action." }) end
    if not appid or appid <= 0 or appid % 1 ~= 0 then return json.encode({ success = false, error = "Unknown app id." }) end
    local ok_http, http = pcall(require, "http")
    if not ok_http or not http then return json.encode({ success = false, unreachable = true, error = "Millennium's http module is missing." }) end
    local body = {}
    if request.action == "add" then body.name = tostring(request.name or "") end
    if request.action == "pick" then body.source = tostring(request.source or "") end
    local ok, response, err = pcall(http.request, LUATOOLS_APP .. route .. "/" .. string.format("%d", appid), {
        -- a literal "{}" when there's nothing to send: Millennium's json.encode({}) gives "[]"
        method = "POST", data = next(body) and json.encode(body) or "{}", headers = { ["Content-Type"] = "application/json" }, timeout = 15,
    })
    if not ok or not response then
        return json.encode({ success = false, unreachable = true, error = "The LuaTools app didn't answer (" .. tostring(ok and err or response) .. "). Is LuaTools running?" })
    end
    local answer = decode_json(response.body or "")
    if type(answer) ~= "table" then
        return json.encode({ success = false, error = "The LuaTools app answered HTTP " .. tostring(response.status) .. " without JSON." })
    end
    return response.body
end

------------------------------------------------------------------------------------------- lua.tools fixes ---
-- The plugin's own lua.tools sign-in (Discord, like the LuaTools app) and the fixes lua.tools lists for a game.
-- Sign-in and installs run as background processes (they can take minutes) and report through jobs\<name>.json,
-- which LuaToolsJob reads directly so polling never starts PowerShell.

local JOBS_DIR = fs.join(DATA_DIR, "jobs")

-- Payload: { action = "status" | "signin" | "signout" }
function LuaToolsAccount(payload)
    local request = decode(payload) or {}
    local action = request.action
    if action ~= "status" and action ~= "signin" and action ~= "signout" then action = "status" end
    if action == "signin" then os.remove(fs.join(JOBS_DIR, "signin.json")) end
    return json.encode(run("luatools-account.ps1", { action = action }))
end

-- Payload: { name = "signin" | "fix-<appid>" }; answers the job's last state, or { state = "none" }
-- tools the settings page can download into the data folder (backendpsdownload-tool.ps1, job "tool-<name>")
local DOWNLOADABLE = { goldberg = "goldberg", smokeapi = "smokeapi", steamless = "steamless" }

-- Payload: { tool = "goldberg" | "smokeapi" | "steamless" }; answers { success, started }, then poll LuaToolsJob "tool-<tool>"
function DownloadTool(payload)
    local request = decode(payload) or {}
    local tool = text(request.tool)
    if not DOWNLOADABLE[tool] then return json.encode({ success = false, error = "Unknown tool." }) end
    os.remove(fs.join(JOBS_DIR, "tool-" .. tool .. ".json"))
    local result = run("download-tool.ps1", { tool = tool })
    logger:info("Download " .. tool .. ": " .. (result.success and "started" or tostring(result.error)))
    return json.encode(result)
end

function LuaToolsJob(payload)
    local request = decode(payload) or {}
    local name = text(request.name)
    if not (name == "signin" or name:match("^fix%-%d+$") or DOWNLOADABLE[name:match("^tool%-(%a+)$") or ""]) then return json.encode({ state = "none" }) end
    local state = decode_json(read_file(fs.join(JOBS_DIR, name .. ".json")))
    return json.encode(state or { state = "none" })
end

-- Payload: { action = "list" | "install" | "revert", appid, folder, fixId, gameName, force, reapply }
function LuaToolsFixes(payload)
    local request = decode(payload)
    if not request then return json.encode({ success = false, error = "Invalid request." }) end
    local appid = tonumber(request.appid)
    if not appid or appid <= 0 or appid % 1 ~= 0 then return json.encode({ success = false, error = "Unknown app id." }) end
    local action = request.action
    if action ~= "list" and action ~= "install" and action ~= "revert" then return json.encode({ success = false, error = "Unknown action." }) end
    if action == "install" then os.remove(fs.join(JOBS_DIR, string.format("fix-%d.json", appid))) end
    local result = run("luatools-fixes.ps1", {
        action = action, appid = string.format("%d", appid), folder = text(request.folder), fixId = text(request.fixId),
        gameName = text(request.gameName), force = request.force == true, reapply = request.reapply == true,
    })
    if action ~= "list" then
        logger:info("lua.tools fix " .. action .. " " .. text(request.fixId) .. " for " .. tostring(appid) .. ": "
            .. (result.success and (result.started and "started" or "done") or tostring(result.error)))
    end
    return json.encode(result)
end

-- What a game update undid: Goldberg (main.lua's record), SmokeAPI and lua.tools fixes (after-update.ps1, read-only).
-- Payload: { appid, folder }. Answer: { success, goldberg, smoke, fixes: [{ fixId, changed }] }
function AfterUpdateCheck(payload)
    local request = decode(payload)
    if not request then return json.encode({ success = false, error = "Invalid request." }) end
    local _, goldberg_stale = goldberg_state(request.appid)
    local result = run("after-update.ps1", { folder = text(request.folder) })
    if not result.success then return json.encode(result) end
    result.goldberg = goldberg_stale
    return json.encode(result)
end

---------------------------------------------------------------------------------------------------- lifecycle ---

-- Older versions kept their data in the plugin folder. On start, whatever is still there is moved to DATA_DIR once
-- (os.rename on the same drive; robocopy / move when Steam is on another drive). Anything already in DATA_DIR wins:
-- the old copy is left where it is then.
local OLD_DATA = { "settings.json", "lua-tools-session.dat", "jobs", "dlc-only", "removed-lua", "goldberg", "smokeapi", "steamless" }

local function is_dir(path)
    if type(fs.is_directory) == "function" then
        local ok, yes = pcall(fs.is_directory, path)
        if ok then return yes == true end
    end
    local ok, entries = pcall(fs.list, path)
    return ok and type(entries) == "table" and next(entries) ~= nil
end

local function move_old_data()
    if DATA_DIR == PLUGIN_DIR then return end
    if not is_dir(DATA_DIR) then
        pcall(fs.create_directories, DATA_DIR)
        if not is_dir(DATA_DIR) then utils.exec('cmd /c mkdir "' .. DATA_DIR .. '"') end
    end
    for _, name in ipairs(OLD_DATA) do
        local old, new = fs.join(PLUGIN_DIR, name), fs.join(DATA_DIR, name)
        local dir = is_dir(old)
        if dir or exists(old) then
            if is_dir(new) or exists(new) then
                logger:warn(name .. " is in both the plugin folder and " .. DATA_DIR .. "; using the one in " .. DATA_DIR)
            else
                if not os.rename(old, new) then
                    if dir then
                        utils.exec('robocopy "' .. old .. '" "' .. new .. '" /E /MOVE /NFL /NDL /NJH /NJS /NP')
                    else
                        utils.exec('cmd /c move /Y "' .. old .. '" "' .. new .. '"')
                    end
                end
                if is_dir(new) or exists(new) then logger:info("Moved " .. name .. " to " .. DATA_DIR)
                else logger:warn("Could not move " .. name .. " to " .. DATA_DIR) end
            end
        end
    end
end

local function on_load()
    local ok, err = pcall(move_old_data)
    if not ok then logger:error("Moving the plugin's data to " .. DATA_DIR .. " failed: " .. tostring(err)) end
    logger:info("LuaTools Tools loaded (data: " .. DATA_DIR .. ")")
    millennium.ready()
end

local function on_frontend_loaded()
end

local function on_unload()
    logger:info("LuaTools Tools unloaded")
end

return {
    on_load = on_load,
    on_frontend_loaded = on_frontend_loaded,
    on_unload = on_unload
}
