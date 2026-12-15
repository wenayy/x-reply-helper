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
  } else if (d.xh === "draft") {
    const r = await chrome.runtime.sendMessage({ type: "draft", post: d.post });
    window.postMessage({ xh: "draft-result", rid: d.rid, ...r }, "*");
  } else if (d.xh === "classify") {
    const r = await chrome.runtime.sendMessage({ type: "classify", posts: d.posts });
    window.postMessage({ xh: "classify-result", rid: d.rid, ...r }, "*");
  }
});
