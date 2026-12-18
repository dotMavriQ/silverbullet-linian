// Linian for SilverBullet: Linear issue chips for [TEAM-123] and [L_TEAM-123].
//
// SilverBullet has no plug API for inline widgets, so this module adds a
// CodeMirror decoration source to the running editor. The CodeMirror classes are
// taken from the editor itself (SilverBullet bundles its own copy), and the
// source is added again whenever SilverBullet rebuilds the editor state.
// Linear is called straight from the browser; API keys stay in this browser's
// localStorage and are never written to the space.

const VERSION = "0.1.0-alpha";
const LS_WORKSPACES = "linian:workspaces";
const DB_NAME = "linian";
const DB_STORE = "issues";
const ENDPOINT = "https://api.linear.app/graphql";
const BATCH = 40;

const PRIORITY_ICONS = { 0: "⚪", 1: "🔴", 2: "🟠", 3: "🟡", 4: "🔵" };
const PRIORITY_LABELS = { 0: "No priority", 1: "Urgent", 2: "High", 3: "Medium", 4: "Low" };

// One shared state, kept on globalThis so re-importing the module (scripts
// reloaded) never stacks listeners or editor extensions.
const S = (globalThis.__linian ??= {
  settings: { priorityIcons: true, avatars: true, autoRefresh: true, refreshHours: 6, maxCache: 1000 },
  notify: null,
  cache: new Map(), // id -> {issue, ws, fetchedAt, lastAttempt, status}
  missing: new Map(), // id -> "not-found" | "unreachable" | "no-workspace" (this session only)
  queue: new Map(), // id -> attempt index
  inflight: new Set(),
  sessionDone: new Set(),
  cacheLoaded: null,
  classes: null,
  decorateRef: null,
  ext: null,
  memo: null,
  timer: 0,
  warned: new Set(),
  observer: null,
  card: null,
});

// ---------------------------------------------------------------- utilities

const esc = (s) =>
  String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);

function say(msg, type) {
  try {
    if (S.notify) S.notify(msg, type);
    else console.log("Linian: " + msg);
  } catch {
    console.log("Linian: " + msg);
  }
}

function warnOnce(key, msg) {
  if (S.warned.has(key)) return;
  S.warned.add(key);
  say(msg, "error");
}

function ago(ts) {
  const min = Math.round((Date.now() - ts) / 60000);
  if (min < 1) return "just now";
  if (min < 60) return `${min} minute${min === 1 ? "" : "s"} ago`;
  const h = Math.round(min / 60);
  if (h < 24) return `${h} hour${h === 1 ? "" : "s"} ago`;
  const d = Math.round(h / 24);
  return `${d} day${d === 1 ? "" : "s"} ago`;
}

// ---------------------------------------------------------------- workspaces

export function workspaces() {
  try {
    const ws = JSON.parse(localStorage.getItem(LS_WORKSPACES) || "[]");
    return Array.isArray(ws) ? ws.filter((w) => w && typeof w.key === "string") : [];
  } catch {
    return [];
  }
}

function saveWorkspaces(ws) {
  localStorage.setItem(LS_WORKSPACES, JSON.stringify(ws));
  S.memo = null;
}

async function gql(key, query, variables) {
  let res;
  try {
    res = await fetch(ENDPOINT, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: key },
      body: JSON.stringify({ query, variables }),
    });
  } catch {
    return { ok: false, status: 0 };
  }
  let json = null;
  try {
    json = await res.json();
  } catch {
    /* not JSON */
  }
  return { ok: res.ok, status: res.status, json };
}

const isAuthError = (r) =>
  r.status === 401 ||
  (r.json?.errors || []).some((e) => /auth/i.test(e?.extensions?.code || "") || /authenticat/i.test(e?.message || ""));

async function inspectKey(key) {
  const r = await gql(
    key,
    `query { viewer { name } organization { name urlKey } teams(first: 250) { nodes { key name } } }`,
  );
  if (!r.ok || !r.json?.data?.organization) {
    if (r.status === 0) throw new Error("Linear can't be reached from here (offline?)");
    if (isAuthError(r)) throw new Error("Linear refused this key");
    throw new Error(r.json?.errors?.[0]?.message || `Linear answered ${r.status}`);
  }
  const d = r.json.data;
  return {
    org: d.organization.name,
    urlKey: d.organization.urlKey,
    viewer: d.viewer?.name || "",
    teams: d.teams.nodes.map((t) => t.key.toUpperCase()),
  };
}

function knownTeams() {
  const ws = workspaces();
  const set = new Set();
  for (const w of ws) for (const t of w.teams || []) set.add(t);
  return set;
}

function candidates(id) {
  const ws = workspaces().filter((w) => !w.bad);
  const team = id.split("-")[0];
  const owners = ws.filter((w) => (w.teams || []).includes(team));
  return owners.length ? owners : ws;
}

// ---------------------------------------------------------------- cache (IndexedDB, this device only)

function db() {
  return (S.dbp ??= new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = () => req.result.createObjectStore(DB_STORE);
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  }));
}

