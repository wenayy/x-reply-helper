// Isolated-world relay between the page script and the extension (key storage + AI calls).
window.addEventListener("message", async (e) => {
  const d = e.data;
  if (e.source !== window || !d || typeof d.xh !== "string") return;
  if (d.xh === "save") {
    const o = { style: String(d.style || ""), provider: String(d.provider || "groq"), model: String(d.model || "") };
    if (d.apiKey) {
      const { keys = {} } = await chrome.storage.local.get("keys");
      o.keys = { ...keys, [o.provider]: String(d.apiKey) };
    }
    chrome.storage.local.set(o);
  } else if (d.xh === "draft" || d.xh === "classify") {
    // Always answer the page, or its button waits forever. After the extension is reloaded,
    // this old copy of the script is cut off ("Extension context invalidated") until the tab reloads.
    let r;
    try {
      r = await chrome.runtime.sendMessage(d.xh === "draft" ? { type: "draft", post: d.post } : { type: "classify", posts: d.posts });
      if (!r) r = { error: "No answer from the extension. Try again." };
    } catch (err) {
      r = { error: /context invalidated/i.test(err?.message) ? "Extension was updated. Reload this page (Cmd+R)." : "Draft failed: " + (err?.message || err) };
    }
    window.postMessage({ xh: d.xh + "-result", rid: d.rid, ...r }, "*");
  }
});
