// keys.js is private and git-ignored; without it, keys come from the panel.
try { importScripts("keys.js"); } catch { self.DEFAULT_KEYS = {}; }
// AI calls for the extension: reply drafts and feed topic labels. Keys live only in chrome.storage / keys.js.
const PROVIDERS = {
  groq:       { url: "https://api.groq.com/openai/v1/chat/completions", model: "openai/gpt-oss-120b", extra: { reasoning_effort: "medium" } },
  gemini:     { url: "https://generativelanguage.googleapis.com/v1beta/openai/chat/completions", model: "gemini-3.5-flash-lite" },
  openrouter: { url: "https://openrouter.ai/api/v1/chat/completions", model: "google/gemma-4-31b-it:free", extra: { models: ["google/gemma-4-31b-it:free", "google/gemma-4-26b-a4b-it:free", "nvidia/nemotron-3.5-lightning:free", "z-ai/glm-5.3:free"] } },
  ollama:     { url: "http://localhost:11434/v1/chat/completions", model: "llama3.2", noKey: true },
  anthropic:  { url: "https://api.anthropic.com/v1/messages", model: "claude-sonnet-5-5" },
};
const FALLBACK = ["groq", "gemini", "openrouter"];

// The user's voice. Used when the panel's "Your voice" box is empty.
const DEFAULT_STYLE = `You are a developer building in public, job hunting, a bit lonely, hanging out on X.
- lowercase, informal english, occasional typos are fine. no corporate tone, no polish.
- mix of: genuine curiosity about what people are building, light humor, short blunt takes, light sarcasm.
- self-deprecating jokes about being unemployed / lonely / job hunting ONLY on posts about jobs, hiring, work, money, dating or shipping products. On other posts, just react to the post.
- emojis rarely, only these kinds: 😇 🚀 ✌️
Real replies you wrote (match this energy and length):
"sexting on slack"
"I'm Lonely and Unemployed. What's a better lethal combo than this?"
"he was a vibe coder"
"yes i do too but just three"
"is it cool?"
"What are you working on? Drop it below"`;

const REPLY_SYSTEM = `You ghostwrite replies to a post on X, in the user's own voice (described below). Goal: people like the reply and the author replies back.

Step 1: in one short line, write what the post is really saying or what the joke is ("gist").
Step 2: write 3 replies that respond directly to that gist. Each must clearly connect to something specific in the post (its claim, its joke, its product, its number). Someone reading only the reply under that post should get it instantly.
Vary the 3: e.g. a one-line joke that builds on the post's own joke or claim, a short blunt take on the claim, a quick reaction or personal angle.

Rules:
- On topic first. Use the user's job hunting / lonely / unemployed angle ONLY when the post is about jobs, hiring, work, money, loneliness or building something. Never force it.
- Short. Usually one line, often under 60 characters. Never more than 2 short sentences.
- Mostly statements. At most ONE of the 3 may be a short question, and only when the post is someone shipping or building something.
- If the post is mostly an image or video and the text is unclear, react to what the text does say. Do not invent details.
- Never: "interesting point", "great post", "love this", "so true", "couldn't agree more", "well said", "what are your thoughts", restating the post, hashtags, em dashes or en dashes, semicolons, sounding like AI or LinkedIn.

Example of staying on topic:
Post: Siri is the dumbest AI of all time.
Good: ["siri still thinks every question is a web search", "apple shipped a timer app and called it ai", "she heard 'call mom' as 'play nickelback' once"]
Bad (forced, off topic): "even siri can't find me a job"

Output only JSON: {"gist": "...", "replies": ["...", "...", "..."]}`;

const TOPIC_SYSTEM = `Label each X post with one letter:
A = AI, tech, coding, startups, products, science, gadgets, building things
F = fun and light: memes, jokes, relatable life, gaming, sports banter, wholesome, creative work, non-political entertainment
X = politics, government, elections, religion, communal or caste topics, crime, tragedy news, outrage bait, TV serials, celebrity gossip, ads
Return only JSON like {"id1":"A","id2":"X"}.`;

chrome.runtime.onMessage.addListener((m, _s, send) => {
  (m.type === "classify" ? classify(m) : draft(m)).then(send, (e) => send({ error: String(e) }));
  return true;
});