async function dbRun(mode, fn) {
  const d = await db();
  return new Promise((resolve, reject) => {
    const tx = d.transaction(DB_STORE, mode);
    const out = fn(tx.objectStore(DB_STORE));
    tx.oncomplete = () => resolve(out?.result ?? out);
    tx.onerror = () => reject(tx.error);
  });
}

function loadCache() {
  return (S.cacheLoaded ??= (async () => {
    try {
      const d = await db();
      await new Promise((resolve) => {
        const req = d.transaction(DB_STORE).objectStore(DB_STORE).openCursor();
        req.onsuccess = () => {
          const c = req.result;
          if (!c) return resolve();
          if (c.value?.issue) S.cache.set(c.key, c.value);
          c.continue();
        };
        req.onerror = () => resolve();
      });
    } catch {
      /* no IndexedDB: memory cache only */
    }
    repaint();
  })());
}

function store(id, entry) {
  S.cache.set(id, entry);
  dbRun("readwrite", (s) => s.put(entry, id)).catch(() => {});
  const max = Math.max(50, Number(S.settings.maxCache) || 1000);
  if (S.cache.size > max) {
    const old = [...S.cache.entries()].sort((a, b) => a[1].lastAttempt - b[1].lastAttempt).slice(0, S.cache.size - max);
    for (const [k] of old) {
      S.cache.delete(k);
      dbRun("readwrite", (s) => s.delete(k)).catch(() => {});
    }
  }
}

// ---------------------------------------------------------------- fetching

const ISSUE_FIELDS = `identifier title description url priority updatedAt
  state { name color type } assignee { name displayName avatarUrl } team { key name }
  comments(first: 250) { nodes { id } }`;

function want(id) {
  if (S.inflight.has(id) || S.queue.has(id) || S.sessionDone.has(id)) return;
  const e = S.cache.get(id);
  if (e) {
    if (!S.settings.autoRefresh) return;
    if (Date.now() - e.fetchedAt < (Number(S.settings.refreshHours) || 6) * 3600e3) return;
  }
  enqueue(id);
}

function enqueue(id) {
  if (S.inflight.has(id) || S.queue.has(id)) return;
  if (!workspaces().length) {
    S.missing.set(id, "no-workspace");
    return;
  }
  S.queue.set(id, 0);
  clearTimeout(S.timer);
  S.timer = setTimeout(flush, 120);
}

async function flush() {
  const jobs = new Map(); // workspace key -> [{id, attempt, ws}]
  for (const [id, attempt] of S.queue) {
    const ws = candidates(id)[attempt];
    S.queue.delete(id);
    if (!ws) {
      finish(id, "not-found");
      continue;
    }
    S.inflight.add(id);
    if (!jobs.has(ws.key)) jobs.set(ws.key, []);
    jobs.get(ws.key).push({ id, attempt, ws });
  }
  const runs = [];
  for (const list of jobs.values()) {
    for (let i = 0; i < list.length; i += BATCH) runs.push(fetchBatch(list.slice(i, i + BATCH)));
  }
  await Promise.all(runs);
  repaint();
}

async function fetchBatch(items) {
  const ws = items[0].ws;
  const vars = {};
  const parts = items.map((it, i) => {
    vars["v" + i] = it.id;
    return `i${i}: issue(id: $v${i}) { ${ISSUE_FIELDS} }`;
  });
  const query = `query(${items.map((_, i) => `$v${i}: String!`).join(", ")}) { ${parts.join("\n")} }`;
  const r = await gql(ws.key, query, vars);
  const now = Date.now();
  if (isAuthError(r)) {
    markBad(ws);
    warnOnce("auth:" + ws.key, `Linear refused the key for “${ws.label}”. Run “Linian: Workspaces” to fix it.`);
  }
  const data = r.json?.data;
  // One missing issue makes Linear drop the whole answer (data: null) and name
  // it in the error path: settle those, then ask again for the rest.
  const errs = r.json?.errors || [];
  if (!data && r.ok && errs.length && errs.every((e) => /^i\d+$/.test((e.path || [])[0] || ""))) {
    const bad = new Set(errs.map((e) => Number(e.path[0].slice(1))));
    const rest = [];
    items.forEach((it, i) => {
      if (!bad.has(i)) return rest.push(it);
      S.inflight.delete(it.id);
      nextOrFinish(it, "not-found", now);
    });
    if (rest.length) await fetchBatch(rest);
    return;
  }
  items.forEach((it, i) => {
    S.inflight.delete(it.id);
    const node = data?.["i" + i];
    if (node) {
      const { comments, ...issue } = node;
      issue.commentCount = comments?.nodes?.length ?? 0;
      S.missing.delete(it.id);
      store(it.id, { issue, ws: ws.label, fetchedAt: now, lastAttempt: now, status: "fresh" });
      S.sessionDone.add(it.id);
      return;
    }
    const err = errs.find((e) => (e.path || [])[0] === "i" + i);
    const notFound = !!data && (!err || /not found|entity/i.test(err.message || ""));
    nextOrFinish(it, notFound ? "not-found" : "unreachable", now);
  });
}

