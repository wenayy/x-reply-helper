// Runs in X's page context: reads the data X already loads for your feed (no extra requests),
// filters the feed, shows badges, and drafts replies (you press Post yourself).
(() => {
  const read = (k, d) => { try { return JSON.parse(localStorage.getItem(k)) ?? d; } catch { return d; } };
  const S = { on: true, age: 120, stop: 2, who: "all", sizes: ["c", "d"], ...read("xh_settings", {}) };
  if (!Array.isArray(S.sizes)) S.sizes = ["c", "d"];
  const today = () => new Date().toDateString();
  let R = read("xh_replies", {});
  if (R.date !== today()) R = { date: today(), users: {} };
  const save = () => { localStorage.setItem("xh_settings", JSON.stringify(S)); localStorage.setItem("xh_replies", JSON.stringify(R)); };

  const tweets = new Map(); // tweet id -> info
  const repliesToday = (sn) => (R.users[sn] || []).length;

  // Engagement counts sit in "legacy" (old shape) or a counts-like object (2026 shape); look only in this post, not quoted ones.
  function count(o, key) {
    for (const v of [o.legacy, o.counts, o.details, o.engagement_counts, o]) if (v && typeof v[key] === "number") return v[key];
    for (const v of Object.values(o)) if (v && typeof v === "object" && !v.rest_id && typeof v[key] === "number") return v[key];
    return null; // unknown: filters let it through
  }

  // Older REST feed (/i/api/1.1/...timeline.json): posts and users sit in globalObjects.
  function ingestRest(g) {
    for (const [id, t] of Object.entries(g.tweets || {})) {
      const u = g.users?.[t.user_id_str] || {}, prev = tweets.get(id) || {};
      tweets.set(id, {
        ...prev,
        sn: u.screen_name || prev.sn,
        followers: u.followers_count ?? prev.followers ?? 0,
        following: !!(u.following ?? prev.following),
        followedBy: !!(u.followed_by ?? prev.followedBy),
        created: Date.parse(t.created_at) || prev.created || Date.now(),
        text: t.full_text || t.text || prev.text || "",
        views: Math.max(+(t.ext_views?.count || 0), prev.views || 0),
        replies: t.reply_count ?? prev.replies ?? null,
        name: u.name || prev.name || "",
        bio: u.description || prev.bio || "",
        media: prev.media || (t.extended_entities?.media || []).map((m) => m.media_url_https).filter(Boolean).slice(0, 2),
        card: prev.card || "", quote: prev.quote || "",
      });
    }
  }

  function ingest(o) {
    if (!o || typeof o !== "object") return;
    if (o.globalObjects) ingestRest(o.globalObjects);
    // Reads both X's 2026 data shape (details / relationship_counts) and the older legacy shape.
    if (o.__typename === "Tweet" && o.rest_id && o.core?.user_results?.result) {
      const u = o.core.user_results.result, rp = u.relationship_perspectives || {}, L = o.legacy || {}, d = o.details || {};
      const prev = tweets.get(o.rest_id) || {};
      // Stripped copy (no text, no time): ignore it if we already have this post.
      if (!d.created_at_ms && !L.created_at && prev.sn) { for (const v of Object.values(o)) ingest(v); return; }
      const next = {
        sn: u.core?.screen_name || u.legacy?.screen_name,
        followers: u.relationship_counts?.followers ?? u.legacy?.followers_count ?? 0,
        following: !!(rp.following ?? u.legacy?.following),
        followedBy: !!(rp.followed_by ?? u.legacy?.followed_by),
        created: d.created_at_ms || Date.parse(L.created_at) || Date.now(),
        text: o.note_tweet?.note_tweet_results?.result?.text || d.full_text || L.full_text || "",
        views: +(o.views?.count || 0),
        replies: count(o, "reply_count"),
        name: u.core?.name || u.legacy?.name || "",
        bio: u.profile_bio?.description || u.legacy?.description || "",
        media: (JSON.stringify(o.media_entities2 || o.legacy?.extended_entities || "").match(/https:\/\/pbs\.twimg\.com\/[^"]+?\.(?:jpg|png|webp)|https:\/\/pbs\.twimg\.com\/[a-z_]*thumb[^"]+/g) || []).filter((x, i, a) => a.indexOf(x) === i).slice(0, 2),
        card: (JSON.stringify(o.card || "").match(/"key":"title","value":\{"string_value":"([^"]+)"/) || [])[1] || "",
        quote: (() => { const q = o.quoted_status_result?.result; const t = q?.tweet || q; return t?.details?.full_text || t?.legacy?.full_text || ""; })(),
      };
      // X sends the same post in several shapes (feed, hover cards…); some lack text. Never let an empty copy wipe a full one.
      for (const k of ["text", "quote", "card", "bio", "name"]) if (!next[k] && prev[k]) next[k] = prev[k];
      if (!next.media.length && prev.media?.length) next.media = prev.media;
      next.views = Math.max(next.views, prev.views || 0);
      if (next.replies == null) next.replies = prev.replies ?? null;
      tweets.set(o.rest_id, next);
    }
    for (const v of Object.values(o)) ingest(v);
  }

  // Feed filtering happens on the data, before X renders it: failing posts are removed from the
  // timeline response, so X's virtualized list never reserves space for them (no gaps, no dimming).
  const TIMELINES = /\/(HomeTimeline|HomeLatestTimeline|SearchTimeline|ListLatestTweetsTimeline|GenericTimelineById)\b|\/timeline[^/]*\.json/;
  const isApi = (url) => /\/graphql\/|\/i\/api\/|api\.x\.com/.test(url);
  let removedTotal = 0;

  const entryKey = (e) => e.entryId || e.entry_id || "";
  const entryTweetId = (e) =>
    firstTweet(e.content)?.rest_id || e.content?.item?.content?.tweet?.id || entryKey(e).match(/^tweet-(\d+)$/)?.[1];
  function firstTweet(o) {
    if (!o || typeof o !== "object") return null;
    if (o.__typename === "Tweet" && o.rest_id) return o;
    for (const v of Object.values(o)) { const t = firstTweet(v); if (t) return t; }
    return null;
  }
  // Views per minute since posting: how fast a post is taking off.
  const speed = (i) => i.views / Math.max(5, (Date.now() - i.created) / 60000);
  const isRising = (i) => speed(i) >= Math.max(20, i.followers / 200);

  // Topic labels (A = AI/tech, F = fun, X = politics/TV/etc.), from one AI call per feed batch.
  const topics = new Map();
  const asks = new Map();
  function classify(posts) {
    return new Promise((resolve) => {
      const rid = Math.random().toString(36).slice(2);
      const done = (labels) => { asks.delete(rid); resolve(labels || {}); };
      asks.set(rid, done);
      setTimeout(() => asks.has(rid) && done({}), 8000); // never hold the feed longer than this
      window.postMessage({ xh: "classify", rid, posts }, "*");
    });
  }
  async function labelBatch(j) {
    const ids = new Set();
    (function walk(o) { if (!o || typeof o !== "object") return; if (o.__typename === "Tweet" && o.rest_id) ids.add(o.rest_id); for (const v of Object.values(o)) walk(v); })(j);
    const posts = [...ids].filter((id) => !topics.has(id) && tweets.has(id) && !reasonBasic(tweets.get(id)))
      .map((id) => ({ id, text: tweets.get(id).text + (tweets.get(id).quote ? " / quoting: " + tweets.get(id).quote : "") }));
    if (!posts.length) return;
    const labels = await classify(posts);
    for (const [id, l] of Object.entries(labels)) topics.set(id, String(l).toUpperCase()[0]);
  }

  function filterEntries(o) {
    if (!o || typeof o !== "object") return;
    for (const [k, v] of Object.entries(o)) {
      if (k === "entries" && Array.isArray(v)) {
        o[k] = v.filter((e) => {
          if (/^cursor-/.test(entryKey(e))) return true;
          const id = entryTweetId(e), info = id && tweets.get(id);
          if (info && reason(info, id)) { removedTotal++; return false; }
          return true;
        });
        if (S.sort === "rising") sortRising(o, k);
      } else filterEntries(v);
    }
  }

  // Reorder posts in a batch fastest-rising first; reuse the batch's own sort_index values so X keeps the order.
  function sortRising(o, k) {
    const list = o[k], key = (e) => ("sort_index" in e ? "sort_index" : "sortIndex");
    const posts = list.filter((e) => !/^cursor-/.test(entryKey(e)) && tweets.get(entryTweetId(e)));
    if (posts.length < 2 || !posts.every((e) => /^\d+$/.test(String(e[key(e)])))) return;
    const slots = posts.map((e) => e[key(e)]).sort((a, b) => (BigInt(b) > BigInt(a) ? 1 : -1));
    posts.sort((a, b) => speed(tweets.get(entryTweetId(b))) - speed(tweets.get(entryTweetId(a))));
    posts.forEach((e, i) => (e[key(e)] = slots[i]));
    let p = 0;
    o[k] = list.map((e) => (posts.includes(e) ? posts[p++] : e));
  }

  const of = window.fetch;
  window.fetch = async function (input) {
    const url = typeof input === "string" ? input : input.url;
    const init = arguments[1];
    const res = await of.apply(this, arguments);
    try {
      if (!isApi(url)) return res;
      if (url.includes("/CreateTweet")) { if (res.ok) onPost(init?.body); return res; }
      if (!res.ok || !/json/.test(res.headers.get("content-type") || "")) return res;
      const j = await res.clone().json();
      ingest(j);
      schedule();
      if (S.on && TIMELINES.test(url)) {
        if (S.topic !== "all") await labelBatch(j);
        filterEntries(j);
        renderCount();
        return new Response(JSON.stringify(j), { status: res.status, statusText: res.statusText, headers: res.headers });
      }
    } catch {}
    return res;
  };

  // X also loads data with XMLHttpRequest. Timelines get filtered there too: the response getters
  // on this request return the filtered copy, whichever listener X reads it from.
  const XO = XMLHttpRequest.prototype.open, XS = XMLHttpRequest.prototype.send;
  const P = XMLHttpRequest.prototype;
  const getText = Object.getOwnPropertyDescriptor(P, "responseText").get, getResp = Object.getOwnPropertyDescriptor(P, "response").get;
  P.open = function (m, url) { this._xhUrl = String(url); return XO.apply(this, arguments); };
  P.send = function (body) {
    const url = this._xhUrl || "", xhr = this;
    if (isApi(url)) {
      if (url.includes("/CreateTweet")) xhr.addEventListener("load", () => xhr.status < 300 && onPost(body));
      else {
        let done; // filtered result, computed once when the response is complete
        const result = () => {
          if (done !== undefined || xhr.readyState !== 4) return done;
          done = null;
          try {
            if (xhr.status >= 300) return done;
            const rt = xhr.responseType;
            const j = rt === "json" ? getResp.call(xhr) : rt === "" || rt === "text" ? JSON.parse(getText.call(xhr)) : null;
            if (!j) return done;
            ingest(j); schedule();
            if (S.on && TIMELINES.test(url)) {
              if (S.topic !== "all") labelBatch(j); // async: labels apply from the next batch on
              filterEntries(j); renderCount();
              done = j;
            }
          } catch {}
          return done;
        };
        Object.defineProperty(xhr, "responseText", { get() { const j = result(); return j ? JSON.stringify(j) : getText.call(xhr); } });
        Object.defineProperty(xhr, "response", {
          get() { const j = result(); return !j ? getResp.call(xhr) : xhr.responseType === "json" ? j : JSON.stringify(j); },
        });
        xhr.addEventListener("load", result);
      }
    }
    return XS.apply(this, arguments);
  };

  function onPost(body) {
    const id = JSON.parse(typeof body === "string" ? body : "{}")?.variables?.reply?.in_reply_to_tweet_id;
    const sn = tweets.get(id)?.sn;
    if (!sn) return;
    const list = (R.users[sn] ||= []);
    if (!list.includes(id)) list.push(id);
    save(); schedule(); renderCount();
  }

  const fmt = (n) => (n >= 1e6 ? (n / 1e6).toFixed(1) + "M" : n >= 1e3 ? (n / 1e3).toFixed(1) + "K" : String(n));
  // X's 2026 layout: [role=article][data-href="/user/status/ID"]. Older layout: article[data-testid=tweet].
  const POSTS = '[role="article"][data-href*="/status/"], article[data-testid="tweet"]';
  const articleId = (a) =>
    (a.dataset.href || a.querySelector('a[href*="/status/"] time')?.closest("a")?.getAttribute("href") || "").match(/status\/(\d+)/)?.[1];

  function reason(i, id) {
    const r = reasonBasic(i);
    if (r) return r;
    const t = topics.get(id);
    if (S.topic === "aifun" && t === "X") return "off-topic";
    if (S.topic === "ai" && t && t !== "A") return "not AI/tech";
  }
  // Follower ranges; tap several in the panel to combine them. None selected = any size.
  const SIZES = { a: [0, 1e3], b: [1e3, 2e3], c: [2e3, 5e3], d: [5e3, 1e4], e: [1e4, 5e4], f: [5e4, Infinity] };
  function reasonBasic(i) {
    const f = i.followers;
    if (S.sizes.length && !S.sizes.some((k) => SIZES[k] && f >= SIZES[k][0] && f < SIZES[k][1])) return "size";
    if (S.age && Date.now() - i.created > S.age * 60000) return "too old";
    if (S.who === "following" && !i.following) return "not following";
    if (S.who === "mutual" && !(i.following && i.followedBy)) return "not mutual";
    if (S.who === "follower" && !i.followedBy) return "not a follower";
    if (S.stop > 0 && repliesToday(i.sn) >= S.stop) return "replied enough";
    // Momentum: "warm" = taking off at half the rising pace or more, "hot" = rising only.
    if (S.heat === "warm" && speed(i) < Math.max(10, i.followers / 400)) return "not taking off";
    if (S.heat === "hot" && !isRising(i)) return "not rising";
    // Few replies so far = your reply sits near the top where people see it.
    if (S.crowd && i.replies != null && i.replies > S.crowd) return "too many replies";
  }

  function apply() {
    for (const a of document.querySelectorAll(POSTS)) {
      if (a.parentElement?.closest(POSTS)) continue; // quoted post inside another post
      const info = tweets.get(articleId(a));
      if (info) badge(a, info);
    }
    renderCount();
  }

  function nameRow(a) {
    // Climb from the name/time to the row that sits in the post's main column, so the pill gets its own line.
    let el = a.querySelector('[data-testid="User-Name"]') || a.querySelector('[id$="-time"]') || a.querySelector("time")?.closest("a") || a.querySelector('a[href*="/status/"]');
    while (el && el.parentElement && el.parentElement !== a && getComputedStyle(el.parentElement).flexDirection !== "column") el = el.parentElement;
    return el && el !== a ? el : null;
  }

  function badge(a, info) {
    let b = a.querySelector(".xh-badge");
    if (!b) {
      b = document.createElement("div");
      b.className = "xh-badge";
      b.innerHTML = '<span class="xh-pill"></span><button class="xh-d" title="Draft a reply with AI">✨ Reply</button>';
      b.querySelector(".xh-d").onclick = (ev) => { ev.preventDefault(); ev.stopPropagation(); draft(a, ev.target); };
      const row = nameRow(a);
      if (row) row.insertAdjacentElement("afterend", b);
      else (a.querySelector(":scope > article") || a).prepend(b);
    }
    const mutual = info.following && info.followedBy;
    const rel = mutual ? "Mutual" : info.following ? "Following" : info.followedBy ? "Follows you" : "Not following";
    const n = repliesToday(info.sn);
    const dot = mutual ? "#00ba7c" : info.followedBy ? "#1d9bf0" : info.following ? "#8b98a5" : "#f4212e";
    const age = Math.round((Date.now() - info.created) / 60000);
    const ageT = age < 60 ? age + "m" : age < 1440 ? Math.round(age / 60) + "h" : Math.round(age / 1440) + "d";
    const hot = isRising(info) ? `<s></s> <b class="xh-hot">🔥 ${fmt(Math.round(speed(info)))}/min</b>` : "";
    const html = `<b>${fmt(info.followers)}</b> followers <s></s> <i style="background:${dot}"></i>${rel} <s></s> ${n ? `<b>${n}</b> replied <s></s> ` : ""}<b>${fmt(info.views)}</b> views <s></s> ${info.replies != null ? `<b>${fmt(info.replies)}</b> replies <s></s> ` : ""}${ageT} ${hot}`;
    const pill = b.querySelector(".xh-pill");
    if (pill.innerHTML !== html) pill.innerHTML = html;
  }

  let timer;
  function schedule() { clearTimeout(timer); timer = setTimeout(apply, 150); }

  // --- AI reply drafts; the user picks one and presses Post ---
  const pending = new Map();
  // Only ever fill a reply box for THIS post: the reply dialog showing @author, or the inline box on
  // this post's own page. Never the "What's happening" box at the top of Home (that would be a new post).
  const EDITOR = '[data-testid="tweetTextarea_0"], textarea[aria-label="Post your reply"], textarea[placeholder="Post your reply"]';
  function replyBox(id, sn) {
    const dlg = document.querySelector('[role="dialog"]');
    if (dlg) return sn && dlg.innerText.includes("@" + sn) ? dlg.querySelector(EDITOR) : null;
    return location.pathname.includes("/status/" + id) ? document.querySelector(EDITOR) : null;
  }
  const boxText = (b) => (b.value ?? b.innerText).trim();
  async function putInBox(article, text) {
    const id = articleId(article), sn = tweets.get(id)?.sn;
    let box = replyBox(id, sn);
    if (!box) {
      if (document.querySelector('[role="dialog"]')) return flash("Close the open reply box first.");
      article.querySelector('[data-testid="reply"], button[aria-label$="Reply"]')?.click();
      for (let i = 0; i < 30 && !(box = replyBox(id, sn)); i++) await new Promise((r) => setTimeout(r, 100));
    }
    if (!box) return flash("Reply box did not open.");
    box.focus();
    document.execCommand("selectAll", false);
    document.execCommand("insertText", false, text);
    await new Promise((r) => setTimeout(r, 60));
    if (boxText(box) !== text.trim()) { // editor kept old text: clear, then type once
      box.focus();
      document.execCommand("selectAll", false);
      document.execCommand("delete", false);
      document.execCommand("insertText", false, text);
    }
  }

  // Picker under the pill: what the AI understood + the reply options. Click one to put it in the reply box.
  function showPicker(article, gist, list) {
    const b = article.querySelector(".xh-badge");
    if (!b) return;
    b.parentElement.querySelector(":scope > .xh-pick")?.remove();
    const p = document.createElement("div");
    p.className = "xh-pick";
    p.innerHTML = `${gist ? `<div class="xh-gist"></div>` : ""}<div class="xh-opts"></div>
      <div class="xh-pick-foot"><button class="xh-more">↻ New options</button><button class="xh-x">Close</button></div>`;
    if (gist) p.querySelector(".xh-gist").textContent = "AI read it as: " + gist;
    for (const t of list) {
      const o = document.createElement("button");
      o.className = "xh-opt";
      o.textContent = t;
      o.onclick = (e) => { e.preventDefault(); e.stopPropagation(); putInBox(article, t); };
      p.querySelector(".xh-opts").appendChild(o);
    }
    p.onclick = (e) => e.stopPropagation();
    p.querySelector(".xh-x").onclick = (e) => { e.preventDefault(); p.remove(); };
    p.querySelector(".xh-more").onclick = (e) => { e.preventDefault(); p.remove(); draft(article, b.querySelector(".xh-d"), true); };
    b.insertAdjacentElement("afterend", p);
  }

  function draft(article, btn, fresh) {
    const id = articleId(article), info = tweets.get(id);
    if (!info) return;
    const open = article.querySelector(".xh-pick");
    if (open && !fresh) return open.remove();
    const rid = Math.random().toString(36).slice(2);
    pending.set(rid, { article, btn, id });
    btn.textContent = "✨ thinking…";
    // Backup: the text X actually shows on the page.
    const shown = article.querySelector('[data-testid="tweetText"], div[lang]')?.innerText?.trim() || "";
    const text = info.text.length >= shown.length ? info.text : shown;
    if (!text && !info.media.length) { btn.textContent = "✨ Reply"; pending.delete(rid); return flash("Could not read this post's text."); }
    window.postMessage({ xh: "draft", rid, post: { author: info.sn, name: info.name, bio: info.bio, text, quote: info.quote, card: info.card, media: info.media } }, "*");
  }
  window.addEventListener("message", (e) => {
    if (e.source === window && e.data?.xh === "classify-result") asks.get(e.data.rid)?.(e.data.labels);
  });
  window.addEventListener("message", (e) => {
    const d = e.data;
    if (e.source !== window || d?.xh !== "draft-result") return;
    const p = pending.get(d.rid);
    if (!p) return;
    pending.delete(d.rid);
    p.btn.textContent = "✨ Reply";
    if (d.error) return flash(d.error);
    const list = d.options?.length ? d.options : [d.text];
    showPicker(p.article, d.gist, list);
    putInBox(p.article, list[0]); // open the reply box already filled; the picker swaps options

  });

  // --- panel ---
  const CSS = `
  .xh-badge{display:flex;gap:6px;align-items:center;margin:2px 0 6px;min-width:0}
  .xh-pill{display:inline-flex;align-items:center;gap:5px;font:500 12.5px/1 system-ui;color:#8b98a5;border:1px solid #2f3336;border-radius:999px;padding:5px 10px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;min-width:0}
  .xh-pill b{color:#e7e9ea;font-weight:700}
  .xh-pill b.xh-hot{color:#ff7a00}
  .xh-pill i{display:inline-block;width:7px;height:7px;border-radius:50%;flex:none}
  .xh-pill s{width:3px;height:3px;border-radius:50%;background:#536471;text-decoration:none;flex:none}
  .xh-d{all:unset;cursor:pointer;flex:none;font:600 12.5px/1 system-ui;color:#1d9bf0;padding:5px 10px;border-radius:999px;border:1px solid #2f3336}
  .xh-d:hover{background:#1d9bf01a;border-color:#1d9bf0}
  .xh-pick{margin:4px 0 10px;border:1px solid #2f3336;border-radius:14px;padding:10px;background:#0a0a0a;font:14px/1.35 system-ui;cursor:default}
  .xh-gist{color:#71767b;font-size:12px;margin:0 2px 8px}
  .xh-opts{display:flex;flex-direction:column;gap:6px}
  .xh-opt{all:unset;cursor:pointer;color:#e7e9ea;padding:8px 10px;border-radius:10px;background:#16181c;white-space:normal}
  .xh-opt:hover{background:#1d9bf026;color:#fff}
  .xh-pick-foot{display:flex;gap:12px;margin-top:8px;padding:0 2px}
  .xh-pick-foot button{all:unset;cursor:pointer;color:#1d9bf0;font-size:12.5px;font-weight:600}
  .xh-pick-foot .xh-x{color:#71767b;margin-left:auto}

  #xh-panel{position:fixed;right:16px;bottom:16px;z-index:99999;width:320px;max-height:calc(100vh - 32px);overflow:auto;background:#000;color:#e7e9ea;font:13px/1.3 system-ui;border:1px solid #2f3336;border-radius:16px;box-shadow:0 0 0 1px #ffffff08,0 12px 40px #000c}
  #xh-panel header{display:flex;align-items:center;gap:10px;padding:12px 14px;cursor:pointer;user-select:none}
  #xh-panel header b{font-size:15px}
  #xh-panel header .xh-caret{margin-left:auto;color:#71767b;transition:transform .2s}
  #xh-panel.open header .xh-caret{transform:rotate(180deg)}
  .xh-stats{display:grid;grid-template-columns:repeat(3,1fr);gap:6px;padding:0 14px 12px}
  .xh-stat{background:#16181c;border-radius:10px;padding:8px 10px}
  .xh-stat b{display:block;font-size:17px}
  .xh-stat span{color:#71767b;font-size:11px}
  .xh-body{display:none;padding:0 14px 14px;border-top:1px solid #2f3336}
  #xh-panel.open .xh-body{display:block}
  .xh-row{margin-top:12px}
  .xh-row>span{display:block;color:#71767b;font-size:11px;font-weight:600;text-transform:uppercase;letter-spacing:.04em;margin-bottom:6px}
  .xh-seg{display:grid;grid-auto-flow:column;grid-auto-columns:1fr;background:#16181c;border-radius:10px;padding:3px;gap:2px}
  .xh-chip{all:unset;cursor:pointer;text-align:center;padding:6px 2px;border-radius:8px;font-size:12.5px;font-weight:500;color:#8b98a5;white-space:nowrap}
  .xh-chip:hover{color:#e7e9ea}
  .xh-chip.on{background:#e7e9ea;color:#000;font-weight:700}
  .xh-switch{all:unset;cursor:pointer;width:34px;height:20px;border-radius:999px;background:#333639;position:relative;flex:none}
  .xh-switch::after{content:"";position:absolute;top:2px;left:2px;width:16px;height:16px;border-radius:50%;background:#fff;transition:left .15s}
  .xh-switch.on{background:#1d9bf0}
  .xh-switch.on::after{left:16px}
  #xh-panel details{margin-top:14px;border-top:1px solid #2f3336;padding-top:10px}
  #xh-panel summary{cursor:pointer;color:#8b98a5;font-weight:600;list-style:none}
  #xh-panel summary::after{content:" ›"}
  #xh-panel input,#xh-panel select,#xh-panel textarea{width:100%;box-sizing:border-box;background:#16181c;color:#e7e9ea;border:1px solid #2f3336;border-radius:8px;padding:8px 10px;font:13px system-ui;margin-top:8px;outline:none}
  #xh-panel input:focus,#xh-panel textarea:focus{border-color:#1d9bf0}
  #xh-save{all:unset;cursor:pointer;margin-top:10px;width:100%;box-sizing:border-box;text-align:center;background:#e7e9ea;color:#000;font-weight:700;border-radius:999px;padding:8px}`;

  const CHIPS = [
    ["Who", "who", [["All", "all"], ["Following", "following"], ["Mutual", "mutual"], ["Followers", "follower"]]],
    ["Account size · tap several", "sizes", [["<1K", "a"], ["1–2K", "b"], ["2–5K", "c"], ["5–10K", "d"], ["10–50K", "e"], ["50K+", "f"]], true],
    ["Post age", "age", [["30m", 30], ["1h", 60], ["2h", 120], ["6h", 360], ["Any", 0]]],
    ["Max replies per person today", "stop", [["Off", 0], ["2", 2], ["3", 3], ["4", 4]]],
    ["Momentum", "heat", [["Any", "any"], ["Warming up", "warm"], ["🔥 Rising only", "hot"]]],
    ["Replies already on post (fewer = yours seen)", "crowd", [["Any", 0], ["<10", 10], ["<30", 30], ["<100", 100]]],
    ["Topics", "topic", [["All", "all"], ["AI·tech + fun", "aifun"], ["AI·tech only", "ai"]]],
    ["Order", "sort", [["X default", "x"], ["🔥 Rising first", "rising"]]],
  ];
  if (!S.who) S.who = "all";

  if (!S.sort) S.sort = "rising";
  if (!S.heat) S.heat = "any";
  if (S.crowd == null) S.crowd = 0;
  if (!S.topic) S.topic = "aifun";

  let panel, statEls;
  function flash(msg) { if (statEls) { statEls.msg.textContent = msg; setTimeout(() => (statEls.msg.textContent = ""), 5000); } }
  function renderCount() {
    if (!statEls) return;
    const total = Object.values(R.users).reduce((n, l) => n + l.length, 0);
    const vals = { replies: total, hidden: removedTotal, rising: [...tweets.values()].filter(isRising).length };
    for (const [k, v] of Object.entries(vals)) if (statEls[k].textContent !== String(v)) statEls[k].textContent = v;
  }
  const reload = () => { save(); flash("Applying…"); setTimeout(() => location.reload(), 250); };

  function buildPanel() {
    const st = document.createElement("style"); st.textContent = CSS; document.head.appendChild(st);
    panel = document.createElement("div");
    panel.id = "xh-panel";
    panel.innerHTML = `
      <header><b>X Helper</b><button class="xh-switch" title="Filter on/off"></button><span class="xh-msg" style="color:#71767b;font-size:12px"></span><span class="xh-caret">▾</span></header>
      <div class="xh-stats">
        <div class="xh-stat"><b data-s="replies">0</b><span>replies today</span></div>
        <div class="xh-stat"><b data-s="hidden">0</b><span>posts hidden</span></div>
        <div class="xh-stat"><b data-s="rising">0</b><span>🔥 rising</span></div>
      </div>
      <div class="xh-body">
        ${CHIPS.map(([label, key, opts, multi]) => `<div class="xh-row"><span>${label}</span><div class="xh-seg">${opts
          .map(([t, v]) => `<button class="xh-chip" data-k="${key}" data-m="${multi ? 1 : ""}" data-v='${JSON.stringify(v)}'>${t}</button>`).join("")}</div></div>`).join("")}
        <details><summary>AI replies</summary>
          <select id="xh-prov">
            <option value="groq">Groq (free)</option><option value="gemini">Google Gemini (free)</option>
            <option value="openrouter">OpenRouter (free models)</option><option value="ollama">Ollama (on this Mac)</option>
            <option value="anthropic">Claude (paid)</option>
          </select>
          <input id="xh-model" placeholder="Model — leave blank for default">
          <input id="xh-key" type="password" placeholder="API key — leave blank to keep current">
          <textarea id="xh-style" rows="3" placeholder="Your voice: who you are, tone, topics"></textarea>
          <button id="xh-save">Save</button>
        </details>
      </div>`;
    document.body.appendChild(panel);
    statEls = { msg: panel.querySelector(".xh-msg") };
    panel.querySelectorAll("[data-s]").forEach((e) => (statEls[e.dataset.s] = e));
    const $ = (id) => panel.querySelector("#xh-" + id);
    const sw = panel.querySelector(".xh-switch");
    panel.querySelector("header").onclick = (e) => { if (e.target !== sw) panel.classList.toggle("open"); };
    sw.classList.toggle("on", S.on);
    sw.onclick = () => { S.on = !S.on; sw.classList.toggle("on", S.on); reload(); };
    panel.querySelectorAll(".xh-chip").forEach((c) => {
      const v = JSON.parse(c.dataset.v), k = c.dataset.k;
      c.classList.toggle("on", c.dataset.m ? S[k].includes(v) : v === S[k]);
      c.onclick = () => {
        if (c.dataset.m) {
          S[k] = S[k].includes(v) ? S[k].filter((x) => x !== v) : [...S[k], v];
          c.classList.toggle("on");
        } else {
          S[k] = v;
          panel.querySelectorAll(`.xh-chip[data-k="${k}"]`).forEach((x) => x.classList.toggle("on", x === c));
        }
        reload();
      };
    });
    $("style").value = localStorage.getItem("xh_style") || "";
    $("prov").value = localStorage.getItem("xh_prov") || "groq";
    $("model").value = localStorage.getItem("xh_model") || "";
    $("save").onclick = () => {
      localStorage.setItem("xh_style", $("style").value);
      localStorage.setItem("xh_prov", $("prov").value);
      localStorage.setItem("xh_model", $("model").value.trim());
      window.postMessage({ xh: "save", apiKey: $("key").value.trim(), style: $("style").value, provider: $("prov").value, model: $("model").value.trim() }, "*");
      $("key").value = "";
      flash("Saved ✓");
    };
    renderCount();
  }

  document.addEventListener("DOMContentLoaded", () => {
    buildPanel();
    new MutationObserver(schedule).observe(document.body, { childList: true, subtree: true });
  });
})();