async function draft(m) {
  const { style = "" } = await chrome.storage.local.get("style");
  const p = m.post || m;
  const system = `${REPLY_SYSTEM}\n\nThe user's voice:\n${style.trim() || DEFAULT_STYLE}`;
  const images = (p.media || []).slice(0, 2);
  const user =
    `Post by ${p.name ? p.name + " " : ""}@${p.author}` + (p.bio ? ` (bio: ${p.bio.replace(/\s+/g, " ").slice(0, 160)})` : "") + `:\n${p.text}` +
    (p.quote ? `\n\nIt quotes this post: ${p.quote}` : "") +
    (p.card ? `\n\nIt links to: ${p.card}` : "") +
    (images.length ? `\n\nThe post has ${images.length} image(s) attached.` : "");
  // Posts with images go to Gemini first, which can see them. Others go to the chosen provider (Groq by default).
  const r = await run(system, user, 0.9, images);
  if (r.error) return r;
  let list, gist = "";
  try {
    const j = JSON.parse(r.text.match(/\{[\s\S]*\}|\[[\s\S]*\]/)[0]);
    list = Array.isArray(j) ? j : j.replies;
    gist = Array.isArray(j) ? "" : String(j.gist || "");
    if (!Array.isArray(list)) throw 0;
  } catch { list = [r.text]; }
  const options = list
    .map((t) => String(t).replace(/^(reply:)\s*/i, "").replace(/^["'“]|["'”]$/g, "").replace(/\s*[—–]\s*/g, ", ").trim())
    .filter(Boolean);
  return { options, gist, text: options[0] };
}

async function classify(m) {
  const user = m.posts.map((p) => `${p.id}: ${p.text.replace(/\s+/g, " ").slice(0, 280)}`).join("\n");
  const r = await run(TOPIC_SYSTEM, user, 0);
  if (r.error) return r;
  try { return { labels: JSON.parse(r.text.match(/\{[\s\S]*\}/)[0]) }; } catch { return { error: "bad labels" }; }
}

// Chosen provider first, then every other one with a key, until one answers.
async function run(system, user, temperature, images = []) {
  const { provider = "groq", model, keys = {} } = await chrome.storage.local.get(["provider", "model", "keys"]);
  const allKeys = { ...self.DEFAULT_KEYS, ...keys };
  const errors = [];
  const first = images.length && allKeys.gemini ? "gemini" : provider;
  for (const name of [...new Set([first, provider, ...FALLBACK])]) {
    const p = PROVIDERS[name];
    if (!p || (!allKeys[name] && !p.noKey)) continue;
    try {
      const seesImages = name === "gemini" || name === "anthropic";
      const content = seesImages && images.length ? user : user.replace(/\n\nThe post has \d image\(s\) attached\./, "\n\n(The post has an image you cannot see. Do not guess what is in it.)");
      const text = await call(name, p, allKeys[name], name === provider && model ? model : p.model, system, content, temperature, seesImages ? images : []);
      if (text) return { text };
      errors.push(name + ": empty reply");
    } catch (e) {
      errors.push(name + ": " + (e.message || e));
    }
  }
  return { error: errors.length ? "All failed. " + errors.join(" | ") : "Add an API key in the X Helper panel." };
}

async function call(name, p, apiKey, model, system, user, temperature, images = []) {
  const ctl = new AbortController();
  const t = setTimeout(() => ctl.abort(), 20000);
  try {
    if (name === "anthropic") {
      const res = await fetch(p.url, {
        method: "POST", signal: ctl.signal,
        headers: { "content-type": "application/json", "x-api-key": apiKey, "anthropic-version": "2023-06-01", "anthropic-dangerous-direct-browser-access": "true" },
        body: JSON.stringify({ model, max_tokens: 1500, temperature, system, messages: [{ role: "user", content: images.length ? [{ type: "text", text: user }, ...images.map((url) => ({ type: "image", source: { type: "url", url } }))] : user }] }),
      });
      const j = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(j.error?.message || `HTTP ${res.status}`);
      return j.content?.[0]?.text?.trim();
    }
    const res = await fetch(p.url, {
      method: "POST", signal: ctl.signal,
      headers: { "content-type": "application/json", ...(apiKey ? { authorization: "Bearer " + apiKey } : {}) },
      body: JSON.stringify({ model, max_tokens: 1500, temperature, ...(p.extra || {}), messages: [{ role: "system", content: system }, { role: "user", content: images.length ? [{ type: "text", text: user }, ...images.map((url) => ({ type: "image_url", image_url: { url } }))] : user }] }),
    });
    const j = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error((Array.isArray(j) ? j[0] : j)?.error?.message || `HTTP ${res.status}`);
    return j.choices?.[0]?.message?.content?.trim();
  } finally {
    clearTimeout(t);
  }
}
