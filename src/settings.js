// LuaTools Tools - the plugin's settings page (Millennium settings > LuaTools Tools).
// Millennium shows the React element exports.default returns as "content"; this one is a single div that the code
// below fills with plain DOM (no JSX toolchain), in whatever window Millennium renders it.
//  - Goldberg identity: name, Steam ID, language, country and profile picture. gbe_fork keeps these globally in
//    %APPDATA%\GSE Saves\settings for every game using it, the same files SteaMidra's "GBE identity" edits.
//  - Goldberg options: used by APPLY GOLDBERG on a game's page (stored in the plugin's settings.json).
//  - Remove DRM automatically after a download: LuaTools games / all games / off (library.js watchDownloads).
//  - LuaTools collection: keep every LuaTools game in a Steam collection of your choice (library.js syncCollection).
//  - Which Goldberg and Steamless copies were found.

// Steam's API language codes (https://partner.steamgames.com/doc/store/localization/languages)
const GBE_LANGUAGES = [
  ["english", "English"], ["arabic", "Arabic"], ["bulgarian", "Bulgarian"], ["schinese", "Chinese (Simplified)"],
  ["tchinese", "Chinese (Traditional)"], ["czech", "Czech"], ["danish", "Danish"], ["dutch", "Dutch"],
  ["finnish", "Finnish"], ["french", "French"], ["german", "German"], ["greek", "Greek"], ["hungarian", "Hungarian"],
  ["indonesian", "Indonesian"], ["italian", "Italian"], ["japanese", "Japanese"], ["koreana", "Korean"],
  ["norwegian", "Norwegian"], ["polish", "Polish"], ["portuguese", "Portuguese"], ["brazilian", "Portuguese (Brazil)"],
  ["romanian", "Romanian"], ["russian", "Russian"], ["spanish", "Spanish (Spain)"], ["latam", "Spanish (Latin America)"],
  ["swedish", "Swedish"], ["thai", "Thai"], ["turkish", "Turkish"], ["ukrainian", "Ukrainian"], ["vietnamese", "Vietnamese"],
];

// small element builder: el(doc, "div.class", { attr / on* }, children...)
function el(doc, spec, props, ...children) {
  const [tag, ...classes] = spec.split(".");
  const node = doc.createElement(tag);
  if (classes.length) node.className = classes.join(" ");
  for (const [key, value] of Object.entries(props || {})) {
    if (key.startsWith("on")) node.addEventListener(key.slice(2), value);
    else if (key in node) node[key] = value;
    else node.setAttribute(key, value);
  }
  for (const child of children.flat()) if (child != null) node.append(child);
  return node;
}

function steamSelf() {
  const persona = window.g_FriendsUIApp?.FriendStore?.self?.persona;
  return {
    name: persona?.m_strPlayerName || "",
    avatar: persona?.avatar_url_full || "",
    steamid: window.App?.m_CurrentUser?.strSteamID || "",
  };
}