// Not in this workspace: try the next one that might have it, else settle.
function nextOrFinish(it, why, now) {
  if (why === "not-found" && candidates(it.id)[it.attempt + 1]) {
    S.queue.set(it.id, it.attempt + 1);
    clearTimeout(S.timer);
    S.timer = setTimeout(flush, 0);
    return;
  }
  finish(it.id, why, now);
}

function finish(id, why, now = Date.now()) {
  S.sessionDone.add(id);
  const e = S.cache.get(id);
  if (e) store(id, { ...e, lastAttempt: now, status: why === "not-found" ? "inaccessible" : "unreachable" });
  else S.missing.set(id, why);
}

function markBad(ws) {
  const all = workspaces();
  const w = all.find((x) => x.key === ws.key);
  if (w && !w.bad) {
    w.bad = true;
    saveWorkspaces(all);
  }
}

// ---------------------------------------------------------------- chips

function chipHTML(id, mode) {
  const e = S.cache.get(id);
  if (!e) {
    const why = S.missing.get(id);
    const title =
      why === "no-workspace"
        ? "No Linear workspace on this device yet: run “Linian: Add workspace”"
        : why === "not-found"
          ? "Not found in your Linear workspaces"
          : why === "unreachable"
            ? "Not cached yet and Linear is unreachable"
            : "Loading from Linear…";
    const cls = why ? "linian-chip linian-off" : "linian-chip linian-loading";
    return `<span class="${cls}" title="${esc(title)}">${esc(mode === "x" ? id + " …" : id)}</span>`;
  }
  const { issue } = e;
  const color = /^#[0-9a-f]{3,8}$/i.test(issue.state?.color || "") ? issue.state.color : "#888";
  const stale = e.status !== "fresh" ? " linian-stale" : "";
  const pr = issue.priority ?? 0;
  const tip = [
    `${issue.identifier} · ${issue.title}`,
    `${issue.state?.name || ""} · ${PRIORITY_LABELS[pr] || ""}${issue.assignee ? " · " + (issue.assignee.displayName || issue.assignee.name) : ""}`,
    e.ws ? `Workspace: ${e.ws}` : "",
    e.status === "unreachable"
      ? `Saved copy, Linear unreachable (updated ${ago(e.fetchedAt)})`
      : e.status === "inaccessible"
        ? `Saved copy, no longer accessible (updated ${ago(e.fetchedAt)})`
        : "",
    "Click: preview · Ctrl/middle-click: open in Linear",
  ]
    .filter(Boolean)
    .join("\n");
  const href = /^https:\/\//.test(issue.url || "") ? issue.url : "#";
  if (mode === "x") {
    return `<a class="linian-chip linian-x${stale}" href="${esc(href)}" target="_blank" rel="noopener" title="${esc(tip)}"><span class="linian-dot-t" style="color:${color}">●</span><span class="linian-title">${esc(issue.title)}</span><span class="linian-dot-t" style="color:${color}">•</span></a>`;
  }
  const prio = S.settings.priorityIcons ? `<span class="linian-pri">${PRIORITY_ICONS[pr] || PRIORITY_ICONS[0]}</span>` : "";
  const avatar =
    S.settings.avatars && issue.assignee?.avatarUrl && /^https:\/\//.test(issue.assignee.avatarUrl)
      ? `<img class="linian-av" src="${esc(issue.assignee.avatarUrl)}" alt="" referrerpolicy="no-referrer" loading="lazy">`
      : "";
  return `<a class="linian-chip${stale}" href="${esc(href)}" target="_blank" rel="noopener" title="${esc(tip)}">${prio}<span class="linian-id">${esc(issue.identifier)}</span><span class="linian-dot" style="background:${color}"></span>${avatar}</a>`;
}

function fillChip(el, id, mode) {
  el.innerHTML = chipHTML(id, mode);
}

function onChipClick(ev) {
  const wrap = ev.target.closest?.(".linian-wrap");
  if (!wrap) return;
  const a = wrap.querySelector("a.linian-chip");
  if (ev.ctrlKey || ev.metaKey || ev.shiftKey || ev.button === 1) return; // follow the link
  ev.preventDefault();
  ev.stopPropagation();
  if (a || S.cache.has(wrap.dataset.lin)) openCard(wrap.dataset.lin);
  else if (S.missing.get(wrap.dataset.lin) === "no-workspace") openWorkspaces();
}

function repaint() {
  S.memo = null;
  for (const el of document.querySelectorAll(".linian-wrap[data-lin]")) fillChip(el, el.dataset.lin, el.dataset.mode);
  if (S.card) renderCard(S.card.id);
  try {
    globalThis.client?.editorView?.requestMeasure();
  } catch {
    /* ignore */
  }
}

function makeWrap(id, mode) {
  const el = document.createElement("span");
  el.className = "linian-wrap";
  el.dataset.lin = id;
  el.dataset.mode = mode;
  fillChip(el, id, mode);
  return el;
}

// ---------------------------------------------------------------- shortcodes in text

const SHORTCODE = /\[(L_)?([A-Za-z][A-Za-z0-9]{0,9}-\d{1,7})\]/g;

function acceptShortcode(raw, known) {
  const team = raw.split("-")[0];
  if (team !== team.toUpperCase()) return false; // team keys are uppercase, as in Linear
  return known.size ? known.has(team) : true;
}

