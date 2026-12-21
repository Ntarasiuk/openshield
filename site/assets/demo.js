// The example on the home page: a small version of "Block element" and "My filters".
// Filters are really parsed and applied, but only to the example page.
(() => {
  const $ = (id) => document.getElementById(id);
  const sheet = $('sheet'); const rules = $('rules'); const pick = $('pickBtn'); const said = $('said'); const protect = $('protect');
  const HOST = 'harbourpost.example';
  const targets = [...sheet.querySelectorAll('.ad, .newsletter, article > h3, article > p, .sidebar')];
  let picking = false;

  const lines = () => rules.value.split('\n').map((l) => l.trim()).filter((l) => l && !l.startsWith('!'));

  function apply(message) {
    const on = protect.checked; const bad = []; const hide = new Set();
    if (on) {
      sheet.querySelectorAll('[data-ad]').forEach((e) => hide.add(e));
      for (const l of lines()) {
        const m = /^([\w.-]*)##(.+)$/.exec(l);
        if (!m) { bad.push(l); continue; }
        if (m[1] && m[1] !== HOST) continue;
        try { sheet.querySelectorAll(m[2]).forEach((e) => { if (!e.matches('.note')) hide.add(e); }); } catch { bad.push(l); }
      }
    }
    for (const e of sheet.querySelectorAll('*')) e.classList.toggle('gone', hide.has(e));
    const extra = [...hide].filter((e) => !e.matches('[data-ad]')).length;
    said.textContent = !on ? 'Protection is off. This is the page without a blocker.'
      : bad.length ? `This example can’t read: ${bad[0]}`
      : message || `3 ads hidden by the built-in lists${extra ? `, and ${extra} thing${extra === 1 ? '' : 's'} by your filters` : ''}.`;
  }

  function selectorFor(e) {
    const cls = [...e.classList].find((c) => !['gone', 'ad'].includes(c));
    if (cls) return `.${cls}`;
    const same = [...e.parentElement.children].filter((x) => x.tagName === e.tagName);
    const tag = e.tagName.toLowerCase();
    return `article > ${tag}${same.length > 1 ? `:nth-of-type(${same.indexOf(e) + 1})` : ''}`;
  }

  function setPicking(on) {
    picking = on;
    sheet.classList.toggle('picking', on);
    pick.setAttribute('aria-pressed', String(on));
    pick.textContent = on ? 'Cancel' : 'Block an element';
    for (const t of targets) if (on) { t.tabIndex = 0; t.setAttribute('role', 'button'); } else { t.removeAttribute('tabindex'); t.removeAttribute('role'); }
    if (on) said.textContent = 'Now click something on the page.';
  }

  function choose(e) {
    const t = e.target.closest('.ad, .newsletter, article > h3, article > p, .sidebar');
    if (!picking || !t || !sheet.contains(t)) return;
    e.preventDefault();
    const line = `${HOST}##${selectorFor(t)}`;
    rules.value = `${rules.value.replace(/\s*$/, '')}\n${line}\n`;
    setPicking(false);
    protect.checked = true;
    apply('Hidden. Delete the line to bring it back.');
    pick.focus({ preventScroll: true });
  }

  pick.addEventListener('click', () => { const on = !picking; setPicking(on); if (!on) apply(); });
  sheet.addEventListener('click', choose);
  sheet.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') choose(e); });
  $('demo').addEventListener('keydown', (e) => { if (e.key === 'Escape' && picking) { setPicking(false); apply(); pick.focus(); } });
  protect.addEventListener('change', () => { setPicking(false); apply(); });
  rules.addEventListener('input', () => apply());
  apply();
})();
