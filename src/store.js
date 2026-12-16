// LuaTools Tools - store pages (runs inside store.steampowered.com pages as Millennium's webkit script).
// Steam shows its own "in your library / Play Now" box only for games you bought, so a game added through LuaTools
// still shows the purchase boxes. When LuaTools says the game is added, a box like Steam's owned one goes above them:
// an "IN LIBRARY" flag, "Added to your library with LuaTools", and a Play Now button that installs the game first if
// needed and then starts it (steam://run/<appid>).
//
// Detection, in order:
//  1. LuaTools' own store-page script sets window.__LuaToolsGameAdded = true once it has checked the game;
//  2. after ~3 s without that, ask the LuaTools plugin directly: Millennium.callServerMethod("luatools",
//     "HasLuaToolsForApp", { appid }) -> { success, exists }.
// If the LuaTools plugin isn't installed or enabled, neither answers and nothing is shown.
function startStore() {
  const match = location.hostname === "store.steampowered.com" && location.pathname.match(/^\/app\/(\d+)/);
  if (!match) return;
  const appid = Number(match[1]);
  const BOX_ID = "ltt-play-now";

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
    btn.href = "steam://run/" + appid; // installs first when the game isn't installed, then starts it
    const label = document.createElement("span");
    label.textContent = "Play Now";
    btn.appendChild(label);
    btnWrap.appendChild(btn);

    row.append(text, btnWrap);
    box.appendChild(row);
    purchase.parentNode.insertBefore(box, purchase);
  }

  // LuaTools loads after the page, so keep checking for a short while (every 0.5 s, up to ~20 s)
  let tries = 0;
  const timer = setInterval(() => {
    tries++;
    if (window.__LuaToolsGameAdded === true) insert();
    else if (tries >= 6) askLuaTools();
    if (document.getElementById(BOX_ID) || tries > 40) clearInterval(timer);
  }, 500);
}