function mountSettings(root) {
  const doc = root.ownerDocument;
  let alive = true;
  const style = el(doc, "style", { textContent: SETTINGS_CSS });

  const status = el(doc, "span.ltt-s-status");
  const setStatus = (text, kind) => { status.textContent = text || ""; status.dataset.kind = kind || ""; };

  // identity
  const avatarImg = el(doc, "img.ltt-s-avatar", { alt: "" });
  const avatarStatus = el(doc, "span.ltt-s-status");
  const name = el(doc, "input.ltt-s-input", { type: "text", maxLength: 64, spellcheck: false });
  const steamid = el(doc, "input.ltt-s-input", { type: "text", maxLength: 17, spellcheck: false, placeholder: "7656119…" });
  const language = el(doc, "select.ltt-s-input", {}, GBE_LANGUAGES.map(([code, label]) => el(doc, "option", { value: code, textContent: label })));
  const country = el(doc, "input.ltt-s-input.ltt-s-short", { type: "text", maxLength: 2, spellcheck: false });

  // options
  const buildRegular = el(doc, "input", { type: "radio", name: "ltt-build", value: "regular" });
  const buildExperimental = el(doc, "input", { type: "radio", name: "ltt-build", value: "experimental" });
  const overlay = el(doc, "input", { type: "checkbox" });
  const unlockDlc = el(doc, "input", { type: "checkbox" });
  const achievements = el(doc, "input", { type: "checkbox" });
  const offline = el(doc, "input", { type: "checkbox" });
  const cloudOffNew = el(doc, "input", { type: "checkbox" });
  const cloudStatus = el(doc, "span.ltt-s-status");
  const cloudLeft = el(doc, "div.ltt-s-saves"); // the games left on, each with a box for its save folder
  const cloudButton = el(doc, "button.ltt-s-btn", { type: "button", textContent: "Turn off for my LuaTools games", onclick: cloudNow });
  // runs right away (no Save); library.js cloudOffExisting does the work
  async function cloudNow() {
    const say = (text, kind) => { cloudStatus.textContent = text; cloudStatus.dataset.kind = kind || ""; };
    cloudButton.disabled = true;
    say("Checking…");
    try {
      const r = await cloudOffExisting((done, total) => say(`Checking… ${done} of ${total}`));
      if (!r.total) { say("No LuaTools games found."); return; }
      const parts = [`Turned off for ${r.off}`];
      if (r.already) parts.push(`already off for ${r.already}`);
      if (r.copied) parts.push(`saves copied for ${r.copied}`);
      if (r.left.length) parts.push(`left on for ${r.left.length}`);
      say(parts.join(", ") + ".", "ok");
      showCloudLeft(r.left, r.moved);
    } catch (e) { say("Could not finish: " + (e?.message || e), "err"); } finally { cloudButton.disabled = false; }
  }
  // left: library.js cloudLeftOn / cloudOffExisting. A game whose saves are the reason (check) gets a box for its save folder;
  // others (running, no answer) are only named.
  // moved: games whose local folder had saves of its own or got Steam's, to say what was done with them.
  function showCloudLeft(left, moved = []) {
    cloudLeft.replaceChildren();
    if (moved.length) {
      cloudLeft.append(el(doc, "p.ltt-s-hint", { textContent: "Saves handled. Start these games and check your progress." }));
      moved.forEach(({ name: title, check }) => cloudLeft.append(el(doc, "div.ltt-s-save", {}, el(doc, "b", { textContent: title }), el(doc, "span.ltt-s-status", {
        textContent: `${check.kept ? "Kept the save already there, it is newer than Steam's" : check.copied ? `Copied ${check.copied} save file${check.copied === 1 ? "" : "s"} from Steam` : "The same save was already there"}: ${check.folder}${check.backup ? `. The older save is in ${check.backup}` : ""}`,
      }))));
    }
    if (!left.length) return;
    cloudLeft.append(el(doc, "p.ltt-s-hint", { textContent: "Steam Cloud is still on for these games. Paste the folder where the game saves without Steam Cloud and press Submit: the plugin copies the saves there and turns cloud off. %LOCALAPPDATA%, %APPDATA% and %USERPROFILE% work. pcgamingwiki.com lists the save folders of many games." }));
    left.forEach((game) => cloudLeft.append(cloudRow(game)));
  }
  function cloudRow(game) {
    const note = el(doc, "span.ltt-s-status", { textContent: "Left on: " + game.reason + "." });
    const say = (text, kind) => { note.textContent = text; note.dataset.kind = kind || ""; };
    const row = el(doc, "div.ltt-s-save", {}, el(doc, "b", { textContent: game.name }));
    if (!game.check) { row.append(note); return row; }
    const input = el(doc, "input.ltt-s-input", { type: "text", spellcheck: false, placeholder: "%LOCALAPPDATA%\\Game\\Saved\\SaveGames", value: game.check.folder || "", "aria-label": "Save folder of " + game.name });
    const choices = el(doc, "div.ltt-s-buttons");
    const submit = el(doc, "button.ltt-s-btn", { type: "button", textContent: "Submit", onclick: () => send() });
    const anyway = el(doc, "button.ltt-s-btn", { type: "button", textContent: "Turn off anyway", onclick: () => send("anyway") });
    const CHOICES = { create: [["create", "Create it and copy"]], names: [["copy", "Copy anyway"], ["keep", "Copy nothing, turn cloud off"]], conflict: [["keep", "Keep the save that's there"], ["steam", "Use Steam's save"]] };
    const question = (check) => ({
      create: "That folder doesn't exist. Check it for typos, or create it.",
      names: `This may be the wrong folder: it has files like "${check.example}", but this game's saves have names like "${check.expected}".`,
      conflict: `A different save is already there${check.localNewer ? ", and it is newer than Steam's" : ", older than Steam's"}. Which one should the game use?${check.localNewer ? "" : " A replaced save is backed up first."}`,
    })[check.ask];
    async function send(choice) {
      if (submit.disabled) return;
      const folder = input.value.trim();
      if (!folder && choice !== "anyway") { say("Paste the game's save folder first.", "err"); return; }
      submit.disabled = anyway.disabled = input.disabled = true;
      choices.replaceChildren();
      say("Working…");
      let done = false;
      try {
        const r = await cloudUseFolder(game.id, folder, choice);
        const check = r.check || {};
        done = r.result === "off" || r.result === "already";
        if (r.result === "already") say("Steam Cloud is already off for this game. Nothing was copied.");
        else if (done && choice === "anyway") say("Steam Cloud is off. No save was touched. Start the game: if your progress is missing, close it and turn cloud back on in its Properties.", "ok");
        else if (done) say(`Steam Cloud is off. ${r.copied ? `Copied ${r.copied} save file${r.copied === 1 ? "" : "s"}` : "Nothing had to be copied"}.${check.backup ? ` The old save is in ${check.backup}.` : ""} Start the game and check your progress; turning cloud back on in its Properties brings Steam's save back.`, "ok");
        else if (check.ask) {
          say(question(check), "err");
          choices.append(...CHOICES[check.ask].map(([value, label]) => el(doc, "button.ltt-s-btn", { type: "button", textContent: label, onclick: () => send(value) })));
        } else say("Not changed: " + (r.reason || "something went wrong"), "err");
      } catch (e) { say("Not changed: " + (e?.message || e), "err"); }
      if (!done) submit.disabled = anyway.disabled = input.disabled = false;
    }
    input.addEventListener("input", () => choices.replaceChildren()); // an answer is about the folder it was asked for
    input.addEventListener("keydown", (e) => { if (e.key === "Enter") send(); });
    row.append(el(doc, "div.ltt-s-buttons", {}, input, submit, anyway), note, choices);
    return row;
  }
  const hideAddedPopup = el(doc, "input", { type: "checkbox" });
  const syncOverlay = () => {
    overlay.disabled = !buildExperimental.checked;
    overlay.closest(".ltt-s-check")?.toggleAttribute("data-disabled", overlay.disabled);
  };
  buildRegular.addEventListener("change", syncOverlay);
  buildExperimental.addEventListener("change", syncOverlay);
  // remove DRM automatically when a download finishes (library.js watchDownloads)
  const autoDrm = Object.fromEntries(["luatools", "all", "off"].map((v) => [v, el(doc, "input", { type: "radio", name: "ltt-autodrm", value: v })]));
  // put back what a game update undid (library.js afterUpdate / reapplyUndone)
  const cardStyleInputs = Object.fromEntries(["outline", "pill"].map((v) => [v, el(doc, "input", { type: "radio", name: "ltt-cardstyle", value: v })]));
  const outlineWidthInput = el(doc, "input.ltt-s-input", { type: "number", min: "1", max: "6", step: "1", value: "3", style: "flex: none; width: 64px;" });
  const afterUpdate = Object.fromEntries(["auto", "ask", "off"].map((v) => [v, el(doc, "input", { type: "radio", name: "ltt-afterupdate", value: v })]));

  const tools = el(doc, "div.ltt-s-tools");

  // LuaTools collection (library.js syncCollection): off by default; an existing collection you fill by hand, or a new one
  const NEW_COLLECTION = "__new__";
  const collectionOn = el(doc, "input", { type: "checkbox" });
  const collectionSelect = el(doc, "select.ltt-s-input");
  const collectionName = el(doc, "input.ltt-s-input", { type: "text", maxLength: 64, spellcheck: false, value: "LuaTools" });
  const collectionNote = el(doc, "div.ltt-s-hint.ltt-s-note");
  let collectionArmed = ""; // collection id whose non-LuaTools games the next Save takes out
  const userCollections = () => (window.collectionStore?.userCollections || []).filter((col) =>
    !col.bIsDynamic && col.bAllowsDragAndDrop && col.id !== "favorite" && col.id !== "hidden" && !window.collectionStore.BIsSystemCollectionId?.(col.id));
  const outsiders = (col) => col.allApps.filter((a) => collectionAnswer(a) === false);
  function fillCollections(selected) {
    const list = userCollections().sort((a, b) => a.displayName.localeCompare(b.displayName));
    collectionSelect.replaceChildren(el(doc, "option", { value: NEW_COLLECTION, textContent: "New collection…" }),
      ...list.map((col) => el(doc, "option", { value: col.id, textContent: `${col.displayName} (${col.allApps.length})` })));
    collectionSelect.value = list.some((col) => col.id === selected) ? selected : NEW_COLLECTION;
    syncCollectionFields();
  }
  function syncCollectionFields() {
    const isNew = collectionSelect.value === NEW_COLLECTION;
    collectionName.closest(".ltt-s-field")?.toggleAttribute("hidden", !isNew);
    collectionSelect.disabled = collectionName.disabled = !collectionOn.checked;
    collectionArmed = "";
    const col = isNew ? null : window.collectionStore?.GetCollection?.(collectionSelect.value);
    const out = col ? outsiders(col).length : 0;
    const lt = luaToolsAppsInLibrary().length;
    collectionNote.dataset.kind = out && collectionOn.checked ? "err" : "";
    collectionNote.textContent = !collectionOn.checked ? "" : out
      ? `${out} game${out > 1 ? "s" : ""} in "${col.displayName}" ${out > 1 ? "aren't" : "isn't"} LuaTools games and will be taken out of it.`
      : `${lt} LuaTools game${lt === 1 ? "" : "s"} in your library will go in.`;
  }
  collectionOn.addEventListener("change", syncCollectionFields);
  collectionSelect.addEventListener("change", syncCollectionFields);

  // lua.tools account (backend LuaToolsAccount / LuaToolsJob "signin")
  const accountText = el(doc, "span.ltt-s-account-name", { textContent: "Checking…" });
  const accountStatus = el(doc, "span.ltt-s-status");
  const accountButton = el(doc, "button.ltt-s-btn", { type: "button", textContent: "Sign in with Discord", onclick: () => (signedIn ? signOut() : signIn()) });
  let signedIn = false;
  const setAccount = (r) => {
    signedIn = !!r?.signedIn;
    accountText.textContent = signedIn ? `Signed in as ${r.name || "(no name)"}` : "Not signed in";
    accountButton.textContent = signedIn ? "Sign out" : "Sign in with Discord";
    fixAccountChanged(signedIn); // library.js: open game pages enable/disable INSTALL right away
  };
  const setAccountStatus = (text, kind) => { accountStatus.textContent = text || ""; accountStatus.dataset.kind = kind || ""; };
  async function signIn() {
    accountButton.disabled = true;
    setAccountStatus("Finish signing in in your browser…");
    const r = await callBackend("LuaToolsAccount", { action: "signin" });
    if (!alive) return;
    if (!r.success) { accountButton.disabled = false; setAccountStatus(r.error || "Could not start the sign-in.", "err"); return; }
    for (let i = 0; i < 160 && alive; i++) { // 5 minutes and a bit
      await new Promise((res) => setTimeout(res, 2000));
      const job = await callBackend("LuaToolsJob", { name: "signin" });
      if (!alive) return;
      if (job.state === "done") { setAccount({ signedIn: true, name: job.name }); setAccountStatus("Signed in", "ok"); break; }
      if (job.state === "error") { setAccountStatus(job.error || "Sign-in failed.", "err"); break; }
    }
    accountButton.disabled = false;
  }
  async function signOut() {
    accountButton.disabled = true;
    const r = await callBackend("LuaToolsAccount", { action: "signout" });
    if (!alive) return;
    accountButton.disabled = false;
    setAccount(r);
    setAccountStatus(r.success ? "Signed out" : r.error, r.success ? "" : "err");
  }
  const saveButton = el(doc, "button.ltt-s-btn.ltt-s-primary", { type: "button", textContent: "Save", onclick: save });

  const field = (label, hint, ...control) => el(doc, "div.ltt-s-field",
    {}, el(doc, "div.ltt-s-label", {}, el(doc, "div", { textContent: label }), hint ? el(doc, "div.ltt-s-hint", { textContent: hint }) : null),
    el(doc, "div.ltt-s-control", {}, ...control));
  const check = (input, label, hint) => el(doc, "label.ltt-s-check", {}, input,
    el(doc, "span", {}, el(doc, "span", { textContent: label }), hint ? el(doc, "span.ltt-s-hint", { textContent: hint }) : null));
  const button = (text, onclick) => el(doc, "button.ltt-s-btn", { type: "button", textContent: text, onclick });

  root.replaceChildren(style, el(doc, "div.ltt-settings", {},
    el(doc, "section.ltt-s-section", {},
      el(doc, "h2", { textContent: "Goldberg identity" }),
      el(doc, "p.ltt-s-hint", { textContent: "Who you are in games that run with Goldberg (gbe_fork). It is shared by every such game, also the ones SteaMidra set up, and saved in %APPDATA%\\GSE Saves\\settings." }),
      el(doc, "div.ltt-s-avatar-row", {}, avatarImg,
        el(doc, "div.ltt-s-avatar-side", {},
          el(doc, "div.ltt-s-label", {}, el(doc, "div", { textContent: "Profile picture" }), el(doc, "div.ltt-s-hint", { textContent: "A .png or .jpg. Changes right away." })),
          el(doc, "div.ltt-s-buttons", {}, button("Choose image…", pickAvatar), button("Use my Steam picture", steamAvatar), avatarStatus))),
      field("Username", "The name other players and the game see.", name, button("Use my Steam name", () => { name.value = steamSelf().name || name.value; })),
      field("Steam ID", "Steam64 format. Keep the same one so your saves stay put.", steamid, button("Use my Steam ID", () => { steamid.value = steamSelf().steamid || steamid.value; })),
      field("Language", "The language games are told you use.", language),
      field("Country", "2-letter code, like US.", country)),
    el(doc, "section.ltt-s-section", {},
      el(doc, "h2", { textContent: "Goldberg options" }),
      el(doc, "p.ltt-s-hint", { textContent: "Used when you press APPLY GOLDBERG on a game's page. After changing them, remove and apply Goldberg again on games that already have it." }),
      el(doc, "div.ltt-s-checks", {},
        check(buildRegular, "Regular build", "The standard emulator. Works with the most games."),
        check(buildExperimental, "Experimental build", "Adds the in-game overlay. Only lets the game reach LAN addresses."),
        check(overlay, "In-game overlay (Shift+Tab)", "Achievement pop-ups and an overlay. Experimental build only, can crash some games."),
        check(unlockDlc, "Unlock all DLC", "Tell the game every DLC is owned."),
        check(achievements, "Achievements", "Copy the game's achievement list from Steam so they unlock in-game."),
        check(offline, "Offline mode", "No network at all, not even LAN."))),
    el(doc, "section.ltt-s-section", {},
      el(doc, "h2", { textContent: "Remove DRM automatically" }),
      el(doc, "p.ltt-s-hint", { textContent: "When Steam finishes installing or updating a game, run REMOVE DRM on it: every exe with SteamStub DRM is unpacked with Steamless and the original kept as .exe.bak. Games without SteamStub are left alone." }),
      el(doc, "div.ltt-s-checks", {},
        check(autoDrm.luatools, "LuaTools games", "Only games added with LuaTools."),
        check(autoDrm.all, "All games", "Every game Steam installs or updates, also ones you own."),
        check(autoDrm.off, "Off", "Only when you press REMOVE DRM on a game's page."))),
    el(doc, "section.ltt-s-section", {},
      el(doc, "h2", { textContent: "LuaTools games in the library" }),
      el(doc, "p.ltt-s-hint", { textContent: "How LuaTools games stand out on the library home cards and in Big Picture." }),
      el(doc, "div.ltt-s-checks", {},
        check(cardStyleInputs.outline, "Purple outline", "An outline around the card."),
        check(cardStyleInputs.pill, "LUATOOLS pill", "A small pill at the top of the card, like Steam's New to Library banner.")),
      el(doc, "label", { style: "display: flex; gap: 10px; align-items: center; margin-top: 12px;" }, outlineWidthInput, el(doc, "span", { textContent: "Outline thickness (1 to 6 px)" }))),
    el(doc, "section.ltt-s-section", {},
      el(doc, "h2", { textContent: "Steam Cloud" }),
      el(doc, "p.ltt-s-hint", { textContent: "LuaTools games have no Steam Cloud license, so Steam shows cloud sync errors on them. Most games save in a normal folder, where turning cloud off changes nothing. Some save only in Steam's own folder: the plugin looks for the game's local folder and copies the saves there, or leaves cloud on when it can't find it. If a different save is already there, the newer one is used and a replaced save is backed up." }),
      el(doc, "div.ltt-s-checks", {},
        check(cloudOffNew, "Turn off Steam Cloud for newly added games", "Once per game, a few seconds after it's added. You can turn it back on in the game's Properties.")),
      el(doc, "p.ltt-s-hint", { style: "margin-top: 12px;", textContent: "For the LuaTools games you already have, use the button. It starts right away, and the games it can't do are listed below it." }),
      el(doc, "div.ltt-s-buttons", {}, cloudButton, cloudStatus),
      cloudLeft),
    el(doc, "section.ltt-s-section", {},
      el(doc, "h2", { textContent: "Store pages" }),
      el(doc, "div.ltt-s-checks", {}, check(hideAddedPopup, "Hide LuaTools' \"Added Games\" popup", "The list of recently added games that LuaTools shows on the store after Steam restarts."))),
    el(doc, "section.ltt-s-section", {},
      el(doc, "h2", { textContent: "After a game update" }),
      el(doc, "p.ltt-s-hint", { textContent: "A game update puts the game's own files back, which undoes Goldberg, SmokeAPI and lua.tools fixes. The plugin checks when a download finishes, and on a game's page." }),
      el(doc, "div.ltt-s-checks", {},
        check(afterUpdate.auto, "Put them back automatically", "Right after the update, with the same settings as before. A notification says what was done."),
        check(afterUpdate.ask, "Ask first", "A notification, and REAPPLY on the game's page."),
        check(afterUpdate.off, "Off", "Don't check."))),
    el(doc, "section.ltt-s-section", {},
      el(doc, "h2", { textContent: "LuaTools collection" }),
      el(doc, "p.ltt-s-hint", { textContent: "Keep every game added with LuaTools in one Steam collection: the ones in your library now and the ones you add later. Games that aren't LuaTools games are kept out of it, so pick a collection just for these, or make a new one." }),
      el(doc, "div.ltt-s-checks", {}, check(collectionOn, "Put LuaTools games in a collection", "Off by default.")),
      field("Collection", "Collections you fill by hand. Dynamic ones (filters) can't be used.", collectionSelect),
      field("New collection's name", "Made when you save.", collectionName),
      collectionNote),
    el(doc, "section.ltt-s-section", {},
      el(doc, "h2", { textContent: "lua.tools account" }),
      el(doc, "p.ltt-s-hint", { textContent: "Lets the FIXES button on a game's page download online fixes and cracks from lua.tools. This is the plugin's own sign-in (with Discord, like the LuaTools app); the app's sign-in is not touched. It is stored encrypted for your Windows user." }),
      el(doc, "div.ltt-s-buttons.ltt-s-account", {}, accountText, accountButton, accountStatus)),
    el(doc, "section.ltt-s-section", {},
      el(doc, "h2", { textContent: "Tools found" }),
      tools),
    el(doc, "div.ltt-s-actions", {}, saveButton, status)));

  function showAvatar(url, tooBig) {
    avatarImg.src = url || "";
    avatarImg.toggleAttribute("data-empty", !url);
    if (tooBig) { avatarStatus.textContent = "Your picture is set, but too big to preview here"; avatarStatus.dataset.kind = ""; }
  }

  // each tool: where it was found, and a button that downloads the latest release into the plugin's data folder
  // (backend DownloadTool, progress through LuaToolsJob "tool-<name>"); the plugin's copy is used before any other
  const toolJobs = {}; // tool -> status line while a download runs or after it
  const fromPlugin = (path) => /[\\/]luatools-tools(-tools)?[\\/]/i.test(path || ""); // the plugin's own copy (data folder)
  function showTools(t, own) {
    const g = t?.goldberg, s = t?.steamless;
    const builds = g ? [g.regular && "regular", g.experimental && "experimental"].filter(Boolean).join(" + ") : "";
    const row = (key, label, found, details, missing) => {
      const mine = own?.[key];
      const status = toolJobs[key] || el(doc, "span.ltt-s-status");
      toolJobs[key] = status;
      const busy = status.dataset.busy === "1";
      const btn = el(doc, "button.ltt-s-btn.ltt-s-tool-btn", { type: "button", textContent: busy ? "Downloading…" : mine ? "Update" : "Download",
        disabled: busy, title: mine ? `Get the latest release again (this plugin has ${mine})` : "Download the latest release into the plugin's data folder (Steam\\millennium\\plugins\\luatools-tools-tools); it is then used before any other copy",
        onclick: () => downloadTool(key, label) });
      return el(doc, "div.ltt-s-tool", {},
        el(doc, "div.ltt-s-tool-head", {}, el(doc, "b", { textContent: label + ": " }), el(doc, "span", { textContent: found }), btn, status),
        details);
    };
    tools.replaceChildren(
      row("goldberg", "Goldberg (gbe_fork)", g ? `${g.version ? g.version.replace(/^release-/, "") + ", " : ""}${builds}, from ${g.name}` : "not found",
        g ? el(doc, "div.ltt-s-path", { textContent: g.dir }) : el(doc, "div.ltt-s-hint", { textContent: "Press Download, or open SteaMidra or LuaTools' SteamAutoCrack once so it downloads gbe_fork." })),
      row("steamless", "Steamless", s ? (own?.steamless && fromPlugin(s) ? `${own.steamless}, from this plugin` : "found") : "not found",
        s ? el(doc, "div.ltt-s-path", { textContent: s }) : el(doc, "div.ltt-s-hint", { textContent: "Press Download, or open LuaTools once so it downloads Steamless." })),
      row("smokeapi", "SmokeAPI (UNLOCK DLCS)", t?.smokeapi ? (own?.smokeapi && fromPlugin(t.smokeapi) ? `${own.smokeapi}, from this plugin` : "found") : "not found",
        t?.smokeapi ? el(doc, "div.ltt-s-path", { textContent: t.smokeapi }) : el(doc, "div.ltt-s-hint", { textContent: "Press Download, or install SteaMidra (it bundles SmokeAPI)." })));
  }

  async function refreshTools() {
    const r = await callBackend("GetSettings");
    if (alive && r.success) showTools(r.tools, r.downloaded);
  }

  async function downloadTool(key, label) {
    const status = toolJobs[key];
    const say = (text, kind, busy) => { status.textContent = text; status.dataset.kind = kind || ""; status.dataset.busy = busy ? "1" : ""; };
    say("Starting…", "", true);
    await refreshTools();
    const r = await callBackend("DownloadTool", { tool: key });
    if (!r.success) { say(r.error || "Could not start the download.", "err"); refreshTools(); return; }
    for (let i = 0; i < 1200 && alive; i++) { // 15 minutes
      await new Promise((res) => setTimeout(res, 750));
      const job = await callBackend("LuaToolsJob", { name: `tool-${key}` });
      if (job.state === "done") {
        say(job.upToDate ? `Already the latest (${job.version})` : `Downloaded ${job.version}`, "ok");
        break;
      }
      if (job.state === "error") { say(job.error || "The download failed.", "err"); break; }
      say(job.step === "Downloading" && job.total > 0
        ? `Downloading ${(job.bytes / 1048576).toFixed(1)} / ${(job.total / 1048576).toFixed(1)} MB`
        : `${job.step || "Starting"}…`, "", true);
    }
    if (status.dataset.busy === "1") say("Still running in the background; reopen this page later.", "");
    refreshTools();
  }

  async function load() {
    setStatus("Loading…");
    const r = await callBackend("GetSettings");
    if (!alive) return;
    if (!r.success) { setStatus(r.error || "Could not load the settings.", "err"); return; }
    cloudLeftOn().then((left) => { if (alive && !cloudButton.disabled) showCloudLeft(left); }).catch(() => {});
    const id = r.identity || {};
    name.value = id.name || "";
    steamid.value = id.steamid || "";
    language.value = GBE_LANGUAGES.some(([code]) => code === id.language) ? id.language : "english";
    country.value = id.country || "US";
    showAvatar(id.avatar, id.avatarTooBig);
    const o = r.options || {};
    (o.build === "experimental" ? buildExperimental : buildRegular).checked = true;
    overlay.checked = !!o.overlay;
    unlockDlc.checked = o.unlockDlc !== false;
    achievements.checked = o.achievements !== false;
    offline.checked = !!o.offline;
    cloudOffNew.checked = !!o.cloudOffNew;
    hideAddedPopup.checked = !!o.hideAddedPopup;
    (autoDrm[o.autoDrm] || autoDrm.luatools).checked = true;
    (afterUpdate[o.afterUpdate] || afterUpdate.ask).checked = true;
    (cardStyleInputs[o.cardStyle] || cardStyleInputs.outline).checked = true;
    outlineWidthInput.value = String(o.outlineWidth || 3);
    collectionOn.checked = !!o.collection;
    fillCollections(o.collectionId || "");
    syncOverlay();
    showTools(r.tools, r.downloaded);
    setStatus("");
  }

  async function save() {
    // the collection first: a new one is made now, an existing one with other games in it needs a second Save
    let collectionId = collectionSelect.value === NEW_COLLECTION ? "" : collectionSelect.value;
    if (collectionOn.checked) {
      const store = window.collectionStore;
      if (!collectionId) {
        const title = collectionName.value.trim();
        if (!title) { setStatus("Enter a name for the new collection.", "err"); return; }
        if (store?.GetUserCollectionsByName?.(title)?.length || store?.BIsSystemCollectionName?.(title)) {
          setStatus(`There already is a collection called "${title}": pick it in the list or use another name.`, "err"); return;
        }
        try {
          const made = store.NewUnsavedCollection(title, undefined, luaToolsAppsInLibrary());
          await made.Save();
          collectionId = made.id;
          fillCollections(collectionId);
        } catch (e) {
          setStatus(`Could not make the collection: ${e?.message || e}`, "err"); return;
        }
      } else {
        const col = store?.GetCollection?.(collectionId);
        const out = col ? outsiders(col).length : 0;
        if (out && collectionArmed !== collectionId) {
          collectionArmed = collectionId;
          setStatus(`Click Save again to take the ${out} non-LuaTools game${out > 1 ? "s" : ""} out of "${col.displayName}".`, "err");
          return;
        }
      }
    }
    collectionArmed = "";
    saveButton.disabled = true;
    setStatus("Saving…");
    const r = await callBackend("SaveSettings", {
      identity: { name: name.value.trim(), steamid: steamid.value.trim(), language: language.value, country: country.value.trim() },
      options: { build: buildExperimental.checked ? "experimental" : "regular", overlay: overlay.checked, unlockDlc: unlockDlc.checked, achievements: achievements.checked, offline: offline.checked, cloudOffNew: cloudOffNew.checked, hideAddedPopup: hideAddedPopup.checked,
        autoDrm: Object.keys(autoDrm).find((v) => autoDrm[v].checked) || "luatools",
        afterUpdate: Object.keys(afterUpdate).find((v) => afterUpdate[v].checked) || "ask",
        cardStyle: cardStyleInputs.pill.checked ? "pill" : "outline", outlineWidth: Math.max(1, Math.min(6, Math.round(Number(outlineWidthInput.value) || 3))),
        collection: collectionOn.checked && !!collectionId, collectionId },
    });
    // first the answer, so a problem while applying the options can't leave the page on "Saving..."
    if (alive) {
      saveButton.disabled = false;
      setStatus(r.success ? "Saved" : r.error || "Saving failed.", r.success ? "ok" : "err");
    }
    if (r.success) {
      setCollectionOptions({ collection: collectionOn.checked && !!collectionId, collectionId, cloudOffNew: cloudOffNew.checked, // library.js: sync now
        afterUpdate: Object.keys(afterUpdate).find((v) => afterUpdate[v].checked) || "ask",
        cardStyle: cardStyleInputs.pill.checked ? "pill" : "outline", outlineWidth: Math.max(1, Math.min(6, Math.round(Number(outlineWidthInput.value) || 3))) });
      if (collectionOn.checked) setTimeout(() => alive && fillCollections(collectionId), 1500); // counts after the sync
    }
  }

  async function changeAvatar(method, data, waiting) {
    avatarStatus.textContent = waiting;
    avatarStatus.dataset.kind = "";
    const r = await callBackend(method, data);
    if (!alive) return;
    if (r.cancelled) { avatarStatus.textContent = ""; return; }
    if (!r.success) { avatarStatus.textContent = r.error || "That did not work."; avatarStatus.dataset.kind = "err"; return; }
    const fresh = await callBackend("GetSettings");
    if (!alive) return;
    showAvatar(fresh.identity?.avatar);
    avatarStatus.textContent = fresh.identity?.avatarTooBig ? "Profile picture changed (too big to preview here)" : "Profile picture changed";
    avatarStatus.dataset.kind = "ok";
  }
  function pickAvatar() { changeAvatar("PickAvatar", undefined, "Pick an image in the window that opened"); }
  function steamAvatar() {
    const url = steamSelf().avatar;
    if (!url) { avatarStatus.textContent = "Steam has no profile picture for you yet."; avatarStatus.dataset.kind = "err"; return; }
    changeAvatar("UseSteamAvatar", { url }, "Downloading your Steam picture…");
  }

  load();
  callBackend("LuaToolsAccount", { action: "status" }).then((r) => { if (alive) setAccount(r); });
  return () => { alive = false; };
}

function SettingsPanel() {
  const React = window.SP_REACT;
  const ref = React.useRef(null);
  React.useEffect(() => (ref.current ? mountSettings(ref.current) : undefined), []);
  return React.createElement("div", { ref, className: "ltt-settings-root" });
}

function settingsPanel() {
  const React = window.SP_REACT;
  const Icon = window.MILLENNIUM_API?.IconsModule?.Settings;
  return {
    title: "LuaTools Tools",
    icon: Icon ? React.createElement(Icon, null) : React.createElement("span", null, "LT"),
    content: React.createElement(SettingsPanel, null),
  };
}
