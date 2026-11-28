/* Main story chapters (from the wiki): tick the objectives you have done.
 * Quests that need a story step unlock automatically once that step is ticked. */
(function () {
  'use strict';

  function render(root, onChange) {
    if (!DB.story || !DB.story.length) {
      root.innerHTML = '<p class="hint">I capitoli della storia non sono disponibili (la wiki non ha risposto). Riprova più tardi con "Aggiorna dati".</p>';
      return;
    }
    const scrolls = {};
    root.querySelectorAll('.st-steps[data-ch]').forEach((el) => { scrolls[el.dataset.ch] = el.scrollTop; });
    const done = DB.story.filter((c) => { const p = DB.storyProgress(c); return p.total && p.done >= p.total; }).length;
    root.innerHTML = `
      <p class="hint">${done} capitoli completati su ${DB.story.length}. Spunta gli obiettivi man mano che li completi:
      le quest che richiedono un passaggio della storia (es. capitolo Boreas) si sbloccano da sole.</p>
      <div class="st-grid">${[...DB.story].sort((a, b) => a.name.localeCompare(b.name, 'en', { sensitivity: 'base' })).map((c) => {
        const p = DB.storyProgress(c);
        const set = DB.storyDone(c.title);
        const complete = p.total && p.done >= p.total;
        return `<div class="st-card ${complete ? 'complete' : ''}">
          <div class="st-head"><span class="st-num">${complete ? '✓' : DB.esc(c.name.charAt(0))}</span><b>${DB.esc(c.name)}</b>
            <span class="src">${p.done} / ${p.total}</span>
            <span class="pq-btns"><a data-stall="${DB.esc(c.title)}">tutto</a> · <a data-stnone="${DB.esc(c.title)}">niente</a></span></div>
          <div class="pq-bar"><div style="width:${p.total ? (p.done / p.total) * 100 : 0}%"></div></div>
          ${c.requirements ? `<div class="st-req" title="${DB.esc(c.requirements)}">Si sblocca: ${DB.esc(c.requirements)}</div>` : ''}
          <div class="st-steps" data-ch="${DB.esc(c.title)}">${c.steps.map((st, i) => `
            <label class="st-step ${set.has(i) ? 'done' : ''}" style="padding-left:${4 + st.depth * 16}px">
              <input type="checkbox" data-st="${DB.esc(c.title)}" data-i="${i}" ${set.has(i) ? 'checked' : ''}>
              <span>${DB.esc(st.text)}${st.optional ? ' <i>(facoltativo)</i>' : ''}</span></label>`).join('')}</div>
        </div>`;
      }).join('')}</div>`;
    root.querySelectorAll('.st-steps[data-ch]').forEach((el) => { if (scrolls[el.dataset.ch]) el.scrollTop = scrolls[el.dataset.ch]; });
  }

  function attach(root, onChange) {
    const redraw = () => { const y = window.scrollY; render(root); window.scrollTo(0, y); if (onChange) onChange(); };
    root.addEventListener('change', (ev) => {
      const cb = ev.target.closest('[data-st]');
      if (!cb) return;
      DB.setStoryStep(cb.dataset.st, +cb.dataset.i, cb.checked);
      redraw();
    });
    root.addEventListener('click', (ev) => {
      const a = ev.target.closest('[data-stall],[data-stnone]');
      if (!a) return;
      DB.setStoryChapter(a.dataset.stall || a.dataset.stnone, !!a.dataset.stall);
      redraw();
    });
    render(root);
  }

  window.StoryUI = { attach, render };
})();