// Code spans and fenced blocks, as [from, to] ranges; cached per document.
const codeCache = new WeakMap();
function codeRanges(doc) {
  let r = codeCache.get(doc);
  if (r) return r;
  r = [];
  let fence = null;
  for (let n = 1; n <= doc.lines; n++) {
    const line = doc.line(n);
    const t = line.text;
    const f = /^\s{0,3}(`{3,}|~{3,})/.exec(t);
    if (fence) {
      if (f && f[1][0] === fence.ch && f[1].length >= fence.len) {
        r.push([fence.from, line.to]);
        fence = null;
      }
      continue;
    }
    if (f) {
      fence = { ch: f[1][0], len: f[1].length, from: line.from };
      continue;
    }
    if (t.includes("`")) {
      const re = /(`+)[^`]*?\1/g;
      let m;
      while ((m = re.exec(t))) r.push([line.from + m.index, line.from + m.index + m[0].length]);
    }
  }
  if (fence) r.push([fence.from, doc.length]);
  codeCache.set(doc, r);
  return r;
}
const inRanges = (rs, pos) => rs.some(([a, b]) => pos >= a && pos < b);

function decorate(view) {
  const { Deco, Widget } = S.classes;
  const st = view.state;
  const m = S.memo;
  if (m && m.doc === st.doc && m.sel === st.selection && m.vp === view.viewport.from + ":" + view.viewport.to) return m.set;
  const known = knownTeams();
  const code = codeRanges(st.doc);
  const out = [];
  for (const { from, to } of view.visibleRanges) {
    const text = st.doc.sliceString(from, to);
    SHORTCODE.lastIndex = 0;
    let mm;
    while ((mm = SHORTCODE.exec(text))) {
      const s = from + mm.index;
      const e = s + mm[0].length;
      if (!acceptShortcode(mm[2], known)) continue;
      const before = s > 0 ? st.doc.sliceString(s - 1, s) : "";
      const after = st.doc.sliceString(e, e + 1);
      if (before === "[" || before === "!" || after === "(" || after === "]" || after === "[" || after === ":") continue;
      if (inRanges(code, s)) continue;
      if (st.selection.ranges.some((r) => r.from <= e && r.to >= s)) continue; // editing: show the text
      const id = mm[2];
      out.push(Deco.replace({ widget: new Widget(id, mm[1] ? "x" : "c") }).range(s, e));
      want(id);
    }
  }
  const set = Deco.set(out, true);
  S.memo = { doc: st.doc, sel: st.selection, vp: view.viewport.from + ":" + view.viewport.to, set };
  return set;
}

// Text inside SilverBullet's rendered widgets (tables, query results) that the
// editor decorations can't reach.
const RENDERED = ".sb-table-widget, .sb-lua-directive-block, .sb-lua-directive-inline, [contenteditable=false]";
function chipRendered(root) {
  const known = knownTeams();
  if (root.nodeType === 3) root = root.parentElement;
  if (!root || root.nodeType !== 1 || root.closest(".linian-wrap")) return;
  // Inside a rendered widget: process this subtree; otherwise the widgets in it.
  const scope = root.closest(RENDERED) ? [root] : [...root.querySelectorAll(RENDERED)];
  for (const el of scope) {
    if (!el.closest(".cm-content") || el.closest(".linian-wrap")) continue;
    const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT, {
      acceptNode: (n) =>
        n.nodeValue.includes("[") && !n.parentElement.closest("code, pre, a, .linian-wrap, textarea, input")
          ? NodeFilter.FILTER_ACCEPT
          : NodeFilter.FILTER_REJECT,
    });
    const nodes = [];
    while (walker.nextNode()) nodes.push(walker.currentNode);
    for (const node of nodes) {
      const text = node.nodeValue;
      SHORTCODE.lastIndex = 0;
      let mm;
      let last = 0;
      const frag = document.createDocumentFragment();
      while ((mm = SHORTCODE.exec(text))) {
        if (!acceptShortcode(mm[2], known)) continue;
        const id = mm[2];
        frag.append(text.slice(last, mm.index), makeWrap(id, mm[1] ? "x" : "c"));
        last = mm.index + mm[0].length;
        want(id);
      }
      if (last === 0) continue;
      frag.append(text.slice(last));
      node.replaceWith(frag);
    }
  }
}

// ---------------------------------------------------------------- CodeMirror wiring

