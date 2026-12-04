/* App shell: data loading, tabs and the settings page (player level, flea, trader levels). */
(function () {
  'use strict';
  const modules = {
    weapons: () => window.WeaponModule,
    gear: () => window.GearModule,
    quests: () => window.QuestModule,
    hideout: () => window.HideoutModule,
    ammo: () => window.AmmoModule,
    maps: () => window.MapsModule,
    crafts: () => window.CraftsModule,
    cultist: () => window.CultistModule,
    items: () => window.ItemsModule,
    settings: () => ({ render: renderSettings }),
  };
  const rendered = {};
  let current = 'weapons';

  function show(tab) {
    current = tab;
    document.querySelectorAll('.tabs button').forEach((b) => b.classList.toggle('active', b.dataset.tab === tab));
    document.querySelectorAll('.tab').forEach((s) => s.classList.toggle('active', s.id === 'tab-' + tab));
    // profile-dependent tabs re-render only if the profile/settings changed since they were drawn
    const key = (t) => (t === 'settings' ? DB.version + '|' + DB.pversion : String(DB.version));
    if (rendered[tab] && rendered[tab] !== key(tab) && ['settings', 'quests', 'hideout', 'items', 'crafts', 'ammo'].includes(tab)) delete rendered[tab];
    if (!rendered[tab] && DB.ready) {
      const m = modules[tab]();
      if (m) { m.render(document.getElementById('tab-' + tab)); rendered[tab] = key(tab); }
    }
    if (tab === 'quests' && window.QuestModule && window.QuestModule.onShow) window.QuestModule.onShow();
    if (tab === 'maps' && window.MapsModule) window.MapsModule.onShow();
  }

  function rerenderAll() {
    for (const k of Object.keys(rendered)) delete rendered[k];
    show(current);
  }

  function profileSummary() {
    const total = DB.tasks.length;
    const done = DB.tasks.filter((t) => DB.isDone(t.id)).length;
    const kappa = DB.tasks.filter((t) => t.kappaRequired);
    const kDone = kappa.filter((t) => DB.isDone(t.id)).length;
    const avail = DB.tasks.filter((t) => DB.taskStatus(t).status === 'available').length;
    const maxH = DB.hideout.reduce((a, s) => a + s.levels.length, 0);
    const curH = DB.hideout.reduce((a, s) => a + DB.stationLevel(s.id), 0);
    return `<div class="stat"><span>Quest completate</span><b>${done} / ${total}</b></div>
      <div class="stat"><span>Kappa</span><b>${kDone} / ${kappa.length}</b></div>
      <div class="stat"><span>Quest disponibili ora</span><b>${avail}</b></div>
      <div class="stat"><span>Livelli hideout</span><b>${curH} / ${maxH}</b></div>`;
  }

  function renderQuestChecklist(root) {
    const $ = (id) => root.querySelector('#' + id);
    const byTrader = new Map();
    for (const t of DB.tasks) {
      if (!byTrader.has(t.trader)) byTrader.set(t.trader, []);
      byTrader.get(t.trader).push(t);
    }
    for (const list of byTrader.values()) {
      list.sort((a, b) => DB.questMeta(a).ll - DB.questMeta(b).ll || DB.t(a.name).localeCompare(DB.t(b.name), 'en', { sensitivity: 'base', numeric: true }));
    }
    const traders = [...byTrader.keys()].sort((a, b) => byTrader.get(b).length - byTrader.get(a).length);

    function draw() {
      const q = $('pq-search').value.trim().toLowerCase();
      const show = $('pq-show').value;
      // remember where each trader list (and the page) was scrolled, redraw, then restore
      const scrolls = {};
      root.querySelectorAll('.pq-items[data-tid]').forEach((el) => { scrolls[el.dataset.tid] = el.scrollTop; });
      const pageY = window.scrollY;
      $('pq-list').innerHTML = traders.map((tid) => {
        const all = byTrader.get(tid);
        const done = all.filter((t) => DB.isDone(t.id)).length;
        const ll = $('pq-ll').value, imp = $('pq-imp').value;
        const vis = all.filter((t) => (!q || DB.t(t.name).toLowerCase().includes(q)) &&
          (!show || (show === 'done') === DB.isDone(t.id)) && DB.questMatches(t, ll, imp));
        if (!vis.length && (q || ll || imp)) return '';
        let lastLL = 0;
        const tr = DB.traders[tid];
        return `<div class="pq-trader">
          <div class="pq-head">${tr ? `<img src="${tr.imageLink}" alt="">` : ''}
            <b>${DB.esc(DB.traderName(tid))}</b><span class="src">${done} / ${all.length}</span>
            <span class="pq-btns"><a data-all="${tid}">tutte</a> · <a data-none="${tid}">nessuna</a></span></div>
          <div class="pq-bar"><div style="width:${(done / all.length) * 100}%"></div></div>
          <div class="pq-items" data-tid="${tid}">${vis.map((t) => {
            const m = DB.questMeta(t);
            const head = m.ll !== lastLL ? (() => {
              const inLL = all.filter((x) => DB.questMeta(x).ll === m.ll);
              return `<div class="ll-head">LL${m.ll} <span>${inLL.filter((x) => DB.isDone(x.id)).length} / ${inLL.length}</span></div>`;
            })() : '';
            lastLL = m.ll;
            return head + `<label class="pq-q ${DB.isDone(t.id) ? 'done' : ''}">
              <input type="checkbox" data-pq="${t.id}" ${DB.isDone(t.id) ? 'checked' : ''}>
              <span>${DB.esc(DB.t(t.name))}${m.tags.length ? `<span class="q-badges">${DB.questBadges(t)}</span>` : ''}</span><small>liv. ${t.minPlayerLevel || 1}</small><button type="button" class="ll-pill ${DB.isLLOverridden(t.id) ? 'ov' : ''}" data-setll="${t.id}" title="LL della quest${DB.isLLOverridden(t.id) ? ' (corretto da te)' : ''}: clicca per correggerlo">LL${m.ll}</button></label>`;
          }).join('') || '<span class="src">—</span>'}</div>
        </div>`;
      }).join('');
      root.querySelectorAll('.pq-items[data-tid]').forEach((el) => { if (scrolls[el.dataset.tid]) el.scrollTop = scrolls[el.dataset.tid]; });
      $('s-summary').innerHTML = profileSummary();
      drawUnlocks();
      window.scrollTo(0, pageY);
    }

    function drawUnlocks() {
      const all = DB.questUnlocks();
      const done = all.filter((u) => u.done);
      const next = all.filter((u) => !u.done && DB.taskById[u.task] && DB.taskStatus(DB.taskById[u.task]).status === 'available');
      const row = (u) => `<div class="pq-unlock" title="${DB.esc(DB.itemName(u.item))}">
          <img src="${DB.icon(u.item)}" alt="" loading="lazy">
          <span>${DB.esc(DB.itemShort(u.item))}<small>${DB.esc(DB.traderName(u.trader))} LL${u.level}${DB.traderLevel(u.trader) < u.level ? ' (LL non raggiunto)' : ''}</small>
          ${u.done ? '' : `<small>con: ${DB.esc(DB.taskName(u.task))}</small>`}</span></div>`;
      $('pq-unlocks').innerHTML = `
        <div class="stats-row">
          <div class="stat"><span>Offerte sbloccate</span><b>${done.length} / ${all.length}</b><small>oggetti che i trader vendono dopo una quest</small></div>
          <div class="stat"><span>Sbloccabili ora</span><b>${next.length}</b><small>da quest già disponibili</small></div>
        </div>
        ${done.length ? `<p class="src">Già sbloccate:</p><div class="pq-unlocks">${done.map(row).join('')}</div>` : ''}
        ${next.length ? `<p class="src">Le prossime che puoi sbloccare completando una quest disponibile:</p><div class="pq-unlocks">${next.map(row).join('')}</div>` : ''}`;
    }

    function toast(msg) { $('pq-toast').textContent = msg; }
    root.querySelector('#pq-list').addEventListener('change', (ev) => {
      const cb = ev.target.closest('[data-pq]');
      if (!cb) return;
      const changed = DB.setDone(cb.dataset.pq, cb.checked);
      const name = DB.taskName(cb.dataset.pq);
      toast(cb.checked
        ? `Completata «${name}»` + (changed.length > 2 ? ` e ${changed.length - 1} quest precedenti` : changed.length === 2 ? ' e 1 quest precedente' : '')
        : `Rimessa da fare «${name}»` + (changed.length > 2 ? ` e ${changed.length - 1} quest che la richiedevano` : changed.length === 2 ? ' e 1 quest che la richiedeva' : ''));
      draw();
    });
    root.querySelector('#pq-list').addEventListener('click', (ev) => {
      const llb = ev.target.closest('[data-setll]');
      if (llb) {
        ev.preventDefault();
        const t = DB.taskById[llb.dataset.setll];
        const next = (DB.questMeta(t).ll % 4) + 1;
        DB.setQuestLL(t.id, next);
        toast(`«${DB.taskName(t.id)}» spostata in LL${next} (correzione salvata nel profilo)`);
        draw();
        return;
      }
      const a = ev.target.closest('[data-all],[data-none]');
      if (!a) return;
      const tid = a.dataset.all || a.dataset.none;
      const mark = !!a.dataset.all;
      let n = 0;
      for (const t of byTrader.get(tid)) if (DB.isDone(t.id) !== mark) n += DB.setDone(t.id, mark).length;
      toast(`${DB.traderName(tid)}: ${n} quest ${mark ? 'segnate come completate (comprese quelle precedenti di altri trader)' : 'rimesse da fare (comprese quelle che ne dipendevano)'}`);
      draw();
    });
    const importLogs = async (files) => {
      // date of each log from its folder/file name (log_2026.12.04_...) to skip logs before a wipe
      const from = $('pq-logfrom').value ? $('pq-logfrom').value.replace(/-/g, '.') : '';
      const dateOf = (f) => { const m = (f.webkitRelativePath || f.name).match(/(\d{4}\.\d{2}\.\d{2})/); return m ? m[1] : ''; };
      // only the push-notifications logs; any .log/.txt only if none of those was chosen (e.g. a renamed copy)
      const push = [...files].filter((f) => /push-notifications.*\.log$/i.test(f.name));
      const list = (push.length ? push : [...files].filter((f) => /\.(log|txt)$/i.test(f.name)))
        .filter((f) => !from || !dateOf(f) || dateOf(f) >= from);
      const dates = list.map(dateOf).filter(Boolean).sort();
      if (!list.length) { $('pq-logmsg').textContent = 'Nessun file push-notifications trovato in quello che hai scelto.'; return; }
      $('pq-logmsg').textContent = `Leggo ${list.length} file…`;
      const texts = await Promise.all(list.map((f) => f.text()));
      const replace = $('pq-logreplace').checked;
      if (replace && !confirm('Le quest completate diventeranno solo quelle che risultano nei log (più le loro precedenti obbligatorie). Quelle segnate a mano che nei log non risultano verranno tolte. Continuo?')) { $('pq-logmsg').textContent = 'Import annullato.'; return; }
      const r = DB.importGameLogs(texts, { plan: $('pq-logplan').checked, replace });
      $('pq-logmsg').textContent = `Fatto (${list.length} file${dates.length ? `, dal ${dates[0]} al ${dates[dates.length - 1]}` : ''}): ${r.done} quest completate trovate nei log `
        + `(${r.newlyDone} segnate ora, comprese le precedenti; ${r.already} c'erano già), `
        + `${r.inProgress} accettate ma non finite${$('pq-logplan').checked ? ` (${r.added} aggiunte al planner)` : ''}, ${r.failed} fallite.`
        + (replace ? ` Tolte ${r.removed} quest che nei log non risultano completate.` : '')
        + (r.unknown ? ` ${r.unknown} messaggi di compiti giornalieri/settimanali ignorati.` : '');
      draw();
    };
    $('pq-logdir').onchange = (e) => importLogs(e.target.files);
    $('pq-logfiles').onchange = (e) => importLogs(e.target.files);
    $('pq-search').oninput = draw;
    $('pq-show').onchange = draw;
    $('pq-ll').onchange = draw;
    $('pq-imp').onchange = draw;
    draw();
  }

  function renderSettings(root) {
    const s = DB.settings;
    const traders = DB.sellingTraders();
    root.innerHTML = `
      <div class="panel settings">
        <h2>Il mio profilo</h2>
        <p class="hint">Tutto quello che inserisci qui (e le quest/stazioni che segni) resta salvato in questo browser.
        Valgono per tutti i moduli: il programma considera solo gli oggetti che puoi davvero comprare.</p>
        <div class="stats-row" id="s-summary">${profileSummary()}</div>
        <div class="profile-top">
        <section class="pcard">
        <h3>Impostazioni</h3>
        <div class="grid2">
          <label>Livello PMC <input id="s-level" type="number" min="1" max="79" value="${s.playerLevel}"></label>
          <label>Fazione
            <select id="s-faction">
              <option value="" ${!s.faction ? 'selected' : ''}>Non indicata (mostra le quest di entrambe)</option>
              <option value="BEAR" ${s.faction === 'BEAR' ? 'selected' : ''}>BEAR</option>
              <option value="USEC" ${s.faction === 'USEC' ? 'selected' : ''}>USEC</option>
            </select></label>
          <label>Prestige
            <select id="s-prestige">${[0, 1, 2, 3, 4, 5, 6].map((n) => `<option value="${n}" ${(s.prestige || 0) === n ? 'selected' : ''}>${n ? 'Prestige ' + n : 'Nessun Prestige'}</option>`).join('')}</select></label>
          <label>Prezzo Flea da usare
            <select id="s-fleaprice">
              <option value="avg" ${s.fleaPrice === 'avg' ? 'selected' : ''}>Media ultime 24h (consigliato: vicino a quello che paghi)</option>
              <option value="low" ${s.fleaPrice === 'low' ? 'selected' : ''}>Offerta più bassa vista (spesso già sparita)</option>
            </select>
          </label>
          <label class="check"><input id="s-flea" type="checkbox" ${s.flea ? 'checked' : ''}> Uso il Flea Market (sbloccato dal livello ${DB.flea.minPlayerLevel || 15})</label>
          <label class="check"><input id="s-auto" type="checkbox" ${s.autoRefresh !== false ? 'checked' : ''}> Aggiorna i prezzi automaticamente prima di ogni calcolo</label>
          <label class="check"><input id="s-strict" type="checkbox" ${s.fleaStrict !== false ? 'checked' : ''}> Ignora i prezzi Flea vecchi o con poche offerte (consigliato: solo offerte viste nelle ultime 6 ore e almeno 3)</label>
        </div>
        </section>
        <section class="pcard">
        <h3>Livello fedeltà (LL) dei trader</h3>
        <div class="traders">
          ${traders.map((t) => {
            const lvl = DB.traderLevel(t.id);
            const max = t.levels.length;
            return `<div class="trader">
              <img src="${t.imageLink}" alt="">
              <span>${DB.esc(DB.traderName(t.id))}</span>
              <select data-trader="${t.normalizedName}">
                <option value="0" ${lvl === 0 ? 'selected' : ''}>Non disponibile</option>
                ${Array.from({ length: max }, (_, i) => `<option value="${i + 1}" ${lvl === i + 1 ? 'selected' : ''}>LL${i + 1}</option>`).join('')}
              </select>
            </div>`;
          }).join('')}
        </div>
        </section>
        <section class="pcard">
        <h3>Backup del profilo</h3>
        <p class="hint">Salva su file livello, trader, quest completate, livelli dell'hideout e quest selezionate, per non perderli
        se cancelli i dati del browser o per spostarli su un altro PC.</p>
        <div class="actions">
          <button id="s-export" class="small">Esporta profilo…</button>
          <label class="small-btn"><input id="s-import" type="file" accept=".json,application/json" hidden><span class="small fake-btn">Importa profilo…</span></label>
          <span id="s-imsg"></span>
        </div>
        </section>
        </div>
        <div class="actions"><button id="s-save" class="primary">Salva impostazioni e LL</button> <span id="s-msg"></span></div>
        <h3>Storia principale</h3>
        <div id="st-list"></div>
        <h3>Quest completate</h3>
        <p class="hint">Spunta le quest che hai già finito: si salvano subito. Spuntandone una vengono segnate anche tutte quelle
        che la precedono (basta spuntare l'ultima di una catena); togliendo la spunta si tolgono anche quelle che ne dipendono.
        Così il programma sa quali quest hai sbloccato e quali offerte dei trader puoi comprare.</p>
        <div class="pq-filters">
          <input id="pq-search" type="search" placeholder="Cerca quest…">
          <select id="pq-show">
            <option value="">Tutte</option>
            <option value="todo">Solo non completate</option>
            <option value="done">Solo completate</option>
          </select>
          <select id="pq-ll"><option value="">Tutti i LL</option><option value="1">LL1</option><option value="2">LL2</option><option value="3">LL3</option><option value="4">LL4</option></select>
          <select id="pq-imp">${DB.IMPORTANCE_OPTIONS.replace('>Tutte<', '>Qualsiasi importanza<')}</select>
        </div>
        <div class="log-import">
          <b>Importa dai log del gioco</b> — aggiorna le quest completate senza spuntarle a mano.
          <div class="log-safe">Consigliato: <b>importa a gioco chiuso</b>. Il sito legge solo i file che scegli tu, qui nel browser:
          non tocca il gioco né il tuo account e non carica nulla su internet.</div>
          <div class="log-btns">
            <label class="check" style="margin:0"><input id="pq-logplan" type="checkbox"> Aggiungi al planner le quest in corso</label>
            <label class="check" style="margin:0" title="Toglie le quest segnate a mano che nei log non risultano completate. Usalo se la cartella Logs contiene tutte le tue sessioni dall'ultimo wipe."><input id="pq-logreplace" type="checkbox"> Usa i log come unica fonte (toglie le quest che nei log non risultano fatte)</label>
            <label style="margin:0;font-size:12px;color:var(--muted)">Ignora i log prima del <input id="pq-logfrom" type="date" style="width:auto;display:inline-block;padding:2px 6px;margin:0"></label>
          </div>
          <div class="log-btns">
            <label class="small-btn"><input id="pq-logdir" type="file" webkitdirectory multiple hidden><span class="small fake-btn">Scegli la cartella Logs…</span></label>
            <label class="small-btn"><input id="pq-logfiles" type="file" accept=".log,.txt" multiple hidden><span class="small fake-btn">oppure singoli file…</span></label>
          </div>
          <span class="src">Cartella: <code>C:\\Battlestate Games\\Escape from Tarkov\\Logs</code> (o dove hai installato il gioco). Vengono letti solo i file
          <i>push-notifications</i>, qui nel browser: nulla viene caricato su internet. Livello e LL dei trader non sono nei log: aggiornali sopra.</span>
          <div id="pq-logmsg" class="pq-toast"></div>
        </div>
        <div id="pq-toast" class="pq-toast"></div>
        <div id="pq-list" class="pq-traders"></div>
        <h3>Cosa hai sbloccato con le quest</h3>
        <div id="pq-unlocks"></div>
      </div>`;
    renderQuestChecklist(root);
    // story progress can unlock quests: refresh the summary and unlocks when it changes
    StoryUI.attach(root.querySelector('#st-list'), () => { root.querySelector('#s-summary').innerHTML = profileSummary(); });
    root.querySelector('#s-export').onclick = () => {
      const blob = new Blob([JSON.stringify(DB.exportProfile(), null, 2)], { type: 'application/json' });
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = 'tarkov-helper-profilo-' + new Date().toISOString().slice(0, 10) + '.json';
      a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 1000);
    };
    root.querySelector('#s-import').onchange = async (ev) => {
      const f = ev.target.files[0];
      if (!f) return;
      try {
        DB.importProfile(JSON.parse(await f.text()));
        rerenderAll();
      } catch (e) {
        root.querySelector('#s-imsg').textContent = 'Import non riuscito: ' + e.message;
      }
    };
    root.querySelector('#s-save').onclick = () => {
      s.playerLevel = +root.querySelector('#s-level').value || 1;
      s.faction = root.querySelector('#s-faction').value;
      s.prestige = +root.querySelector('#s-prestige').value || 0;
      s.flea = root.querySelector('#s-flea').checked;
      s.fleaPrice = root.querySelector('#s-fleaprice').value;
      s.autoRefresh = root.querySelector('#s-auto').checked;
      s.fleaStrict = root.querySelector('#s-strict').checked;
      root.querySelectorAll('[data-trader]').forEach((sel) => { s.traders[sel.dataset.trader] = +sel.value; });
      DB.saveSettings();
      for (const k of Object.keys(rendered)) if (k !== 'settings') delete rendered[k];
      // faction / prestige change the quest lists: redraw the profile
      const y = window.scrollY;
      renderSettings(root);
      window.scrollTo(0, y);
      root.querySelector('#s-msg').textContent = 'Salvato. I calcoli useranno i nuovi dati del profilo.';
    };
  }

  async function load(force) {
    const ov = document.getElementById('loading');
    ov.classList.remove('hidden');
    document.getElementById('loading-text').textContent = force ? 'Aggiorno prezzi e dati…' : 'Scarico i dati da tarkov.dev…';
    try {
      await DB.load((p) => { document.getElementById('loading-bar').style.width = Math.round(p * 100) + '%'; }, force);
      setStatus();
      ov.classList.add('hidden');
      rerenderAll();
    } catch (e) {
      document.getElementById('loading-text').innerHTML = 'Impossibile scaricare i dati: ' + DB.esc(e.message) + '<br>Controlla la connessione e ricarica la pagina.';
    }
  }

  function setStatus() {
    const d = new Date(DB.updated);
    document.getElementById('data-status').textContent = 'Prezzi PvP del ' + d.toLocaleString('it-IT', { dateStyle: 'short', timeStyle: 'short' });
  }
  window.addEventListener('th-prices', () => { if (DB.ready) setStatus(); });
  // quest loyalty levels arrived from the wiki after the first render: redraw the quest lists
  window.addEventListener('th-questmeta', () => { if (DB.ready && (current === 'quests' || current === 'settings')) show(current); });
  document.querySelectorAll('.tabs button').forEach((b) => (b.onclick = () => show(b.dataset.tab)));
  document.getElementById('refresh').onclick = () => load(true);
  load(false);
})();
