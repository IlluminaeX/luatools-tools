// LuaTools Tools - calls to the plugin's Lua backend (backend/main.lua), shared by the library code and the settings
// page. Every backend function takes one JSON string argument named payload and answers with a JSON string.
// pluginName comes from the wrapper build.mjs puts around the bundle.
// Millennium's Lua json.encode writes an empty array as {}: turn every empty plain object back into [] so the
// frontend can spread or loop over lists (an empty "warnings" once left APPLY GOLDBERG stuck on "APPLYING...").
function fixEmptyLists(value) {
  if (Array.isArray(value)) return value.map(fixEmptyLists);
  if (value && typeof value === "object") {
    const keys = Object.keys(value);
    if (!keys.length) return [];
    for (const k of keys) value[k] = fixEmptyLists(value[k]);
  }
  return value;
}

async function callBackend(method, data) {
  let raw;
  try {
    raw = await Millennium.callServerMethod(pluginName, method, data === undefined ? {} : { payload: JSON.stringify(data) });
  } catch (e) {
    return { success: false, error: "The plugin's backend did not answer. Restart Steam if you just updated LuaTools Tools." };
  }
  try {
    const result = typeof raw === "string" ? JSON.parse(raw) : raw;
    if (result && typeof result === "object") return fixEmptyLists(result);
  } catch (e) { /* falls through */ }
  return { success: false, error: "The plugin's backend sent an unreadable answer." };
}