function findClasses(view) {
  if (S.classes) return S.classes;
  let Deco = null;
  let WT = null;
  const scan = (d) => {
    if (!d || typeof d.iter !== "function") return;
    const it = d.iter();
    for (let n = 0; it.value && n < 5000 && !(Deco && WT); n++, it.next()) {
      if (!Deco) {
        for (let p = Object.getPrototypeOf(it.value); p && p !== Object.prototype; p = Object.getPrototypeOf(p)) {
          const C = p.constructor;
          if (typeof C.replace === "function" && typeof C.set === "function" && typeof C.widget === "function") {
            Deco = C;
            break;
          }
        }
      }
      if (!WT && it.value.widget) {
        for (let p = Object.getPrototypeOf(it.value.widget); p && p !== Object.prototype; p = Object.getPrototypeOf(p)) {
          if (Object.getOwnPropertyNames(p).includes("estimatedHeight")) {
            WT = p.constructor;
            break;
          }
        }
      }
    }
  };
  try {
    for (const p of view.plugins || []) scan(p?.value?.decorations);
    for (const s of view.state.facet(view.constructor.decorations)) scan(typeof s === "function" ? s(view) : s);
  } catch {
    /* keep what we found */
  }
  if (!Deco) return null;
  // Without a real WidgetType in sight, a stand-in with the same interface.
  const Base =
    WT ||
    class {
      compare(o) {
        return this === o || (o && o.constructor === this.constructor && this.eq(o));
      }
      eq() {
        return false;
      }
      updateDOM() {
        return false;
      }
      get estimatedHeight() {
        return -1;
      }
      get lineBreaks() {
        return 0;
      }
      ignoreEvent() {
        return true;
      }
      coordsAt() {
        return null;
      }
      get isHidden() {
        return false;
      }
      get editable() {
        return false;
      }
      destroy() {}
    };
  class ChipWidget extends Base {
    constructor(id, mode) {
      super();
      this.id = id;
      this.mode = mode;
    }
    eq(o) {
      return o.id === this.id && o.mode === this.mode;
    }
    toDOM() {
      return makeWrap(this.id, this.mode);
    }
    ignoreEvent() {
      return true; // clicks are ours: open the card instead of moving the cursor
    }
  }
  return (S.classes = { Deco, Widget: ChipWidget });
}

function attach() {
  const view = globalThis.client?.editorView;
  if (!view) return "no-editor";
  const C = findClasses(view);
  if (!C) return "no-classes";
  const facet = view.constructor.decorations;
  const SE = globalThis.client?.themeCompartment?.reconfigure?.([])?.constructor;
  if (!facet || !SE?.appendConfig) return "no-classes";
  S.decorateRef ??= (v) => {
    try {
      return decorate(v);
    } catch (e) {
      console.error("Linian:", e);
      return S.classes.Deco.none;
    }
  };
  S.ext ??= facet.of(S.decorateRef);
  if (!view.state.facet(facet).includes(S.decorateRef)) {
    S.memo = null;
    view.dispatch({ effects: SE.appendConfig.of(S.ext) });
  }
  watchRendered();
  return "ok";
}

function watchRendered() {
  const content = document.querySelector("#sb-main .cm-content") || document.querySelector(".cm-content");
  if (!content) return;
  if (S.observer?.target === content) return;
  S.observer?.obs.disconnect();
  const obs = new MutationObserver((recs) => {
    for (const r of recs) for (const n of r.addedNodes) chipRendered(n);
  });
  obs.observe(content, { childList: true, subtree: true });
  S.observer = { obs, target: content };
  chipRendered(content);
}

// ---------------------------------------------------------------- markdown (issue descriptions)

function inline(s) {
  const codes = [];
  s = s.replace(/`([^`]+)`/g, (_, c) => `\u0000${codes.push(c) - 1}\u0000`);
  s = esc(s)
    .replace(/\]\(&lt;([^)\s]+?)&gt;\)/g, "]($1)") // Linear writes [text](<url>)
    .replace(/!\[([^\]]*)\]\((https:\/\/[^)\s]+)\)/g, (_, alt, url) => `<a href="${url}" target="_blank" rel="noopener">🖼 ${alt || "image"}</a>`)
    .replace(/\[([^\]]+)\]\((https?:\/\/[^)\s]+)\)/g, '<a href="$2" target="_blank" rel="noopener">$1</a>')
    .replace(/(^|[\s(])(https?:\/\/[^\s<)]+)/g, '$1<a href="$2" target="_blank" rel="noopener">$2</a>')
    .replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>")
    .replace(/(^|\W)\*([^*\s][^*]*)\*/g, "$1<em>$2</em>")
    .replace(/(^|\W)_([^_\s][^_]*)_(?=\W|$)/g, "$1<em>$2</em>")
    .replace(/~~([^~]+)~~/g, "<del>$1</del>");
  return s.replace(/\u0000(\d+)\u0000/g, (_, i) => `<code>${esc(codes[i])}</code>`);
}

function markdown(src) {
  const lines = String(src || "").replace(/\r/g, "").split("\n");
  const out = [];
  let list = null;
  const closeList = () => {
    if (list) out.push(`</${list}>`);
    list = null;
  };
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i];
    const fence = /^\s*(```|~~~)/.exec(l);
    if (fence) {
      closeList();
      const body = [];
      while (++i < lines.length && !lines[i].trim().startsWith(fence[1])) body.push(lines[i]);
      out.push(`<pre><code>${esc(body.join("\n"))}</code></pre>`);
      continue;
    }
    let m;
    if ((m = /^(#{1,6})\s+(.*)$/.exec(l))) {
      closeList();
      const n = Math.min(6, m[1].length + 2);
      out.push(`<h${n}>${inline(m[2])}</h${n}>`);
    } else if ((m = /^\s*[-*+]\s+(\[[ xX]\]\s+)?(.*)$/.exec(l))) {
      if (list !== "ul") {
        closeList();
        out.push("<ul>");
        list = "ul";
      }
      const box = m[1] ? (/x/i.test(m[1]) ? "☑ " : "☐ ") : "";
      out.push(`<li>${box}${inline(m[2])}</li>`);
    } else if ((m = /^\s*\d+[.)]\s+(.*)$/.exec(l))) {
      if (list !== "ol") {
        closeList();
        out.push("<ol>");
        list = "ol";
      }
      out.push(`<li>${inline(m[1])}</li>`);
    } else if ((m = /^>\s?(.*)$/.exec(l))) {
      closeList();
      out.push(`<blockquote>${inline(m[1])}</blockquote>`);
    } else if (/^\s*(---|\*\*\*)\s*$/.test(l)) {
      closeList();
      out.push("<hr>");
    } else if (!l.trim()) {
      closeList();
    } else {
      closeList();
      out.push(`<p>${inline(l)}</p>`);
    }
  }
  closeList();
  return out.join("\n");
}

