/* Data layer: downloads the tarkov.dev JSON dumps (PvP = "regular" game mode),
 * caches them in IndexedDB and exposes helpers for names, categories and prices. */
(function () {
  'use strict';

  const BASE = 'https://json.tarkov.dev/regular/';
  const FILES = ['items', 'items_en', 'traders', 'traders_en', 'tasks', 'tasks_en', 'maps', 'maps_en', 'hideout', 'hideout_en'];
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
    DB.tasks = DB.allTasks;
    DB.hidden = new Set();
    DB.taskById = {};
    for (const t of DB.tasks) DB.taskById[t.id] = t;
    DB.questItems = raw.tasks.data.questItems || {};
    DB.maps = asList(raw.maps.data.maps);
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
    fleaPrice: 'low',          // 'low' (last lowest offer) | 'avg' (24h average)
    autoRefresh: true,         // check for new prices before every calculation
    traders: {},               // normalizedName -> loyalty level (0 = not available)
  });
  DB.settings = Object.assign(defaults(), JSON.parse(localStorage.getItem(SETTINGS_KEY) || '{}'));
  DB.saveSettings = () => { DB.version = (DB.version || 0) + 1; localStorage.setItem(SETTINGS_KEY, JSON.stringify(DB.settings)); priceCache = {}; };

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
  DB.profile = Object.assign({ done: [], hideout: {}, llOverride: {} }, JSON.parse(localStorage.getItem(PROFILE_KEY) || '{}'));
  let doneSet = new Set(DB.profile.done);
  DB.pversion = 0; // bumps whenever the profile changes (DB.version: settings/import)
  DB.saveProfile = () => { DB.pversion++; priceCache = {}; DB.profile.done = [...doneSet]; localStorage.setItem(PROFILE_KEY, JSON.stringify(DB.profile)); };
  DB.isDone = (taskId) => doneSet.has(taskId);
  /** mark a quest done/undone; when marking done, also marks every quest required before it. Returns ids changed. */
  let depMap = null;
  function dependents(id) {
    if (!depMap) {
      depMap = new Map();
      for (const t of DB.tasks) for (const r of t.taskRequirements || []) {
        if (!(r.status || []).includes('complete')) continue;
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
    for (const r of t.taskRequirements || []) {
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
  /** apply wiki data: loyalty levels + quests the wiki marks as removed from the game ("Historical content") */
  function applyWiki(data) {
    DB.wikiLL = data.ll || {};
    const hist = new Set(data.hist || []);
    DB.hidden = new Set(DB.allTasks.filter((t) => hist.has(wikiTitle(t))).map((t) => t.id));
    DB.tasks = DB.allTasks.filter((t) => !DB.hidden.has(t.id));
    metaCache = null;
    depMap = null;
  }
  DB.loadWikiLL = async function (force) {
    const cached = await cacheGet('wiki2');
    if (!force && cached && Date.now() - cached.time < 7 * 24 * 3600 * 1000) { applyWiki(cached.json); return true; }
    try {
      const titles = [...new Set(DB.allTasks.map(wikiTitle).filter(Boolean))];
      const out = {};
      const hist = [];
      const batches = [];
      for (let i = 0; i < titles.length; i += 50) batches.push(titles.slice(i, i + 50));
      await Promise.all(batches.map(async (b) => {
        const url = 'https://escapefromtarkov.fandom.com/api.php?action=query&prop=revisions&rvprop=content&rvslots=main' +
          '&rvsection=0&redirects=1&format=json&formatversion=2&origin=*&titles=' + encodeURIComponent(b.join('|'));
        const j = await (await fetch(url)).json();
        const back = {};
        for (const n of (j.query && j.query.normalized) || []) back[n.to] = n.from;
        for (const r of (j.query && j.query.redirects) || []) back[r.to] = back[r.from] || r.from;
        for (const pg of (j.query && j.query.pages) || []) {
          const text = (pg.revisions && pg.revisions[0] && pg.revisions[0].slots && pg.revisions[0].slots.main.content) || '';
          if (/\{\{\s*Historical content/i.test(text)) {
            hist.push(pg.title);
            if (back[pg.title]) hist.push(back[pg.title]);
          }
          const m = text.match(/\|\s*LL requirement\s*=\s*([^\n|]*)/i);
          if (!m) continue;
          const v = parseInt(m[1], 10);
          const val = Number.isFinite(v) ? v : 0;
          out[pg.title] = val;
          if (back[pg.title]) out[back[pg.title]] = val;
        }
      }));
      if (!Object.keys(out).length) throw new Error('empty');
      const data = { ll: out, hist };
      applyWiki(data);
      await cacheSet('wiki2', { time: Date.now(), json: data });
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
      for (const r of (t && t.taskRequirements) || []) if ((r.status || []).includes('complete') && !DB.hidden.has(r.task)) stack.push(r.task);
    }
    DB.saveProfile();
    return changed;
  };
  /** 'done' | 'available' | 'locked', plus the reasons when locked */
  DB.taskStatus = function (t) {
    if (doneSet.has(t.id)) return { status: 'done', why: [] };
    const why = [];
    if ((t.minPlayerLevel || 0) > DB.settings.playerLevel) why.push('Livello ' + t.minPlayerLevel);
    for (const r of t.taskRequirements || []) {
      const st = r.status || [];
      if (doneSet.has(r.task) || (DB.hidden && DB.hidden.has(r.task))) continue;
      if (st.length === 1 && st[0] === 'active') {
        const pre = DB.taskById[r.task];
        if (pre && DB.taskStatus(pre).status === 'available') continue;
      }
      why.push('Prima: ' + DB.taskName(r.task));
    }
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
    return { status: why.length ? 'locked' : 'available', why };
  };
  DB.stationLevel = (id) => DB.profile.hideout[id] || 0;
  DB.setStationLevel = (id, lvl) => { DB.profile.hideout[id] = lvl; DB.saveProfile(); };

  /** backup of everything the user entered */
  DB.exportProfile = () => ({
    app: 'tarkov-helper', version: 1, date: new Date().toISOString(),
    settings: DB.settings, profile: { done: [...doneSet], hideout: DB.profile.hideout, llOverride: DB.profile.llOverride || {} },
    selectedQuests: JSON.parse(localStorage.getItem('th-quests') || '[]'),
  });
  DB.importProfile = (data) => {
    if (!data || data.app !== 'tarkov-helper') throw new Error('File non valido');
    if (data.settings) { DB.settings = Object.assign(defaults(), data.settings); DB.saveSettings(); }
    if (data.profile) {
      DB.profile = Object.assign({ done: [], hideout: {}, llOverride: {} }, data.profile);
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
      if (s.flea && !noFlea && fp && s.playerLevel >= fleaLvl) best = { price: fp, source: 'flea', label: 'Flea' };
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
    priceCache[id] = best;
    return best;
  };

  // ---------- formatting helpers ----------
  DB.rub = (n) => (n == null ? '—' : Math.round(n).toLocaleString('it-IT') + ' ₽');
  DB.esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

  window.DB = DB;
})();
