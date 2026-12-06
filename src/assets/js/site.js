/* Viesigners — progressive enhancement only. All content is already in the HTML. */
(() => {
  const d = document, root = d.documentElement;
  root.classList.add('js');
  /* case studies: a decision's details fold under its summary; the button reveals or hides them */
  d.querySelectorAll('.cd-fold__btn').forEach((b) => b.addEventListener('click', () => {
    const f = d.getElementById(b.getAttribute('aria-controls')), open = f.classList.toggle('is-open');
    b.setAttribute('aria-expanded', open); b.textContent = open ? b.dataset.less : b.dataset.more;
  }));
  d.querySelectorAll('[data-year]').forEach((e) => { e.textContent = new Date().getFullYear(); }); // {year} in content stays current between builds
  const reduce = matchMedia('(prefers-reduced-motion: reduce)').matches;


  /* header: hide on scroll down, show on scroll up */
  const header = d.querySelector('.header');
  const drawer = d.querySelector('.drawer'), menuBtn = d.querySelector('.hmenu');
  let lastY = scrollY, ticking = false;
  const roleNav = d.querySelector('.rolenav'), roleSecs = d.querySelectorAll('[data-role-section]'), lastRole = roleSecs[roleSecs.length - 1];
  // profile tabs: the tab links end with #<role> so the page lands on the content; once there, drop the
  // fragment so the address bar shows the clean tab URL (the one to copy into a resume)
  const roleTarget = location.hash && d.getElementById(decodeURIComponent(location.hash.slice(1)));
  if (roleNav && roleTarget && roleTarget.hasAttribute('data-role-section')) {
    addEventListener('load', () => setTimeout(() => history.replaceState(history.state, '', location.pathname + location.search), 0), { once: true });
  }
  // profile tabs: on narrow screens the bar scrolls sideways — bring the active tab into view
  const activeTab = roleNav && roleNav.querySelector('.is-active');
  if (activeTab && roleNav.scrollWidth > roleNav.clientWidth) roleNav.scrollLeft = activeTab.offsetLeft - (roleNav.clientWidth - activeTab.offsetWidth) / 2;
  const onScroll = () => {
    const y = Math.max(0, scrollY), dy = y - lastY;
    header && header.classList.toggle('is-stuck', y > 24);
    if (header && !(drawer && drawer.classList.contains('is-open'))) {
      if (y < 80 || dy < -4) header.classList.remove('is-hidden');
      else if (dy > 6) header.classList.add('is-hidden');
    }
    d.documentElement.classList.toggle('hdr-hidden', !!header && header.classList.contains('is-hidden'));
    // portfolio page: the role bar stops following once the last role section (UX/UI) has ended
    if (roleNav && lastRole) roleNav.classList.toggle('is-done', lastRole.getBoundingClientRect().bottom < 150);
    if (Math.abs(dy) > 4) lastY = y;
    ticking = false;
  };
  addEventListener('scroll', () => { if (!ticking) { ticking = true; requestAnimationFrame(onScroll); } }, { passive: true }); onScroll();
  // keep the header visible while a keyboard user tabs into it
  header && header.addEventListener('focusin', () => header.classList.remove('is-hidden'));

  /* full-screen menu */
  if (menuBtn && drawer) {
    const label = menuBtn.querySelector('.hmenu__t');
    const setOpen = (open, focus = true) => {
      drawer.classList.toggle('is-open', open);
      menuBtn.setAttribute('aria-expanded', String(open));
      label.textContent = open ? menuBtn.dataset.close : menuBtn.dataset.open;
      drawer.toggleAttribute('inert', !open);
      d.body.style.overflow = open ? 'hidden' : '';
      header.classList.remove('is-hidden');
      header.classList.toggle('is-open', open);
      if (open && focus) drawer.querySelector('a')?.focus({ preventScroll: true });
    };
    drawer.setAttribute('inert', '');
    menuBtn.addEventListener('click', () => setOpen(menuBtn.getAttribute('aria-expanded') !== 'true'));
    // links close the menu — except the language switch, which keeps it open on the next page
    drawer.querySelectorAll('a').forEach(a => a.addEventListener('click', () => {
      if (a.closest('.lang-m')) { try { sessionStorage.setItem('vz-menu', '1'); } catch (_) {} return; }
      setOpen(false);
    }));
    try {
      if (sessionStorage.getItem('vz-menu') === '1') {
        sessionStorage.removeItem('vz-menu');
        drawer.classList.add('no-anim');
        setOpen(true, false);
        requestAnimationFrame(() => requestAnimationFrame(() => { drawer.classList.remove('no-anim'); d.documentElement.classList.remove('menu-restore'); }));
      }
    } catch (_) {}
    d.addEventListener('keydown', e => { if (e.key === 'Escape' && drawer.classList.contains('is-open')) { setOpen(false); menuBtn.focus(); } });
  }

  /* portfolio page: copy a role's direct link, highlight the role being read */
  d.querySelectorAll('.copylink').forEach(b => b.addEventListener('click', async () => {
    const url = location.origin + location.pathname + b.dataset.copy;
    try { await navigator.clipboard.writeText(url); } catch (_) { return; }
    const t = b.textContent; b.textContent = b.dataset.done; setTimeout(() => { b.textContent = t; }, 1800);
  }));
  // contact form: ?need=<key> (from the profile links) pre-selects the matching option
  const needSel = d.getElementById('f-need'), needKey = new URLSearchParams(location.search).get('need');
  if (needSel) { const o = needKey && needSel.querySelector(`option[data-key="${CSS.escape(needKey)}"]`); needSel.value = o ? o.value : ''; }
  const spy = d.querySelectorAll('[data-spy]'), secs = d.querySelectorAll('[data-role-section]');
  if (spy.length && secs.length && 'IntersectionObserver' in window) {
    const so = new IntersectionObserver(es => es.forEach(e => { if (e.isIntersecting) spy.forEach(a => a.classList.toggle('is-active', a.dataset.spy === e.target.id)); }), { rootMargin: '-35% 0px -55% 0px' });
    secs.forEach(s => so.observe(s));
  }

  /* reveal on first view */
  const rv = d.querySelectorAll('.rv');
  if ('IntersectionObserver' in window && !reduce) {
    const io = new IntersectionObserver(es => es.forEach(e => { if (e.isIntersecting) { e.target.classList.add('in'); io.unobserve(e.target); } }), { rootMargin: '0px 0px -8% 0px', threshold: 0.08 });
    rv.forEach(el => io.observe(el));
  } else rv.forEach(el => el.classList.add('in'));

  /* card spotlight follows pointer */
  d.querySelectorAll('.card, .person, .post-card').forEach(c => c.addEventListener('pointermove', e => {
    const r = c.getBoundingClientRect();
    c.style.setProperty('--mx', ((e.clientX - r.left) / r.width * 100) + '%');
    c.style.setProperty('--my', ((e.clientY - r.top) / r.height * 100) + '%');
  }));

  /* friction → flow: the smooth path is drawn as the section scrolls through */
  const fig = d.querySelector('.flowfig');
  if (fig) {
    const path = fig.querySelector('.flow');
    path && path.setAttribute('pathLength', '1');
    const tick = () => {
      const r = fig.getBoundingClientRect(), vh = innerHeight;
      const p = reduce ? 1 : Math.min(1, Math.max(0, (vh * 0.85 - r.top) / (vh * 0.9)));
      fig.style.setProperty('--p', p.toFixed(3));
    };
    addEventListener('scroll', tick, { passive: true }); tick();
  }

  /* contact form (posts to data-endpoint if set, otherwise opens a prefilled email) */
  const form = d.querySelector('form.form');
  if (form) {
    const status = form.querySelector('.status');
    // project fields (phone, website, budget, country) only appear once a project need is chosen:
    // hidden — and left out of the submission — while the need is still "Choose…" or "just wanted to say hi"
    const need = form.querySelector('#f-need');
    const syncNeed = () => {
      const opt = need && need.selectedOptions[0];
      const short = !!opt && (!need.value || opt.dataset.key === 'hi');
      form.classList.toggle('is-short', short);
      const free = !!opt && opt.dataset.key === 'diagnostic'; // free diagnostic: no budget to ask
      form.querySelectorAll('[data-project], [data-budget]').forEach(w => {
        const off = short || (free && w.hasAttribute('data-budget'));
        w.hidden = off;
        w.querySelectorAll('input, select, textarea').forEach(i => {
          if (i.dataset.req === undefined) i.dataset.req = i.required ? '1' : '0';
          i.required = !off && i.dataset.req === '1';
          i.disabled = off;
          if (off) { i.removeAttribute('aria-invalid'); const err = i.closest('.field')?.querySelector('.err'); if (err) err.textContent = ''; }
        });
      });
    };
    if (need) { need.addEventListener('change', syncNeed); syncNeed(); }
    const show = (msg, err) => { status.hidden = false; status.textContent = msg; status.classList.toggle('is-err', !!err); status.focus?.(); };
    form.addEventListener('submit', async e => {
      e.preventDefault();
      let ok = true;
      form.querySelectorAll('[required]').forEach(f => {
        const bad = !f.checkValidity();
        f.setAttribute('aria-invalid', String(bad));
        const err = f.closest('.field')?.querySelector('.err');
        if (err) err.textContent = bad ? (f.type === 'email' ? form.dataset.msgEmail : form.dataset.msgRequired) : '';
        if (bad && ok) { f.focus(); ok = false; }
      });
      if (!ok) return;
      if (form.querySelector('.hp input').value) return; // honeypot
      const data = Object.fromEntries(new FormData(form).entries());
      const endpoint = form.dataset.endpoint;
      const btn = form.querySelector('button[type=submit]'); btn.disabled = true;
      try {
        if (!endpoint) throw new Error('no-endpoint');
        const res = await fetch(endpoint, { method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/json' }, body: JSON.stringify({ ...data, _subject: form.dataset.subject, _replyto: data.email, _template: 'table', _captcha: 'false' }) });
        if (!res.ok) throw new Error('http');
        // Google Analytics key event (only when the visitor accepted analytics); waits at most 800 ms before the thank-you page
        if (window.gtag) await new Promise(done => { const t = setTimeout(done, 800); window.gtag('event', 'generate_lead', { form_need: String(data.need || '').slice(0, 100), event_callback: () => { clearTimeout(t); done(); } }); });
        form.reset(); if (form.dataset.thanks) { location.href = form.dataset.thanks; return; } show(form.dataset.msgOk, false);
      } catch (_) {
        const to = form.dataset.mailto;
        if (to) {
          const body = Object.entries(data).filter(([k]) => k !== 'website_hp').map(([k, v]) => `${k}: ${v}`).join('\n');
          location.href = `mailto:${to}?subject=${encodeURIComponent(form.dataset.subject)}&body=${encodeURIComponent(body)}`;
        } else show(form.dataset.msgFail, true);
      } finally { btn.disabled = false; }
    });
    // picking a country also sets the matching calling code
    const country = form.querySelector('[data-country]'), dial = form.querySelector('[data-dial]');
    country && dial && country.addEventListener('change', () => { const o = [...dial.options].find(x => x.dataset.cc === country.value); if (o) dial.value = o.value; });
    form.querySelectorAll('[required]').forEach(f => f.addEventListener('blur', () => { f.setAttribute('aria-invalid', String(!f.checkValidity())); }));
  }

  /* cookie consent: Google Analytics (gtag.js) loads only after an explicit "accept"; nothing runs without a choice (or without JS) */
  const ck = d.querySelector('.cookie');
  if (ck) {
    const KEY = 'vz-consent', id = ck.dataset.ga;
    const read = () => { try { return localStorage.getItem(KEY); } catch (_) { return null; } };
    const save = v => { try { localStorage.setItem(KEY, v); } catch (_) {} };
    let loaded = false;
    window.dataLayer = window.dataLayer || [];
    function gtag() { window.dataLayer.push(arguments); }
    // add further trackers (e.g. a Meta pixel) as extra functions in this list: they all run only after consent
    const trackers = [
      () => {
        if (!id) return;
        gtag('consent', 'default', { ad_storage: 'denied', ad_user_data: 'denied', ad_personalization: 'denied', analytics_storage: 'granted' });
        gtag('js', new Date());
        gtag('config', id);
        window.gtag = gtag; // lets the contact form report a lead (only once analytics is on)
        const t = d.createElement('script'); t.async = true; t.src = 'https://www.googletagmanager.com/gtag/js?id=' + encodeURIComponent(id);
        d.head.appendChild(t);
      },
    ];
    const load = () => { if (loaded) return; loaded = true; trackers.forEach(run => run()); };
    const stop = () => {
      try { gtag('consent', 'update', { analytics_storage: 'denied' }); } catch (_) {}
      const host = location.hostname.replace(/^www\./, '');
      d.cookie.split(';').map(c => c.split('=')[0].trim()).filter(n => /^_ga(_|$)|^_gid$|^_gat/.test(n)).forEach(n => ['', '; domain=' + host, '; domain=.' + host].forEach(dm => { d.cookie = n + '=; Max-Age=0; path=/' + dm; }));
    };
    const show = () => { ck.hidden = false; };
    const choose = v => { save(v); ck.hidden = true; v === 'granted' ? load() : stop(); };
    ck.querySelectorAll('[data-cookie]').forEach(btn => btn.addEventListener('click', () => choose(btn.dataset.cookie)));
    d.querySelectorAll('[data-cookie-open]').forEach(btn => btn.addEventListener('click', show));
    const saved = read();
    if (saved === 'granted') load();
    else if (saved === 'denied') { /* respect the earlier choice */ }
    else if (navigator.globalPrivacyControl === true) save('denied'); // Global Privacy Control counts as a refusal
    else requestAnimationFrame(show);
  }
})();

/* lightbox:start — case study screenshots open in a modal */
(() => {
  const d = document;
  const imgs = d.querySelectorAll('.cd-shot img, .cd-bento__item img'); // gallery screens and bento screens
  if (!imgs.length || typeof HTMLDialogElement !== 'function') return;
  const isFr = (el) => (el.closest('[lang]')?.getAttribute('lang') || d.documentElement.lang || 'en').startsWith('fr');
  const svg = (p) => `<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${p}</svg>`;
  const dlg = d.createElement('dialog');
  dlg.className = 'lightbox';
  dlg.innerHTML = `<button class="lightbox__close" type="button">${svg('<path d="M6 6l12 12M18 6L6 18"/>')}</button><figure><img alt=""><figcaption></figcaption></figure>`;
  d.body.append(dlg);
  const big = dlg.querySelector('img');
  const cap = dlg.querySelector('figcaption');
  const close = dlg.querySelector('.lightbox__close');
  let opener;
  const best = (img) => {
    const set = img.getAttribute('srcset');
    if (!set) return img.currentSrc || img.src;
    const c = set.split(',').map((x) => x.trim().split(/\s+/));
    return c[c.length - 1][0];
  };
  imgs.forEach((img) => {
    const fig = img.closest('.cd-shot, .cd-bento__item');
    const fr = isFr(img);
    const b = d.createElement('button');
    b.type = 'button';
    b.className = 'cd-zoom';
    b.setAttribute('aria-label', fr ? 'Agrandir l\u2019image' : 'Enlarge image');
    b.innerHTML = svg('<path d="M15 3h6v6M9 21H3v-6M21 3l-7 7M3 21l7-7"/>');
    img.after(b);
    fig.classList.add('cd-shot--zoom');
    // Keep the button on the image's bottom-right corner, above any caption
    const place = () => fig.style.setProperty('--cap', `${Math.max(0, fig.getBoundingClientRect().bottom - img.getBoundingClientRect().bottom)}px`);
    place();
    if ('ResizeObserver' in window) new ResizeObserver(place).observe(fig);
    img.addEventListener('load', place);
    const open = () => {
      opener = b;
      big.src = img.dataset.full || best(img); // a cropped preview opens its full-length screen
      big.alt = img.alt;
      cap.textContent = fig.querySelector('figcaption')?.textContent || '';
      close.setAttribute('aria-label', fr ? 'Fermer' : 'Close');
      // Long screens scroll in the lightbox instead of shrinking to fit; a phone screen counts as long beyond one 390 × 844 screen
      const phone = fig.classList.contains('cd-shot--phone') || fig.classList.contains('cd-bento__item--phone');
      const ratio = +img.dataset.ratio || img.naturalHeight / img.naturalWidth;
      dlg.classList.toggle('lightbox--tall', ratio > (phone ? 2.4 : 1.2));
      dlg.classList.toggle('lightbox--phone', phone);
      dlg.showModal();
      dlg.scrollTop = 0;
    };
    b.addEventListener('click', open);
    img.addEventListener('click', open);
  });
  close.addEventListener('click', () => dlg.close());
  dlg.addEventListener('click', (e) => { if (e.target !== close && !close.contains(e.target)) dlg.close(); });
  dlg.addEventListener('close', () => opener?.focus());
})();
/* lightbox:end */

/* Glance "+N" chip: smooth scroll to the full activity list */
document.addEventListener('click', (e) => {
  const a = e.target.closest('.cd-more');
  if (!a) return;
  const t = document.getElementById(a.getAttribute('href').slice(1));
  if (!t) return;
  e.preventDefault();
  t.scrollIntoView({ behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth', block: 'start' });
  t.setAttribute('tabindex', '-1');
  t.focus({ preventScroll: true });
});

/* Info tooltips on activity tags: keep the note inside the screen, and let Escape hide it */
(() => {
  const d = document;
  d.querySelectorAll('.cd-tag--info').forEach((li) => {
    const tip = li.querySelector('.cd-tip');
    const fit = () => {
      li.classList.remove('tip-off');
      tip.style.setProperty('--tip-shift', '0px');
      const r = tip.getBoundingClientRect(), m = 12, vw = d.documentElement.clientWidth;
      const shift = r.left < m ? m - r.left : r.right > vw - m ? vw - m - r.right : 0;
      tip.style.setProperty('--tip-shift', `${shift}px`);
    };
    li.addEventListener('mouseenter', fit);
    li.addEventListener('focusin', fit);
    li.addEventListener('keydown', (e) => { if (e.key === 'Escape') li.classList.add('tip-off'); });
  });

  /* price calculator: role × hours per week → monthly estimate (the full table stays in the HTML) */
  d.querySelectorAll('[data-pcalc]').forEach((box) => {
    const cfg = JSON.parse(box.dataset.pcalc), range = box.querySelector('input[type=range]'), hv = box.querySelector('#pcalc-hv');
    const fmtN = (n) => (cfg.lang === 'fr' ? `${n.toLocaleString('fr-CA')} ${cfg.currency}` : `${cfg.currency}${n.toLocaleString('en-CA')}`);
    const out = (k) => box.querySelector(`[data-out="${k}"]`), noDisc = out('disc').textContent;
    const update = () => {
      const role = cfg.roles.find((r) => r.id === box.querySelector('input[name="pcalc-role"]:checked').value), h = cfg.hours[+range.value], disc = cfg.discounts[h] || 0;
      const rate = role.rate * (1 - disc / 100);
      out('month').textContent = fmtN(Math.round((rate * h * cfg.weeks) / 50) * 50);
      out('rate').textContent = fmtN(Math.round(rate));
      out('disc').textContent = disc ? `−${disc}%` : noDisc;
      hv.textContent = h; range.setAttribute('aria-valuetext', `${h} h`);
      range.style.setProperty('--fill', `${(range.value / range.max) * 100}%`); // pink part of the track, up to the thumb
    };
    box.addEventListener('input', update); box.addEventListener('change', update);
  });

  /* currency selector: the HTML shows US dollars; CAD and EUR come from the rates in config.json,
     rounded down (prices to the hundred, hourly rates to the nearest 5). The choice is remembered on this device. */
  const curSels = d.querySelectorAll('.cursel');
  if (curSels.length) {
    const fx = JSON.parse(curSels[0].dataset.fx), lang = d.documentElement.lang === 'fr' ? 'fr' : 'en';
    const signs = { USD: ['US$', '$ US'], CAD: ['CA$', '$ CA'], EUR: ['€', '€'] };
    const show = (n, cur) => (lang === 'fr' ? `${n.toLocaleString('fr-CA')} ${signs[cur][1]}` : `${signs[cur][0]}${n.toLocaleString('en-CA')}`);
    const convert = (usd, cur, hourly) => (cur === 'USD' ? usd : hourly ? Math.floor((usd * fx[cur]) / 5) * 5 : Math.floor((usd * fx[cur]) / 100) * 100);
    const apply = (cur) => {
      d.querySelectorAll('.money').forEach((m) => { m.textContent = show(convert(+m.dataset.usd, cur, m.hasAttribute('data-h')), cur); });
      curSels.forEach((s) => s.querySelectorAll('button').forEach((b) => b.setAttribute('aria-pressed', b.dataset.cur === cur)));
      d.documentElement.dataset.cur = cur; // shows the "converted prices" notes when the currency isn't USD
      try { localStorage.setItem('vz-currency', cur); } catch (e) { /* private mode: the choice just isn't remembered */ }
    };
    curSels.forEach((s) => s.addEventListener('click', (e) => { const b = e.target.closest('button[data-cur]'); if (b) apply(b.dataset.cur); }));
    let saved = null;
    try { saved = localStorage.getItem('vz-currency'); } catch (e) { /* ignore */ }
    if (saved && saved !== 'USD' && fx[saved]) apply(saved);
  }

  /* pricing tabs: show one panel at a time, follow #anchors, arrow keys move between tabs */
  d.querySelectorAll('[data-ptabs]').forEach((box) => {
    const tabs = [...box.querySelectorAll('[role=tab]')], panels = [...box.querySelectorAll('[role=tabpanel]')];
    box.classList.add('is-tabbed');
    const show = (id, focus) => {
      const i = Math.max(0, panels.findIndex((p) => p.id === id));
      tabs.forEach((t, k) => { t.setAttribute('aria-selected', k === i); t.tabIndex = k === i ? 0 : -1; });
      panels.forEach((p, k) => { p.hidden = k !== i; });
      if (focus) tabs[i].focus();
    };
    tabs.forEach((t, i) => {
      t.addEventListener('click', (e) => { e.preventDefault(); show(panels[i].id); history.replaceState(history.state, '', '#' + panels[i].id); });
      t.addEventListener('keydown', (e) => {
        const n = e.key === 'ArrowRight' ? 1 : e.key === 'ArrowLeft' ? -1 : 0;
        if (n) { e.preventDefault(); const j = (i + n + tabs.length) % tabs.length; show(panels[j].id, true); history.replaceState(history.state, '', '#' + panels[j].id); }
      });
    });
    show(decodeURIComponent(location.hash.slice(1)));
    addEventListener('hashchange', () => show(decodeURIComponent(location.hash.slice(1))));
  });
})();