// ---------------------------------------------------------------- modal UI

function modal(html, onClose) {
  closeModal();
  const back = document.createElement("div");
  back.className = "linian-back";
  back.innerHTML = `<div class="linian-modal" role="dialog" aria-modal="true">${html}</div>`;
  const close = () => {
    back.remove();
    document.removeEventListener("keydown", onKey, true);
    S.closeModal = null;
    S.card = null;
    onClose?.();
  };
  const onKey = (ev) => {
    if (ev.key === "Escape") {
      ev.preventDefault();
      ev.stopPropagation();
      close();
    } else if (back.contains(ev.target)) {
      ev.stopPropagation(); // typing in our fields must not reach SilverBullet's shortcuts
    }
  };
  back.addEventListener("mousedown", (ev) => {
    if (ev.target === back) close();
  });
  back.addEventListener("click", (ev) => {
    if (ev.target.closest("[data-close]")) close();
  });
  document.addEventListener("keydown", onKey, true);
  document.body.append(back);
  S.closeModal = close;
  return back.firstElementChild;
}

function closeModal() {
  S.closeModal?.();
}

export function openCard(id) {
  S.card = { id };
  modal("", null);
  S.card = { id };
  renderCard(id);
  const e = S.cache.get(id);
  // Opening a card is a good moment to check for news.
  if (!e || Date.now() - e.fetchedAt > 60e3) enqueue(id);
}

function renderCard(id) {
  const box = document.querySelector(".linian-modal");
  if (!box) return;
  const e = S.cache.get(id);
  if (!e) {
    box.innerHTML = `<div class="linian-card"><p>${esc(id)}: not loaded.</p><div class="linian-foot"><button data-close>Close</button></div></div>`;
    return;
  }
  const { issue } = e;
  const color = /^#[0-9a-f]{3,8}$/i.test(issue.state?.color || "") ? issue.state.color : "#888";
  const pr = issue.priority ?? 0;
  const n = issue.commentCount ?? 0;
  const fresh =
    e.status === "fresh"
      ? `Updated ${ago(e.fetchedAt)}`
      : e.status === "inaccessible"
        ? `Saved copy, no longer accessible in Linear (updated ${ago(e.fetchedAt)})`
        : `Saved copy, Linear unreachable (updated ${ago(e.fetchedAt)})`;
  box.innerHTML = `<div class="linian-card">
    <div class="linian-head"><span class="linian-cid">${esc(issue.identifier)}</span><span class="linian-pill" style="background:${color}">${esc(issue.state?.name || "")}</span><button class="linian-x-btn" data-close title="Close">×</button></div>
    <h2 class="linian-ctitle">${esc(issue.title)}</h2>
    <div class="linian-meta">
      <span>${esc(issue.team?.name || "")}${e.ws ? ` <span class="linian-ws">${esc(e.ws)}</span>` : ""}</span>
      ${issue.assignee ? `<span>@${esc(issue.assignee.displayName || issue.assignee.name)}</span>` : ""}
      <span>${PRIORITY_ICONS[pr] || ""} ${esc(PRIORITY_LABELS[pr] || "")}</span>
      <span>💬 ${n} comment${n === 1 ? "" : "s"}</span>
    </div>
    ${issue.description ? `<div class="linian-desc">${markdown(issue.description)}</div>` : `<div class="linian-desc linian-empty">No description.</div>`}
    <div class="linian-foot"><span class="linian-fresh${e.status === "fresh" ? "" : " linian-warn"}">${esc(fresh)}</span>
      <a class="linian-btn" href="${esc(/^https:\/\//.test(issue.url || "") ? issue.url : "#")}" target="_blank" rel="noopener">Open in Linear</a></div>
  </div>`;
}

