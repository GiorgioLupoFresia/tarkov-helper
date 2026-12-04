/* Data layer: downloads the tarkov.dev JSON dumps (PvP = "regular" game mode),
 * caches them in IndexedDB and exposes helpers for names, categories and prices. */
(function () {
  'use strict';

  const BASE = 'https://json.tarkov.dev/regular/';
  const FILES = ['items', 'items_en', 'traders', 'traders_en', 'tasks', 'tasks_en', 'maps', 'maps_en', 'hideout', 'hideout_en', 'crafts', 'barters'];
  const MAP_META_URL = 'https://raw.githubusercontent.com/the-hideout/tarkov-dev/main/src/data/maps.json';
  const TTL_PRICES = 2 * 3600 * 1000;      // items (prices) refresh every 2h
  const TTL_STATIC = 24 * 3600 * 1000;     // everything else daily

  // ---------- IndexedDB cache ----------
  function idb() {
    return new Promise((res, rej) => {
      const r = indexedDB.open('tarkov-helper', 1);
      r.onupgradeneeded = () => r.result.createObjectStore('files');
      r.onsuccess = () => res(r.result);
      r.onerror = () => rej(r.error);
    });
  }
  async function cacheGet(key) {
    try {
      const db = await idb();
      return await new Promise((res) => {
        const q = db.transaction('files').objectStore('files').get(key);
        q.onsuccess = () => res(q.result || null);
        q.onerror = () => res(null);
      });
    } catch (e) { return null; }
  }
  async function cacheSet(key, value) {
    try {
      const db = await idb();
      await new Promise((res) => {
        const tx = db.transaction('files', 'readwrite');
        tx.objectStore('files').put(value, key);
        tx.oncomplete = res; tx.onerror = res;
      });
    } catch (e) { /* cache is best-effort */ }
  }

  async function fetchJson(name, url, ttl, force) {
    const cached = await cacheGet(name);
    if (!force && cached && Date.now() - cached.time < ttl) return { json: cached.json, time: cached.time, lm: cached.lm };
    try {
      const r = await fetch(url, { cache: 'no-cache' });
      if (!r.ok) throw new Error(name + ': HTTP ' + r.status);
      const json = await r.json();
      const time = Date.now();
      const lm = r.headers.get('last-modified');
      await cacheSet(name, { time, json, lm });
      return { json, time, lm };
    } catch (e) {
      if (cached) return { json: cached.json, time: cached.time, lm: cached.lm, stale: true };
      throw e;
    }
  }

  const asList = (x) => (Array.isArray(x) ? x : Object.values(x || {}));

  // ---------- DB ----------
  const DB = {
    ready: false,
    updated: 0,
    items: {}, cats: {}, traders: {}, tasks: [], taskById: {}, questItems: {}, maps: [], mapById: {}, mapMeta: [],
    flea: { minPlayerLevel: 15 },
    tr: {},
  };

  DB.load = async function (onProgress, force) {
    let done = 0;
    const total = FILES.length + 1;
    const step = (label) => onProgress && onProgress(++done / total, label);
    const raw = {};
    let oldest = Date.now();
    let itemsLM = null;
    await Promise.all(FILES.map(async (f) => {
      const ttl = f === 'items' ? TTL_PRICES : TTL_STATIC;
      const r = await fetchJson(f, BASE + f, ttl, force);
      raw[f] = r.json; oldest = Math.min(oldest, r.time);
      if (f === 'items') itemsLM = r.lm || null;
      step(f);
    }));
    try {
      const r = await fetchJson('mapmeta', MAP_META_URL, TTL_STATIC * 7, force);
      DB.mapMeta = r.json;
    } catch (e) { DB.mapMeta = []; }
    step('mapmeta');

    // translations: merge all *_en dictionaries
    DB.tr = Object.assign({}, raw.items_en.data, raw.traders_en.data, raw.tasks_en.data, raw.maps_en.data, raw.hideout_en.data);

    applyItems(raw.items.data, itemsLM);
    DB.traders = {};
    for (const t of asList(raw.traders.data)) DB.traders[t.id] = t;
    DB.allTasks = asList(raw.tasks.data.tasks);
    DB.hidden = new Set();
    DB.prestigeLevel = {};
    for (const pr of asList(raw.tasks.data.prestige)) DB.prestigeLevel[pr.id] = pr.prestigeLevel;
    // traders that must be unlocked by a quest (Jaeger: Introduction, Ref: Easy Money - Part 1)
    DB.traderUnlockQuest = {};
    for (const t of DB.allTasks) for (const tr of (t.finishRewards && t.finishRewards.traderUnlock) || []) DB.traderUnlockQuest[tr] = t.id;
    applyTaskFilter();
    DB.taskById = {};
    for (const t of DB.tasks) DB.taskById[t.id] = t;
    DB.questItems = raw.tasks.data.questItems || {};
    DB.maps = asList(raw.maps.data.maps);
    DB.mobs = {};
    for (const m of asList(raw.maps.data.mobs)) DB.mobs[m.id] = m;
    DB.containerTypes = {};
    for (const c of asList(raw.maps.data.lootContainers)) DB.containerTypes[c.id] = c;
    DB.crafts = asList(raw.crafts.data);
    DB.barters = asList(raw.barters.data);
    DB.mapById = {};
    for (const m of DB.maps) DB.mapById[m.id] = m;
    DB.hideout = asList(raw.hideout.data);
    DB.stationById = {};
    for (const st of DB.hideout) DB.stationById[st.id] = st;
    DB.ready = true;
    metaCache = null;
    // quest loyalty levels from the wiki: wait up to 8 s, otherwise finish in the background
    const wiki = DB.loadWikiLL(force).then((ok) => {
      if (ok) { DB.version = (DB.version || 0) + 1; window.dispatchEvent(new Event('th-questmeta')); }
      return ok;
    });
    await Promise.race([wiki, new Promise((r) => setTimeout(r, 8000))]);
  };

  function applyItems(d, lm) {
    DB.items = d.items;
    DB.flea = d.fleaMarket || DB.flea;
    DB.cats = {};
    for (const c of asList(d.itemCategories)) DB.cats[c.id] = c;
    DB.pricesLM = lm;
    // most recent flea scan in the data: used to tell fresh prices from stale ones
    DB.latestScan = 0;
    for (const it of Object.values(DB.items)) { const t = Date.parse(it.lastScan) || 0; if (t > DB.latestScan) DB.latestScan = t; }
    DB.updated = lm ? new Date(lm).getTime() : Date.now();
    priceCache = {};
    window.dispatchEvent(new CustomEvent('th-prices', { detail: { updated: DB.updated } }));
  }

  /** Checks tarkov.dev for newer prices (at most once a minute). The browser revalidates its HTTP
   * cache, so if nothing changed no data is downloaded and nothing is re-parsed.
   * Returns true when new prices were loaded. Never throws: offline -> keeps current prices. */
  let lastCheck = 0;
  DB.refreshPrices = async function () {
    if (Date.now() - lastCheck < 60 * 1000) return false;
    lastCheck = Date.now();
    try {
      const r = await fetch(BASE + 'items', { cache: 'no-cache' });
      if (!r.ok) return false;
      const lm = r.headers.get('last-modified');
      if (lm && lm === DB.pricesLM) { r.body && r.body.cancel && r.body.cancel(); return false; }
      const json = await r.json();
      applyItems(json.data, lm);
      cacheSet('items', { time: Date.now(), json, lm });
      return true;
    } catch (e) {
      return false;
    }
  };

  DB.t = (key) => (key == null ? '' : (DB.tr[key] != null ? DB.tr[key] : key));
  DB.itemName = (id) => {
    const it = DB.items[id];
    if (it) return DB.t(it.name);
    const q = DB.questItems[id];
    if (q) return DB.t(q.name);
    return id;
  };
  DB.itemShort = (id) => { const it = DB.items[id] || DB.questItems[id]; return it ? DB.t(it.shortName) : id; };
  DB.icon = (id) => { const it = DB.items[id] || DB.questItems[id]; return it ? it.iconLink : ''; };
  DB.traderName = (id) => { const t = DB.traders[id]; return t ? DB.t(t.name) : id; };
  DB.taskName = (id) => { const t = DB.taskById[id]; return t ? DB.t(t.name) : id; };
  DB.mapName = (id) => { const m = DB.mapById[id]; return m ? DB.t(m.name) : id; };
  DB.stationName = (id) => { const s = DB.stationById[id]; return s ? DB.t(s.name) : id; };
  DB.catNames = (it) => (it.categories || []).map((c) => DB.cats[c] && DB.cats[c].normalizedName).filter(Boolean);
  DB.catLabel = (it) => { const c = DB.cats[(it.categories || [])[0]]; return c ? DB.t(c.name) : ''; };
  DB.props = (it) => (it && it.properties) || {};

  // ---------- settings ----------
  const SETTINGS_KEY = 'th-settings';
  const defaults = () => ({
    playerLevel: 15,
    flea: true,
    fleaPrice: 'avg',          // 'avg' (24h average, closer to what you pay) | 'low' (last lowest offer)
    autoRefresh: true,         // check for new prices before every calculation
    fleaStrict: true,          // ignore flea prices that are stale or have too few offers
    faction: '',               // 'BEAR' | 'USEC' | '' (unknown: show both)
    prestige: 0,               // prestige level reached
    traders: {},               // normalizedName -> loyalty level (0 = not available)
  });
  DB.settings = Object.assign(defaults(), JSON.parse(localStorage.getItem(SETTINGS_KEY) || '{}'));
  // the lowest offer is often gone by the time you open the flea: switch existing profiles to the 24h average once
  if (!DB.settings.priceFix1) { DB.settings.fleaPrice = 'avg'; DB.settings.priceFix1 = true; localStorage.setItem(SETTINGS_KEY, JSON.stringify(DB.settings)); }
  DB.saveSettings = () => { DB.version = (DB.version || 0) + 1; if (DB.allTasks) applyTaskFilter(); localStorage.setItem(SETTINGS_KEY, JSON.stringify(DB.settings)); priceCache = {}; };

  /** traders that actually sell things, with their max loyalty level */
  DB.sellingTraders = function () {
    const ids = new Set();
    for (const it of Object.values(DB.items)) for (const o of it.buyFromTrader || []) ids.add(o.trader);
    return [...ids].map((id) => DB.traders[id]).filter(Boolean)
      .sort((a, b) => DB.traderName(a.id).localeCompare(DB.traderName(b.id)));
  };
  DB.traderLevel = function (traderId) {
    const t = DB.traders[traderId];
    if (!t) return 0;
    const v = DB.settings.traders[t.normalizedName];
    return v == null ? 1 : v;
  };

  // ---------- player profile (filled in by hand) ----------
  const PROFILE_KEY = 'th-profile';
  DB.profile = Object.assign({ done: [], hideout: {}, llOverride: {}, unlocked: {}, story: {}, prices: {}, obj: {}, notInGame: {} }, JSON.parse(localStorage.getItem(PROFILE_KEY) || '{}'));
  DB.story = [];
  let doneSet = new Set(DB.profile.done);
  DB.pversion = 0; // bumps whenever the profile changes (DB.version: settings/import)
  DB.saveProfile = () => { DB.pversion++; priceCache = {}; DB.profile.done = [...doneSet]; localStorage.setItem(PROFILE_KEY, JSON.stringify(DB.profile)); };
  DB.isDone = (taskId) => doneSet.has(taskId);
  // ---------- objective (sub-task) progress, e.g. 2 of 5 kills ----------
  DB.objTotal = (o) => Math.max(1, o.count || 1);
  DB.objProgress = (o) => Math.min(DB.objTotal(o), (DB.profile.obj && DB.profile.obj[o.id]) || 0);
  DB.objDone = (o) => DB.objProgress(o) >= DB.objTotal(o);
  DB.objRemaining = (o) => DB.objTotal(o) - DB.objProgress(o);
  DB.setObjProgress = (id, n) => {
    if (!DB.profile.obj) DB.profile.obj = {};
    if (n > 0) DB.profile.obj[id] = n; else delete DB.profile.obj[id];
    DB.saveProfile();
  };
  /** required objectives of a quest: how many are done */
  DB.objSummary = (t) => {
    const req = t.objectives.filter((o) => !o.optional);
    return { done: req.filter((o) => DB.objDone(o)).length, total: req.length };
  };
  /** quest requirements: tarkov.dev ones plus the ones only the wiki lists ("previous" field) */
  DB.extraReq = new Map();
  DB.special = new Map();
  DB.reqs = (t) => {
    const extra = DB.extraReq.get(t.id);
    return extra ? (t.taskRequirements || []).concat(extra) : (t.taskRequirements || []);
  };
  /** quests whose start needs something that is not a quest (story chapter, event): the user confirms it */
  DB.setUnlocked = (taskId, yes) => {
    if (!DB.profile.unlocked) DB.profile.unlocked = {};
    if (yes) DB.profile.unlocked[taskId] = true; else delete DB.profile.unlocked[taskId];
    DB.saveProfile();
  };
  /** the user says a quest the data calls available is not offered in game (yet) */
  DB.setNotInGame = (taskId, yes) => {
    if (!DB.profile.notInGame) DB.profile.notInGame = {};
    if (yes) DB.profile.notInGame[taskId] = true; else delete DB.profile.notInGame[taskId];
    DB.saveProfile();
  };
  DB.isNotInGame = (taskId) => !!(DB.profile.notInGame && DB.profile.notInGame[taskId]);
  /** quests selected in the planner count as "accepted" for requirements like "Accept [[X]]" */
  const plannedSet = () => new Set(JSON.parse(localStorage.getItem('th-quests') || '[]'));
  /** mark a quest done/undone; when marking done, also marks every quest required before it. Returns ids changed. */
  let depMap = null;
  function dependents(id) {
    if (!depMap) {
      depMap = new Map();
      for (const t of DB.tasks) for (const r of DB.reqs(t)) {
        if (!r.task || !(r.status || []).includes('complete')) continue;
        if (!depMap.has(r.task)) depMap.set(r.task, []);
        depMap.get(r.task).push(t.id);
      }
    }
    return depMap.get(id) || [];
  }
  // ---------- quest classification: loyalty level band + "essential" tags ----------
  let metaCache = null;
  /** LL band of a quest: the trader LL it explicitly requires (inherited along its chain for the same trader),
   * or the LL whose player-level threshold matches the quest's minimum level, whichever is higher. */
  const wikiTitle = (t) => decodeURIComponent((t.wikiLink || '').split('/wiki/')[1] || '').replace(/_/g, ' ');
  /** LL corrections checked in game where the wiki has no "LL requirement" field (quest name -> LL) */
  const LL_FIX = { 'The Tarkov Butcher': 2 };
  // "essential" quests in game: they sit at a loyalty level but do NOT count for the
  // "complete N quests of this trader at this LL" unlocks (checked in game by the user)
  const TIER_EXCLUDE = new Set(['Irresistible']);
  DB.countsForTier = (t) => !TIER_EXCLUDE.has(DB.t(t.name)) && !TIER_EXCLUDE.has(t.name);
  /** set (or clear with null) the user's own LL correction for a quest */
  DB.setQuestLL = function (taskId, ll) {
    if (!DB.profile.llOverride) DB.profile.llOverride = {};
    if (ll) DB.profile.llOverride[taskId] = ll; else delete DB.profile.llOverride[taskId];
    metaCache = null;
    DB.version = (DB.version || 0) + 1;
    DB.saveProfile();
  };
  DB.isLLOverridden = (taskId) => !!(DB.profile.llOverride && DB.profile.llOverride[taskId]);
  function questLL(t, seen) {
    const ov = (DB.profile.llOverride && DB.profile.llOverride[t.id]) || LL_FIX[DB.t(t.name)];
    if (ov) return { ll: ov, explicit: true };
    const tr = DB.traders[t.trader];
    // wiki "LL requirement": a number, 0 when the field is empty (chained quest), undefined when unknown
    const w = DB.wikiLL ? DB.wikiLL[wikiTitle(t)] : undefined;
    let ll = w > 0 ? w : 1, explicit = w > 0;
    for (const r of t.traderRequirements || []) {
      if (r.trader === t.trader && (r.requirementType || 'level') === 'level' && r.value > ll) { ll = r.value; explicit = true; }
    }
    for (const r of DB.reqs(t)) {
      const pre = DB.taskById[r.task];
      if (!pre || pre.trader !== t.trader || seen.has(pre.id)) continue;
      seen.add(pre.id);
      const m = questLL(pre, seen);
      if (m.ll > ll) { ll = m.ll; explicit = explicit || m.explicit; }
    }
    // no wiki data for this quest: estimate from the player level thresholds of the trader's LLs
    if (w === undefined && tr && tr.levels && tr.levels.length > 1) {
      for (const L of tr.levels) if (L.level > ll && (L.requiredPlayerLevel || 0) > 1 && (t.minPlayerLevel || 0) >= L.requiredPlayerLevel) ll = L.level;
    }
    return { ll, explicit };
  }
  function descendantsCount(id) {
    const seen = new Set();
    const stack = [id];
    while (stack.length) for (const d of dependents(stack.pop())) if (!seen.has(d)) { seen.add(d); stack.push(d); }
    return seen.size;
  }
  /** { ll, llExplicit, tags: [{key, label}], essential } */
  DB.questMeta = function (t) {
    if (!metaCache) metaCache = new Map();
    if (metaCache.has(t.id)) return metaCache.get(t.id);
    const { ll, explicit } = questLL(t, new Set([t.id]));
    const fr = t.finishRewards || {};
    const tags = [];
    if (t.kappaRequired) tags.push({ key: 'kappa', label: 'Kappa' });
    if (t.lightkeeperRequired) tags.push({ key: 'kappa', label: 'Lightkeeper' });
    if ((fr.traderUnlock || []).length) tags.push({ key: 'trader', label: 'Sblocca ' + fr.traderUnlock.map(DB.traderName).join(', ') });
    if ((fr.offerUnlock || []).length) tags.push({ key: 'offers', label: fr.offerUnlock.length === 1 ? '1 offerta' : fr.offerUnlock.length + ' offerte' });
    if ((fr.craftUnlock || []).length) tags.push({ key: 'craft', label: 'Craft' });
    const desc = descendantsCount(t.id);
    if (desc >= 8) tags.push({ key: 'chain', label: '+' + desc + ' quest' });
    const meta = { ll, llExplicit: explicit, tags, desc, essential: tags.length > 0 };
    metaCache.set(t.id, meta);
    return meta;
  };
  /** Loyalty level of each quest as listed on the official wiki (field "LL requirement" of the quest infobox).
   * 11 small API calls, cached for a week. Resolves to true when data is available. */
  /** quests shown everywhere: not removed from the game, and of your faction (if you set it in the profile) */
  function applyTaskFilter() {
    const f = DB.settings.faction;
    DB.tasks = (DB.allTasks || []).filter((t) => !(DB.hidden && DB.hidden.has(t.id))
      && (!f || !t.factionName || t.factionName === 'Any' || t.factionName === f));
    if (typeof metaCache !== 'undefined') metaCache = null;
    depMap = null;
  }

  // ---------- wiki: removed quests, LL, missing requirements, story chapters ----------
  const WIKI_API = 'https://escapefromtarkov.fandom.com/api.php?format=json&formatversion=2&origin=*&';
  /** wikitext -> plain text */
  const wikiClean = (s) => String(s || '')
    .replace(/<gallery[\s\S]*?<\/gallery>/gi, ' ').replace(/(^|\n)\s*(?:\[\[)?File:[^\n]*/gi, '$1')
    .replace(/<br\s*\/?>/gi, ' ').replace(/<[^>]+>/g, '')
    .replace(/\[\[(?:[^\]|]*\|)?([^\]]*)\]\]/g, '$1').replace(/\{\{[^}]*\}\}/g, '')
    .replace(/'''?/g, '').replace(/\s+/g, ' ').trim();
  /** text of a "==Name==" section */
  function wikiSection(text, name) {
    const re = new RegExp('(^|\\n)==\\s*' + name + '\\s*==[^\\n]*\\n', 'i');
    const m = re.exec(text || '');
    if (!m) return '';
    const start = m.index + m[0].length;
    const next = text.slice(start).search(/\n==[^=]/);
    return next < 0 ? text.slice(start) : text.slice(start, start + next);
  }
  const wikiLinks = (s) => [...String(s || '').matchAll(/\[\[([^\]|#]+)(#[^\]|]*)?(\|[^\]]*)?\]\]/g)].map((m) => m[1].trim().replace(/_/g, ' '));

  /** apply wiki data to the quest list */
  function applyWiki(data) {
    DB.wikiLL = data.ll || {};
    const hist = new Set(data.hist || []);
    DB.hidden = new Set(DB.allTasks.filter((t) => hist.has(wikiTitle(t))).map((t) => t.id));
    applyTaskFilter();
    DB.story = (data.story || []).map((c) => parseChapter(c));
    orderStory();
    const chapterByName = new Map();
    for (const c of DB.story) { chapterByName.set(c.title.toLowerCase(), c); chapterByName.set(c.name.toLowerCase(), c); }
    const byTitle = new Map();
    for (const t of DB.tasks) { byTitle.set(wikiTitle(t).toLowerCase(), t); byTitle.set(DB.t(t.name).toLowerCase(), t); }
    const traderByName = new Map(Object.values(DB.traders).map((tr) => [DB.t(tr.name).toLowerCase(), tr]));
    DB.extraReq = new Map();
    DB.special = new Map();
    for (const t of DB.tasks) {
      const title = wikiTitle(t);
      const prev = (data.prev || {})[title] || '';
      const reqText = (data.reqText || {})[title] || '';
      const have = new Set((t.taskRequirements || []).map((r) => r.task));
      const extra = [];
      const specials = [];
      // one requirement source line at a time: "or" between quests = any one of them
      const lines = (reqText ? reqText.split('\n') : [prev]).map((l) => l.trim()).filter(Boolean);
      for (const line of lines) {
        const plain = wikiClean(line).replace(/^\*+\s*/, '');
        const links = wikiLinks(line).map((x) => x.toLowerCase()).filter((x) => x !== title.toLowerCase());
        const quests = links.map((x) => byTitle.get(x)).filter((q) => q && q.id !== t.id && DB.t(q.name) !== DB.t(t.name));
        const chapter = links.map((x) => chapterByName.get(x)).find(Boolean);
        const ll = plain.match(/loyalty level (\d)/i);
        const lvl = plain.match(/(?:must be|reach)\s+(?:player\s+)?level (\d+)/i);
        if (ll) {
          const traders = links.map((x) => traderByName.get(x)).filter(Boolean);
          for (const tr of traders) extra.push({ trader: tr.id, value: +ll[1], kind: 'trader' });
          if (traders.length) continue;
        }
        if (lvl) { extra.push({ level: +lvl[1], kind: 'level' }); continue; }
        if (chapter) { extra.push({ chapter: chapter.title, text: plain, kind: 'story' }); continue; }
        if (quests.length) {
          const accept = /^accept\b/i.test(plain);
          const status = accept ? ['active'] : ['complete'];
          if (quests.length > 1 && /\bor\b/i.test(plain)) {
            if (!quests.some((q) => have.has(q.id))) extra.push({ anyOf: quests.map((q) => q.id), status });
          } else {
            for (const q of quests) if (!have.has(q.id)) { extra.push({ task: q.id, status }); have.add(q.id); }
          }
          continue;
        }
        if (!reqText) {
          // "previous" field without quest links (e.g. "See requirements" with no section found)
          if (plain && !/^(none|-)$/i.test(plain)) specials.push('vedi la wiki');
          continue;
        }
        if (/complete the quests/i.test(plain)) continue;
        if (plain.length > 3) specials.push(plain);
      }
      if (extra.length) DB.extraReq.set(t.id, extra);
      if (specials.length) DB.special.set(t.id, specials.join(' · '));
    }
    metaCache = null;
    depMap = null;
  }

  // ---------- main story chapters ----------
  function parseChapter(c) {
    const steps = [];
    for (const raw of wikiSection(c.text, 'Objectives').split('\n')) {
      const m = raw.match(/^(\*+)\s*(.*)$/);
      if (!m) continue;
      let text = wikiClean(m[2]);
      const optional = /\(optional\)/i.test(text);
      text = text.replace(/\(optional\)\s*/i, '').trim();
      if (text) steps.push({ text, depth: m[1].length - 1, optional });
    }
    return {
      title: c.title,
      name: c.title.replace(/\s*\(story chapter\)\s*$/i, ''),
      requirements: wikiClean(wikiSection(c.text, 'Requirements')),
      requires: wikiLinks(wikiSection(c.text, 'Requirements')),
      steps,
    };
  }
  /** chapters ordered by the chapter their requirements mention (Tour first) */
  function orderStory() {
    const names = new Map(DB.story.map((c) => [c.title.toLowerCase(), c]));
    for (const c of DB.story) c.after = c.requires.map((x) => names.get(x.toLowerCase())).filter((x) => x && x !== c);
    const out = [], seen = new Set();
    const visit = (c, stack = new Set()) => {
      if (seen.has(c) || stack.has(c)) return;
      stack.add(c);
      for (const p of c.after) visit(p, stack);
      seen.add(c); out.push(c);
    };
    // Tour starts automatically; The Ticket is the finale; the other chapters run in parallel
    const first = (c) => /automatically/i.test(c.requirements);
    const rank = (c) => (first(c) ? 0 : c.after.some(first) ? 0.5 : /^the ticket$/i.test(c.name) ? 2 : 1);
    for (const c of [...DB.story].sort((a, b) => rank(a) - rank(b) || a.after.length - b.after.length || a.name.localeCompare(b.name))) visit(c);
    out.sort((a, b) => rank(a) - rank(b));
    DB.story = out;
  }

  DB.loadWikiLL = async function (force) {
    const cached = await cacheGet('wiki4');
    if (!force && cached && Date.now() - cached.time < 7 * 24 * 3600 * 1000) { applyWiki(cached.json); return true; }
    try {
      const titles = [...new Set(DB.allTasks.map(wikiTitle).filter(Boolean))];
      const out = {};
      const hist = [];
      const prev = {};
      const batches = [];
      for (let i = 0; i < titles.length; i += 50) batches.push(titles.slice(i, i + 50));
      const query = async (params, list) => {
        const res = {};
        for (let i = 0; i < list.length; i += 50) {
          const j = await (await fetch(WIKI_API + params + '&titles=' + encodeURIComponent(list.slice(i, i + 50).join('|')))).json();
          const back = {};
          for (const n of (j.query && j.query.normalized) || []) back[n.to] = n.from;
          for (const r of (j.query && j.query.redirects) || []) back[r.to] = back[r.from] || r.from;
          for (const pg of (j.query && j.query.pages) || []) {
            const text = (pg.revisions && pg.revisions[0] && pg.revisions[0].slots && pg.revisions[0].slots.main.content) || '';
            res[pg.title] = text;
            if (back[pg.title]) res[back[pg.title]] = text;
          }
        }
        return res;
      };
      const heads = {};
      await Promise.all(batches.map(async (b) => Object.assign(heads, await query('action=query&prop=revisions&rvprop=content&rvslots=main&rvsection=0&redirects=1', b))));
      for (const [title, text] of Object.entries(heads)) {
        if (/\{\{\s*Historical content/i.test(text)) hist.push(title);
        const pv = text.match(/\|\s*previous\s*=([^\n]*)/i);
        if (pv && pv[1].trim()) prev[title] = pv[1].trim();
        const m = text.match(/\|\s*LL requirement\s*=\s*([^\n|]*)/i);
        if (!m) continue;
        const v = parseInt(m[1], 10);
        out[title] = Number.isFinite(v) ? v : 0;
      }
      if (!Object.keys(out).length) throw new Error('empty');
      // quests that send to their "Requirements" section, and the story chapters
      const special = Object.keys(prev).filter((k) => /#\s*requirements|see requirements/i.test(prev[k]));
      let chapters = [];
      try {
        const cat = await (await fetch(WIKI_API + 'action=query&list=categorymembers&cmlimit=100&cmtitle=' + encodeURIComponent('Category:Story chapters'))).json();
        chapters = ((cat.query && cat.query.categorymembers) || []).map((m) => m.title).filter((x) => !/^story chapters$/i.test(x) && !/:/.test(x));
      } catch (e) { /* story is optional */ }
      const full = await query('action=query&prop=revisions&rvprop=content&rvslots=main&redirects=1', [...new Set([...special, ...chapters])]);
      const reqText = {};
      for (const k of special) if (full[k]) reqText[k] = wikiSection(full[k], 'Requirements');
      const story = chapters.filter((c) => full[c]).map((c) => ({ title: c, text: wikiSection(full[c], 'Requirements') ? '==Requirements==\n' + wikiSection(full[c], 'Requirements') + '\n==Objectives==\n' + wikiSection(full[c], 'Objectives') : full[c] }));
      const data = { ll: out, hist, prev, reqText, story };
      applyWiki(data);
      await cacheSet('wiki4', { time: Date.now(), json: data });
      return true;
    } catch (e) {
      if (cached) { applyWiki(cached.json); return true; }
      return false;
    }
  };

  /** filter helper shared by the quest tab and the profile */
  DB.questMatches = function (t, llFilter, importance) {
    const m = DB.questMeta(t);
    if (llFilter && m.ll !== +llFilter) return false;
    if (importance === 'essential') return m.essential;
    if (importance) return m.tags.some((x) => x.key === importance);
    return true;
  };
  DB.questBadges = function (t) {
    const m = DB.questMeta(t);
    return m.tags.map((x) => `<span class="qb qb-${x.key}">${DB.esc(x.label)}</span>`).join('');
  };
  DB.IMPORTANCE_OPTIONS = `<option value="">Tutte</option>
    <option value="essential">Essenziali (qualsiasi motivo)</option>
    <option value="kappa">Kappa</option>
    <option value="trader">Sbloccano un trader</option>
    <option value="offers">Sbloccano offerte dei trader</option>
    <option value="craft">Sbloccano craft</option>
    <option value="chain">Sbloccano molte altre quest</option>`;

  /** trader offers that completed quests unlocked */
  DB.questUnlocks = function () {
    const out = [];
    for (const it of Object.values(DB.items)) for (const o of it.buyFromTrader || []) {
      if (o.taskUnlock) out.push({ item: it.id, trader: o.trader, level: o.minTraderLevel, task: o.taskUnlock, done: doneSet.has(o.taskUnlock) });
    }
    return out;
  };
  DB.setDone = function (taskId, done) {
    const changed = [];
    if (!done) {
      // un-marking a quest also un-marks every completed quest that needed it
      const stack = [taskId];
      while (stack.length) {
        const id = stack.pop();
        if (!doneSet.delete(id)) continue;
        changed.push(id);
        for (const dep of dependents(id)) if (doneSet.has(dep)) stack.push(dep);
      }
      DB.saveProfile();
      return changed;
    }
    const stack = [taskId];
    while (stack.length) {
      const id = stack.pop();
      if (doneSet.has(id)) continue;
      doneSet.add(id); changed.push(id);
      const t = DB.taskById[id];
      for (const r of t ? DB.reqs(t) : []) if (r.task && (r.status || []).includes('complete') && !DB.hidden.has(r.task)) stack.push(r.task);
    }
    DB.saveProfile();
    return changed;
  };
  /** 'done' | 'available' | 'locked', plus the reasons when locked */
  DB.taskStatus = function (t) {
    if (doneSet.has(t.id)) return { status: 'done', why: [] };
    const why = [];
    if ((t.minPlayerLevel || 0) > DB.settings.playerLevel) why.push('Livello ' + t.minPlayerLevel);
    let planned = null, failedReq = false;
    const seenWhy = new Set();
    if (t.requiredPrestige) {
      const need = DB.prestigeLevel[t.requiredPrestige] || 1;
      if ((DB.settings.prestige || 0) < need) why.push('Richiede Prestige ' + need);
    }
    const unlockQ = DB.traderUnlockQuest && DB.traderUnlockQuest[t.trader];
    if (unlockQ && unlockQ !== t.id && !doneSet.has(unlockQ)) why.push(DB.traderName(t.trader) + ' non ancora sbloccato (completa «' + DB.taskName(unlockQ) + '»)');
    for (const r of DB.reqs(t)) {
      const st = r.status || [];
      if (r.kind === 'trader') {
        if (DB.traderLevel(r.trader) < r.value) why.push(DB.traderName(r.trader) + ' LL' + r.value);
        continue;
      }
      if (r.kind === 'level') {
        if (DB.settings.playerLevel < r.level) why.push('Livello ' + r.level);
        continue;
      }
      if (r.kind === 'story') {
        if (!DB.storyReqMet(r.chapter, r.text)) why.push('Storia «' + DB.storyName(r.chapter) + '»: ' + r.text);
        continue;
      }
      if (r.anyOf) {
        if (r.anyOf.some((id) => doneSet.has(id) || (DB.hidden && DB.hidden.has(id)))) continue;
        why.push('Prima una tra: ' + r.anyOf.map(DB.taskName).join(' / '));
        continue;
      }
      if (doneSet.has(r.task) || (DB.hidden && DB.hidden.has(r.task))) continue;
      if (st.length === 1 && st[0] === 'failed') {
        // only available if the other quest was FAILED: the user confirms it with "ce l'ho"
        if (!(DB.profile.unlocked && DB.profile.unlocked[t.id])) { why.push('Richiede di aver fallito: ' + DB.taskName(r.task)); failedReq = true; }
        continue;
      }
      if (st.length === 1 && st[0] === 'active') {
        // needs the other quest accepted: counts once it is selected in the planner (or completed)
        if (!planned) planned = plannedSet();
        if (planned.has(r.task)) continue;
        why.push('Accetta prima: ' + DB.taskName(r.task));
        continue;
      }
      why.push('Prima: ' + DB.taskName(r.task));
    }
    // tiered unlocks inside a loyalty level: "complete N quests of this trader at this LL first"
    // (tarkov.dev: otherRequirements of type globalVariable, a counter shared by the quests of the same trader/LL)
    for (const o of t.otherRequirements || []) {
      if (o.type !== 'globalVariable' || !(o.value > 0)) continue;
      const ll = DB.questMeta(t).ll;
      const tier = DB.tasks.filter((x) => x.trader === t.trader && x.id !== t.id && DB.questMeta(x).ll === ll && DB.countsForTier(x));
      const doneN = tier.filter((x) => doneSet.has(x.id)).length;
      const need = o.compareMethod === '>' ? o.value + 1 : o.value;
      if (doneN < need) why.push(`Completa ${need} quest di ${DB.traderName(t.trader)} LL${ll} (fatte ${doneN})`);
    }
    const special = DB.special.get(t.id);
    const needsSpecial = !!special && !(DB.profile.unlocked && DB.profile.unlocked[t.id]);
    if (needsSpecial) why.push('Requisito speciale: ' + special);
    for (const r of t.traderRequirements || []) {
      if (r.requirementType === 'level' && DB.traderLevel(r.trader) < r.value) why.push(DB.traderName(r.trader) + ' LL' + r.value);
    }
    // the quest giver must be available, at the loyalty level the quest belongs to (wiki / explicit requirement)
    const giver = DB.traders[t.trader];
    if (giver && giver.levels && giver.levels.length > 1) {
      const lvl = DB.traderLevel(t.trader);
      const m = DB.questMeta(t);
      if (lvl === 0) why.push(DB.traderName(t.trader) + ' non disponibile');
      else if (m.llExplicit && lvl < m.ll && !why.some((w) => w.startsWith(DB.traderName(t.trader) + ' LL'))) why.push(DB.traderName(t.trader) + ' LL' + m.ll);
    }
    if (DB.isNotInGame(t.id)) why.push("Segnata da te: non c'è in gioco");
    const uniq = why.filter((w) => !seenWhy.has(w) && seenWhy.add(w));
    return { status: uniq.length ? 'locked' : 'available', why: uniq, special: needsSpecial || failedReq, notInGame: DB.isNotInGame(t.id) };
  };
  // ---------- main story progress (steps ticked by hand) ----------
  const storyKey = (title) => title;
  DB.storyName = (title) => { const c = DB.story.find((x) => x.title === title); return c ? c.name : title; };
  DB.storyDone = (title) => new Set((DB.profile.story || {})[storyKey(title)] || []);
  DB.setStoryStep = (title, idx, yes) => {
    if (!DB.profile.story) DB.profile.story = {};
    const set = DB.storyDone(title);
    if (yes) set.add(idx); else set.delete(idx);
    DB.profile.story[storyKey(title)] = [...set].sort((a, b) => a - b);
    DB.version = (DB.version || 0) + 1;
    DB.saveProfile();
  };
  DB.setStoryChapter = (title, yes) => {
    const c = DB.story.find((x) => x.title === title);
    if (!c) return;
    if (!DB.profile.story) DB.profile.story = {};
    DB.profile.story[storyKey(title)] = yes ? c.steps.map((_, i) => i) : [];
    DB.version = (DB.version || 0) + 1;
    DB.saveProfile();
  };
  DB.storyProgress = (c) => {
    const done = DB.storyDone(c.title);
    const req = c.steps.map((st, i) => ({ st, i })).filter((x) => !x.st.optional);
    return { done: req.filter((x) => done.has(x.i)).length, total: req.length };
  };
  const words = (s) => new Set(String(s).toLowerCase().replace(/[^a-z0-9 ]/g, ' ').split(/\s+/).filter((w) => w.length > 3));
  /** a story requirement is met when the matching step (or any later one) is ticked, or the whole chapter is */
  DB.storyReqMet = (title, text) => {
    const c = DB.story.find((x) => x.title === title);
    if (!c) return false;
    const done = DB.storyDone(title);
    const pr = DB.storyProgress(c);
    if (pr.total && pr.done >= pr.total) return true;
    const w = words(text);
    let best = -1, bestScore = 0;
    c.steps.forEach((st, i) => {
      const sw = words(st.text);
      let n = 0;
      for (const x of w) if (sw.has(x)) n++;
      const score = n / Math.max(1, Math.min(w.size, sw.size));
      if (score > bestScore) { bestScore = score; best = i; }
    });
    if (best < 0 || bestScore < 0.4) return false;
    return [...done].some((i) => i >= best);
  };

  /** Import quest progress from the game's push-notifications logs.
   * Each quest message carries a templateId "<questId> description|successMessageText|failMessageText". */
  DB.importGameLogs = function (texts, opts = {}) {
    const re = /"templateId"\s*:\s*"([0-9a-f]{24}) (successMessageText|description|failMessageText)/g;
    const started = new Set(), done = new Set(), failed = new Set();
    let unknown = 0;
    for (const text of texts) {
      let m;
      while ((m = re.exec(text))) {
        const [, id, kind] = m;
        if (!DB.taskById[id]) { unknown++; continue; }
        if (kind === 'successMessageText') done.add(id);
        else if (kind === 'failMessageText') failed.add(id);
        else started.add(id);
      }
    }
    const before = new Set(DB.profile.done);
    let newlyDone = 0, removed = 0;
    if (opts.replace && done.size) {
      // logs are the only source: keep only what they say is completed (plus its mandatory prerequisites)
      const keep = new Set();
      const stack = [...done];
      while (stack.length) {
        const id = stack.pop();
        if (keep.has(id)) continue;
        keep.add(id);
        const t = DB.taskById[id];
        for (const r of t ? DB.reqs(t) : []) if (r.task && (r.status || []).includes('complete') && !DB.hidden.has(r.task)) stack.push(r.task);
      }
      for (const id of [...doneSet]) if (!keep.has(id)) { doneSet.delete(id); removed++; }
    }
    for (const id of done) newlyDone += DB.setDone(id, true).length;
    // quests that open only when another one was FAILED
    for (const t of DB.tasks) for (const r of t.taskRequirements || []) {
      if ((r.status || []).length === 1 && r.status[0] === 'failed' && failed.has(r.task)) DB.setUnlocked(t.id, true);
    }
    // accepted but not finished: select them in the quest planner (counts as "accepted")
    const inProgress = [...started].filter((id) => !done.has(id) && !failed.has(id) && !DB.isDone(id));
    const planned = new Set(JSON.parse(localStorage.getItem('th-quests') || '[]'));
    let added = 0;
    if (opts.plan) for (const id of inProgress) if (!planned.has(id)) { planned.add(id); added++; }
    localStorage.setItem('th-quests', JSON.stringify([...planned]));
    DB.version = (DB.version || 0) + 1;
    DB.saveProfile();
    return { done: done.size, newlyDone, removed, already: [...done].filter((id) => before.has(id)).length, inProgress: inProgress.length, added, failed: failed.size, unknown };
  };

  DB.stationLevel = (id) => DB.profile.hideout[id] || 0;
  DB.setStationLevel = (id, lvl) => { DB.profile.hideout[id] = lvl; DB.saveProfile(); };

  /** backup of everything the user entered */
  DB.exportProfile = () => ({
    app: 'tarkov-helper', version: 1, date: new Date().toISOString(),
    settings: DB.settings, profile: { done: [...doneSet], hideout: DB.profile.hideout, llOverride: DB.profile.llOverride || {}, unlocked: DB.profile.unlocked || {}, story: DB.profile.story || {}, prices: DB.profile.prices || {}, obj: DB.profile.obj || {}, notInGame: DB.profile.notInGame || {} },
    selectedQuests: JSON.parse(localStorage.getItem('th-quests') || '[]'),
  });
  DB.importProfile = (data) => {
    if (!data || data.app !== 'tarkov-helper') throw new Error('File non valido');
    if (data.settings) { DB.settings = Object.assign(defaults(), data.settings); DB.saveSettings(); }
    if (data.profile) {
      DB.profile = Object.assign({ done: [], hideout: {}, llOverride: {}, unlocked: {}, story: {}, prices: {}, obj: {}, notInGame: {} }, data.profile);
      doneSet = new Set(DB.profile.done); metaCache = null; DB.saveProfile();
    }
    if (data.selectedQuests) localStorage.setItem('th-quests', JSON.stringify(data.selectedQuests));
    DB.version = (DB.version || 0) + 1;
  };

  // ---------- prices ----------
  let priceCache = {};
  DB.fleaPrice = function (it) {
    if (!it) return null;
    const low = it.lastLowPrice, avg = it.avg24hPrice;
    return DB.settings.fleaPrice === 'avg' ? (avg || low || null) : (low || avg || null);
  };
  const FLEA_MAX_AGE = 6 * 3600 * 1000, FLEA_MIN_OFFERS = 3;
  /** price the player typed for an item (e.g. when tarkov.dev has no flea price) */
  DB.ownPrice = (id) => (DB.profile.prices && DB.profile.prices[id]) || null;
  DB.setOwnPrice = (id, price) => {
    if (!DB.profile.prices) DB.profile.prices = {};
    if (price > 0) DB.profile.prices[id] = Math.round(price); else delete DB.profile.prices[id];
    DB.version = (DB.version || 0) + 1;
    DB.saveProfile();
  };
  /** flea listing fee (game formula, without Intelligence Center / skill bonuses) for selling `qty` at `price` each */
  DB.fleaFee = function (it, price, qty = 1) {
    if (!it || !price) return 0;
    const VO = Math.max(1, it.basePrice || 1), VR = price;
    const Ti = (DB.flea && DB.flea.sellOfferFeeRate) || 0.05, Tr = (DB.flea && DB.flea.sellRequirementFeeRate) || 0.05;
    let PO = Math.log10(VO / VR), PR = Math.log10(VR / VO);
    if (VR < VO) PO = Math.pow(PO, 1.08); else PR = Math.pow(PR, 1.08);
    return Math.round(VO * Ti * Math.pow(4, PO) * qty + VR * Tr * Math.pow(4, PR) * qty);
  };
  /** is the flea price something you can actually buy now? (seen in the last 6 h with at least 3 offers) */
  DB.fleaUnreliable = function (it) {
    if (!it || DB.settings.fleaStrict === false) return '';
    const age = (DB.latestScan || Date.now()) - (Date.parse(it.lastScan) || 0);
    if (age > FLEA_MAX_AGE) return 'nessuna offerta recente sul Flea (ultima vista ' + Math.round(age / 3600000) + ' h fa)';
    if ((it.lastOfferCount || 0) < FLEA_MIN_OFFERS) return 'poche offerte sul Flea (' + (it.lastOfferCount || 0) + ')';
    return '';
  };
  /** Cheapest way to buy the item with the current settings, or null. */
  DB.bestOffer = function (id) {
    if (id in priceCache) return priceCache[id];
    const it = DB.items[id];
    let best = null;
    if (it) {
      const s = DB.settings;
      const fleaLvl = Math.max(DB.flea.minPlayerLevel || 15, it.minLevelForFlea || 0);
      const noFlea = (it.types || []).includes('noFlea');
      const fp = DB.fleaPrice(it);
      if (s.flea && !noFlea && fp && s.playerLevel >= fleaLvl && !DB.fleaUnreliable(it)) best = { price: fp, source: 'flea', label: 'Flea' };
      for (const o of it.buyFromTrader || []) {
        if (!o.priceRUB) continue;
        if (o.minTraderLevel > DB.traderLevel(o.trader)) continue;
        if (o.taskUnlock && !doneSet.has(o.taskUnlock)) continue; // offer unlocked by a quest you have not done
        if (!best || o.priceRUB < best.price) {
          best = {
            price: o.priceRUB, source: 'trader', trader: o.trader,
            label: DB.traderName(o.trader) + ' LL' + o.minTraderLevel + (o.taskUnlock ? ' (quest)' : ''),
            currency: o.currency, rawPrice: o.price,
          };
        }
      }
    }
    const own = DB.ownPrice(id);
    if (own && (!best || own < best.price)) best = { price: own, source: 'own', label: 'Prezzo inserito da te' };
    priceCache[id] = best;
    return best;
  };

  // ---------- helpers for the tools (ammo, items, crafts, cultist) ----------
  const ROUBLES = '5449016a4bdc2d6f028b456f';
  DB.ROUBLES = ROUBLES;
  /** every way to buy an item, with whether the player can use it now */
  let barterIndex = null, packIndex = null;
  DB.buyOptions = function (id) {
    const it = DB.items[id];
    if (!it) return [];
    const s = DB.settings;
    const out = [];
    const fp = DB.fleaPrice(it);
    const own = DB.ownPrice(id);
    if (own) out.push({ kind: 'own', price: own, label: 'Prezzo inserito da te', ok: true, why: '' });
    if (!fp && ((it.lastOfferCount || 0) > 0 || DB.props(it).propertiesType === 'ItemPropertiesAmmo')) {
      // tarkov.dev has no flea price (for ammo it only tracks packs, never loose rounds)
      out.push({ kind: 'flea', price: null, label: DB.props(it).propertiesType === 'ItemPropertiesAmmo' ? 'Flea (colpi sfusi)' : 'Flea', ok: false,
        why: DB.props(it).propertiesType === 'ItemPropertiesAmmo'
          ? 'tarkov.dev rileva solo le confezioni, non i colpi sfusi: inserisci il prezzo che vedi in gioco'
          : 'prezzo non disponibile nei dati di tarkov.dev: inseriscilo tu se lo vedi in gioco' });
    }
    if (fp && !(it.types || []).includes('noFlea')) {
      const lvl = Math.max(DB.flea.minPlayerLevel || 15, it.minLevelForFlea || 0);
      const stale = DB.fleaUnreliable(it);
      const ok = s.flea && s.playerLevel >= lvl && !stale;
      out.push({ kind: 'flea', price: fp, label: 'Flea', ok, why: ok ? '' : (!s.flea ? 'Flea disattivato' : s.playerLevel < lvl ? 'Flea dal livello ' + lvl : stale) });
    }
    for (const o of it.buyFromTrader || []) {
      if (!o.priceRUB) continue;
      const lvlOk = DB.traderLevel(o.trader) >= o.minTraderLevel;
      const qOk = !o.taskUnlock || doneSet.has(o.taskUnlock);
      out.push({
        kind: 'trader', price: o.priceRUB, trader: o.trader, level: o.minTraderLevel, limit: o.buyLimit,
        label: DB.traderName(o.trader) + ' LL' + o.minTraderLevel + (o.currency !== 'RUB' ? ` (${o.price} ${o.currency})` : ''),
        ok: lvlOk && qOk,
        why: !lvlOk ? 'serve LL' + o.minTraderLevel : !qOk ? 'serve la quest ' + DB.taskName(o.taskUnlock) : '',
      });
    }
    // ammo: packs (sold on the flea or by traders) priced per round
    if (!packIndex || packIndex.src !== DB.items) {
      packIndex = new Map(); packIndex.src = DB.items;
      for (const x of Object.values(DB.items)) {
        if (!(x.types || []).includes('ammoBox') || (x.containsItems || []).length !== 1) continue;
        const c = x.containsItems[0];
        if (!packIndex.has(c.item)) packIndex.set(c.item, []);
        packIndex.get(c.item).push({ pack: x, count: c.count || 1 });
      }
    }
    for (const { pack, count } of packIndex.get(id) || []) {
      const pf = DB.fleaPrice(pack);
      if (pf && !(pack.types || []).includes('noFlea')) {
        const lvl = Math.max(DB.flea.minPlayerLevel || 15, pack.minLevelForFlea || 0);
        const stale = DB.fleaUnreliable(pack);
        const ok = s.flea && s.playerLevel >= lvl && !stale;
        out.push({ kind: 'flea', price: pf / count, label: `Flea: confezione da ${count} (${DB.rub(pf)} in tutto)`, ok, why: ok ? '' : (!s.flea ? 'Flea disattivato' : s.playerLevel < lvl ? 'Flea dal livello ' + lvl : stale) });
      }
      for (const o of pack.buyFromTrader || []) {
        if (!o.priceRUB) continue;
        const lvlOk = DB.traderLevel(o.trader) >= o.minTraderLevel;
        const qOk = !o.taskUnlock || doneSet.has(o.taskUnlock);
        out.push({ kind: 'trader', price: o.priceRUB / count, trader: o.trader, level: o.minTraderLevel, limit: o.buyLimit,
          label: `${DB.traderName(o.trader)} LL${o.minTraderLevel}: confezione da ${count} (${DB.rub(o.priceRUB)} in tutto)`, ok: lvlOk && qOk,
          why: !lvlOk ? 'serve LL' + o.minTraderLevel : !qOk ? 'serve la quest ' + DB.taskName(o.taskUnlock) : '' });
      }
    }
    if (!barterIndex || barterIndex.src !== DB.barters) {
      barterIndex = new Map(); barterIndex.src = DB.barters;
      for (const x of DB.barters || []) if (x.offeredItem) {
        if (!barterIndex.has(x.offeredItem.item)) barterIndex.set(x.offeredItem.item, []);
        barterIndex.get(x.offeredItem.item).push(x);
      }
    }
    for (const b of barterIndex.get(id) || []) {
      let cost = 0, known = true;
      for (const r of b.requiredItems || []) {
        const o = r.item === ROUBLES ? { price: 1 } : DB.bestOffer(r.item);
        if (!o) { known = false; continue; }
        cost += o.price * r.count;
      }
      const per = cost / (b.offeredItem.count || 1);
      const lvlOk = DB.traderLevel(b.trader) >= b.minTraderLevel;
      const qOk = !b.taskUnlock || doneSet.has(b.taskUnlock);
      out.push({
        kind: 'barter', price: known ? per : null, trader: b.trader, level: b.minTraderLevel,
        label: 'Baratto ' + DB.traderName(b.trader) + ' LL' + b.minTraderLevel,
        items: b.requiredItems, count: b.offeredItem.count || 1, ok: lvlOk && qOk,
        why: !lvlOk ? 'serve LL' + b.minTraderLevel : !qOk ? 'serve la quest ' + DB.taskName(b.taskUnlock) : '',
      });
    }
    return out.sort((a, b) => (b.ok - a.ok) || ((a.price == null) - (b.price == null)) || (a.price - b.price));
  };
  /** best place to sell: highest trader offer and the flea price */
  DB.sellOptions = function (id) {
    const it = DB.items[id];
    if (!it) return { trader: null, flea: null };
    let trader = null;
    for (const o of it.sellToTrader || []) {
      if (!o.priceRUB) continue;
      if (DB.traders[o.trader] && DB.traders[o.trader].normalizedName === 'fence') continue;
      if (!trader || o.priceRUB > trader.price) trader = { price: o.priceRUB, trader: o.trader, label: DB.traderName(o.trader) };
    }
    const noFlea = (it.types || []).includes('noFlea');
    let flea = null;
    if (!noFlea && (it.avg24hPrice || it.lastLowPrice)) {
      const gross = it.avg24hPrice || it.lastLowPrice;
      const fee = DB.fleaFee(it, gross);
      flea = { price: gross - fee, gross, fee, low: it.lastLowPrice, label: 'Flea (netto commissione)' };
    }
    return { trader, flea, noFlea };
  };
  /** what the player still needs this item for: open quests and hideout levels above the current ones */
  DB.itemNeeds = function (id) {
    const out = [];
    for (const t of DB.tasks) {
      if (doneSet.has(t.id)) continue;
      for (const o of t.objectives) {
        if (o.optional || DB.objDone(o)) continue;
        const items = o.items || [];
        if ((o.type === 'giveItem' || o.type === 'plantItem') && items.includes(id)) {
          out.push({ kind: 'quest', id: t.id, name: DB.t(t.name), count: DB.objRemaining(o), fir: !!o.foundInRaid, anyOf: items.length > 1, objective: DB.t(o.description) });
        } else if (o.type === 'mark' && o.markerItem === id) {
          out.push({ kind: 'quest', id: t.id, name: DB.t(t.name), count: 1, fir: false, objective: DB.t(o.description) });
        } else if (o.type === 'buildWeapon' && o.item === id) {
          out.push({ kind: 'quest', id: t.id, name: DB.t(t.name), count: 1, fir: false, objective: DB.t(o.description) });
        }
      }
    }
    for (const st of DB.hideout || []) {
      const cur = DB.stationLevel(st.id);
      for (const L of st.levels) {
        if (L.level <= cur) continue;
        for (const r of L.itemRequirements || []) {
          if (r.item !== id) continue;
          out.push({ kind: 'hideout', id: st.id, name: DB.stationName(st.id) + ' ' + L.level, count: r.count, fir: !!(r.attributes && r.attributes.foundInRaid) });
        }
      }
    }
    return out;
  };

  // ---------- formatting helpers ----------
  DB.rub = (n) => (n == null ? '—' : Math.round(n).toLocaleString('it-IT') + ' ₽');
  DB.esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

  window.DB = DB;
})();
