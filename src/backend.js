// LuaTools Tools - calls to the plugin's Lua backend (backend/main.lua), shared by the library code and the settings
// page. Every backend function takes one JSON string argument named payload and answers with a JSON string.
// pluginName comes from the wrapper build.mjs puts around the bundle.
async function callBackend(method, data) {
  let raw;
  try {
    raw = await Millennium.callServerMethod(pluginName, method, data === undefined ? {} : { payload: JSON.stringify(data) });
  } catch (e) {
    return { success: false, error: "The plugin's backend did not answer. Restart Steam if you just updated LuaTools Tools." };
  }
  try {
    const result = typeof raw === "string" ? JSON.parse(raw) : raw;
    if (result && typeof result === "object") return result;
  } catch (e) { /* falls through */ }
  return { success: false, error: "The plugin's backend sent an unreadable answer." };
}