export function openWorkspaces() {
  const box = modal("", null);
  const draw = (msg = "", bad = false) => {
    const ws = workspaces();
    box.innerHTML = `<div class="linian-card linian-ws-card">
      <div class="linian-head"><strong>Linear workspaces on this device</strong><button class="linian-x-btn" data-close title="Close">×</button></div>
      <p class="linian-note">Keys are kept in this browser only. They are never saved in your space or synced, so add them again on each device.</p>
      ${
        ws.length
          ? `<ul class="linian-wslist">${ws
              .map(
                (w, i) => `<li><div><strong>${esc(w.label)}</strong> <span class="linian-muted">${esc(w.org || "")}</span>${w.bad ? ' <span class="linian-warn">key refused</span>' : ""}<br><span class="linian-muted">Teams: ${esc((w.teams || []).join(", ") || "none")}</span></div>
                <div class="linian-row"><button data-test="${i}">Test</button><button data-del="${i}">Remove</button></div></li>`,
              )
              .join("")}</ul>`
          : `<p class="linian-muted">None yet.</p>`
      }
      <form class="linian-form">
        <label>Label <input name="label" placeholder="e.g. Work" autocomplete="off"></label>
        <label>Personal API key <input name="key" type="password" placeholder="lin_api_…" autocomplete="off" spellcheck="false"></label>
        <p class="linian-note">Create one in Linear: Settings → Account → Security &amp; access → Personal API keys. Read access is enough.</p>
        <div class="linian-row"><span class="linian-msg${bad ? " linian-warn" : ""}">${esc(msg)}</span><button type="submit" class="linian-btn">Add workspace</button></div>
      </form>
    </div>`;
    box.querySelector("form").addEventListener("submit", async (ev) => {
      ev.preventDefault();
      const f = ev.target;
      const key = f.key.value.trim();
      if (!key) return;
      f.querySelector("button[type=submit]").disabled = true;
      f.querySelector(".linian-msg").textContent = "Checking the key…";
      try {
        const info = await inspectKey(key);
        const all = workspaces().filter((w) => w.key !== key);
        const label = f.label.value.trim() || info.org;
        all.push({ label, key, org: info.org, urlKey: info.urlKey, teams: info.teams });
        saveWorkspaces(all);
        resetSession();
        repaint();
        refreshEditor();
        draw(`Connected to ${info.org}${info.viewer ? " as " + info.viewer : ""}.`);
      } catch (e) {
        draw(String(e.message || e), true);
      }
    });
    box.querySelectorAll("[data-del]").forEach((b) =>
      b.addEventListener("click", () => {
        const all = workspaces();
        all.splice(Number(b.dataset.del), 1);
        saveWorkspaces(all);
        resetSession();
        refreshEditor();
        draw("Removed.");
      }),
    );
    box.querySelectorAll("[data-test]").forEach((b) =>
      b.addEventListener("click", async () => {
        const all = workspaces();
        const w = all[Number(b.dataset.test)];
        b.disabled = true;
        try {
          const info = await inspectKey(w.key);
          Object.assign(w, { org: info.org, urlKey: info.urlKey, teams: info.teams, bad: false });
          saveWorkspaces(all);
          resetSession();
          refreshEditor();
          draw(`“${w.label}” works: ${info.teams.length} team${info.teams.length === 1 ? "" : "s"}.`);
        } catch (e) {
          draw(`“${w.label}”: ${e.message || e}`, true);
        }
      }),
    );
    setTimeout(() => box.querySelector("input[name=label]")?.focus(), 0);
  };
  draw();
}

function resetSession() {
  S.sessionDone.clear();
  S.missing.clear();
  S.warned.clear();
  S.memo = null;
}

function refreshEditor() {
  S.memo = null;
  try {
    globalThis.client?.editorView?.dispatch({});
  } catch {
    /* ignore */
  }
  const content = document.querySelector(".cm-content");
  if (content) chipRendered(content);
  repaint();
}

// ---------------------------------------------------------------- styles

const CSS = `
.linian-wrap{display:inline;}
.linian-chip{display:inline-flex;align-items:center;gap:.3em;padding:0 .45em;margin:0 .05em;border-radius:.45em;
  border:1px solid color-mix(in srgb,currentColor 22%,transparent);background:color-mix(in srgb,currentColor 7%,transparent);
  font-size:.88em;line-height:1.45;white-space:nowrap;vertical-align:baseline;text-decoration:none!important;color:inherit;cursor:pointer;}
.linian-chip:hover{background:color-mix(in srgb,currentColor 14%,transparent);}
.linian-id{font-weight:600;font-variant-numeric:tabular-nums;}
.linian-pri{font-size:.8em;}
.linian-dot{width:.62em;height:.62em;border-radius:50%;display:inline-block;flex:none;}
.linian-av{width:1.15em;height:1.15em;border-radius:50%;object-fit:cover;flex:none;}
.linian-x{white-space:normal;display:inline;padding:0 .4em;}
.linian-x .linian-title{font-weight:500;}
.linian-dot-t{margin:0 .25em;}
.linian-loading{opacity:.55;}
.linian-off{opacity:.55;border-style:dashed;cursor:help;}
.linian-stale{border-style:dashed;}
.linian-back{position:fixed;inset:0;z-index:10000;background:rgba(0,0,0,.35);display:flex;align-items:flex-start;justify-content:center;padding:8vh 12px 12px;box-sizing:border-box;}
.linian-modal{width:min(640px,100%);max-height:84vh;overflow:auto;border-radius:12px;box-shadow:0 12px 40px rgba(0,0,0,.3);
  background:var(--root-background-color,#fff);color:var(--root-color,#222);font-family:var(--ui-font,inherit);}
.linian-card{padding:16px 18px;display:flex;flex-direction:column;gap:10px;}
.linian-head{display:flex;align-items:center;gap:10px;}
.linian-cid{font-weight:700;font-variant-numeric:tabular-nums;}
.linian-pill{color:#fff;border-radius:999px;padding:1px 10px;font-size:.85em;font-weight:600;text-shadow:0 0 2px rgba(0,0,0,.35);}
.linian-x-btn{margin-left:auto;border:0;background:none;font-size:1.4em;line-height:1;cursor:pointer;color:inherit;opacity:.6;}
.linian-ctitle{margin:0;font-size:1.25em;line-height:1.3;}
.linian-meta{display:flex;flex-wrap:wrap;gap:6px 14px;font-size:.9em;opacity:.85;}
.linian-ws{border:1px solid currentColor;border-radius:6px;padding:0 5px;font-size:.85em;opacity:.8;}
.linian-desc{border-top:1px solid color-mix(in srgb,currentColor 15%,transparent);padding-top:8px;line-height:1.5;overflow-wrap:anywhere;}
.linian-desc pre{overflow:auto;padding:8px;border-radius:6px;background:color-mix(in srgb,currentColor 7%,transparent);}
.linian-desc code{font-size:.9em;}
.linian-desc blockquote{margin:0;padding-left:10px;border-left:3px solid color-mix(in srgb,currentColor 25%,transparent);}
.linian-desc h3,.linian-desc h4,.linian-desc h5,.linian-desc h6{margin:.6em 0 .2em;}
.linian-empty,.linian-muted{opacity:.6;}
.linian-foot,.linian-row{display:flex;align-items:center;gap:10px;flex-wrap:wrap;}
.linian-foot{justify-content:space-between;border-top:1px solid color-mix(in srgb,currentColor 15%,transparent);padding-top:10px;}
.linian-fresh{font-size:.85em;opacity:.7;}
.linian-warn{color:#c0392b;opacity:1;}
.linian-btn,.linian-card button:not(.linian-x-btn){border:1px solid color-mix(in srgb,currentColor 25%,transparent);background:var(--ui-accent-color,#5e6ad2);color:var(--ui-accent-contrast-color,#fff);
  border-radius:8px;padding:5px 12px;font:inherit;cursor:pointer;text-decoration:none!important;}
.linian-card button:not(.linian-x-btn):not(.linian-btn){background:transparent;color:inherit;}
.linian-btn{margin-left:auto;}
.linian-note{margin:0;font-size:.85em;opacity:.75;}
.linian-wslist{list-style:none;margin:0;padding:0;display:flex;flex-direction:column;gap:8px;}
.linian-wslist li{display:flex;justify-content:space-between;gap:10px;align-items:center;padding:8px 10px;border-radius:8px;border:1px solid color-mix(in srgb,currentColor 15%,transparent);}
.linian-form{display:flex;flex-direction:column;gap:8px;border-top:1px solid color-mix(in srgb,currentColor 15%,transparent);padding-top:10px;}
.linian-form label{display:flex;flex-direction:column;gap:3px;font-size:.9em;}
.linian-form input{font:inherit;padding:6px 8px;border-radius:6px;border:1px solid color-mix(in srgb,currentColor 25%,transparent);background:transparent;color:inherit;}
.linian-msg{font-size:.9em;}
`;

function ensureStyle() {
  let el = document.getElementById("linian-style");
  if (!el) {
    el = document.createElement("style");
    el.id = "linian-style";
    document.head.append(el);
  }
  if (el.textContent !== CSS) el.textContent = CSS;
}

// ---------------------------------------------------------------- entry points (called from the library page)

export function install(priorityIcons, avatars, autoRefresh, refreshHours, maxCache, notify) {
  const before = JSON.stringify(S.settings);
  S.settings = {
    priorityIcons: priorityIcons !== false,
    avatars: avatars !== false,
    autoRefresh: autoRefresh !== false,
    refreshHours: Number(refreshHours) > 0 ? Number(refreshHours) : 6,
    maxCache: Number(maxCache) > 0 ? Number(maxCache) : 1000,
  };
  if (typeof notify === "function") S.notify = notify;
  ensureStyle();
  if (!S.clickBound) {
    document.addEventListener("click", onChipClick, true);
    S.clickBound = true;
  }
  loadCache();
  const status = attach();
  if (JSON.stringify(S.settings) !== before) repaint();
  if (status === "no-classes") {
    // Nothing decorated in this page yet: try again once it has rendered.
    setTimeout(() => attach(), 800);
    return null;
  }
  return status === "ok" || status === "no-editor" ? null : status;
}

export function refresh() {
  resetSession();
  const ids = new Set([...document.querySelectorAll(".linian-wrap[data-lin]")].map((el) => el.dataset.lin));
  for (const id of ids) enqueue(id);
  refreshEditor();
  return ids.size;
}

export async function clearCache() {
  S.cache.clear();
  resetSession();
  try {
    await dbRun("readwrite", (s) => s.clear());
  } catch {
    /* ignore */
  }
  refreshEditor();
}

export function version() {
  return VERSION;
}
