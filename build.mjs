#!/usr/bin/env node
/* ============================================================================
   Viesigners static site generator (zero dependencies, Node 18+)
   - Reads translations from src/content/{fr,en}/*.json
   - Renders one complete, crawlable HTML file per language per page
   - Emits SEO + GEO plumbing: hreflang, canonical, JSON-LD graph, sitemap,
     robots (AI crawlers allowed), llms.txt, llms-full.txt, per-page Markdown.
   Usage:  node build.mjs            -> build into dist/
           node build.mjs --serve    -> build, serve dist/ on :4173 and rebuild on change
   ========================================================================== */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import http from 'node:http';
import { fileURLToPath } from 'node:url';

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const SRC = path.join(ROOT, 'src');
const DIST = path.join(ROOT, 'dist');
const CFG = JSON.parse(fs.readFileSync(path.join(SRC, 'config.json'), 'utf8'));
const LANGS = ['fr', 'en'];
const BUILD_DATE = new Date().toISOString().slice(0, 10);
const YEAR = BUILD_DATE.slice(0, 4);
const ORIGIN = (process.env.SITE_ORIGIN || CFG.origin).replace(/\/$/, '');
/* Sub-folder hosting (e.g. GitHub Pages project site at /website-02). Empty for a domain root. */
const BASE = (process.env.SITE_BASE || CFG.basePath || '').replace(/\/$/, '');
/* Staging builds (SITE_NOINDEX=1) tell search engines and AI crawlers to stay away. */
const NOINDEX = process.env.SITE_NOINDEX === '1';

/* ----------------------------- helpers ------------------------------------ */
const rd = (p) => JSON.parse(fs.readFileSync(p, 'utf8'));
const esc = (s = '') => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const mkdir = (p) => fs.mkdirSync(p, { recursive: true });
const write = (p, c) => { mkdir(path.dirname(p)); fs.writeFileSync(p, c); };
const copyDir = (a, b) => { mkdir(b); for (const f of fs.readdirSync(a, { withFileTypes: true })) { const s = path.join(a, f.name), d = path.join(b, f.name); f.isDirectory() ? copyDir(s, d) : fs.copyFileSync(s, d); } };
const hash = (p) => crypto.createHash('md5').update(fs.readFileSync(p)).digest('hex').slice(0, 8);

function imgSize(rel) {
  const p = path.join(SRC, 'assets/img', rel);
  const b = fs.readFileSync(p);
  if (rel.endsWith('.png')) return [b.readUInt32BE(16), b.readUInt32BE(20)];
  if (rel.endsWith('.jpg') || rel.endsWith('.jpeg')) {
    let i = 2;
    while (i < b.length) {
      if (b[i] !== 0xff) { i++; continue; }
      const m = b[i + 1];
      if (m >= 0xc0 && m <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(m)) return [b.readUInt16BE(i + 7), b.readUInt16BE(i + 5)];
      i += 2 + b.readUInt16BE(i + 2);
    }
  }
  if (rel.endsWith('.webp')) { // RIFF/WEBP: extended (VP8X), lossy (VP8 ) or lossless (VP8L)
    const k = b.toString('ascii', 12, 16);
    if (k === 'VP8X') return [1 + b.readUIntLE(24, 3), 1 + b.readUIntLE(27, 3)];
    if (k === 'VP8 ') return [b.readUInt16LE(26) & 0x3fff, b.readUInt16LE(28) & 0x3fff];
    if (k === 'VP8L') { const n = b.readUInt32LE(21); return [1 + (n & 0x3fff), 1 + ((n >> 14) & 0x3fff)]; }
  }
  const svg = fs.readFileSync(p, 'utf8');
  const m = svg.match(/viewBox="[\d.]+ [\d.]+ ([\d.]+) ([\d.]+)"/) || svg.match(/<svg[^>]*\swidth="([\d.]+)(?:px)?"[^>]*\sheight="([\d.]+)(?:px)?"/);
  return m ? [+(+m[1]).toFixed(2), +(+m[2]).toFixed(2)] : [200, 60];
}
const IMG_CACHE = {};
function img(rel, alt, { cls = '', lazy = true, sizes, fetchpriority } = {}) {
  const [w, h] = (IMG_CACHE[rel] ||= imgSize(rel));
  return `<img src="${BASE}/assets/img/${rel}" alt="${esc(alt)}" width="${w}" height="${h}"${cls ? ` class="${cls}"` : ''}${lazy ? ' loading="lazy" decoding="async"' : ''}${fetchpriority ? ` fetchpriority="${fetchpriority}"` : ''}${sizes ? ` sizes="${sizes}"` : ''}>`;
}

/* ----------------------------- routes ------------------------------------- */
/* the blog's address, set once: the section, its category pages, articles and case studies all live under it */
const BLOG = { fr: 'blogue', en: 'blog' };
const ROUTES = {
  home: { fr: '', en: '' },
  cebg: { fr: 'charles-erick-bg', en: 'charles-erick-bg' }, // personal portfolio / job-application page
  'sites-web': { fr: 'sites-web', en: 'websites' },
  'landing-pages': { fr: 'landing-pages', en: 'landing-pages' },
  'design-produit': { fr: 'design-de-produit', en: 'product-design' },
  coaching: { fr: 'conseil-affaires-web', en: 'business-advisory' },
  'cas-saas': { fr: 'etudes-de-cas/saas-b2b-ia', en: 'case-studies/b2b-ai-saas' }, // lives under its type (Case studies), not under /blog/
  'cas-pharmy': { fr: 'etudes-de-cas/pharmy', en: 'case-studies/pharmy' }, // lives under its type (Case studies)
  'cas-halden': { fr: 'etudes-de-cas/halden-wealth', en: 'case-studies/halden-wealth' }, // Halden Wealth (pseudonym, client under NDA). meta.unlisted: true would keep a case study out of the case-study listings
  'cas-mcq': { fr: 'etudes-de-cas/musee-de-la-civilisation', en: 'case-studies/musee-de-la-civilisation' },
  'cas-market': { fr: 'etudes-de-cas/market-inc', en: 'case-studies/market-inc' }, // Market Inc. is a pseudonym (NDA)
  publicite: { fr: 'publicite-numerique', en: 'digital-advertising' },
  'medias-sociaux': { fr: 'medias-sociaux', en: 'social-media' },
  'seo-geo': { fr: 'seo-geo', en: 'seo-geo' },
  'a-propos': { fr: 'a-propos', en: 'about' },
  'charles-erick': { fr: 'a-propos/charles-erick-bg', en: 'about/charles-erick-bg' },
  'jean-francois': { fr: 'a-propos/jean-francois-bg', en: 'about/jean-francois-bg' },
  'nouveau-nom': { fr: 'a-propos/ux-for-the-planet-devient-viesigners', en: 'about/ux-for-the-planet-is-now-viesigners' }, // rebrand announcement (proof for directories such as Clutch)
  realisations: { fr: 'realisations', en: 'work' },
  contact: { fr: 'contact', en: 'contact' },
  copywriting: { fr: 'copywriting', en: 'copywriting' },
  services: { fr: 'services', en: 'services' },
  'marque-blanche': { fr: 'partenaire-marque-blanche', en: 'white-label-partner' },
  privacy: { fr: 'politique-de-confidentialite', en: 'privacy-policy' },
  terms: { fr: 'conditions-generales', en: 'terms-of-use' },
  fractional: { fr: 'design-produit-fractionnel', en: 'fractional-product-design' }, // ongoing product design, priced by role × hours (slider)
  audit: { fr: 'diagnostic-ux-conversion-retention', en: 'ux-conversion-retention-diagnostic' }, // free 20-min diagnostic call (lead magnet), booked on cal.com; key kept as 'audit'
  'jouets-jeux': { fr: 'secteurs/jouets-jeux-divertissement', en: 'industries/toys-games-entertainment' }, // industry page (toys, games, entertainment)
  merci: { fr: 'merci', en: 'thank-you' }, // shown after a form submission: noindex, never linked
  actualites: BLOG, // blog: articles + case studies, one filter page per category (the key stays neutral; the name lives in _site.json nav)
};
const CASE_KEYS = ['cas-saas', 'cas-pharmy', 'cas-mcq', 'cas-halden', 'cas-market']; // rich case-study pages (casestudy format) listed under Resources > Case studies
/* old public addresses that now forward to their new page (same model as the profile redirect) */
const MOVED = [
  { from: { fr: 'design-de-produit/etude-de-cas-saas-b2b-ia', en: 'product-design/b2b-ai-saas-case-study' }, to: 'cas-saas' },
  { from: { fr: 'actualites', en: 'news' }, to: 'actualites' },
  ...['geo', 'landing'].map((k) => ({ from: { fr: 'actualites', en: 'news' }, post: k })), // + the post's own slug
  { from: { fr: 'actualites/pourquoi-visiteurs-repartent', en: 'news/why-visitors-leave' }, to: 'actualites' }, // removed article: its old address lands on the blog
];
const RES = { fr: [], en: [] };              // blog cards (posts + case studies), filled at load
let RES_CATS = {};                           // lang -> categories from actualites.json
const catUrl = (cat, lang) => `${BASE}/${lang}/${cat.slug}/`; // each type is a top-level address: the blog pre-filtered on it, and the parent of its articles
const catSlug = (key, lang) => RES_CATS[lang]?.find((k) => k.key === key)?.slug || ROUTES.actualites[lang];
/* pages temporarily hidden: still built, but removed from menu, footer, links, sitemap and llms.txt, and marked noindex.
   Edit "hidden" in src/config.json to bring them back (empty list = everything visible). */
const HIDDEN = new Set(CFG.hidden || []);
const isHidden = (key) => (key === 'post' || key.startsWith('post:') ? HIDDEN.has('actualites') || HIDDEN.has(key) : HIDDEN.has(key));
const SERVICE_KEYS = ['sites-web', 'landing-pages', 'design-produit', 'fractional', 'audit', 'coaching', 'publicite', 'medias-sociaux', 'seo-geo', 'copywriting'];
const MAIN_SERVICE_KEYS = ['sites-web', 'landing-pages', 'design-produit', 'fractional', 'coaching']; // menu and footer stay short: the rest lives on the services hub
const POSTS = { fr: [], en: [] };            // filled at load
let CURRENT_POST_SLUGS = {};                 // key -> {fr,en}
let POST_CATS = {};                          // key -> category key (an article's address starts with its type)
let PROFILE_FIRST = {};                      // lang -> path of the first profile tab (internal links skip the forwarding page)
const url = (key, lang) => {
  if (key.startsWith('post:')) { const s = CURRENT_POST_SLUGS[key.slice(5)]; return s?.[lang] ? `${BASE}/${lang}/${catSlug(POST_CATS[key.slice(5)] || 'insights', lang)}/${s[lang]}/` : `${BASE}/${lang}/${ROUTES.actualites[lang]}/`; }
  const r = ROUTES[key]; if (!r) throw new Error('Unknown route ' + key);
  return `${BASE}/${lang}/${r[lang]}${r[lang] ? '/' : ''}` + (key === 'cebg' && PROFILE_FIRST[lang] ? PROFILE_FIRST[lang] + '/' : '');
};
const abs = (u) => ORIGIN + (BASE && !(u === BASE || u.startsWith(BASE + '/')) ? BASE : '') + u;

/* ----------------------------- text formatting ---------------------------- */
/* prices: content writes them in US dollars as {$1987} (a price) or {$160:h} (an hourly rate). The HTML shows USD;
   the currency selector (site.js) converts them with the rates in config.json, rounded DOWN: prices to the hundred,
   hourly rates to the nearest 5. The same rules live here (USD) and in site.js (CAD, EUR). */
const CUR_SIGNS = { USD: ['US$', '$ US'], CAD: ['CA$', '$ CA'], EUR: ['€', '€'] };
const fmtCur = (n, cur, lang) => (lang === 'fr' ? `${n.toLocaleString('fr-CA')} ${CUR_SIGNS[cur][1]}` : `${CUR_SIGNS[cur][0]}${n.toLocaleString('en-CA')}`);
const moneyTok = (h, lang) => h.replace(/\{\$(\d+)(:h)?\}/g, (_, n, hr) => `<span class="money" data-usd="${n}"${hr ? ' data-h' : ''}>${fmtCur(+n, 'USD', lang)}</span>`);
function fmt(s, lang) {
  if (s == null) return '';
  let h = esc(s);
  h = h.replace(/\{year\}/g, `<span data-year>${YEAR}</span>`); // {year}: build year, refreshed in the browser by site.js
  h = h.replace(/\[([^\]]+)\]\(@([\w:-]+)\)/g, (_, t, k) => (isHidden(k) ? t : `<a href="${url(k, lang)}">${t}</a>`));
  h = h.replace(/\[([^\]]+)\]\((https?:[^)]+)\)/g, '<a href="$2" target="_blank" rel="noopener">$1</a>'); // external links open in a new tab
  h = h.replace(/\[([^\]]+)\]\((mailto:[^)]+)\)/g, '<a href="$2">$1</a>');
  h = h.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
  h = h.replace(/\*([^*]+)\*/g, '<em class="acc">$1</em>');
  if (lang === 'fr') h = h.replace(/ ([:;!?»])/g, ' $1').replace(/« /g, '« ').replace(/(\d) (?=\d{3}\b)/g, '$1 ').replace(/(\d) \$/g, '$1 $'); // keep "12 000 $" on one line
  return moneyTok(h, lang);
}
const plain = (s = '') => String(s).replace(/\{\$(\d+)(:h)?\}/g, (_, n) => `US$${Number(n).toLocaleString('en-US')}`).replace(/\{year\}/g, YEAR).replace(/\[([^\]]+)\]\([^)]+\)/g, '$1').replace(/\*\*?([^*]+)\*\*?/g, '$1');
const CDICO = {
  trust: '<svg viewBox="0 0 24 24"><path d="M12 3l7 3v5c0 4.4-3 8.3-7 10-4-1.7-7-5.6-7-10V6z"/><path d="M9.8 9.6a2.3 2.3 0 1 1 3.4 2c-.7.4-1.2.9-1.2 1.7"/><path d="M12 16.2h.01"/></svg>',
  form: '<svg viewBox="0 0 24 24"><rect x="5" y="2.5" width="14" height="19" rx="2"/><path d="M8.5 7h7M8.5 10.5h7M8.5 14h7M8.5 17.5h4"/></svg>',
  time: '<svg viewBox="0 0 24 24"><circle cx="12" cy="13" r="8"/><path d="M12 9v4l2.6 2.2M9.5 2.5h5"/></svg>',
  idea: '<svg viewBox="0 0 24 24"><path d="M9 18h6M10 21h4"/><path d="M12 3a6 6 0 0 0-3.6 10.8c.7.5 1.1 1.3 1.1 2.1V16h5v-.1c0-.8.4-1.6 1.1-2.1A6 6 0 0 0 12 3z"/></svg>',
  copies: '<svg viewBox="0 0 24 24"><rect x="8" y="8" width="12" height="13" rx="2"/><path d="M16 8V5a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v11a2 2 0 0 0 2 2h2"/><path d="M11 12.5h6M11 16h4"/></svg>',
  drawers: '<svg viewBox="0 0 24 24"><rect x="3.5" y="3.5" width="17" height="17" rx="2"/><path d="M3.5 9.2h17M3.5 14.8h17M10 6.4h4M10 12h4M10 17.6h4"/></svg>',
  related: '<svg viewBox="0 0 24 24"><circle cx="6" cy="12" r="2.6"/><circle cx="18" cy="5.5" r="2.6"/><circle cx="18" cy="18.5" r="2.6"/><path d="M8.3 10.8l7.4-4M8.3 13.2l7.4 4"/></svg>',
  import: '<svg viewBox="0 0 24 24"><path d="M12 3v11.5M7.5 10l4.5 4.5 4.5-4.5"/><path d="M4 14.5v3.5a2.5 2.5 0 0 0 2.5 2.5h11a2.5 2.5 0 0 0 2.5-2.5v-3.5"/></svg>',
  menu: '<svg viewBox="0 0 24 24"><path d="M4 6.5h16M4 12h16M4 17.5h16"/></svg>',
  onboard: '<svg viewBox="0 0 24 24"><circle cx="9.5" cy="8" r="3.5"/><path d="M3 20c0-3.6 2.9-6 6.5-6 1.6 0 3 .5 4.1 1.3"/><path d="M18.5 13v6M15.5 16h6"/></svg>',
  support: '<svg viewBox="0 0 24 24"><path d="M4.5 13.5V12a7.5 7.5 0 0 1 15 0v1.5"/><rect x="3.5" y="13" width="4" height="6" rx="1.5"/><rect x="16.5" y="13" width="4" height="6" rx="1.5"/><path d="M18.5 19c0 1.4-1.5 2-3.5 2h-2"/></svg>',
  growth: '<svg viewBox="0 0 24 24"><path d="M3.5 17.5l5.5-5.5 4 4 7.5-7.5"/><path d="M15 8.5h5.5V14"/></svg>',
  entry: '<svg viewBox="0 0 24 24"><circle cx="5" cy="5" r="2"/><circle cx="5" cy="19" r="2"/><circle cx="5" cy="12" r="2"/><path d="M7 5c5 0 5 7 10 7M7 19c5 0 5-7 10-7M7 12h10"/><path d="M15 9.5l2.5 2.5-2.5 2.5"/></svg>',
  cards: '<svg viewBox="0 0 24 24"><rect x="3" y="4" width="8" height="7" rx="1.5"/><rect x="13" y="4" width="8" height="7" rx="1.5"/><rect x="3" y="13" width="8" height="7" rx="1.5"/><rect x="13" y="13" width="8" height="7" rx="1.5"/></svg>',
  sliders: '<svg viewBox="0 0 24 24"><path d="M4 7h9M17 7h3M4 17h3M11 17h9"/><circle cx="15" cy="7" r="2"/><circle cx="9" cy="17" r="2"/></svg>',
  parallel: '<svg viewBox="0 0 24 24"><path d="M4 8h13M4 16h13"/><path d="M14.5 5l3 3-3 3M14.5 13l3 3-3 3"/></svg>',
  templates: '<svg viewBox="0 0 24 24"><rect x="3.5" y="3.5" width="17" height="17" rx="2"/><path d="M3.5 9h17M10 9v11.5"/><path d="M13 13h4.5M13 16.5h3"/></svg>',
};
const ico = (n, cls = '') => `<svg aria-hidden="true" focusable="false"${cls ? ` class="${cls}"` : ''}><use href="#i-${n}"/></svg>`;
const sparks = (n = 3) => Array.from({ length: n }, () => ico('spark', 'spark')).join('');

/* ----------------------------- section renderers -------------------------- */
const R = {};
const rv = (d = 0) => ` class="rv" style="--d:${d}s"`;
function secHead(s, c, type, { id = '', h2 = s.h2, label = c.T.labels?.[type] } = {}) {
  return `<div class="sec-head"><div class="sec-head__side">${label ? `<p class="label rv">${esc(label)}</p>` : ''}${s.lead ? s.lead.split('\n').map((l) => `<p class="lead rv" style="--d:.08s">${fmt(l, c.lang)}</p>`).join('') : ''}</div>${((h) => (s.sub ? `<div class="sec-head__main">${h}<p class="sec-head__sub rv" style="--d:.08s">${fmtT(s.sub, c.lang)}</p></div>` : h))(h2 ? `<h2${id ? ` id="${id}"` : ''} class="rv" style="--d:.04s">${fmt(h2, c.lang)}</h2>` : '')}</div>`;
}
const splitLabel = (c, type) => (c.T.labels?.[type] ? `<p class="label rv">${esc(c.T.labels[type])}</p>` : '');

/* scrolling logo strip (home hero, and any page hero that lists "logos"): the row is repeated so the loop never shows a gap;
   only the first copy keeps its alt text */
const logoStrip = (s) => {
  const logos = s.logos.map((l) => img(`logo-${l.id}.${l.ext || 'png'}`, l.alt, { lazy: false, cls: (([w, h]) => (w / h > 4.2 ? 'wide' : ''))(IMG_CACHE[`logo-${l.id}.${l.ext || 'png'}`] ||= imgSize(`logo-${l.id}.${l.ext || 'png'}`)) }));
  const dup = logos.map((x) => x.replace(/alt="[^"]*"/, 'alt=""'));
  return `<div class="logos">
      <div class="logos__head"><p class="label">${esc(s.advised)}</p>${s.more ? `<span class="more">${esc(s.more)}</span>` : ''}</div>
      <div class="logos__mask" role="group" aria-label="${esc(s.logosLabel)}"><div class="logos__row">${logos.join('')}<span aria-hidden="true" style="display:contents">${dup.join('')}</span>${dup.join('')}${dup.join('')}</div></div>
    </div>`;
};
R['hero-home'] = (s, c) => {
  const { lang, T } = c;
  return `<section class="hero" aria-labelledby="h1">
  <div class="hero__art" aria-hidden="true"><div class="hero__dots"></div></div>
  <div class="wrap">
    <h1 id="h1" class="label">${fmt(s.tag, lang)}</h1>
    <h2 class="hero__title">${fmt(s.h1, lang)}</h2>
    <p class="hero__lead">${fmt(s.lead, lang)}</p>
    <div class="hero__cta"><a class="pill" href="${url(s.ctaTo || 'contact', lang)}">${esc(s.cta)}</a></div>
    ${logoStrip(s)}
  </div>
</section>`;
};

const trailHtml = (c, parents, last) => (parents.length || last ? `<div class="eyebrow-tag trail">${parents.length ? `<nav aria-label="${esc(c.T.breadcrumb)}"><ol>${parents.map((b) => `<li><a href="${b.url}">${esc(b.name)}</a></li>`).join('')}</ol></nav>` : ''}${last}</div>` : '');
R['page-hero'] = (s, c) => {
  const { lang, T, page } = c;
  /* eyebrow = breadcrumb: one pink-dot line. Parents are links (Home is left to the logo, a blog filter is left to the filter bar);
     the last step is the page's own eyebrow text, which stays the H1 where the page asks for it (tagH1). Articles end on Blog / Type:
     their title is already the H1 right below. The full trail stays in the BreadcrumbList schema. */
  const isArticle = c.key === 'post' || CASE_KEYS.includes(c.key);
  const parents = c.crumbs.slice(1, c.activeTab ? -2 : -1);
  const last = isArticle ? '' : s.tag ? (s.tagH1 ? `<h1 id="h1">${fmt(s.tag, lang)}</h1>` : `<p>${fmt(s.tag, lang)}</p>`) : '';
  const trail = trailHtml(c, parents, last);
  const ctas = (s.ctas || []).filter((b) => !(b.to.startsWith('@') && isHidden(b.to.slice(1)))).map((b) => `<a class="pill ${b.style === 'ghost' ? 'pill--ghost' : b.style === 'violet' ? 'pill--violet' : ''}" href="${b.need ? contactUrl(c, b.need) : b.to.startsWith('@') ? url(b.to.slice(1), lang) : b.to}"${/^https?:/.test(b.to) ? ' target="_blank" rel="noopener"' : ''}>${esc(b.label)}</a>`).join('');
  const brief = s.brief ? `<aside class="brief rv" aria-labelledby="brief-t" style="--d:.15s"><h2 id="brief-t">${esc(T.brief)}</h2><ul>${s.brief.map((i) => `<li>${ico('check')}<span>${i.b ? `<strong>${fmt(i.b, lang)}</strong> ` : ''}${fmtT(i.t, lang)}</span></li>`).join('')}</ul>${s.briefCta ? `<p class="brief__cta"><a class="link-arrow" href="${contactUrl(c, s.briefCta.need)}">${esc(s.briefCta.label)} ${ico('arrow')}</a></p>` : ''}<p class="upd">${esc(T.updated)} <time datetime="${page.updated || BUILD_DATE}">${new Date(page.updated || BUILD_DATE).toLocaleDateString(lang === 'fr' ? 'fr-CA' : 'en-CA', { year: 'numeric', month: 'long', day: 'numeric', timeZone: 'UTC' })}</time></p></aside>` : '';
  /* titleNotH1: the hero headline stays the same on every tab of a tabbed page; the H1 sits under the tabs (posts-list headH1) and changes per tab */
  return `<section class="phero${s.compact ? ' phero--compact' : ''}"${s.titleNotH1 ? '' : ' aria-labelledby="h1"'}><div class="wrap">
  <div class="phero__grid">
    <div>
      ${trail}
      ${s.titleNotH1 ? `<p class="display phero__title">${fmt(s.h1, lang)}</p>` : s.tagH1 && s.tag && !isArticle ? `<h2 class="display phero__title">${fmt(s.h1, lang)}</h2>` : `<h1 id="h1" class="display phero__title">${fmt(s.h1, lang)}</h1>`}
      <p class="lead">${fmt(s.lead, lang)}</p>
      ${s.byline ? `<p class="byline">${esc(s.byline)}</p>` : ''}
      ${s.guarantee ? `<p class="guar" style="margin-bottom:1.6rem">${ico('shield')}${esc(s.guarantee)}</p><br>` : ''}
      <div class="phero__actions">${ctas}</div>
    </div>
    ${brief}
  </div>
  ${s.logos ? logoStrip(s) : ''}</div></section>`;
};

R.statement = (s, c) => `<section class="section statement${s.wide ? ' statement--wide' : ''}${s.checks ? ' statement--rich' : ''}"><div class="wrap">
  <p${rv()}>${fmt(s.text, c.lang)}</p>
  ${s.prose ? `<div class="statement__body">
    <div class="statement__intro">
      <div class="prose rv" style="--d:.1s">${s.prose.map((p) => `<p>${fmt(p, c.lang)}</p>`).join('')}</div>
      ${s.after ? `<div class="prose statement__after rv">${s.after.map((p) => `<p>${fmt(p, c.lang)}</p>`).join('')}</div>` : ''}
    </div>
    ${s.checks ? `<ul class="checks">${s.checks.map((k) => `<li class="rv">${ico('check')}<span>${fmt(k, c.lang)}</span></li>`).join('')}</ul>` : ''}
  </div>` : ''}
</div></section>`;

/* highlighted option: a navy panel that stands out from the page without a "featured" label;
   the right side shows the two designers working in parallel (one track each) */
R['feature-band'] = (s, c) => `<section class="section section--tight"><div class="wrap">
  <div class="fband rv">
    <div class="fband__text">
      ${s.tag ? `<p class="eyebrow-tag">${esc(s.tag)}</p>` : ''}
      <h2>${fmt(s.text, c.lang)}</h2>
      ${(s.prose || []).map((p) => `<p>${fmt(p, c.lang)}</p>`).join('')}
      ${s.cta && !isHidden(s.cta.to.slice(1)) ? `<a class="pill pill--violet" href="${url(s.cta.to.slice(1), c.lang)}">${esc(s.cta.label)}</a>` : ''}
    </div>
    ${s.tracks ? `<div class="fband__tracks" aria-hidden="false">${s.tracks.map((t, k) => `<div class="fband__track" style="--d:${k * .25}s"><span class="fband__who">${esc(t.who)}</span><b>${fmt(t.h, c.lang)}</b>${t.p ? `<span class="fband__detail">${fmt(t.p, c.lang)}</span>` : ''}<span class="fband__bar"><i></i></span></div>`).join('')}${s.together ? `<p class="fband__together">${fmt(s.together, c.lang)}</p>` : ''}</div>` : ''}
  </div>
</div></section>`;

R.legal = (s, c) => `<section class="section legal"><div class="wrap">
  <div class="legal__body">${s.blocks.map((k) => `<section class="legal__block"><h2>${esc(k.h)}</h2>${(k.p || []).map((t) => `<p>${fmt(t, c.lang)}</p>`).join('')}${k.ul ? `<ul>${k.ul.map((t) => `<li>${fmt(t, c.lang)}</li>`).join('')}</ul>` : ''}</section>`).join('')}</div>
</div></section>`;

R.bio = (s, c) => `<section class="section"><div class="wrap bio">
  <div class="bio__text">
    ${splitLabel(c, 'bio')}
    <h2 class="display rv">${fmt(s.text, c.lang)}</h2>
    ${s.prose ? `<div class="prose rv" style="--d:.1s">${s.prose.map((p, k) => `<p${k === 0 ? ' class="bio__lead"' : ''}>${fmt(p, c.lang)}</p>`).join('')}</div>` : ''}
    ${s.checks ? `<ul class="bio__checks rv" style="--d:.15s">${s.checks.map((t) => `<li>${ico('check')}<span>${fmt(t, c.lang)}</span></li>`).join('')}</ul>` : ''}
  </div>
  <div class="bio__media rv" style="--d:.15s"><figure class="bio__photo">${img(s.img, s.alt, { sizes: '(min-width:960px) 40vw, 100vw' })}<figcaption class="bio__cap"><b>${esc(s.names)}</b><span>${esc(s.caption)}</span></figcaption></figure></div>
</div></section>`;

R.friction = (s, c) => {
  const { lang } = c;
  return `<section class="section friction"><div class="wrap">
  ${secHead(s, c, 'friction')}
  <div class="friction__grid">
    <ul class="pains">${s.pains.map((p, i) => `<li class="rv" style="--d:${i * 0.07}s">${ico('spark')}<span>${fmt(p, lang)}</span></li>`).join('')}</ul>
    <figure class="flowfig" aria-hidden="true">
      <svg viewBox="0 0 520 380" preserveAspectRatio="xMidYMid meet" role="presentation">
        <defs><linearGradient id="fg" x1="0" x2="1"><stop offset="0" stop-color="#7a4dff"/><stop offset=".6" stop-color="#c3b1ff"/><stop offset="1" stop-color="#d68bff"/></linearGradient></defs>
        <path class="zig" d="M20 300 L70 300 L88 236 L120 316 L146 210 L176 300 L214 182 L240 290 L268 168 L296 276 L330 158 L352 250 L384 136 L410 222 L440 118 L470 190 L500 90"/>
        <path class="flow" d="M20 300 C 110 300, 120 240, 200 230 S 320 220, 360 160 S 450 80, 500 70"/>
        <circle class="node" cx="20" cy="300" r="7"/><circle class="node" cx="500" cy="70" r="9"/>
      </svg>
      <figcaption><span>${esc(s.fig[0])}</span><span>${esc(s.fig[1])}</span></figcaption>
    </figure>
  </div>
  <div class="friction__reveal">
    <div><h3 class="rv">${fmt(s.reveal.h3, lang)}</h3></div>
    <div class="stack rv" style="--d:.1s">${s.reveal.p.map((p) => `<p class="prose">${fmt(p, lang)}</p>`).join('')}<p class="friction__cost">${esc(s.reveal.cost)}</p></div>
  </div>
</div></section>`;
};

R.founders = (s, c) => {
  const { lang } = c;
  return `<section class="section founders" id="fondateurs"><div class="wrap">
  <div class="founders__grid">
    <div>
      <p class="founders__kicker rv">${fmt(s.kicker, lang)}</p>
      <h2 class="rv">${fmt(s.h2, lang)}</h2>
      <div class="prose rv" style="margin-top:1.4rem">${s.text.map((p) => `<p>${fmt(p, lang)}</p>`).join('')}</div>
      ${s.checks ? `<ul class="checks">${s.checks.map((k) => `<li class="rv">${ico('check')}<span>${fmt(k, lang)}</span></li>`).join('')}</ul>` : ''}
      ${s.cta && !isHidden(s.cta.to) ? `<p style="margin-top:2rem"><a class="link-arrow" href="${url(s.cta.to, lang)}">${esc(s.cta.label)} ${ico('arrow')}</a></p>` : ''}
    </div>
    <div class="founders__photo rv">
      <div class="frame">${img('founders-1.jpg', s.photoAlt, { sizes: '(min-width:960px) 480px, 90vw' })}<p class="chip"><b>${esc(s.chip.b)}</b>${esc(s.chip.t)}</p></div>
      ${s.sub ? (() => { const [who, ...rest] = s.sub.split(' — '); return `<div class="fcap"><div><b>${fmt(who, lang)}</b><span>${esc(rest.join(' — ').replace(/ (\([^)]*\))$/, '\u00a0$1'))}</span></div>${s.school ? img(s.school.file, s.school.alt) : ''}</div>`; })() : ''}
    </div>
  </div>
  <div class="press rv"><span class="press__label">${esc(s.press.label)}</span>${s.press.items.map((p) => img(p.file, p.alt)).join('')}</div>
</div></section>`;
};

R.services = (s, c) => {
  const { lang } = c;
  const cards = s.cards.filter((k) => !(k.to.startsWith('@') && isHidden(k.to.slice(1)))).map((k, i) => {
    const to = k.to.startsWith('@') ? url(k.to.slice(1), lang) : k.to;
    return `<article class="card ${k.span} ${k.hero ? 'card--hero' : ''} ${k.mini ? 'card--mini' : ''} rv" style="--d:${(i % 3) * 0.08}s">
    ${k.guarantee ? `<p class="guar">${ico('shield')}${esc(k.guarantee)}</p>` : ''}
    <h3><a class="more" href="${to}" aria-label="${esc(k.title)}"></a>${fmt(k.title, lang)}</h3>
    ${k.goal ? `<p class="goal">${fmt(k.goal, lang)}</p>` : ''}
    <p>${fmt(k.desc, lang)}</p>
    ${k.items ? `<ul class="items">${k.items.map((it) => `<li>${ico('check')}<span>${it.b ? `<b>${fmt(it.b, lang)}</b> — ` : ''}${fmt(it.t, lang)}</span></li>`).join('')}</ul>` : ''}
    <div class="card__foot"><span class="link-arrow">${esc(k.cta)} ${ico('arrow')}</span></div>
  </article>`;
  }).join('');
  return `<section class="section" id="services"><div class="wrap">
  ${secHead(s, c, 'services')}
  <div class="bento">${cards}</div>
  ${s.all ? `<p class="services__all rv"><a class="link-arrow" href="${url(s.all.to, lang)}">${esc(s.all.label)} ${ico('arrow')}</a></p>` : ''}
</div></section>`;
};

R.hub = (s, c) => {
  const { lang } = c;
  const cards = s.items.filter((k) => !(k.to.startsWith('@') && isHidden(k.to.slice(1)))).map((k, i) => {
    const to = k.to.startsWith('@') ? url(k.to.slice(1), lang) : k.to;
    return `<article class="card hub__${k.area} hub--${k.size}${k.size === 'lg' ? ' card--hero' : ''} rv" style="--d:${(i % 3) * .07}s">
    <h3><a class="more" href="${to}" aria-label="${esc(k.title)}"></a>${fmt(k.title, lang)}</h3>
    <p>${fmt(k.desc, lang)}</p>
    <div class="card__foot"><span class="link-arrow">${esc(k.cta)} ${ico('arrow')}</span></div>
  </article>`;
  }).join('');
  return `<section class="section" id="services"><div class="wrap">
  ${secHead(s, c, 'services')}
  <div class="hub">${cards}</div>
</div></section>`;
};

R.partner = (s, c) => `<section class="section section--tight section--partner"><div class="wrap">
  <article class="casecard casecard--word rv"><a class="more" href="${url(s.to, c.lang)}" aria-label="${esc(s.label)}"></a><div class="casecard__n"><p class="eyebrow-tag">${esc(s.tag)}</p><b>${esc(s.word)}</b></div><div class="casecard__body"><h2>${fmt(s.h, c.lang)}</h2><p>${fmt(s.p, c.lang)}</p><span class="link-arrow">${esc(s.label)} ${ico('arrow')}</span></div></article>
</div></section>`;

R.stats = (s, c) => `<section class="section"><div class="wrap">
  ${s.h2 ? secHead(s, c, 'stats') : ''}
  <div class="stats">${s.items.map((i, k) => `<div class="stat rv" style="--d:${k * .06}s"><div class="stat__n" aria-hidden="false">${esc(i.n)}</div><div><h3>${fmt(i.h, c.lang)}</h3><p>${fmt(i.p, c.lang)}</p></div></div>`).join('')}</div>
</div></section>`;

R.work = (s, c) => `<section class="section"${s.id ? ` id="${s.id}"` : ''}><div class="wrap">
  ${secHead(s, c, 'work')}
  <div class="work${s.even ? ' work--even' : ''}">${s.items.map((i, k) => `<figure class="work__item${i.to && !isHidden(i.to) ? ' work__item--link' : ''} rv" style="--d:${(k % 3) * .07}s${CFG.workSat?.[i.img] != null ? `;--sat:${CFG.workSat[i.img]}` : ''}">${i.to && !isHidden(i.to) ? `<a class="work__link" href="${url(i.to, c.lang)}" aria-label="${esc(i.title)}"></a>` : ''}${img('work/' + i.img, i.alt, { sizes: k === 0 ? '(min-width:760px) 66vw, 100vw' : '(min-width:760px) 33vw, 100vw' })}<figcaption><b>${esc(i.title)}</b>${i.result ? `<span>${esc(i.result)}</span>` : ''}${i.desc ? `<p>${fmt(i.desc, c.lang)}</p>` : ''}${i.to && !isHidden(i.to) ? `<i class="work__go" aria-hidden="true">${ico('arrow')}</i>` : ''}</figcaption></figure>`).join('')}${s.more ? `<div class="work__more rv" style="--d:.14s"><p class="label">${esc(s.more.label)}</p><ul>${s.more.items.map((i) => `<li><b>${esc(i.name)}</b><span>${esc(i.what)}</span></li>`).join('')}</ul>${s.more.end ? `<p class="work__more-end">${esc(s.more.end)}</p>` : ''}</div>` : ''}</div>
  ${s.awards ? `<div class="awards rv"><span class="press__label">${esc(s.awards.label)}</span>${s.awards.items.map((p) => img(p.file, p.alt)).join('')}</div>` : ''}
  ${s.cta && !isHidden(s.cta.to) ? `<p style="margin-top:2.5rem"><a class="pill pill--violet" href="${url(s.cta.to, c.lang)}">${esc(s.cta.label)}</a></p>` : ''}
</div></section>`;

R.awards = (s, c) => `<section class="section"${s.id ? ` id="${s.id}"` : ''}><div class="wrap">
  ${secHead(s, c, 'awards')}
  <ul class="prizes">${s.items.map((i, k) => `<li class="prize rv" style="--d:${(k % 3) * .07}s">${i.logo ? `<span class="prize__logo" role="img" aria-label="${esc(i.name)}" style="--logo:url('/assets/img/${i.logo}')"></span>` : i.logoText ? `<span class="prize__logo prize__logo--text" aria-hidden="true">${esc(i.logoText)}</span>` : ''}<p class="prize__status">${esc(i.status)}</p><h3>${esc(i.name)}</h3><p class="prize__cat">${esc(i.cat)}</p><p class="prize__proj"><b>${esc(i.project)}</b>${i.kind ? `<span>${esc(i.kind)}</span>` : ''}</p></li>`).join('')}</ul>
</div></section>`;

R.fit = (s, c) => {
  const { lang } = c;
  const li = (a, n) => a.map((t) => `<li>${ico(n)}<span>${fmt(t, lang)}</span></li>`).join('');
  return `<section class="section"><div class="wrap">
  ${secHead(s, c, 'fit')}
  <div class="fit">
    <div class="fit__col fit__col--yes rv"><h3>${fmt(s.yes.h, lang)}</h3><ul>${li(s.yes.items, 'check')}</ul></div>
    <div class="fit__col fit__col--no rv" style="--d:.1s"><h3>${fmt(s.no.h, lang)}</h3><ul>${li(s.no.items, 'x')}</ul></div>
  </div>
  ${s.foot ? `<div class="fit__foot rv"><p>${fmt(s.foot.p, lang)}</p><a class="pill pill--violet" href="${s.foot.href || (s.foot.need ? contactUrl(c, s.foot.need) : url(s.foot.to, lang))}"${s.foot.href ? ' target="_blank" rel="noopener"' : ''}>${esc(s.foot.label)}</a></div>` : ''}
  ${s.partner && !isHidden(s.partner.to) ? `<article class="casecard casecard--word rv"><a class="more" href="${url(s.partner.to, lang)}" aria-label="${esc(s.partner.label)}"></a><div class="casecard__n"><p class="eyebrow-tag">${esc(s.partner.tag)}</p><b>${esc(s.partner.word)}</b></div><div class="casecard__body"><h3>${fmt(s.partner.h, lang)}</h3><p>${fmt(s.partner.p, lang)}</p><span class="link-arrow">${esc(s.partner.label)} ${ico('arrow')}</span></div></article>` : ''}
</div></section>`;
};

R.testimonials = (s, c) => {
  const { lang } = c;
  const initials = (n) => n.replace(/[^\p{L}\s-]/gu, '').split(/[\s-]+/).filter(Boolean).slice(0, 2).map((w) => w[0].toUpperCase()).join('');
  const loc = lang === 'fr' ? 'fr-CA' : 'en-CA';
  // full dates (YYYY-MM-DD) or month-only dates (YYYY-MM, when the source only gives an approximate month)
  const fmtDate = (d) => (d.length === 7
    ? new Date(d + '-15').toLocaleDateString(loc, { year: 'numeric', month: 'long', timeZone: 'UTC' })
    : new Date(d).toLocaleDateString(loc, { year: 'numeric', month: 'long', day: 'numeric', timeZone: 'UTC' }));
  const items = s.items.slice().sort((a, b) => (b.date || '').localeCompare(a.date || '')); // newest first
  return `<section class="section" id="temoignages"${s.tab ? ' data-role-section' : ''}><div class="wrap">
  ${secHead({ h2: s.h2 }, c, 'testimonials')}
  <div class="tgrid${items.length === 1 && !s.slot ? ' tgrid--one' : ''}">${items.map((t, k) => `<figure class="tcard rv" style="--d:${(k % 3) * .06}s">${t.logo ? ((([w, h]) => `<span class="tlogo" role="img" aria-label="${esc(t.company || t.name)}" style="--logo:url(${BASE}/assets/img/testimonials/${t.logo});aspect-ratio:${w}/${h}"></span>`)(imgSize('testimonials/' + t.logo))) : ''}<blockquote lang="${t.lang}">${t.stars ? `<div class="stars" role="img" aria-label="${t.stars} / 5">${'★'.repeat(t.stars)}</div>` : ''}${t.title ? `<h3 class="tq">${esc(t.title)}</h3>` : ''}${t.text ? t.text.split(/\n\s*\n/).map((p) => `<p>${esc(p).replace(/\n/g, '<br>')}</p>`).join('') : ''}</blockquote>${t.note ? `<p class="tnote">${esc(t.note)}</p>` : t.translatedFrom ? `<p class="tnote">${esc(c.T.translatedFrom[t.translatedFrom])}</p>` : ''}<figcaption><span class="who"><b>${esc(t.name)}</b>${(t.role || t.company) ? `<span>${esc([t.role, t.company ? `${t.role ? (t.joiner || c.T.at) + (/[’']$/.test(t.joiner || '') ? '' : ' ') : ''}${t.company}` : ''].filter(Boolean).join(' '))}</span>` : ''}${t.date ? `<time datetime="${t.date}">${esc(fmtDate(t.date))}</time>` : ''}${t.source ? `<a class="tsrc" href="${esc(t.source)}" target="_blank" rel="noopener">${esc(c.T.seeReview)} ${ico('arrow')}</a>` : ''}</span></figcaption></figure>`).join('')}
    ${s.slot ? `<a class="tcard tcard--slot rv" href="${url('contact', lang)}"><h3>${fmt(s.slot.h3, lang)}</h3><span class="slot-go" aria-hidden="true">${ico('arrow')}</span></a>` : ''}
  </div>
</div></section>`;
};

R.slot = (s, c) => `<section class="section section--tight"><div class="wrap">
  ${secHead(s, c, 'slot')}
  <div class="slot rv"><h3>${fmt(s.h3, c.lang)}</h3><a class="pill pill--violet" href="${url(s.to || 'contact', c.lang)}">${esc(s.cta)}</a></div>
</div></section>`;

R.faq = (s, c) => {
  const items = c.page.faq || [];
  if (!items.length) return '';
  return `<section class="section" id="faq" aria-labelledby="faq-t"><div class="wrap">
  ${secHead(s, c, 'faq', { id: 'faq-t', h2: s.h2 || c.T.faqTitle })}
  <div class="faq rv">${items.map((f, i) => `<details${i === 0 && s.open ? ' open' : ''}><summary><span>${fmt(f.q, c.lang)}</span><i aria-hidden="true"></i></summary><div class="ans">${f.a.map((p) => `<p>${fmt(p, c.lang)}</p>`).join('')}</div></details>`).join('')}</div>
</div></section>`;
};

// technology logo row (Simple Icons, CC0): each SVG is inlined so it takes the text colour of the light or dark theme
const techLogo = (id) => fs.readFileSync(path.join(SRC, 'assets/img/tech', id + '.svg'), 'utf8').replace(/<title>.*?<\/title>/, '').replace(' role="img"', ' aria-hidden="true" focusable="false"');
const techRow = (t) => `<div class="tech rv"><p class="label">${esc(t.label)}</p><ul class="tech__row">${t.items.map((i) => `<li>${techLogo(i.id)}<span>${esc(i.name)}</span></li>`).join('')}</ul></div>`;

R.deliverables = (s, c) => `<section class="section"${s.id ? ` id="${s.id}"` : ''}><div class="wrap"><div class="split">
  <div class="split__head">${s.label ? `<p class="label rv">${esc(s.label)}</p>` : splitLabel(c, 'deliverables')}<h2 class="rv">${fmt(s.h2, c.lang)}</h2>${s.lead ? `<p class="lead rv">${fmt(s.lead, c.lang)}</p>` : ''}</div>
  <div class="dl">${s.items.map((i, k) => { const link = i.to && !isHidden(i.to); return `<div class="dl__item${link ? ' dl__item--link' : ''}${i.p ? '' : ' dl__item--solo'}${s.icon ? ' dl__item--icon' : ''} rv" style="--d:${k * .04}s">${s.icon ? ico(s.icon, 'dl__icon') : ''}<h3>${link ? `<a class="more" href="${url(i.to, c.lang)}" aria-label="${esc(plain(i.h))}"></a>` : ''}${fmt(i.h, c.lang)}</h3>${i.p ? `<p>${fmt(i.p, c.lang)}</p>` : ''}</div>`; }).join('')}</div>
</div>${s.tech ? techRow(s.tech) : ''}</div></section>`;

R.process = (s, c) => `<section class="section"><div class="wrap">
  ${secHead(s, c, 'process')}
  <ol class="steps" style="--n:${s.steps.length}">${s.steps.map((p, k) => `<li class="step rv" style="--d:${k * .08}s"><h3>${fmt(p.h, c.lang)}</h3><p>${fmt(p.p, c.lang)}</p>${p.out ? `<p class="out">${fmt(p.out, c.lang)}</p>` : ''}</li>`).join('')}</ol>
  ${s.note ? `<p class="steps__note rv">${ico('arrow')}<span>${fmt(s.note, c.lang)}</span></p>` : ''}
</div></section>`;

R.compare = (s, c) => {
  const li = (a, n) => a.map((t) => `<li>${ico(n)}<span>${fmt(t, c.lang)}</span></li>`).join('');
  return `<section class="section"><div class="wrap">
  ${secHead(s, c, 'compare')}
  <div class="compare">
    <div class="compare__col compare__col--before rv"><h3>${fmt(s.before.h, c.lang)}</h3><ul>${li(s.before.items, 'x')}</ul></div>
    <div class="compare__col compare__col--after rv" style="--d:.1s"><h3>${fmt(s.after.h, c.lang)}</h3><ul>${li(s.after.items, 'check')}</ul></div>
  </div>
</div></section>`;
};

R.proof = (s, c) => `<section class="section section--tight"><div class="wrap">
  ${s.h2 ? secHead(s, c, 'proof') : ''}
  <div class="proof ${s.items.length === 2 ? 'proof--2' : s.items.length === 4 ? 'proof--4' : ''}">${s.items.map((i, k) => `<div class="proof__item rv" style="--d:${k * .08}s"><b>${esc(i.n)}</b><span>${fmt(i.t, c.lang)}</span></div>`).join('')}</div>
</div></section>`;

R.casestudy = (s, c) => `<section class="section"><div class="wrap">
  ${secHead(s, c, 'casestudy')}
  ${s.client ? `<p class="cs__client rv">${fmt(s.client, c.lang)}</p>` : ''}
  <div class="proof">${s.results.map((i, k) => `<div class="proof__item rv" style="--d:${k * .08}s"><b>${esc(i.n)}</b><span>${fmt(i.t, c.lang)}</span></div>`).join('')}</div>
  <div class="cs">
    <div class="cs__col rv"><h3>${esc(s.problem.h)}</h3><p>${fmt(s.problem.lead, c.lang)}</p><ul>${s.problem.items.map((i) => `<li>${ico('x')}<span>${fmt(i, c.lang)}</span></li>`).join('')}</ul></div>
    <div class="cs__col rv" style="--d:.1s"><h3>${esc(s.did.h)}</h3><ol class="cs__steps">${s.did.steps.map((i) => `<li><b>${fmt(i.h, c.lang)}</b><span>${fmt(i.p, c.lang)}</span></li>`).join('')}</ol></div>
  </div>
  <figure class="tcard cs__quote rv"><blockquote>${s.quote.title ? `<h3 class="tq">${esc(s.quote.title)}</h3>` : ''}<p>${fmt(s.quote.text, c.lang)}</p></blockquote><figcaption><span class="who"><b>${esc(s.quote.name)}</b><span>${esc(s.quote.role)}</span></span></figcaption></figure>
  <p class="cs__note rv">${fmt(s.note, c.lang)}</p>
  <p class="cs__cta rv"><a class="pill" href="${s.ctaHref || url(s.ctaTo || 'contact', c.lang)}"${s.ctaHref ? ' target="_blank" rel="noopener"' : ''}>${esc(s.cta)}</a> <span>${esc(s.ctaNote)}</span></p>
</div></section>`;

/* project case studies: prose, decisions, measured test. [À FOURNIR …] stays visible as a highlighted marker until the content is supplied */
const fmtT = (s, lang) => fmt(s, lang).replace(/\[À FOURNIR[^\]]*\]/g, (m) => `<span class="tbd">${m}</span>`);
/* a shot can show a cropped preview (img) and open its full-length screen (full) in the lightbox */
const fullImg = (tag, full) => { if (!full) return tag; const [w, h] = (IMG_CACHE[full] ||= imgSize(full)); return tag.replace('<img ', `<img data-full="${BASE}/assets/img/${full}" data-ratio="${(h / w).toFixed(3)}" `); };
/* an activity tag: plain text, or { t, info } with a small info button that shows a tooltip on hover, focus or tap */
const tagLi = (g, k) => (typeof g === 'string' ? `<li>${esc(g)}</li>` : `<li class="cd-tag--info">${esc(g.t)}<button type="button" class="cd-info" aria-label="${esc(g.label || g.t)}" aria-describedby="tip-${k}">${ico('info')}</button><span class="cd-tip" role="tooltip" id="tip-${k}">${esc(g.info)}</span></li>`);
const shots = (list, cls = '', label = '') => (list?.length ? `<div class="cd-shots cd-shots--${list.length} ${cls} rv"${label ? ` role="region" tabindex="0" aria-label="${esc(label)}"` : ''}>${list.map((i) => `<figure class="cd-shot${i.phone ? ' cd-shot--phone' : ''}${i.crop ? ' cd-shot--crop' : ''}${i.pos ? ' cd-shot--pos' : ''}"${i.crop || i.pos ? ` style="${i.crop ? `--crop:${i.crop};` : ''}${i.pos ? `--pos:${i.pos}` : ''}"` : ''}>${i.img ? `${fullImg(img(i.img, i.alt, { sizes: '(min-width:640px) 16rem, 62vw' }), i.full)}<figcaption>${esc(i.label)}</figcaption>` : `<div class="cd-slot"><span>${esc(i.label)}</span></div>`}</figure>`).join('')}</div>` : '');
/* award badge: laurel wreath, the distinction, the award name and its category (text, so it stays sharp and translatable) */
const LAUREL = (flip) => `<svg class="award__laurel${flip ? ' award__laurel--r' : ''}" viewBox="-8 2 49 118" aria-hidden="true"><path d="M32 116C14 100 6 78 8 54 9 36 16 20 28 6" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round"/>${[[25, 14, -30], [17, 30, -18], [11, 47, -6], [9, 64, 6], [11, 81, 18], [17, 97, 32]].map(([x, y, r]) => `<ellipse cx="${x}" cy="${y}" rx="9" ry="4.2" transform="rotate(${r} ${x} ${y}) translate(-6 0)" fill="currentColor"/><ellipse cx="${x}" cy="${y}" rx="9" ry="4.2" transform="rotate(${r + 70} ${x} ${y}) translate(6 0)" fill="currentColor" opacity=".75"/>`).join('')}</svg>`;
const awardBadge = (a) => `<figure class="award rv" aria-label="${esc(a.title)} ${esc(a.name)} ${esc(a.year || '')}">${LAUREL(false)}<div class="award__body"><span class="award__title">${esc(a.title)}</span><b class="award__name">${esc(a.name)}</b>${a.year ? `<span class="award__year">${esc(a.year)}</span>` : ''}<span class="prize__cat">${esc(a.cat)}</span></div>${LAUREL(true)}</figure>`;
R['cd-text'] = (s, c) => `<section class="section"><div class="wrap">
  ${secHead(s, c, 'cd-text', { label: s.label })}
  <div class="cd-text${s.wide ? ' cd-text--wide' : ''}${s.split ? ' cd-text--split' : ''}${s.end ? ' cd-text--end' : ''}">
    <div class="prose rv">${s.prose.map((p) => `<p>${fmtT(p, c.lang)}</p>`).join('')}</div>
    ${s.split ? (s.award ? awardBadge(s.award) : shots(s.shots)) : ''}
    ${s.steps ? `<ol class="cd-steps">${s.steps.map((i, k) => `<li class="rv" style="--d:${k * .06}s"><b>${esc(i.h)}</b><span>${fmtT(i.p, c.lang)}</span></li>`).join('')}</ol>` : ''}
  </div>
  ${s.split ? '' : shots(s.shots)}
</div></section>`;
/* persona cards: avatar, name and role, key facts, a quote, then goals / frustrations / habits / what the product must offer */
R['cd-personas'] = (s, c) => `<section class="section${s.h2 ? '' : ' section--cont'}"><div class="wrap">
  ${s.h2 ? secHead(s, c, 'cd-personas', { label: s.label }) : ''}
  <div class="cd-personas">${s.items.map((p, k) => `<article class="cd-persona rv" style="--d:${k * .08}s">
    <header>${img(p.img, p.alt, { cls: 'cd-persona__img', sizes: '96px' })}<div><h3>${esc(p.name)}</h3><p>${esc(p.role)}</p></div></header>
    <dl class="cd-persona__meta">${p.meta.map((m) => `<div><dt>${esc(m.k)}</dt><dd>${esc(m.v)}</dd></div>`).join('')}</dl>
    ${p.quote ? `<blockquote class="cd-persona__quote"><p>${esc(p.quote)}</p></blockquote>` : ''}
    ${p.groups.map((g) => `<div class="cd-persona__group"><h4>${esc(g.h)}</h4><ul>${g.list.map((x) => `<li>${fmtT(x, c.lang)}</li>`).join('')}</ul></div>`).join('')}
  </article>`).join('')}</div>
</div></section>`;
/* user story map: one row per persona, read left to right — activities (backbone), the tasks under each, then the stories ("I want… so that…") */
R['cd-storymap'] = (s, c) => `<section class="section"><div class="wrap">
  ${secHead(s, c, 'cd-storymap', { label: s.label })}
  ${s.legend ? `<p class="cd-sm__legend rv"><span class="cd-sm__k cd-sm__k--a">${esc(s.legend.a)}</span><span class="cd-sm__k cd-sm__k--t">${esc(s.legend.t)}</span><span class="cd-sm__k cd-sm__k--s">${esc(s.legend.s)}</span></p>` : ''}
  ${s.rows.map((r) => `<div class="cd-sm rv"><p class="cd-sm__who"><b>${esc(r.name)}</b> ${esc(r.role)}</p>
    <div class="cd-sm__scroll" tabindex="0" role="region" aria-label="${esc(r.name)} — ${esc(s.label)}"><ol class="cd-sm__row">${r.activities.map((a, k) => `<li class="cd-sm__act"><h3><span>${String(k + 1).padStart(2, '0')}</span>${esc(a.h)}</h3>
      <ul class="cd-sm__tasks">${a.tasks.map((t) => `<li><h4>${esc(t.h)}</h4><ul class="cd-sm__stories">${t.stories.map((x) => `<li><p class="cd-sm__want"><em>${esc(s.want)}</em> ${esc(x[0])}</p><p class="cd-sm__so"><em>${esc(s.so)}</em> ${esc(x[1])}</p></li>`).join('')}</ul></li>`).join('')}</ul></li>`).join('')}</ol></div></div>`).join('')}
</div></section>`;
/* bento gallery: desktop and mobile screens mixed. The phones keep their format and set each block's height; the desktop screens fill
   the space beside them (cropped from the top). Default layout: 4 desktop + 3 mobile (block 1 = phone 1 | desktop 1-2, block 2 = desktop 3-4 | phones 2-3).
   'duo' layout: 2 desktop + 2 mobile + a short text (row 1 = text | desktop 1, row 2 = phones 1-2 | desktop 2). */
const bento = (list, lang, layout) => { let d = 0, m = 0; return `<div class="cd-bento${layout ? ` cd-bento--${layout}` : ''} rv">${list.map((i) => { if (i.text) return `<div class="cd-bento__text" style="grid-area:tx">${i.text.map((t) => `<p>${fmtT(t, lang)}</p>`).join('')}</div>`; const a = i.phone ? `m${++m}` : `d${++d}`; return `<figure class="cd-bento__item cd-bento__item--${i.phone ? 'phone' : 'desk'}" style="grid-area:${a}">${i.img ? fullImg(img(i.img, i.alt, { sizes: i.phone ? '(min-width:760px) 25vw, 33vw' : '(min-width:760px) 66vw, 100vw' }), i.full) : `<div class="cd-slot"><span>${fmtT(i.label, lang)}</span></div>`}</figure>`; }).join('')}</div>`; };
R['cd-gallery'] = (s, c) => `<section class="section"><div class="wrap">
  ${secHead(s, c, 'cd-gallery', { label: s.label })}
  ${s.bento ? bento(s.bento, c.lang, s.bentoLayout) : shots(s.shots, s.shotsCls || '')}
  ${s.phones ? shots(s.phones) : ''}
</div></section>`;
R['cd-hero'] = (s, c) => `<section class="section cd-hero" aria-labelledby="h1"><div class="wrap">
  <div class="cd-hero__top${s.glance ? ' phero__grid' : ''}"><div>${trailHtml(c, c.crumbs.slice(1, -1), c.crumbs.length > 2 ? '' : `<p>${fmt(s.tag, c.lang)}</p>`)}
  <h1 id="h1" class="display phero__title">${fmt(s.h1, c.lang)}</h1>${s.cta ? `<div class="actions cd-hero__cta"><a class="pill" href="${url(s.cta.to || 'contact', c.lang)}">${fmt(s.cta.label, c.lang)}</a></div>` : ''}</div>
  ${s.glance ? `<aside class="brief cd-brief" aria-labelledby="brief-t"><h2 id="brief-t">${esc(c.T.brief)}</h2><ul>${s.glance.map((g) => `<li>${ico('check')}<span><strong>${esc(g.k)}${c.lang === 'fr' ? '&nbsp;:' : ':'}</strong> ${fmtT(g.v, c.lang)}${g.more ? ` <a class="cd-more" href="#${g.more.to}" target="_self" aria-label="${esc(g.more.label)}">+${g.more.n}</a>` : ''}${g.note ? `<small class="cd-note">${esc(g.note)}</small>` : ''}</span></li>`).join('')}</ul></aside>` : ''}</div>
  <figure class="cd-hero__img">${s.img ? img(s.img, s.alt, { lazy: false, sizes: '(min-width:1320px) 1224px, 100vw' }) : `<div class="cd-slot"><span>${fmtT(s.slot || '[À FOURNIR]', c.lang)}</span></div>`}</figure>
</div></section>`;
R['cd-facts'] = (s, c) => `<section class="section cd-factsec"><div class="wrap">
  ${s.caption ? `<p class="cd-cap rv">${fmtT(s.caption, c.lang)}</p>` : ''}
  <div class="cd-intro">
    <div>${[].concat(s.lead).map((x) => `<p class="lead rv">${fmt(x, c.lang)}</p>`).join('')}<p class="byline rv">${esc(s.byline)}</p></div>
    <dl class="cd-facts rv">${s.items.map((i) => `<div${i.id ? ` id="${i.id}"` : ''}${i.wide ? ' class="cd-facts__wide"' : ''}><dt>${fmt(i.b, c.lang)}</dt><dd>${i.bullets ? `<ul class="cd-olist cd-blist">${i.bullets.map((g) => `<li>${esc(g)}</li>`).join('')}</ul>` : i.inline ? `<ul class="cd-inline">${i.inline.map((g) => `<li>${esc(g)}</li>`).join('')}</ul>` : i.tags ? `<ul class="cd-tags">${i.tags.map(tagLi).join('')}</ul>` : i.list ? `<ol class="cd-olist">${i.list.map((g) => `<li>${esc(g)}</li>`).join('')}</ol>` : fmtT(i.t, c.lang)}${i.note ? `<small class="cd-note">${esc(i.note)}</small>` : ''}</dd></div>`).join('')}</dl>
  </div>
  ${s.impact ? `<div class="proof cd-impact cd-impact--after">${s.impact.map((i, k) => `<div class="proof__item rv" style="--d:${k * .08}s"><b>${esc(i.n)}</b><span>${fmtT(i.t, c.lang)}</span>${i.note ? `<small class="cd-note">${fmtT(i.note, c.lang)}</small>` : ''}</div>`).join('')}</div>` : ''}
</div></section>`;
R['cd-impact'] = (s, c) => `<section class="section section--tight"><div class="wrap">
  <div class="proof">${s.items.map((i, k) => `<div class="proof__item rv" style="--d:${k * .08}s"><b>${esc(i.n)}</b><span>${fmtT(i.t, c.lang)}</span>${i.note ? `<small class="cd-note">${fmtT(i.note, c.lang)}</small>` : ''}</div>`).join('')}</div>
</div></section>`;
R['cd-cards'] = (s, c) => `<section class="section${s.cls ? ' ' + s.cls : ''}"><div class="wrap">
  ${secHead(s, c, 'cd-cards', { label: s.label })}
  ${s.groups.map((g) => `<div class="cd-group">${g.h ? `<h3 class="rv">${esc(g.h)}</h3>` : ''}${g.steps ? `<ol class="cd-steps cd-steps--row">${g.items.map((i, k) => `<li class="rv" style="--d:${k * .06}s"><b>${i.to ? `<a class="cd-jump" href="#${i.to}" target="_self">${esc(i.h)}</a>` : esc(i.h)}</b><span>${fmtT(i.p, c.lang)}${i.list ? `<ol class="cd-olist">${i.list.map((x) => `<li>${esc(x)}</li>`).join('')}</ol>` : ''}</span></li>`).join('')}</ol>` : `<div class="cd-cards cd-cards--${g.items.length}">${g.items.map((i, k) => `<article class="rv" style="--d:${k * .06}s">${i.icon ? `<span class="cd-ico" aria-hidden="true">${CDICO[i.icon]}</span>` : ''}<h4>${esc(i.h)}</h4><p>${fmtT(i.p, c.lang)}</p></article>`).join('')}</div>`}</div>`).join('')}
  ${s.quote ? quoteFig(s.quote, c) : ''}
  ${s.foot ? `<p class="cd-source rv">${fmtT(s.foot, c.lang)}</p>` : ''}
</div></section>`;
R['cd-image'] = (s, c) => `<section class="section section--tight"><div class="wrap"><figure class="cd-figure rv">${img(s.img, s.alt, { sizes: '(min-width:1320px) 1224px, 100vw' })}${s.caption ? `<figcaption>${fmtT(s.caption, c.lang)}</figcaption>` : ''}</figure></div></section>`;
const quoteFig = (q, c, cls = '') => `<figure class="tcard cs__quote cd-quote${cls}${q.testimonial ? ' cd-quote--testimonial' : ''} rv"><blockquote><p>${fmt(q.text, c.lang)}</p></blockquote>${q.note ? `<p class="tnote">${esc(q.note)}</p>` : ''}<figcaption><span class="who"><b>${esc(q.name)}</b>${q.role ? `<span>${esc(q.role)}</span>` : ''}</span></figcaption></figure>`;
R['cd-decisions'] = (s, c) => `<section class="section"><div class="wrap">
  ${secHead(s, c, 'cd-decisions', { label: s.label })}
  ${s.nav ? `<nav class="cd-subnav rv" aria-label="${esc(s.nav.label)}"><ul>${s.nav.items.map((n) => `<li><a href="#${n.to}" target="_self">${esc(n.t)}</a></li>`).join('')}</ul></nav>` : ''}
  <ol class="cd-decisions">${s.items.map((i, k) => `<li class="rv"${i.id ? ` id="${i.id}"` : ''}><span class="cd-n">${String(k + 1).padStart(2, '0')}</span><div>${i.tag ? `<p class="cd-chantier">${esc(i.tag)}</p>` : ''}<h3>${esc(i.h)}</h3>${i.lead ? `<figure class="cd-lead">${img(i.lead.img, i.lead.alt, { sizes: '(min-width:1000px) 52rem, 100vw' })}</figure>` : ''}${i.summary ? `<p class="cd-summary">${fmtT(i.summary, c.lang)}</p>` : ''}${i.parts && i.summary ? `<div class="cd-fold" id="fold-${i.id}">` : ''}${i.parts ? `<div class="cd-parts">${i.parts.map((pt) => `<div class="cd-part"><h4>${esc(pt.h)}</h4>${[].concat(pt.p).map((x) => (typeof x === 'string' ? `<p>${fmtT(x, c.lang)}</p>` : `<ul class="cd-olist cd-blist">${x.list.map((y) => `<li>${fmtT(y, c.lang)}</li>`).join('')}</ul>`)).join('')}${pt.cards ? `<ul class="cd-pcards">${pt.cards.map((x) => (typeof x === 'string' ? `<li>${fmtT(x, c.lang)}</li>` : `<li>${x.icon ? `<span class="cd-ico" aria-hidden="true">${CDICO[x.icon]}</span>` : ''}<span>${fmtT(x.t, c.lang)}</span></li>`)).join('')}</ul>` : ''}</div>`).join('')}</div>${i.summary ? `</div><button type="button" class="cd-fold__btn" aria-expanded="false" aria-controls="fold-${i.id}" data-more="${c.lang === 'fr' ? 'Lire la suite' : 'Read more'}" data-less="${c.lang === 'fr' ? 'Réduire' : 'Show less'}">${c.lang === 'fr' ? 'Lire la suite' : 'Read more'}</button>` : ''}` : `<p>${fmtT(i.p, c.lang)}</p>`}${i.notes?.length ? `<dl>${i.notes.map((n) => `<div><dt>${esc(n.k)}</dt><dd>${n.list ? `<ol class="cd-olist">${n.list.map((x) => typeof x === 'string' ? `<li>${fmtT(x, c.lang)}</li>` : `<li><span>${x.pill ? `<b class="cd-pill">${esc(x.pill)}</b> ` : ''}${fmtT(x.t, c.lang)}</span></li>`).join('')}</ol>` : fmtT(n.v, c.lang)}</dd></div>`).join('')}</dl>` : ''}${shots(i.shots, i.shotsCls, i.shotsLabel)}${i.quote ? quoteFig(i.quote, c, ' cd-quote--inline') : ''}</div></li>`).join('')}</ol>
</div></section>`;
R['cd-test'] = (s, c) => `<section class="section"><div class="wrap">
  ${secHead(s, c, 'cd-test', { label: s.label })}
  
  ${s.tablesIntro ? `<p class="cd-tintro rv">${fmtT(s.tablesIntro, c.lang)}</p>` : ''}
  ${s.stats ? `<div class="cd-stats">${s.stats.map((t, k) => `<article class="cd-stat rv" style="--d:${k * .08}s"><p class="cd-stat__cap">${esc(t.cap)}</p><h3>${esc(t.h)}</h3>${t.sub ? `<p class="cd-stat__sub">${esc(t.sub)}</p>` : ''}${t.note ? `<p class="cd-note">${fmtT(t.note, c.lang)}</p>` : ''}<div class="cd-stat__row"><b>${esc(t.d)}</b><dl>${t.vals.map((v) => `<div><dt>${esc(v.k)}</dt><dd>${esc(v.v)}</dd></div>`).join('')}</dl></div></article>`).join('')}</div>` : ''}
  ${(s.tables || []).map((t) => `<div class="cd-table rv"><table><caption>${esc(t.caption)}${t.captionSub ? `<small class="cd-capsub">${esc(t.captionSub)}</small>` : ''}</caption><thead><tr>${t.head.map((h, i) => `<th scope="col"${i ? ' class="num"' : ''}>${esc(h)}</th>`).join('')}</tr></thead><tbody>${t.rows.map((r) => `<tr><th scope="row">${esc(r[0].split('|')[0])}${r[0].includes('|') ? `<small class="cd-sub">${esc(r[0].split('|')[1])}</small>` : ''}</th>${r.slice(1).map((v) => `<td class="num${/^(ND|NA)$/.test(v) ? ' cd-na' : ''}">${fmtT(v, c.lang)}</td>`).join('')}</tr>`).join('')}</tbody></table>${t.note ? `<p class="cd-note">${fmtT(t.note, c.lang)}</p>` : ''}</div>`).join('')}
  ${s.source ? `<p class="cd-source rv">${fmtT(s.source, c.lang)}</p>` : ''}
  <div class="cd-read">${s.reads.map((i, k) => `<div class="rv" style="--d:${k * .08}s"><h3>${esc(i.h)}</h3>${[].concat(i.p).map((x) => `<p>${fmtT(x, c.lang)}</p>`).join('')}</div>`).join('')}</div>${s.shipped ? `<div class="cd-shipped rv"><h3>${esc(s.shipped.h)}</h3><ol class="cd-olist">${s.shipped.list.map((x) => `<li><span>${fmtT(x, c.lang)}</span></li>`).join('')}</ol></div>` : ''}
</div></section>`;

R['cd-card'] = (s, c) => `<section class="section section--tight"><div class="wrap">
  <article class="casecard cd-card rv"><div class="casecard__n"><p class="eyebrow-tag">${esc(s.label)}</p><h2>${fmt(s.h2, c.lang)}</h2></div>
    <div class="casecard__body">${s.prose.map((p) => `<p>${fmtT(p, c.lang)}</p>`).join('')}</div>
    ${s.figs ? `<div class="cd-figs">${s.figs.map((f) => `<figure class="cd-fig"><div class="cd-fig__art" role="img" aria-label="${esc(f.alt)}">${fs.readFileSync(path.join(SRC, 'assets/img', f.svg), 'utf8').replace(/ role="img"/, ' aria-hidden="true"')}</div><figcaption>${esc(f.label)}</figcaption></figure>`).join('')}</div>` : ''}</article>
</div></section>`;
R.casecard = (s, c) => `<section class="section section--tight"><div class="wrap">
  <article class="casecard rv"><a class="more" href="${url(s.to, c.lang)}" aria-label="${esc(s.h)}"></a>
    <div class="casecard__n"><p class="eyebrow-tag">${esc(s.tag)}</p><b>${esc(s.n)}</b><span>${fmt(s.nt, c.lang)}</span></div>
    <div class="casecard__body"><h2>${fmt(s.h, c.lang)}</h2><p>${fmt(s.p, c.lang)}</p><span class="link-arrow">${esc(s.cta)} ${ico('arrow')}</span></div>
  </article>
</div></section>`;

R.related = (s, c) => `<section class="section section--tight"><div class="wrap">
  ${secHead(s, c, 'related')}
  <div class="related related--${s.items.filter((k) => !isHidden(k)).length}">${s.items.filter((k) => !isHidden(k)).map((k, i) => `<article class="card rv" style="--d:${i * .08}s"><h3><a class="more" href="${url(k, c.lang)}" aria-label="${esc(c.T.nav[k])}"></a>${esc(c.T.nav[k])}</h3><p>${esc(c.T.navSub[k])}</p><div class="card__foot"><span class="link-arrow">${esc(s.cta)} ${ico('arrow')}</span></div></article>`).join('')}</div>
</div></section>`;

R.people = (s, c) => `<section class="section"><div class="wrap">
  ${secHead(s, c, 'people')}
  <div class="people">${s.items.map((p, k) => {
    const ext = /^https?:/.test(p.to), href = ext ? p.to : url(p.to, c.lang);
    return `<article class="person rv">
    <div class="person__photo">${img(p.img, p.alt, { sizes: '(min-width:860px) 40vw, 100vw' })}</div>
    <div class="person__body">
      <p class="role">${esc(p.role)}</p>
      <h3>${esc(p.name)}</h3>
      <p class="person__claim">${fmt(p.claim, c.lang)}</p>
      <p class="prose">${fmt(p.text, c.lang)}</p>
      <ul class="person__tags">${p.tags.map((t) => `<li>${esc(t)}</li>`).join('')}</ul>
      <p class="person__proof">${ico('check')}<span>${fmt(p.proof, c.lang)}</span></p>
      <p><a class="pill pill--ghost" href="${href}"${ext ? ' target="_blank" rel="noopener"' : ''}>${esc(p.cta)}</a></p>
    </div>
  </article>`; }).join('')}</div>
</div></section>`;

R.facts = (s, c) => `<section class="section"><div class="wrap"><div class="split">
  <div class="split__head">${splitLabel(c, 'facts')}<h2 class="rv">${fmt(s.h2, c.lang)}</h2>${s.lead ? `<p class="lead rv">${fmt(s.lead, c.lang)}</p>` : ''}</div>
  <dl class="facts">${s.items.map((i, k) => `<div class="rv" style="--d:${k * .04}s"><dt>${fmt(i.k, c.lang)}</dt><dd>${fmt(i.v, c.lang)}</dd></div>`).join('')}</dl>
</div></div></section>`;

/* profile tabs: each role of the role-nav is its own page (own URL, title and link preview); the bare profile URL forwards to the first tab */
const profileBase = (lang) => `${BASE}/${lang}/${ROUTES.cebg[lang]}/`;
const tabUrl = (item, i, lang) => profileBase(lang) + (item.path ? item.path + '/' : '');
const sectionRole = (s) => s.tab || (['cases', 'portfolio'].includes(s.type) ? s.id : null); // `tab` ties a section to one role tab
const cityQc = (lang) => (lang === 'en' ? 'Quebec' : 'Québec'); // English spelling drops the accent

/* ---- personal portfolio page (job-application ready) ---- */
const contactUrl = (c, need) => url('contact', c.lang) + (need ? '?need=' + need : '') + '#contact-form'; // the form pre-selects the matching need (site.js)
const roleCta = (s, c) => s.apply ? `<div class="rolecta"><a class="pill" href="${contactUrl(c, s.apply.need)}">${esc(c.T.applyCta)}</a></div>` : '';
R['profile-hero'] = (s, c) => {
  const { lang } = c;
  return `<section class="hero profile" aria-labelledby="h1">
  <div class="hero__art" aria-hidden="true"><div class="hero__dots"></div></div>
  <div class="wrap">
    <div class="phero__grid profile__grid">
      <div>
      ${trailHtml(c, c.crumbs.slice(1, c.activeTab ? -2 : -1), `<p>${esc(s.eyebrow)}</p>`)}
      <div class="portrait">${img('portfolio/portrait-charles-erick.jpg', s.portraitAlt, { lazy: false, fetchpriority: 'high', sizes: '220px' })}</div>
      <h1 id="h1">${esc(s.name)}</h1>
      <p class="profile__role">${fmt(s.role, lang)}</p>
      <p class="hero__lead">${fmt(s.lead, lang)}</p>
      <div class="hero__cta"><a class="pill" href="#contact">${esc(s.cta)}</a></div>
      </div>
      <aside class="brief" aria-labelledby="brief-t"><h2 id="brief-t">${esc(c.T.brief)}</h2><ul>${s.glance.map((g) => `<li>${ico('check')}<span><strong>${esc(g.k)}${lang === 'fr' ? '&nbsp;:' : ':'}</strong> ${esc(g.v)}</span></li>`).join('')}</ul></aside>
    </div>
    <div class="advised"><p class="label">${esc(s.advised.label)}</p><div class="advised__row">${s.advised.logos.map((l) => img(l.file, l.alt, { lazy: false })).join('')}<span class="more">${esc(s.advised.more)}</span></div></div>
    ${s.seen ? `<div class="advised advised--seen"><p class="label">${esc(s.seen.label)}</p><div class="advised__row">${s.seen.items.map((l) => img(l.file, l.alt, { lazy: false })).join('')}</div></div>` : ''}
  </div>
</section>`;
};
/* "seen in" / "recognized by" logo bars: a section shows its own data, or the page-level `logoBars` when it opts in */
const logoBar = (cls, d) => (d ? `<div class="${cls} rv"><span class="press__label">${esc(d.label)}</span>${d.items.map((p) => img(p.file, p.alt)).join('')}</div>` : '');
const pressBar = (s, c) => logoBar('press', s.seen || (s.withPress && c.page.logoBars?.seen));
const awardsBar = (s, c) => logoBar('awards', s.awards || (s.withAwards && c.page.logoBars?.awards));
R['role-nav'] = (s, c) => `<nav class="rolenav" aria-label="${esc(s.label)}"><span class="rolenav__t">${esc(s.label)}</span>${s.items.map((i, n) => `<a href="${tabUrl(i, n, c.lang)}#${i.id}"${i.id === c.activeTab ? ' class="is-active" aria-current="page"' : ''}>${esc(i.label)}</a>`).join('')}</nav>`;
R.cases = (s, c) => {
  const { lang } = c;
  return `<section class="section" id="${s.id}" data-role-section><div class="wrap">
  ${secHead(s, c, 'cases', { label: s.label })}
  ${roleCta(s, c)}
  <div class="cases">${s.items.map((k, i) => `<article class="case rv" style="--d:${i * .06}s">
    <div class="case__main">
      ${img(k.brand, k.brandAlt, { cls: 'case__brand' + (k.invert ? ' is-invert' : '') })}
      <p class="case__tag">${esc(k.tag)}</p>
      <h3>${fmt(k.h3, lang)}</h3>
      ${k.paras.map((p) => `<p>${fmt(p, lang)}</p>`).join('')}
    </div>
    <div class="case__side">
      <div class="nums">${k.nums.map((n) => `<div class="num"><b${n.sm ? ' class="sm"' : ''}>${esc(n.n)}</b><span>${esc(n.t)}</span></div>`).join('')}</div>
      <div class="role"><h4>${esc(c.T.myRole)}</h4><p>${fmt(k.role, lang)}</p></div>
      ${k.seen ? `<div class="seen"><p class="label">${esc(k.seen.label)}</p><div class="seen__row">${k.seen.items.map((l) => img(l.file, l.alt)).join('')}</div></div>` : ''}
    </div>
  </article>`).join('')}</div>
  ${pressBar(s, c)}
</div></section>`;
};
R['result-cards'] = (s, c) => {
  const { lang } = c;
  return `<section class="section"><div class="wrap">
  ${secHead(s, c, 'results', { label: s.label })}
  <div class="rcards">${s.items.map((k, i) => `<article class="rcard rv" style="--d:${(i % 2) * .06}s">
    <div class="rcard__logo" style="--lr:${(([w, h]) => Math.sqrt(w / h).toFixed(3))(imgSize(k.img))}${k.logoBg ? `;background:${esc(k.logoBg)}` : ''}">${img(k.img, k.alt, { sizes: '320px' })}</div>
    <div class="rcard__body">
      <h3>${esc(k.h3)}</h3>
      <p>${fmt(k.p, lang)}</p>
      ${k.quote ? `<blockquote class="rquote"><p>${esc(k.quote.text)}</p><cite>${esc(k.quote.cite)}</cite></blockquote>` : ''}
      <div class="role"><h4>${esc(s.roleLabel)}</h4><ul class="rlist">${k.roles.map((r) => `<li>${esc(r)}</li>`).join('')}</ul></div>
    </div>
  </article>`).join('')}</div>
  ${awardsBar(s, c)}
</div></section>`;
};
const pgrid = (items, c) => `<div class="pgrid">${items.map((k, i) => `<figure class="pitem rv" style="--d:${(i % 3) * .06}s">${k.logo ? `<div class="pitem__logo">${img(k.img, k.alt, { sizes: '240px' })}</div>` : img(k.img.includes('/') ? k.img : 'work/' + k.img, k.alt, { sizes: '(min-width:960px) 33vw, 100vw' })}<figcaption><b>${esc(k.title)}</b><span class="pres">${esc(k.result)}</span><span class="ptxt">${esc(k.text)}</span>${k.to ? `<a class="plink" href="${url(k.to, c.lang)}" aria-label="${esc(k.title)} — ${esc(c.T.viewCase)}">${esc(c.T.viewCase)} →</a>` : k.url ? `<a class="plink" href="${esc(k.url)}" target="_blank" rel="noopener" aria-label="${esc(k.title)} — ${esc(c.T.viewBehance)}">${esc(c.T.viewBehance)} ↗</a>` : ''}</figcaption></figure>`).join('')}</div>`;
R.portfolio = (s, c) => `<section class="section" id="${s.id}" data-role-section><div class="wrap">
  ${secHead(s, c, 'portfolio', { label: s.label })}
  ${roleCta(s, c)}
  <div class="pfacts">
    <div class="pskills rv"><p class="label">${esc(s.skillsLabel)}</p><ul class="rlist">${s.skills.map((k) => `<li>${esc(k)}</li>`).join('')}</ul></div>
    <div class="proof proof--stack rv" style="--d:.08s">${s.proof.map((i) => `<div class="proof__item"><b${i.sm ? ' class="sm"' : ''}>${esc(i.n)}</b><span>${esc(i.t)}</span></div>`).join('')}</div>
  </div>
  ${s.items?.length ? pgrid(s.items, c) : ''}
  ${pressBar(s, c)}
</div></section>`;
R['portfolio-grid'] = (s, c) => `<section class="section"><div class="wrap">
  ${secHead(s, c, 'portfolio', { label: s.label })}
  ${pgrid(s.items, c)}
  ${awardsBar(s, c)}
</div></section>`;
/* "other expertise": links to service pages, in the order given; descriptions reuse the menu subtitles */
R['more-skills'] = (s, c) => {
  const { lang, T } = c;
  const cards = s.items.filter((k) => !isHidden(k)).map((k, i) => `<article class="card card--mini rv" style="--d:${(i % 4) * .06}s">
    <h3><a class="more" href="${url(k, lang)}" aria-label="${esc(T.nav[k])}"></a>${esc(T.nav[k])}</h3>
    <p>${esc(T.navSub[k])}</p>
    <div class="card__foot"><span class="link-arrow">${esc(s.cta)} ${ico('arrow')}</span></div>
  </article>`).join('');
  return `<section class="section" id="${s.id || 'more-skills'}"><div class="wrap">
  ${secHead(s, c, 'more-skills', { label: s.label })}
  <div class="moreskills">${cards}</div>
</div></section>`;
};
R['contact-links'] = (s, c) => `<section class="section" id="${s.id}"><div class="wrap"><div class="cta-final rv">
  <h2 class="display">${fmt(s.h2, c.lang)}</h2>
  <p>${esc(s.p)} <a class="biglink" href="sms:${CFG.phoneRaw}">${esc(s.phone)}</a> · <a class="biglink" href="${contactUrl(c, 'hi')}">${esc(s.email)}</a></p>
  <p class="rolelinks"><span>${esc(s.rolesLabel)}</span>${s.roles.map((r) => { const items = c.page.sections.find((x) => x.type === 'role-nav')?.items || []; const n = items.findIndex((x) => x.id === r.id); return `<a href="${n < 0 ? '#' + r.id : tabUrl(items[n], n, c.lang) + '#' + r.id}">${esc(r.label)}</a>`; }).join('')}</p>
</div></div></section>`;

R['cta-final'] = (s, c) => `<section class="section section--tight"><div class="wrap">
  <div class="cta-final rv">
    <h2 class="display">${fmt(s.h2, c.lang)}</h2>
    <p>${fmt(s.p, c.lang)}</p>
    <div class="actions"><a class="pill" href="${s.href || (s.need ? contactUrl(c, s.need) : url(s.to || 'contact', c.lang))}"${s.href ? ' target="_blank" rel="noopener"' : ''}>${fmt(s.cta, c.lang)}</a>${s.secondary ? `<a class="pill pill--ghost" href="${s.secondary.href || url(s.secondary.to, c.lang)}">${esc(s.secondary.label)}</a>` : ''}</div>
  </div>
</div></section>`;

R['posts-list'] = (s, c) => {
  const all = RES[c.lang], list = c.activeTab ? all.filter((p) => p.cat === c.activeTab) : all;
  const cats = (s.categories || []).filter((k) => all.some((p) => p.cat === k.key)); // a category with no item stays hidden
  const filters = cats.length > 1 ? `<nav class="filters rv" aria-label="${esc(s.filterLabel)}"><a href="${url('actualites', c.lang)}"${c.activeTab ? '' : ' aria-current="page"'}>${esc(s.all)}</a>${cats.map((k) => `<a href="${catUrl(k, c.lang)}"${c.activeTab === k.key ? ' aria-current="page"' : ''}>${esc(k.label)}</a>`).join('')}</nav>` : '';
  const cur = c.activeTab ? cats.find((k) => k.key === c.activeTab) : { h1: s.allTitle, lead: s.allLead };
  const head = cur?.h1 ? `<div class="posts-head rv">${s.headH1 ? `<h1 id="h1">${fmt(cur.h1, c.lang)}</h1>` : `<h2>${fmt(cur.h1, c.lang)}</h2>`}${cur.lead ? `<p>${fmt(cur.lead, c.lang)}</p>` : ''}</div>` : '';
  return `<section class="section"><div class="wrap">${filters}${head}<div class="posts">${list.map((p, k) => `<article class="post-card rv" style="--d:${(k % 2) * .08}s"><span class="tag">${esc(p.tag)}</span><h3><a class="more" href="${p.href}" aria-label="${esc(p.title)}"></a>${esc(p.title)}</h3><p>${esc(p.description)}</p><div class="meta">${p.date ? `<time datetime="${p.date}">${new Date(p.date).toLocaleDateString(c.lang === 'fr' ? 'fr-CA' : 'en-CA', { year: 'numeric', month: 'long', day: 'numeric', timeZone: 'UTC' })}</time>` : ''}${p.read ? `<span>${esc(p.read)}</span>` : ''}</div></article>`).join('')}</div></div></section>`;
};

R.article = (s, c) => {
  const p = c.post, { lang, T } = c;
  const fmtA = (t) => fmt(t, lang).replace(/(^|[\s(«>\u00a0])_([^_<]+?)_(?=[\s.,;:!?)»<\u00a0]|$)/g, '$1<em>$2</em>'); // _plain italic_ (articles only)
  const body = p.body.map((b) => {
    if (b.p) return `<p>${fmtA(b.p)}</p>`;
    if (b.ul) return `<ul>${b.ul.map((i) => `<li>${fmtA(i)}</li>`).join('')}</ul>`;
    if (b.h2) return `<h2>${fmt(b.h2, lang)}</h2>`;
    if (b.h3) return `<h3>${fmt(b.h3, lang)}</h3>`;
    if (b.ol) return `<ol>${b.ol.map((i) => `<li>${fmt(i, lang)}</li>`).join('')}</ol>`;
    if (b.check) return `<ul class="checklist">${b.check.map((i) => `<li>${fmt(i, lang)}</li>`).join('')}</ul>`;
    if (b.table) return `<div class="table-scroll"><table><thead><tr>${b.table.head.map((h) => `<th scope="col">${fmt(h, lang)}</th>`).join('')}</tr></thead><tbody>${b.table.rows.map((r) => `<tr>${r.map((d, i) => i ? `<td${String(d).length <= 12 ? ' class="nowrap"' : ''}>${fmt(d, lang)}</td>` : `<th scope="row">${fmt(d, lang)}</th>`).join('')}</tr>`).join('')}</tbody></table></div>`;
    if (b.lines) return `<p class="lines">${b.lines.map((i) => fmtA(i)).join('<br>')}</p>`; // short lines kept together, one per line
    if (b.quote) return `<blockquote class="quote">${b.stars ? `<p class="stars" role="img" aria-label="${b.stars}/5">${'★'.repeat(b.stars)}</p>` : ''}<p>${fmtA(b.quote)}</p>${b.cite ? `<cite>${fmtA(b.cite)}</cite>` : ''}</blockquote>`;
    if (b.callout) return `<aside class="callout">${b.icon ? (CDICO[b.icon] ? `<span class="cd-ico callout__ico" aria-hidden="true">${CDICO[b.icon]}</span>` : `<span class="callout__icon" aria-hidden="true">${esc(b.icon)}</span>`) : ''}<p>${fmtA(b.callout)}</p></aside>`;
    if (b.img) return `<figure class="figure${b.size ? ' figure--' + b.size : ''}">${img(b.img, b.alt || '', { sizes: '(min-width:760px) 46rem, 100vw' })}${b.caption ? `<figcaption>${fmtA(b.caption)}</figcaption>` : ''}</figure>`;
    if (b.stats) return `<dl class="stats">${b.stats.map((k) => `<div><dt>${fmtA(k.t)}</dt><dd>${esc(k.n)}</dd></div>`).join('')}</dl>`;
    if (b.cta) return `<aside class="inline-cta"><p>${fmtA(b.cta)}</p><p class="inline-cta__go"><a class="link-arrow" href="${contactUrl(c, b.need)}">${esc(b.label)} ${ico('arrow')}</a>${b.phone ? `<span>${esc(b.phone)} <a href="tel:${CFG.phoneRaw}">${esc(CFG.phone)}</a></span>` : ''}</p></aside>`;
    if (b.box) return `<aside class="keypoints"><h2>${esc(b.box.h)}</h2><ul>${b.box.items.map((i) => `<li>${fmtA(i)}</li>`).join('')}</ul>${b.box.p ? `<p class="keypoints__p">${fmtA(b.box.p)}</p>` : ''}</aside>`;
    if (b.compare) return `<div class="compare">${b.compare.map((k) => `<figure><figcaption>${esc(k.label)}</figcaption>${img(k.img, k.alt || '', { sizes: '(min-width:760px) 23rem, 50vw' })}</figure>`).join('')}</div>`;
    return '';
  }).join('\n');
  const solo = ['charles-erick', 'jean-francois'].includes(p.author) ? p.author : null; // a first-person piece signed by one founder
  const NAMES = { 'charles-erick': 'Charles-Erick BG', 'jean-francois': 'Jean-François BG' };
  const who = (k) => (isHidden(k) ? NAMES[k] : `<a href="${url(k, lang)}">${NAMES[k]}</a>`);
  return `<section class="section"><div class="wrap"><article class="article" itemscope itemtype="https://schema.org/BlogPosting">
  <div class="meta"><span>${esc(T.by)} ${solo ? who(solo) : `${who('charles-erick')} &amp; ${who('jean-francois')}`}</span><time datetime="${p.date}" itemprop="datePublished">${new Date(p.date).toLocaleDateString(lang === 'fr' ? 'fr-CA' : 'en-CA', { year: 'numeric', month: 'long', day: 'numeric', timeZone: 'UTC' })}</time><span>${esc(p.read)}</span></div>
  ${p.summary?.length ? `<aside class="keypoints" aria-labelledby="kp"><h2 id="kp">${esc(T.keypoints)}</h2><ul>${p.summary.map((i) => `<li>${fmt(i, lang)}</li>`).join('')}</ul></aside>` : ''}
  ${body}
  <div class="author">${solo ? img(solo === 'charles-erick' ? 'portfolio/portrait-charles-erick.jpg' : 'jean-francois-bg.jpg', '', { cls: '' }).replace('<img', '<img style="width:3.6rem;height:3.6rem;border-radius:50%;object-fit:cover"') : img('founders-1.jpg', '', { cls: '' }).replace('<img', '<img style="width:3.6rem;height:3.6rem;border-radius:50%;object-fit:cover;object-position:70% 25%"')}<div><b>${solo ? NAMES[solo] : 'Charles-Erick &amp; Jean-François BG'}</b><span>${esc(p.authorLine || (solo ? T.authorLineCebg || T.authorLine : T.authorLine)).replace('Viesigners', `<a href="${url('home', lang)}">Viesigners</a>`)}</span></div></div>
</article></div></section>`;
};

const DIAL = { CA: 1, US: 1, FR: 33, BE: 32, CH: 41, LU: 352, GB: 44, IE: 353, DE: 49, ES: 34, IT: 39, PT: 351, NL: 31, AT: 43, SE: 46, NO: 47, DK: 45, FI: 358, PL: 48, CZ: 420, GR: 30, RO: 40, HU: 36, TR: 90, IL: 972, LB: 961, AE: 971, SA: 966, QA: 974, EG: 20, MA: 212, DZ: 213, TN: 216, SN: 221, CI: 225, CM: 237, NG: 234, ZA: 27, KE: 254, IN: 91, PK: 92, CN: 86, JP: 81, KR: 82, SG: 65, HK: 852, TW: 886, TH: 66, VN: 84, PH: 63, ID: 62, MY: 60, AU: 61, NZ: 64, MX: 52, BR: 55, AR: 54, CL: 56, CO: 57, PE: 51, UY: 598, HT: 509, CR: 506, PA: 507, RU: 7, UA: 380 };
const flagOf = (cc) => String.fromCodePoint(...[...cc].map((ch) => 0x1f1e6 + ch.charCodeAt(0) - 65));
function countryOptions(lang) {
  const dn = new Intl.DisplayNames([lang === 'fr' ? 'fr-CA' : 'en-CA'], { type: 'region' });
  const top = ['CA', 'US', 'FR'];
  const rest = Object.keys(DIAL).filter((cc) => !top.includes(cc)).sort((x, y) => dn.of(x).localeCompare(dn.of(y), lang));
  return [...top, ...rest].map((cc) => ({ cc, name: dn.of(cc), dial: '+' + DIAL[cc], flag: flagOf(cc) }));
}

R.contact = (s, c) => {
  const { lang, T } = c;
  const f = s.form;
  const countries = countryOptions(lang);
  const req = '<span class="req" aria-hidden="true">*</span>';
  const err = '<p class="err" role="alert"></p>';
  return `<section class="section"><div class="wrap"><div class="contact">
  <div class="contact__info">
    <h2 class="rv">${fmt(s.h2, lang)}</h2>
    <p class="lead rv">${fmt(s.lead, lang)}</p>
    <ul class="checks rv">${s.points.map((p) => `<li>${ico('check')}<span>${fmt(p, lang)}</span></li>`).join('')}</ul>
    <dl class="contact__list rv">
      <div><dt>${esc(s.labels.phone)}</dt><dd><a href="tel:${CFG.phoneRaw}">${esc(CFG.phone)}</a></dd></div>
      <div><dt>${esc(s.labels.where)}</dt><dd>${cityQc(lang)}, Canada<br>Vancouver, Canada</dd></div>
      <div><dt>${esc(s.labels.hours)}</dt><dd>${esc(s.hours)}</dd></div>
    </dl>
  </div>
  <form id="contact-form" class="form rv" novalidate method="post" action="${CFG.formEndpoint || '#'}" data-endpoint="${esc(CFG.formEndpoint || '')}" data-thanks="${url('merci', lang)}" data-mailto="${esc(CFG.email || '')}" data-subject="${esc(f.subject)}" data-msg-ok="${esc(f.ok)}" data-msg-fail="${esc(f.fail)}" data-msg-required="${esc(f.required)}" data-msg-email="${esc(f.emailErr)}">
    <div class="row2">
      <div class="field"><label for="f-first">${esc(f.firstName)} ${req}</label><input id="f-first" name="first_name" autocomplete="given-name" required>${err}</div>
      <div class="field"><label for="f-last">${esc(f.lastName)} ${req}</label><input id="f-last" name="last_name" autocomplete="family-name" required>${err}</div>
    </div>
    <div class="field"><label for="f-email">${esc(f.email)} ${req}</label><input id="f-email" name="email" type="email" autocomplete="email" inputmode="email" required>${err}</div>
    <div class="field"><label for="f-need">${esc(f.need)} ${req}</label><select id="f-need" name="need" required autocomplete="off"><option value="">${esc(f.choose)}</option>${f.needs.filter((t) => !(t.page && isHidden(t.page))).map((t) => `<option${t.key ? ` data-key="${esc(t.key)}"` : ''}>${esc(t.t)}</option>`).join('')}</select>${err}</div>
    <div class="field" data-project><label for="f-phone">${esc(f.phone)} ${req}</label><div class="phone"><select name="dial" aria-label="${esc(f.dial)}" data-dial>${countries.map((k) => `<option value="${k.dial}" data-cc="${k.cc}"${k.cc === 'CA' ? ' selected' : ''}>${k.flag} ${k.dial}</option>`).join('')}</select><input id="f-phone" name="phone" type="tel" autocomplete="tel-national" inputmode="tel" required></div>${err}</div>
    <div class="row2" data-project>
      <div class="field"><label for="f-site">${esc(f.website)} ${req}</label><input id="f-site" name="website" autocomplete="url" inputmode="url" required>${err}</div>
      <div class="field" data-budget><label for="f-budget">${esc(f.budget)} ${req}</label><input id="f-budget" name="budget" inputmode="text" placeholder="${esc(f.budgetPh)}" required>${err}</div>
    </div>
    <div class="field" data-project><label for="f-country">${esc(f.country)} ${req}</label><select id="f-country" name="country" autocomplete="country" required data-country>${countries.map((k) => `<option value="${k.cc}"${k.cc === 'CA' ? ' selected' : ''}>${k.flag} ${esc(k.name)}</option>`).join('')}</select>${err}</div>
    <div class="field"><label for="f-msg">${esc(f.message)} ${req}</label><textarea id="f-msg" name="message" required></textarea>${err}</div>
    <div class="hp" aria-hidden="true"><label>Website<input name="website_hp" tabindex="-1" autocomplete="off"></label></div>
    <p class="status" role="status" tabindex="-1" hidden></p>
    <button class="pill pill--violet" type="submit">${esc(f.submit)}</button>
    <p class="note">${esc(f.note)}</p>
  </form>
</div></div></section>`;
};

R['rich-text'] = (s, c) => `<section class="section section--tight"><div class="wrap"><div class="prose">${s.p.map((p) => `<p>${fmt(p, c.lang)}</p>`).join('')}</div></div></section>`;

/* price calculator: role (seniority) × hours per week → monthly price. Every combination is computed here and
   printed in a plain table (readable without JS, by search engines and AI); site.js turns the controls into a live estimate. */
const calcMonthly = (s, role, h) => Math.round((role.rate * (1 - (s.discounts[h] || 0) / 100) * h * (s.weeks || 4.33)) / 50) * 50;
const money = (n, s, lang) => (lang === 'fr' ? `${n.toLocaleString('fr-CA')} ${s.currency}` : `${s.currency}${n.toLocaleString('en-CA')}`);
R['price-calc'] = (s, c) => {
  const { lang } = c;
  const rate = (r, h) => Math.round(r.rate * (1 - (s.discounts[h] || 0) / 100));
  const data = { roles: s.roles.map((r) => ({ id: r.id, rate: r.rate })), hours: s.hours, discounts: s.discounts, weeks: s.weeks || 4.33, currency: s.currency, lang };
  const r0 = s.roles[0], h0 = s.hours[0];
  return `<section class="section"${s.id ? ` id="${s.id}"` : ''}><div class="wrap">
  ${secHead(s, c, 'pricing', { label: s.label })}
  <div class="pcalc rv" data-pcalc='${esc(JSON.stringify(data))}'>
    <div class="pcalc__controls">
      <fieldset class="pcalc__roles"><legend>${esc(s.labels.role)}</legend>${s.roles.map((r, i) => `<label class="pcalc__role"><input type="radio" name="pcalc-role" value="${r.id}"${i === 0 ? ' checked' : ''}><span><b>${esc(r.label)}</b><small>${fmt(r.desc, lang)}</small></span></label>`).join('')}</fieldset>
      <div class="pcalc__hours"><label for="pcalc-h">${esc(s.labels.hours)}: <output id="pcalc-hv">${h0}</output> h</label>
        <input id="pcalc-h" type="range" min="0" max="${s.hours.length - 1}" step="1" value="0" aria-valuetext="${h0} h" style="--fill:0%">
        <div class="pcalc__ticks" aria-hidden="true">${s.hours.map((h) => `<span>${h} h</span>`).join('')}</div></div>
    </div>
    <div class="pcalc__out" aria-live="polite"><span class="pcalc__lbl">${esc(s.labels.monthly)}</span><b class="pcalc__price" data-out="month">${money(calcMonthly(s, r0, h0), s, lang)}</b><span class="pcalc__sub"><span data-out="rate">${money(rate(r0, h0), s, lang)}</span>${esc(s.labels.perHour)} · <span data-out="disc">${s.discounts[h0] ? '−' + s.discounts[h0] + '%' : esc(s.labels.noDiscount)}</span></span>${s.estimate ? `<span class="pcalc__est">${fmt(s.estimate, lang)}</span>` : ''}${s.cta ? `<a class="pill pill--violet" href="${url(s.cta.to.slice(1), lang)}">${esc(s.cta.label)}</a>` : ''}</div>
  </div>
  <div class="ptable rv"><table><caption>${esc(s.labels.table)}</caption><thead><tr><th scope="col">${esc(s.labels.role)}</th>${s.hours.map((h) => `<th scope="col">${h} h${esc(s.labels.perWeek)}${s.discounts[h] ? ` <small>−${s.discounts[h]}%</small>` : ''}</th>`).join('')}</tr></thead>
  <tbody>${s.roles.map((r) => `<tr><th scope="row">${esc(r.label)} <small>${money(r.rate, s, lang)}${esc(s.labels.perHour)}</small></th>${s.hours.map((h) => `<td>${money(calcMonthly(s, r, h), s, lang)}${esc(s.labels.perMonth)}</td>`).join('')}</tr>`).join('')}</tbody></table>
  ${s.note ? `<p class="ptable__note">${fmt(s.note, lang)}</p>` : ''}</div>
  ${s.callouts ? `<div class="pcallouts">${s.callouts.map((x, k) => `<div class="pcallout rv" style="--d:${k * .08}s"><h3>${fmt(x.h, lang)}</h3><p>${fmt(x.p, lang)}</p></div>`).join('')}</div>` : ''}
</div></section>`;
};

/* currency selector, in the menu on every page: USD (default, what the HTML and schema show), CAD, EUR.
   site.js converts every .money on the page and remembers the choice from page to page. */
const curSel = (label) => `<div class="cursel" role="group" aria-label="${esc(label)}" data-fx='${esc(JSON.stringify(CFG.currency.rates))}'>${['USD', 'CAD', 'EUR'].map((c) => `<button type="button" data-cur="${c}" aria-pressed="${c === 'USD'}">${c}</button>`).join('')}</div>`;

/* pricing tabs: one panel per service. All panels are in the HTML (search engines and AI read every price);
   with JS only the selected one shows, and each has its own #anchor so links and ads can open the right tab. */
R['price-tabs'] = (s, c) => {
  const { lang } = c;
  return `<section class="section"><div class="wrap">
  ${secHead(s, c, 'pricing', { label: s.label })}
  <div class="ptabs" data-ptabs>
    ${s.currency ? `<p class="cur-note">${esc(s.currency.note)}</p>` : ''}
    <div class="ptabs__list" role="tablist" aria-label="${esc(s.h2 ? plain(s.h2) : '')}">${s.tabs.map((t, i) => `<a class="ptabs__tab" role="tab" id="tab-${t.id}" href="#${t.id}" aria-controls="${t.id}" aria-selected="${i === 0}">${esc(t.label)}</a>`).join('')}</div>
    ${s.tabs.map((t) => `<div class="ptabs__panel" role="tabpanel" id="${t.id}" aria-labelledby="tab-${t.id}" tabindex="0">
      <div class="ptabs__head"><h3>${fmt(t.title, lang)}</h3><p class="ptabs__from"><span>${esc(t.fromLabel || s.fromLabel)}</span><b>${moneyTok(esc(t.from), lang)}</b>${t.unit ? `<small>${esc(t.unit)}</small>` : ''}</p></div>
      ${t.lead ? `<p class="ptabs__lead">${fmt(t.lead, lang)}</p>` : ''}
      ${t.plans ? `<div class="ptabs__plans">${t.plans.map((p) => `<div class="ptabs__plan"><h4>${fmt(p.h, lang)}</h4><p class="ptabs__price">${moneyTok(esc(p.price), lang)}</p>${p.p ? `<p>${fmt(p.p, lang)}</p>` : ''}${p.items ? `<ul>${p.items.map((x) => `<li>${ico('check')}<span>${fmt(x, lang)}</span></li>`).join('')}</ul>` : ''}</div>`).join('')}</div>` : ''}
      ${t.items ? `<ul class="ptabs__inc">${t.items.map((x) => `<li>${ico('check')}<span>${fmt(x, lang)}</span></li>`).join('')}</ul>` : ''}
      ${t.note ? `<p class="ptabs__note">${fmt(t.note, lang)}</p>` : ''}
      <p class="ptabs__ctas">${(t.ctas || []).filter((b) => !isHidden(b.to.slice(1))).map((b, i) => `<a class="pill ${i ? 'pill--ghost' : 'pill--violet'}" href="${url(b.to.slice(1), lang)}">${esc(b.label)}</a>`).join('')}</p>
    </div>`).join('')}
  </div>
</div></section>`;
};

/* ----------------------------- layout ------------------------------------- */
const SPRITE = `<svg width="0" height="0" style="position:absolute" aria-hidden="true" focusable="false"><defs>
<symbol id="i-info" viewBox="0 0 24 24"><circle cx="12" cy="12" r="9" fill="none" stroke="currentColor" stroke-width="2"/><path d="M12 11v5.5M12 7.6v.1" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"/></symbol>
<symbol id="i-check" viewBox="0 0 24 24"><path d="M5 12.5l4.2 4.2L19 7" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/></symbol>
<symbol id="i-x" viewBox="0 0 24 24"><path d="M6 6l12 12M18 6L6 18" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"/></symbol>
<symbol id="i-spark" viewBox="0 0 24 24"><path fill="currentColor" d="M12 0c.9 6.6 4.9 10.8 12 12-7.1 1.2-11.1 5.4-12 12-.9-6.6-4.9-10.8-12-12C7.1 10.8 11.1 6.6 12 0z"/></symbol>
<symbol id="i-arrow" viewBox="0 0 24 24"><path d="M5 12h14M13 6l6 6-6 6" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></symbol>
<symbol id="i-chev" viewBox="0 0 24 24"><path d="M6 9l6 6 6-6" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/></symbol>
<symbol id="i-up" viewBox="0 0 24 24"><path d="M12 19V5M5 12l7-7 7 7" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/></symbol>
<symbol id="i-gift" viewBox="0 0 24 24"><g fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="8" width="18" height="4" rx="1"/><path d="M5 12v8h14v-8M12 8v12M12 8c-1-3-5-4-5-1.5S10 8 12 8zm0 0c1-3 5-4 5-1.5S14 8 12 8z"/></g></symbol>
<symbol id="i-shield" viewBox="0 0 24 24"><path d="M12 2.5l8 3v6c0 5-3.4 8.6-8 10-4.6-1.4-8-5-8-10v-6l8-3z" fill="currentColor" opacity=".18"/><path d="M12 2.5l8 3v6c0 5-3.4 8.6-8 10-4.6-1.4-8-5-8-10v-6l8-3zM8.5 12l2.6 2.6L16 9.7" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/></symbol>
<symbol id="i-phone" viewBox="0 0 24 24"><path d="M5 4h3.5l1.5 4-2 1.3a11 11 0 005.7 5.7L15 13l4 1.5V18a2 2 0 01-2 2A14 14 0 013 6a2 2 0 012-2z" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"/></symbol>
<symbol id="i-fb" viewBox="0 0 24 24"><path fill="currentColor" d="M13.5 22v-8.2h2.8l.5-3.3h-3.3V8.4c0-.9.5-1.7 1.8-1.7h1.6V3.9s-1.4-.3-2.8-.3c-2.8 0-4.5 1.7-4.5 4.6v2.3H6.8v3.3h2.8V22h3.9z"/></symbol>
<symbol id="i-in" viewBox="0 0 24 24"><path fill="currentColor" d="M4.5 9h3.6v11H4.5V9zm1.8-5.5a2.1 2.1 0 110 4.2 2.1 2.1 0 010-4.2zM10.3 9h3.4v1.5h.1c.5-.9 1.6-1.8 3.4-1.8 3.600 0 4.300 2.400 4.300 5.400V20h-3.600v-5.100c0-1.200 0-2.800-1.700-2.800s-2 1.300-2 2.700V20h-3.600V9z"/></symbol>
</defs></svg>`;

function head({ lang, T, page, canonical, alternates, jsonld, type = 'website', image, post, hidden = false }) {
  const art = post ? { date: post.date, modified: post.modified || post.date } : page.article ? { date: page.published, modified: page.updated || BUILD_DATE } : null;
  const title = page.meta.title, desc = page.meta.description;
  const docTitle = title.length > 60 ? title.replace(/ \| Viesigners$/, '') : title; // Google truncates past ~60 chars and shows the site name anyway
  const css = `${BASE}/assets/css/site.css?v=${ASSET_HASH.css}`;
  return `<!doctype html>
<html lang="${lang}" dir="ltr">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<script>try{if(sessionStorage.getItem('vz-menu')==='1')document.documentElement.classList.add('menu-restore')}catch(e){}</script>
<title>${esc(docTitle)}</title>
<meta name="description" content="${esc(desc)}">
<link rel="canonical" href="${canonical}">
${alternates.map((a) => `<link rel="alternate" hreflang="${a.hreflang}" href="${a.href}">`).join('\n')}
${hidden || NOINDEX ? '<meta name="robots" content="noindex, follow">' : '<meta name="robots" content="index, follow, max-image-preview:large, max-snippet:-1, max-video-preview:-1">'}
<meta name="theme-color" content="#05051a">
<meta name="color-scheme" content="dark">
<meta name="author" content="Charles-Erick BG, Jean-François BG">
<meta property="og:site_name" content="Viesigners">
<meta property="og:type" content="${type}">
<meta property="og:title" content="${esc(title)}">
<meta property="og:description" content="${esc(desc)}">
<meta property="og:url" content="${canonical}">
<meta property="og:locale" content="${lang === 'fr' ? 'fr_CA' : 'en_CA'}">
<meta property="og:locale:alternate" content="${lang === 'fr' ? 'en_CA' : 'fr_CA'}">
<meta property="og:image" content="${abs('/assets/img/' + (image || `og-card-${lang}.jpg`))}">
<meta property="og:image:width" content="1200">
<meta property="og:image:height" content="630">
<meta property="og:image:alt" content="${esc(page.ogAlt || title)}">
<meta name="twitter:card" content="summary_large_image">
<meta name="twitter:title" content="${esc(title)}">
<meta name="twitter:description" content="${esc(desc)}">
${art ? `<meta property="article:published_time" content="${art.date}">\n<meta property="article:modified_time" content="${art.modified}">` : ''}
<link rel="alternate" type="text/markdown" href="${canonical}index.md">
<link rel="alternate" type="text/plain" title="llms.txt" href="${abs('/llms.txt')}">
<link rel="icon" href="${BASE}/assets/img/favicon.png" type="image/png">
<link rel="apple-touch-icon" href="${BASE}/assets/img/favicon.png">
<link rel="preload" href="${BASE}/assets/fonts/hanken-grotesk-latin.woff2" as="font" type="font/woff2" crossorigin>
<link rel="stylesheet" href="${BASE}/assets/css/fonts.css?v=${ASSET_HASH.fonts}">
<link rel="stylesheet" href="${css}">
<script type="application/ld+json">${JSON.stringify(jsonld)}</script>
</head>`;
}

/* cookie consent: Google Analytics (gtag.js, CFG.gaId) only loads after an explicit "accept" (see site.js) */
function cookieBanner({ lang, T }) {
  if (!CFG.gaId) return '';
  const k = T.cookie;
  return `<div class="cookie" role="dialog" aria-modal="false" aria-labelledby="ck-t" aria-describedby="ck-d" data-ga="${esc(CFG.gaId)}" hidden>
  <h2 id="ck-t">${esc(k.title)}</h2>
  <p id="ck-d">${esc(k.text)} <a href="${url('privacy', lang)}" target="_blank" rel="noopener noreferrer">${esc(k.policy)}</a></p>
  <div class="cookie__actions"><button type="button" class="pill pill--sm" data-cookie="granted">${esc(k.accept)}</button><button type="button" class="pill pill--sm pill--ghost" data-cookie="denied">${esc(k.decline)}</button></div>
</div>`;
}

function header(c) {
  const { lang, T, key } = c;
  const alt = lang === 'fr' ? 'en' : 'fr';
  const altUrl = c.altUrls[alt] || `/${alt}/`;
  const cur = (k, extra = []) => (key === k || extra.includes(key) ? ' aria-current="page"' : '');
  const main = [['a-propos', 'a-propos'], ['realisations', 'realisations'], ['actualites', 'actualites'], ['contact', 'contact']]
      .filter(([k]) => !isHidden(k))
    .map(([k, label]) => `<a href="${url(k, lang)}"${cur(k, k === 'a-propos' ? ['charles-erick', 'jean-francois'] : k === 'actualites' ? ['post', ...CASE_KEYS] : [])}>${esc(T.nav[label])}</a>`).join('');
  // fractional design is not its own menu item: a short mention right under Product design leads to it
  // fractional = a way to buy product design: shown as an indented sub-link under it (earlier boxed note used navFracQ + navFracLink)
  const fracNote = isHidden('fractional') ? '' : `<a class="drawer__sub" href="${url('fractional', lang)}"${cur('fractional')}><span aria-hidden="true">↳</span> ${esc(T.navFracSub)}${T.navNew ? ` <em class="badge">${esc(T.navNew)}</em>` : ''}</a>`;
  const services = MAIN_SERVICE_KEYS.filter((k) => k !== 'fractional' && !isHidden(k)).map((k) => `<a href="${url(k, lang)}"${cur(k)}>${esc(T.nav[k])}${CFG.menu?.serviceDescriptions !== false ? `<small>${esc(T.navSub[k])}</small>` : ''}</a>${k === 'design-produit' ? fracNote : ''}`).join('')
    + `<a class="drawer__all" href="${url('services', lang)}"${cur('services')}>${esc(T.navAll)} ${ico('arrow')}</a>`;
  const feature = isHidden('audit') ? '' : `<aside class="drawer__feature"><p class="label">${esc(T.navFeatured)}</p>
      <a class="drawer__feat" href="${url('audit', lang)}"${cur('audit')}><b>${esc(T.nav.audit)}</b>${CFG.menu?.cardDescriptions !== false ? `<small>${esc(T.navSub.audit)}</small>` : ''}<i>${esc(T.navAuditGo)} ${ico('arrow')}</i></a></aside>`;
  // third column: the industry page as a callout of its own
  const industry = isHidden('jouets-jeux') ? '' : `<aside class="drawer__industry"><p class="label">${esc(T.industriesLabel)}</p>
      <a class="indcard" href="${url('jouets-jeux', lang)}"${cur('jouets-jeux')}>
        <span class="indcard__logos" aria-hidden="true">${[['marvel', 'png'], ['transformers', 'svg'], ['disney', 'png'], ['wizards', 'svg'], ['meccano', 'svg'], ['warner', 'png'], ['ubisoft', 'png'], ['dnd', 'svg']] /* priority order: the last ones drop out first when the card narrows */.map(([id, ext]) => img(`logo-${id}.${ext}`, '', { lazy: true })).join('')}</span>
        <b>${esc(T.nav['jouets-jeux'])}</b>
        ${CFG.menu?.cardDescriptions !== false ? `<span class="indcard__q">${esc(T.indQ)}</span>` : ''}
        <span class="indcard__go">${esc(T.indLink)} ${ico('arrow')}</span>
      </a></aside>`;
  return `<a class="skip" href="#main">${esc(T.skip)}</a>
<header class="header" id="top">
  <div class="header__in">
    <a class="hbtn hphone" href="tel:${CFG.phoneRaw}" aria-label="${esc(T.call)} ${esc(CFG.phone)}">${ico('phone')}<span>${esc(CFG.phone)}</span></a>
    <a class="brand" href="${url('home', lang)}" aria-label="Viesigners — ${esc(T.nav.home)}">${img('logo-viesigners.png', 'Viesigners', { lazy: false })}</a>
    <div class="header__end">${isHidden('audit') || key === 'audit' ? '' : `<a class="hbtn header__cta" href="${url('audit', lang)}">${esc(T.headerCta)}</a>`}<button class="hbtn hmenu" type="button" aria-expanded="false" aria-controls="drawer" data-open="${esc(T.menu)}" data-close="${esc(T.close)}"><span class="hmenu__t" data-close="${esc(T.close)}">${esc(T.menu)}</span><span class="hmenu__i" aria-hidden="true"><i></i><i></i><i></i></span></button></div>
  </div>
</header>
<div class="drawer" id="drawer" role="dialog" aria-modal="true" aria-label="${esc(T.menu)}">
  <div class="wrap drawer__in">
    <nav class="drawer__services" aria-label="${esc(T.servicesLabel)}"><p class="label">${esc(T.navServicesTitle || T.nav.services)}</p>${services}</nav>
    ${industry}
    ${feature}
    <nav class="drawer__main" aria-label="${esc(T.mainNav)}">${T.navCompanyTitle ? `<p class="label">${esc(T.navCompanyTitle)}</p>` : ''}${main}</nav>
    <div class="drawer__foot">
      <div class="drawer__prefs"><div class="lang-m" role="group" aria-label="${esc(T.langLabel)}">${['en', 'fr'].map((l) => (l === lang ? `<span aria-current="true">${l.toUpperCase()}</span>` : `<a href="${altUrl}" hreflang="${l}" lang="${l}" aria-label="${esc(T.langSwitch)}">${l.toUpperCase()}</a>`)).join('')}</div>
      ${CFG.currency?.selector ? `<span class="drawer__sep" aria-hidden="true"></span>${curSel(T.currencyLabel)}` : ''}</div>
      <a class="pill" href="${url(isHidden('audit') ? 'contact' : 'audit', lang)}">${esc(isHidden('audit') ? T.ctaShort : T.ctaDiag)}</a>
    </div>
  </div>
</div>`;
}

function footer(c) {
  const { lang, T } = c;
  return `<footer class="footer"><div class="wrap">
  <p class="footer__tag display">${fmt(T.footerTag, lang)}</p>
  <div class="footer__grid">
    <div><a class="footer__logo" href="${url('home', lang)}" aria-label="Viesigners — ${esc(T.nav.home)}">${img('logo-viesigners.png', 'Viesigners')}</a><p style="color:var(--text-2);max-width:34ch">${esc(T.footer.blurb)}</p>
      <p style="margin-top:1.4rem"><a class="pill pill--sm" href="${url('contact', lang)}">${esc(T.footer.cta)}</a></p></div>
    <div><h2>${esc(T.nav.services)}</h2><ul>${[...MAIN_SERVICE_KEYS].filter((k) => !isHidden(k)).map((k) => `<li><a href="${url(k, lang)}">${esc(T.footer.nav?.[k] || T.nav[k])}</a></li>`).join('')}<li><a class="footer__all" href="${url('services', lang)}">${esc(T.navAll)} ${ico('arrow')}</a></li></ul></div>
    <div class="footer__stack">${[['audit', T.navFeatured], ['jouets-jeux', T.industriesLabel]].filter(([k]) => !isHidden(k)).map(([k, h]) => `<div><h2>${esc(h)}</h2><ul><li><a href="${url(k, lang)}">${esc(T.footer.nav?.[k] || T.nav[k])}</a></li></ul></div>`).join('')}</div>
    <div><h2>${esc(T.footer.company)}</h2><ul>${['a-propos', 'realisations', 'actualites', 'contact'].filter((k) => !isHidden(k)).map((k) => `<li><a href="${url(k, lang)}">${esc(T.nav[k])}</a></li>`).join('')}</ul></div>
    <div><h2>${esc(T.nav.contact)}</h2><address><span>${cityQc(lang)}, Canada</span><span>Vancouver, Canada</span><a href="tel:${CFG.phoneRaw}">${esc(CFG.phone)}</a></address>
      <div class="footer__social"><a href="${CFG.social.facebook}" target="_blank" rel="noopener noreferrer me" aria-label="Facebook ${esc(T.newTab)}">${ico('fb')}</a><a href="${CFG.social.linkedin}" target="_blank" rel="noopener noreferrer me" aria-label="LinkedIn ${esc(T.newTab)}">${ico('in')}</a></div></div>
  </div>
  <div class="footer__base"><span>© ${new Date().getFullYear()} ${esc(T.footer.rights)}</span><span><a href="${url('privacy', lang)}">${esc(T.footer.privacy)}</a> · <a href="${url('terms', lang)}">${esc(T.footer.terms)}</a>${CFG.gaId ? ` · <button type="button" class="linklike" data-cookie-open>${esc(T.footer.cookies)}</button>` : ''}</span></div>
</div></footer>`;
}

/* ----------------------------- JSON-LD ------------------------------------ */
function orgNodes(lang, T) {
  const o = abs('/#organization');
  return [
    {
      '@type': ['Organization', 'ProfessionalService'], '@id': o, name: 'Viesigners', alternateName: ['UX for the Planet', 'Les Viesigners', 'Les frères BG', 'The BG Twins'],
      url: abs('/'), logo: { '@type': 'ImageObject', url: abs('/assets/img/favicon.png') }, image: abs(`/assets/img/og-card-${lang}.jpg`),
      description: T.orgDescription, telephone: CFG.phone, foundingDate: '2009',
      address: [{ '@type': 'PostalAddress', addressLocality: 'Québec', addressRegion: 'QC', addressCountry: 'CA' }, { '@type': 'PostalAddress', addressLocality: 'Vancouver', addressRegion: 'BC', addressCountry: 'CA' }],
      areaServed: [{ '@type': 'Country', name: 'Canada' }, { '@type': 'Place', name: 'Worldwide' }],
      availableLanguage: ['fr', 'en'], sameAs: [CFG.social.facebook, CFG.social.linkedin, CFG.social.toptal].filter(Boolean),
      knowsAbout: T.knowsAbout, founder: [{ '@id': abs('/#charles-erick') }, { '@id': abs('/#jean-francois') }],
      slogan: T.footerTag.replace(/\*/g, ''),
    },
    { '@type': 'WebSite', '@id': abs('/#website'), url: abs('/'), name: 'Viesigners', publisher: { '@id': o }, inLanguage: ['fr', 'en'] },
    { '@type': 'Person', '@id': abs('/#charles-erick'), name: 'Charles-Erick BG', jobTitle: T.jobTitle, award: T.awards, worksFor: { '@id': o }, image: abs('/assets/img/founders-1.jpg'), ...(isHidden('charles-erick') ? {} : { url: abs(url('charles-erick', lang)) }), knowsAbout: T.knowsAbout, nationality: 'CA' },
    { '@type': 'Person', '@id': abs('/#jean-francois'), name: 'Jean-François BG', jobTitle: T.jobTitle, award: T.awardsJF, worksFor: { '@id': o }, image: abs('/assets/img/founders-1.jpg'), ...(isHidden('jean-francois') ? {} : { url: abs(url('jean-francois', lang)) }), sameAs: [CFG.social.toptalJF], knowsAbout: T.knowsAbout, nationality: 'CA' },
  ];
}

/* ----------------------------- markdown mirror ---------------------------- */
function toMd(page, c) {
  const { lang, T } = c;
  const L = [];
  const t = (s) => plain(s);
  L.push(`# ${t(page.meta.h1 || page.meta.title)}`, '', `> ${page.meta.description}`, '', `URL: ${abs(c.selfUrl)}`, `${T.updated} ${page.updated || BUILD_DATE}`, '');
  for (const s of page.sections.filter((x) => !x.off)) {
    switch (s.type) {
      case 'hero-home': L.push(t(s.h1), '', t(s.lead), ''); break;
      case 'page-hero': L.push(t(s.lead), '', s.brief ? `## ${T.brief}` : '', ...(s.brief || []).map((b) => `- ${b.b ? t(b.b) + ' ' : ''}${t(b.t)}`), ''); break;
      case 'legal': L.push(...s.blocks.flatMap((k) => [`## ${t(k.h)}`, '', ...(k.p || []).flatMap((p) => [t(p), '']), ...(k.ul || []).map((i) => `- ${t(i)}`), ''])); break;
      case 'bio': L.push(`## ${t(s.text)}`, '', ...(s.prose || []).flatMap((p) => [t(p), '']), ...(s.checks || []).map((k) => `- ${t(k)}`), '', `${s.names} — ${s.caption}`, ''); break;
      case 'statement': L.push(t(s.text), '', ...(s.prose || []).flatMap((p) => [t(p), '']), ...(s.checks || []).map((k) => `- ${t(k)}`), ''); break;
      case 'friction': L.push(`## ${t(s.h2)}`, '', t(s.lead), '', ...s.pains.map((p) => `- ${t(p)}`), '', t(s.reveal.h3), '', ...s.reveal.p.flatMap((p) => [t(p), '']), t(s.reveal.cost), ''); break;
      case 'founders': L.push(`## ${t(s.h2)}`, '', ...s.text.flatMap((p) => [t(p), '']), ...(s.checks || []).map((k) => `- ${t(k)}`), ''); break;
      case 'partner': L.push(`## ${t(s.h)}`, '', t(s.p), '', `[${s.label}](${abs(url(s.to, lang))})`, ''); break;
      case 'hub': L.push(`## ${t(s.h2)}`, '', t(s.lead), '', ...s.items.flatMap((k) => [`### ${t(k.title)}`, t(k.desc), '']), ''); break;
      case 'services': L.push(`## ${t(s.h2)}`, '', t(s.lead), '', ...s.cards.flatMap((k) => [`### ${t(k.title)}`, t(k.desc), ...(k.items || []).map((i) => `- ${i.b ? t(i.b) + ' — ' : ''}${t(i.t)}`), '']), ''); break;
      case 'stats': L.push(s.h2 ? `## ${t(s.h2)}` : '', '', ...s.items.map((i) => `- **${i.n}** ${t(i.h)}: ${t(i.p)}`), ''); break;
      case 'work': L.push(`## ${t(s.h2)}`, '', ...s.items.map((i) => `- ${i.title}${i.result ? ' — ' + i.result : ''}`), '', ...(s.more ? [`**${t(s.more.label)}:**`, ...s.more.items.map((i) => `- ${i.name} — ${i.what}`), ...(s.more.end ? [`- ${s.more.end}`] : []), ''] : [])); break;
      case 'fit': L.push(`## ${t(s.h2)}`, '', `### ${t(s.yes.h)}`, ...s.yes.items.map((i) => `- ${t(i)}`), '', `### ${t(s.no.h)}`, ...s.no.items.map((i) => `- ${t(i)}`), ''); break;
      case 'deliverables': L.push(`## ${t(s.h2)}`, '', ...(s.lead ? [t(s.lead), ''] : []), ...s.items.map((i) => `- **${t(i.h)}** — ${t(i.p)}`), '', ...(s.tech ? [`**${t(s.tech.label)}:** ${s.tech.items.map((i) => i.name).join(', ')}`, ''] : [])); break;
      case 'process': L.push(`## ${t(s.h2)}`, '', ...s.steps.map((p, i) => `${i + 1}. **${t(p.h)}** — ${t(p.p)}`), ''); break;
      case 'compare': L.push(`## ${t(s.h2)}`, '', `### ${t(s.before.h)}`, ...s.before.items.map((i) => `- ${t(i)}`), '', `### ${t(s.after.h)}`, ...s.after.items.map((i) => `- ${t(i)}`), ''); break;
      case 'related': L.push(`## ${t(s.h2)}`, '', ...s.items.filter((k) => !isHidden(k)).map((k) => `- [${T.nav[k]}](${abs(url(k, lang))}): ${T.navSub[k]}`), ''); break;
      case 'cd-card': L.push(`## ${t(s.h2)}`, '', ...s.prose.map((p) => t(p)), ''); break;
      case 'casecard': L.push(`## ${t(s.h)}`, '', `- **${s.n}** ${t(s.nt)}`, `- [${t(s.h)}](${abs(url(s.to, lang))})`, ''); break;
      case 'cd-impact': L.push(...s.items.map((i) => `- **${i.n}** ${t(i.t)}${i.note ? ' ' + t(i.note) : ''}`), ''); break;
      case 'cd-cards': L.push(`## ${t(s.h2)}`, '', ...(s.sub ? [t(s.sub), ''] : []), ...s.groups.flatMap((g) => [`### ${t(g.h)}`, '', ...g.items.map((i) => `- **${t(i.h)}** ${t(i.p)}`), '']), ...(s.quote ? [`> ${t(s.quote.text)}`, `> — ${s.quote.name}${s.quote.role ? ', ' + s.quote.role : ''}`, ''] : []), ''); break;
      case 'cd-hero': L.push(`# ${t(s.h1)}`, ''); break;
      case 'cd-facts': L.push(...(s.impact || []).map((i) => `- **${i.n}** ${t(i.t)}${i.note ? ' ' + t(i.note) : ''}`), '', ...[].concat(s.lead).flatMap((x) => [t(x), '']), ...s.items.map((i) => `- ${t(i.b)} ${t(i.t)}`), ''); break;
      case 'cd-text': L.push(`## ${t(s.h2)}`, '', ...s.prose.map((p) => t(p) + '\n'), ...(s.steps || []).map((i, n) => `${n + 1}. **${t(i.h)}** — ${t(i.p)}`), ''); break;
      case 'cd-decisions': L.push(`## ${t(s.h2)}`, '', ...s.items.flatMap((i) => [`### ${t(i.h)}`, '', ...(i.summary ? [t(i.summary), ''] : []), ...(i.parts ? i.parts.flatMap((pt) => [`**${pt.h}**`, '', ...[].concat(pt.p).flatMap((x) => (typeof x === 'string' ? [t(x), ''] : [...x.list.map((y) => `- ${t(y)}`), ''])), ...(pt.cards || []).map((x) => `- ${t(typeof x === 'string' ? x : x.t)}`), '']) : [t(i.p), '']), ...(i.notes || []).map((n) => `- ${t(n.k)}: ${t(n.v)}`), '']), ''); break;
      case 'cd-test': L.push(`## ${t(s.h2)}`, '', ...(s.stats || []).map((x) => `- ${x.h}: ${x.vals.map((v) => `${v.k} ${v.v}`).join(', ')} (${x.d})`), ...(s.tables || []).flatMap((x) => x.rows).map((r) => `- ${r.join(' | ').replace(/\|(?=[^ ])/, ' — ')}`), '', ...s.reads.flatMap((i) => [`### ${t(i.h)}`, '', ...[].concat(i.p).flatMap((x) => [t(x), ''])]), ...(s.shipped ? [`### ${t(s.shipped.h)}`, '', ...s.shipped.list.map((x) => `- ${t(x)}`), ''] : []), ''); break;
      case 'casestudy': L.push(`## ${t(s.h2)}`, '', ...(s.client ? [t(s.client), ''] : []), ...s.results.map((i) => `- **${i.n}** ${t(i.t)}`), '', `### ${t(s.problem.h)}`, '', t(s.problem.lead), '', ...s.problem.items.map((i) => `- ${t(i)}`), '', `### ${t(s.did.h)}`, '', ...s.did.steps.map((p, i) => `${i + 1}. **${t(p.h)}** — ${t(p.p)}`), '', `> ${t(s.quote.text)}`, `> — ${s.quote.by}`, '', t(s.note), ''); break;
      case 'awards': L.push(`## ${t(s.h2)}`, '', ...s.items.map((i) => `- **${i.name}**, ${i.cat} (${i.status}) — ${i.project}${i.kind ? ` (${i.kind})` : ''}`), ''); break;
      case 'proof': L.push(...s.items.map((i) => `- **${i.n}** ${t(i.t)}`), ''); break;
      case 'people': L.push(`## ${t(s.h2)}`, '', ...s.items.map((p) => `- **${p.name}** (${p.role}) — ${t(p.text)}`), ''); break;
      case 'facts': L.push(`## ${t(s.h2)}`, '', ...s.items.map((i) => `- **${t(i.k)}**: ${t(i.v)}`), ''); break;
      case 'article': L.push(...(c.post.summary || []).map((i) => `- ${t(i)}`), '', ...c.post.body.flatMap((b) => b.h2 ? [`## ${t(b.h2)}`, ''] : b.h3 ? [`### ${t(b.h3)}`, ''] : b.p ? [t(b.p), ''] : b.ul ? [...b.ul.map((i) => `- ${t(i)}`), ''] : b.ol ? [...b.ol.map((i, n) => `${n + 1}. ${t(i)}`), ''] : b.check ? [...b.check.map((i) => `- [ ] ${t(i)}`), ''] : b.table ? [`| ${b.table.head.map(t).join(' | ')} |`, `|${b.table.head.map(() => ' --- |').join('')}`, ...b.table.rows.map((r) => `| ${r.map(t).join(' | ')} |`), ''] : b.lines ? [b.lines.map(t).join('  \n'), ''] : b.quote ? [`> ${t(b.quote)}`, ...(b.cite ? ['>', `> — ${t(b.cite)}`] : []), ''] : b.callout ? [`> ${b.icon && !CDICO[b.icon] ? b.icon + ' ' : ''}${t(b.callout)}`, ''] : b.img ? [`![${b.alt || ''}](${abs(`/assets/img/${b.img}`)})`, ''] : b.box ? [`**${b.box.h}**`, '', ...b.box.items.map((i) => `- ${t(i)}`), '', ...(b.box.p ? [t(b.box.p), ''] : [])] : b.cta ? [`${t(b.cta)} [${b.label}](${abs(contactUrl(c, b.need))})`, ''] : b.stats ? [...b.stats.map((k) => `- **${k.n}** ${t(k.t)}`), ''] : b.compare ? [...b.compare.map((k) => `![${k.label} : ${k.alt || ''}](${abs(`/assets/img/${k.img}`)})`), ''] : [])); break;
      case 'posts-list': L.push(...RES[lang].filter((p) => !c.activeTab || p.cat === c.activeTab).map((p) => `- [${p.title}](${abs(p.href)}) — ${p.description}`), ''); break;
      case 'contact': L.push(t(s.lead), '', ...s.points.map((p) => `- ${t(p)}`), '', `${s.labels.phone}: ${CFG.phone}`, `${cityQc(lang)}, Canada · Vancouver, Canada`, ''); break;
      case 'profile-hero': L.push(t(s.role), '', t(s.lead), '', ...s.glance.map((g) => `- ${g.k}: ${g.v}`), ''); break;
      case 'cases': L.push(`## ${t(s.label)} — ${t(s.h2)}`, '', t(s.lead), '', ...s.items.flatMap((k) => [`### ${t(k.h3)}`, ...k.paras.map(t), ...k.nums.map((n) => `- **${n.n}** ${n.t}`), `${c.T.myRole}: ${t(k.role)}`, '']), ''); break;
      case 'result-cards': L.push(`## ${t(s.label)}`, '', ...s.items.flatMap((k) => [`### ${k.h3}`, t(k.p), ...k.roles.map((r) => `- ${r}`), '']), ''); break;
      case 'portfolio': L.push(`## ${t(s.label)} — ${t(s.h2)}`, '', t(s.lead), '', ...s.skills.map((k) => `- ${k}`), ...s.proof.map((i) => `- **${i.n}** ${i.t}`), '', ...(s.items || []).map((k) => `- ${k.title} — ${k.result}`), ''); break;
      case 'more-skills': L.push(`## ${t(s.h2)}`, '', t(s.lead), '', ...s.items.filter((k) => !isHidden(k)).map((k) => `- [${T.nav[k]}](${abs(url(k, lang))}) — ${T.navSub[k]}`), ''); break;
      case 'portfolio-grid': L.push(`## ${t(s.h2)}`, '', ...s.items.map((k) => `- ${k.title} — ${k.result}`), ''); break;
      case 'contact-links': L.push(`## ${t(s.h2)}`, '', `${s.p} ${CFG.phone}`, ''); break;
      case 'testimonials': L.push(`## ${t(s.h2)}`, '', ...s.items.map((x) => `> ${x.text}\n> — ${x.name}${x.role ? ', ' + x.role : ''} (${x.date})`), ''); break;
      case 'feature-band': L.push(`## ${t(s.text)}`, '', ...(s.prose || []).flatMap((p) => [t(p), '']), ...(s.tracks || []).map((x) => `- ${x.who}: ${t(x.h)}${x.p ? ' (' + t(x.p) + ')' : ''}`), ...(s.together ? ['', t(s.together)] : []), ''); break;
      case 'price-calc': L.push(`## ${t(s.h2)}`, '', ...(s.lead ? [t(s.lead), ''] : []), `| ${s.labels.role} | ${s.hours.map((h) => `${h} h${s.labels.perWeek}`).join(' | ')} |`, `|${['', ...s.hours].map(() => ' --- |').join('')}`, ...s.roles.map((r) => `| ${r.label} (${money(r.rate, s, lang)}${s.labels.perHour}) | ${s.hours.map((h) => money(calcMonthly(s, r, h), s, lang) + s.labels.perMonth).join(' | ')} |`), '', ...(s.note ? [t(s.note), ''] : []), ...(s.estimate ? [t(s.estimate), ''] : []), ...(s.callouts || []).flatMap((x) => [`### ${t(x.h)}`, '', t(x.p), ''])); break;
      case 'price-tabs': L.push(`## ${t(s.h2)}`, '', ...s.tabs.flatMap((x) => [`### ${t(x.title)}`, '', `${x.fromLabel || s.fromLabel} ${x.from}${x.unit ? ' ' + x.unit : ''}`, '', ...(x.lead ? [t(x.lead), ''] : []), ...(x.plans || []).flatMap((p) => [`- **${t(p.h)}** — ${p.price}${p.p ? ': ' + t(p.p) : ''}`]), ...(x.items || []).map((i) => `- ${t(i)}`), '', ...(x.note ? [t(x.note), ''] : [])])); break;
      case 'cta-final': L.push(`## ${t(s.h2)}`, '', t(s.p), ''); break;
      case 'faq': if (page.faq?.length) L.push(`## ${t(s.h2 || T.faqTitle)}`, '', ...page.faq.flatMap((f) => [`### ${t(f.q)}`, '', ...f.a.flatMap((p) => [t(p), ''])])); break;
    }
  }
  return L.filter((x) => x !== undefined).join('\n').replace(/\n{3,}/g, '\n\n') + '\n';
}

/* ----------------------------- page assembly ------------------------------ */
/* default light/dark sheet per section type (override with "theme" in the JSON) */
const THEME = {
  'hero-home': 'dark', 'page-hero': 'dark', 'cta-final': 'dark',
  friction: 'light', founders: 'dark', services: 'light', stats: 'dark', work: 'light', fit: 'dark', slot: 'light', testimonials: 'light', faq: 'light',
  statement: 'light', deliverables: 'dark', process: 'light', compare: 'dark', proof: 'light', awards: 'light', casestudy: 'dark', casecard: 'dark', hub: 'light', partner: 'dark', related: 'light', bio: 'light', legal: 'light', people: 'dark', facts: 'light',
  'cd-hero': 'dark', 'cd-facts': 'light', 'cd-impact': 'light', 'cd-cards': 'light', 'cd-gallery': 'dark', 'cd-personas': 'dark', 'cd-storymap': 'dark', 'cd-text': 'light', 'cd-card': 'dark', 'cd-image': 'light', 'cd-decisions': 'dark', 'cd-test': 'light', 'posts-list': 'light', article: 'light', 'profile-hero': 'dark', cases: 'light', 'result-cards': 'dark', portfolio: 'light', 'contact-links': 'dark', contact: 'light', 'rich-text': 'light',
};
const ASSET_HASH = {};
const PAGES_OUT = []; // for sitemap + llms
const REDIRECTS = []; // moved addresses -> new page, written as host 301 rules
/* hreflang set for a page: only when it exists in BOTH languages (EN↔FR from the route table); x-default = the English version */
const hreflangs = (altUrls) => (LANGS.every((l) => altUrls[l]) ? [...LANGS.map((l) => ({ l, href: abs(altUrls[l]) })), { l: 'x-default', href: abs(altUrls.en) }] : []);

function buildPage({ lang, key, page, post, tab }) {
  const T = TR[lang];
  const selfUrl = tab ? tab.urls[lang] : key === 'post' ? url('post:' + post.key, lang) : url(key, lang);
  const canonical = abs(selfUrl);
  const altUrls = {};
  for (const l of LANGS) {
    if (key === 'post') { const s = CURRENT_POST_SLUGS[post.key]; altUrls[l] = s?.[l] ? url('post:' + post.key, l) : null; }
    else altUrls[l] = tab ? tab.urls[l] : url(key, l);
  }
  const alternates = hreflangs(altUrls).map((a) => ({ hreflang: a.l, href: a.href }));

  /* breadcrumbs */
  const crumbs = [{ name: T.nav.home, url: url('home', lang) }];
  const resCrumbs = !isHidden('actualites') && (key === 'post' || CASE_KEYS.includes(key)); // Home > Blog > Type > Page (the address skips /blog/: /fr/conseils/…; the type links to the blog pre-filtered on it)
  if (SERVICE_KEYS.includes(key) || (CASE_KEYS.includes(key) && !resCrumbs)) crumbs.push({ name: T.nav.services, url: url('services', lang) }); // Home > Services > Service
  if (['charles-erick', 'jean-francois', 'cebg', 'nouveau-nom'].includes(key)) crumbs.push({ name: T.nav['a-propos'], url: url('a-propos', lang) });
  if (key === 'cas-saas' && !resCrumbs) crumbs.push({ name: T.nav['design-produit'], url: url('design-produit', lang) });
  if (key === 'post' || resCrumbs) { const cat = resCrumbs && RES_CATS[lang]?.find((k) => k.key === (key === 'post' ? post.category || 'insights' : 'case-studies')); crumbs.push({ name: T.nav.actualites, url: url('actualites', lang) }); if (cat) crumbs.push({ name: cat.label, url: catUrl(cat, lang) }); }
  if (key !== 'home') crumbs.push({ name: key === 'post' ? post.title : T.nav[key], url: tab ? url(key, lang) : selfUrl });
  if (tab) crumbs.push({ name: tab.label, url: selfUrl });

  const ctx = { lang, T, key, page, post, crumbs, altUrls, selfUrl, activeTab: tab?.id };
  let prevTheme = null;
  const body = page.sections.map((s, i) => {
    if (s.off) return ''; // kept in the content file for later, not published
    if (!R[s.type]) throw new Error('No renderer for ' + s.type + ' in ' + key);
    const html = R[s.type](s, ctx);
    if (!html) return '';
    if (s.type === 'role-nav') return html;
    const th = s.theme || THEME[s.type] || 'light';
    const cls = `theme theme--${th}${prevTheme === null ? ' theme--first' : ''}${prevTheme === th ? ' theme--join' : ''}`;
    prevTheme = th;
    return `<div class="${cls}">${html}</div>`;
  }).join('\n');

  /* JSON-LD graph */
  const graph = [...orgNodes(lang, T)];
  const pageId = canonical + '#webpage';
  const webpage = {
    '@type': key === 'post' ? 'WebPage' : key === 'contact' ? 'ContactPage' : ['cebg', 'charles-erick', 'jean-francois'].includes(key) ? 'ProfilePage' : key === 'a-propos' ? 'AboutPage' : ['actualites', 'realisations', 'services'].includes(key) ? 'CollectionPage' : 'WebPage',
    '@id': pageId, url: canonical, name: page.meta.title, description: page.meta.description, inLanguage: lang, isPartOf: { '@id': abs('/#website') }, about: { '@id': abs('/#organization') },
    datePublished: page.published || CFG.published, dateModified: page.updated || BUILD_DATE, breadcrumb: { '@id': canonical + '#breadcrumb' },
    primaryImageOfPage: { '@type': 'ImageObject', url: abs('/assets/img/' + (page.image || `og-card-${lang}.jpg`)) },
  };
  if (page.speakable !== false) webpage.speakable = { '@type': 'SpeakableSpecification', cssSelector: ['h1', '.lead', '.brief li'] };
  if (key === 'cebg') { const pn = graph.find((n) => n['@id'] === abs('/#charles-erick')); if (pn) { pn.jobTitle = page.personJobTitle || pn.jobTitle; pn.url = canonical; pn.telephone = CFG.phone; pn.image = abs('/assets/img/portfolio/portrait-charles-erick.jpg'); } webpage.mainEntity = { '@id': abs('/#charles-erick') }; }
  graph.push(webpage);
  graph.push({ '@type': 'BreadcrumbList', '@id': canonical + '#breadcrumb', itemListElement: crumbs.map((b, i) => ({ '@type': 'ListItem', position: i + 1, name: b.name, item: abs(b.url) })) });
  if ((SERVICE_KEYS.includes(key) || key === 'marque-blanche') && page.service) {
    graph.push({
      '@type': 'Service', '@id': canonical + '#service', name: page.service.name, serviceType: page.service.type, description: page.meta.description, provider: { '@id': abs('/#organization') },
      areaServed: [{ '@type': 'Country', name: 'Canada' }, { '@type': 'Place', name: 'Worldwide' }], availableChannel: { '@type': 'ServiceChannel', serviceUrl: abs(url('contact', lang)) },
      audience: { '@type': 'BusinessAudience', audienceType: page.service.audience }, mainEntityOfPage: { '@id': pageId },
      // "from" price shown on the page: the same number in the schema (offers.price = the lowest price; unitText says per month / per audit)
      ...(page.service.offer ? { offers: { '@type': 'Offer', url: canonical, priceCurrency: page.service.offer.currency, price: page.service.offer.price, ...(page.service.offer.unit ? { priceSpecification: { '@type': 'UnitPriceSpecification', price: page.service.offer.price, priceCurrency: page.service.offer.currency, unitText: page.service.offer.unit } } : {}), availability: 'https://schema.org/InStock' } } : {}),
    });
  }
  if (key === 'charles-erick' || key === 'jean-francois') webpage.mainEntity = { '@id': abs('/#' + key) };
  if (key === 'post') {
    graph.push({ '@type': 'BlogPosting', '@id': canonical + '#article', headline: post.title, description: post.description, inLanguage: lang, datePublished: post.date, dateModified: post.modified || post.date, mainEntityOfPage: { '@id': pageId }, author: ['charles-erick', 'jean-francois'].includes(post.author) ? [{ '@id': abs('/#' + post.author) }] : [{ '@id': abs('/#charles-erick') }, { '@id': abs('/#jean-francois') }], publisher: { '@id': abs('/#organization') }, image: abs(`/assets/img/og-card-${lang}.jpg`), keywords: post.keywords, wordCount: post.body.map((b) => b.h2 || b.h3 || b.p || b.quote || b.callout || (b.lines || []).join(' ') || (b.ul || b.ol || b.check || []).join(' ') || (b.table ? [b.table.head, ...b.table.rows].flat().join(' ') : '')).join(' ').split(/\s+/).length });
  }
  if (page.article) graph.push({ '@type': 'Article', '@id': canonical + '#article', headline: plain(page.meta.h1), description: page.meta.description, inLanguage: lang, datePublished: page.published, dateModified: page.updated || BUILD_DATE, mainEntityOfPage: { '@id': pageId }, author: [{ '@id': abs('/#' + (page.author || 'jean-francois')) }], publisher: { '@id': abs('/#organization') }, image: abs('/assets/img/' + (page.image || page.ogImage || `og-card-${lang}.jpg`)), about: page.about || ['UX/UI design', 'Conversion rate optimization (CRO)', 'B2B SaaS'], isPartOf: { '@id': pageId } }); // author, image and topics come from the page when it sets them
  const bio = page.sections.find((s) => s.type === 'bio');
  if (bio) {
    const [iw, ih] = (IMG_CACHE[bio.img] ||= imgSize(bio.img));
    graph.push({ '@type': 'ImageObject', '@id': canonical + '#founders-photo', url: abs('/assets/img/' + bio.img), contentUrl: abs('/assets/img/' + bio.img), width: iw, height: ih, encodingFormat: 'image/jpeg', name: bio.imgName || bio.alt, caption: bio.alt, description: bio.alt, inLanguage: lang, about: [{ '@id': abs('/#charles-erick') }, { '@id': abs('/#jean-francois') }], copyrightHolder: { '@id': abs('/#organization') }, creditText: 'Viesigners' });
    const art = graph.find((x) => x['@type'] === 'Article'); if (art) art.image = [abs('/assets/img/' + (page.ogImage || `og-card-${lang}.jpg`)), { '@id': canonical + '#founders-photo' }];
  }
  if (page.faq?.length) graph.push({ '@type': 'FAQPage', '@id': canonical + '#faq', inLanguage: lang, mainEntity: page.faq.map((f) => ({ '@type': 'Question', name: plain(f.q), acceptedAnswer: { '@type': 'Answer', text: f.a.map(plain).join(' ') } })) });
  if (key === 'services') {
    const hub = page.sections.find((s) => s.type === 'hub');
    graph.push({ '@type': 'ItemList', '@id': canonical + '#list', name: plain(page.meta.h1), itemListElement: hub.items.filter((k) => !(k.to.startsWith('@') && isHidden(k.to.slice(1)))).map((k, n) => ({ '@type': 'ListItem', position: n + 1, item: { '@type': 'Service', name: plain(k.title), description: plain(k.desc), url: abs(url(k.to.slice(1), lang)), provider: { '@id': abs('/#organization') } } })) });
  }
  if (key === 'realisations') graph.push({ '@type': 'ItemList', '@id': canonical + '#list', itemListElement: page.sections.filter((s) => s.type === 'work').flatMap((s) => s.items).map((i, n) => ({ '@type': 'ListItem', position: n + 1, item: { '@type': 'CreativeWork', name: i.title, description: i.result || i.alt, image: abs('/assets/img/work/' + i.img), creator: { '@id': abs('/#organization') } } })) });

  const jsonld = { '@context': 'https://schema.org', '@graph': graph };
  const html = `${head({ lang, T, page, canonical, alternates, jsonld, type: key === 'post' || page.article ? 'article' : 'website', image: page.ogImage, post, hidden: isHidden(key) || !!page.noindex })}
<body class="${key === 'home' ? 'home' : ''}">
${SPRITE}
<div class="page-bg" aria-hidden="true"></div>
${header(ctx)}
<main id="main" tabindex="-1">
${body}
</main>
${footer(ctx)}
${cookieBanner(ctx)}
<script src="${BASE}/assets/js/site.js?v=${ASSET_HASH.js}" defer></script>
</body>
</html>
`;
  const out = path.join(DIST, selfUrl.slice(BASE.length)); // files live at the site root; BASE is only the public URL prefix
  write(path.join(out, 'index.html'), html);
  write(path.join(out, 'index.md'), toMd(page, ctx));
  PAGES_OUT.push({ hidden: isHidden(key) || !!page.noindex, lang, key, selfUrl, altUrls, title: page.meta.title, description: page.meta.description, md: toMd(page, ctx), nav: key === 'post' ? 'post' : key });
}

/* ----------------------------- internal tools ----------------------------- */
/* src/tools/** is published as-is at /tools/ (sales, marketing… HTML tools reachable from anywhere).
   Never indexed: every HTML file gets a robots noindex tag (injected if missing), nothing is linked from the site,
   nothing goes in the sitemap or llms.txt, and robots.txt does NOT name the folder (a Disallow would advertise it
   and stop crawlers from reading the noindex). /tools/ itself is an index generated from the files' <title>s
   unless src/tools/index.html exists. Note: the repository is public, so this is unlisted, not private. */
const TOOLS_ROBOTS = '<meta name="robots" content="noindex, nofollow, noarchive, nosnippet">';
function buildTools() {
  const src = path.join(SRC, 'tools');
  if (!fs.existsSync(src)) return 0;
  const out = path.join(DIST, 'tools');
  copyDir(src, out);
  const pages = [];
  const walk = (dir) => { for (const f of fs.readdirSync(dir, { withFileTypes: true })) { const p = path.join(dir, f.name); if (f.isDirectory()) walk(p); else if (f.name.endsWith('.html')) pages.push(p); } };
  walk(out);
  const list = [];
  for (const p of pages) {
    let h = fs.readFileSync(p, 'utf8');
    h = /<meta\s+name=["']robots["'][^>]*>/i.test(h) ? h.replace(/<meta\s+name=["']robots["'][^>]*>/gi, TOOLS_ROBOTS) : h.replace(/<head([^>]*)>/i, `<head$1>${TOOLS_ROBOTS}`);
    fs.writeFileSync(p, h);
    const rel = path.relative(out, p).split(path.sep).join('/');
    if (rel === 'index.html') continue;
    const title = (h.match(/<title>([^<]*)<\/title>/i) || [])[1] || rel;
    const desc = (h.match(/<meta\s+name=["']description["']\s+content=["']([^"']*)["']/i) || [])[1] || '';
    list.push({ href: `${BASE}/tools/${rel.replace(/(^|\/)index\.html$/, '$1')}`, title, desc });
  }
  if (!fs.existsSync(path.join(src, 'index.html'))) {
    list.sort((a, b) => a.title.localeCompare(b.title, 'fr'));
    write(path.join(out, 'index.html'), `<!doctype html><html lang="fr"><head><meta charset="utf-8">${TOOLS_ROBOTS}<meta name="viewport" content="width=device-width, initial-scale=1"><title>Outils | Viesigners</title><link rel="stylesheet" href="${BASE}/assets/css/fonts.css">
<link rel="icon" href="${BASE}/assets/img/favicon.png">
<style>*{box-sizing:border-box}body{margin:0;min-height:100dvh;background:#101421;color:#fff;font:16px/1.55 Geist,system-ui,sans-serif;-webkit-font-smoothing:antialiased}main{max-width:860px;margin:0 auto;padding:22px 16px 64px}header img{width:118px;height:auto;display:block;margin-bottom:48px}
.label{display:inline-flex;align-items:center;gap:.6rem;font:500 .75rem/1.3 "Geist Mono",monospace;letter-spacing:.04em;text-transform:uppercase}.label::before{content:"";width:.42rem;height:.42rem;border-radius:50%;background:#ff488b}
h1{font:300 clamp(2.3rem,1rem + 4.4vw,3.9rem)/1.04 "Hanken Grotesk",sans-serif;letter-spacing:-.028em;margin:16px 0 14px}h1 em{font-style:normal;background:linear-gradient(90deg,#ff488b,#e33adb);-webkit-background-clip:text;background-clip:text;color:transparent}p.lead{color:rgba(219,229,237,.78);margin:0 0 2.2rem;font-size:1.15rem}
ul{list-style:none;margin:0;padding:0;display:grid;gap:12px}li a{display:block;padding:20px 22px;background:rgba(255,255,255,.05);border-radius:15px;color:inherit;text-decoration:none;transition:background .3s}li a:hover{background:rgba(255,255,255,.09)}strong{display:block;font:400 1.4rem/1.2 "Hanken Grotesk",sans-serif;letter-spacing:-.018em;margin-bottom:4px}span{color:rgba(219,229,237,.7);font-size:.95rem}code{font:.85rem "Geist Mono",monospace}:focus-visible{outline:3px solid #ff488b;outline-offset:3px;border-radius:4px}</style></head>
<body><main><header><a href="${BASE}/" aria-label="Viesigners"><img src="${BASE}/assets/img/logo-viesigners.png" alt="Viesigners" width="320" height="62"></a></header><p class="label">Outils internes</p><h1>Outils <em>Viesigners</em></h1><p class="lead">Ventes, marketing et opérations. Section non indexée, non liée au site.</p>
<ul>${list.map((t) => `<li><a href="${esc(t.href)}"><strong>${esc(t.title)}</strong>${t.desc ? `<span>${esc(t.desc)}</span>` : `<span><code>${esc(t.href)}</code></span>`}</a></li>`).join('')}</ul></main></body></html>\n`);
  }
  return list.length;
}

/* ----------------------------- driver ------------------------------------- */
const TR = {};
function build() {
  fs.rmSync(DIST, { recursive: true, force: true, maxRetries: 5, retryDelay: 150 }); // Windows can briefly lock files in dist/ (ENOTEMPTY/EBUSY): retry instead of crashing the dev server
  mkdir(DIST);
  copyDir(path.join(SRC, 'assets'), path.join(DIST, 'assets'));
  const fontsCss = fs.readFileSync(path.join(SRC, 'assets/css/fonts.css'), 'utf8');
  for (const f of fs.readdirSync(path.join(DIST, 'assets/fonts'))) if (!fontsCss.includes(f)) fs.unlinkSync(path.join(DIST, 'assets/fonts', f)); // drop unused fonts from the build output
  ASSET_HASH.css = hash(path.join(SRC, 'assets/css/site.css'));
  ASSET_HASH.fonts = hash(path.join(SRC, 'assets/css/fonts.css'));
  ASSET_HASH.js = hash(path.join(SRC, 'assets/js/site.js'));
  PAGES_OUT.length = 0;
  REDIRECTS.length = 0;

  /* load content */
  CURRENT_POST_SLUGS = {}; POST_CATS = {};
  for (const l of LANGS) {
    TR[l] = rd(path.join(SRC, 'content', l, '_site.json'));
    POSTS[l] = [];
    const dir = path.join(SRC, 'content', l, 'posts');
    if (fs.existsSync(dir)) for (const f of fs.readdirSync(dir).filter((x) => x.endsWith('.json'))) {
      const p = rd(path.join(dir, f)); POSTS[l].push(p);
      (CURRENT_POST_SLUGS[p.key] ||= {})[l] = p.slug; POST_CATS[p.key] = p.category || 'insights';
    }
  }
  const pages = {};
  for (const l of LANGS) for (const k of Object.keys(ROUTES)) pages[`${l}:${k}`] = rd(path.join(SRC, 'content', l, `${k}.json`));
  for (const l of LANGS) RES_CATS[l] = pages[`${l}:actualites`].sections.find((s) => s.type === 'posts-list').categories || [];
  for (const l of LANGS) {
    RES[l] = [
      ...POSTS[l].map((p) => ({ cat: p.category || 'insights', tag: p.tag, title: p.title, description: p.description, date: p.date, read: p.read, href: url('post:' + p.key, l) })),
      ...CASE_KEYS.filter((k) => !pages[`${l}:${k}`].meta.unlisted).map((k) => { const pg = pages[`${l}:${k}`]; return { cat: 'case-studies', tag: pg.sections[0].tag, title: plain(pg.sections[0].h1 || pg.meta.h1), /* the card shows the page's own headline */ description: pg.meta.description, date: pg.published, href: url(k, l) }; }),
    ].sort((a, b) => (b.date || '').localeCompare(a.date || ''));
  }
  PROFILE_FIRST = Object.fromEntries(LANGS.map((l) => [l, pages[`${l}:cebg`].sections.find((s) => s.type === 'role-nav')?.items[0]?.path]));

  for (const l of LANGS) {
    for (const k of Object.keys(ROUTES)) {
      const page = pages[`${l}:${k}`], nav = page.sections.find((s) => s.type === 'role-nav');
      if (!nav) {
        buildPage({ lang: l, key: k, page });
        // blog: one indexable page per category that has items (FAQ stays on the main page)
        if (k === 'actualites') RES_CATS[l].forEach((cat, i) => {
          if (!RES[l].some((p) => p.cat === cat.key)) return;
          const urls = Object.fromEntries(LANGS.map((x) => [x, catUrl(RES_CATS[x][i], x)]));
          const sections = page.sections.filter((s) => s.type !== 'faq'); // same hero on every filter page: only the list and its subtitle change
          buildPage({ lang: l, key: k, page: { ...page, meta: { ...page.meta, title: cat.title, description: cat.description, h1: cat.label }, sections, faq: [] }, tab: { id: cat.key, index: i, label: cat.label, urls } });
        });
        continue;
      }
      nav.items.forEach((item, i) => {
        // keep shared sections (profile, testimonials, contact); show only this tab's role; FAQ lives on the first tab only
        const sections = page.sections.filter((s) => (!sectionRole(s) || sectionRole(s) === item.id) && (i === 0 || s.type !== 'faq'));
        const meta = item.title ? { ...page.meta, title: item.title, description: item.description } : page.meta;
        const urls = Object.fromEntries(LANGS.map((x) => { const it = pages[`${x}:${k}`].sections.find((s) => s.type === 'role-nav').items[i]; return [x, tabUrl(it, i, x)]; }));
        buildPage({ lang: l, key: k, page: { ...page, meta, sections, faq: i === 0 ? page.faq : [], ogImage: item.ogImage || page.meta.ogImage, ogAlt: meta.title }, tab: { id: item.id, index: i, label: item.label, urls } });
      });
      // the bare profile URL is not a page of its own: it forwards to the first tab (keeps older links and the About page working)
      const first = tabUrl(nav.items[0], 0, l);
      REDIRECTS.push({ from: profileBase(l), to: first });
      write(path.join(DIST, profileBase(l).slice(BASE.length), 'index.html'), `<!doctype html>
<html lang="${l}"><head><meta charset="utf-8"><meta name="robots" content="noindex"><link rel="canonical" href="${abs(first)}"><meta http-equiv="refresh" content="0; url=${first}"><title>${esc(page.meta.h1 || '')}</title></head>
<body><script>location.replace(${JSON.stringify(first)} + location.hash)</script><p><a href="${first}">${esc(nav.items[0].label)}</a></p></body></html>
`);
    }
    for (const m of MOVED) {
      if (!m.post && RES_CATS[l].some((cat) => cat.slug === m.from[l] && RES[l].some((p) => p.cat === cat.key))) continue;
      const to = m.post ? url('post:' + m.post, l) : url(m.to, l);
      REDIRECTS.push({ from: `${BASE}/${l}/${m.from[l]}/${m.post ? CURRENT_POST_SLUGS[m.post][l] + '/' : ''}`, to });
      write(path.join(DIST, l, m.from[l], m.post ? CURRENT_POST_SLUGS[m.post][l] : '', 'index.html'), `<!doctype html>
<html lang="${l}"><head><meta charset="utf-8"><meta name="robots" content="noindex"><link rel="canonical" href="${abs(to)}"><meta http-equiv="refresh" content="0; url=${to}"><title>Viesigners</title></head>
<body><script>location.replace(${JSON.stringify(to)} + location.hash)</script><p><a href="${to}">${to}</a></p></body></html>
`);
    }
    for (const p of POSTS[l]) {
      const T = TR[l];
      buildPage({
        lang: l, key: 'post', post: p,
        page: {
          meta: { title: p.metaTitle || `${p.title} | Viesigners`, description: p.description, h1: p.title }, updated: p.modified || p.date, published: p.date, faq: p.faq, speakable: true,
          sections: [
            { type: 'page-hero', tag: p.tag, h1: p.h1 || p.title, /* h1 may carry *accent* markup; title stays plain for meta, cards and schema */ lead: p.lead || p.description, ctas: [], brief: p.brief, briefCta: p.briefCta },
            { type: 'article' },
            { type: 'faq', h2: T.faqTitle },
            { type: 'cta-final', ...T.postCta, ...(p.cta || {}) }, // an article can bring its own closing call to action
          ],
        },
      });
    }
  }

  /* root "/": a permanent 301 to /en/ belongs to the host (rules below, or a redirect rule in front of GitHub Pages).
     This file is only what a host without redirects serves: no JS, no meta refresh, never indexed, canonical = /en/. */
  write(path.join(DIST, 'index.html'), `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Viesigners</title>
<link rel="canonical" href="${abs('/en/')}">
<meta name="robots" content="noindex, follow">
<link rel="icon" href="${BASE}/assets/img/favicon.png">
<style>html{background:#101421;color:#fff;font-family:system-ui,sans-serif}body{margin:0;min-height:100dvh;display:grid;place-items:center}a{color:#ff488b;margin:0 .75rem}p{text-align:center}</style>
</head><body><p><a href="${BASE}/en/" hreflang="en" lang="en">Viesigners — English</a><a href="${BASE}/fr/" hreflang="fr" lang="fr">Viesigners — Français</a></p></body></html>`);

  /* 404 */
  write(path.join(DIST, '404.html'), `<!doctype html><html lang="fr"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>404 | Viesigners</title><meta name="robots" content="noindex"><link rel="stylesheet" href="${BASE}/assets/css/fonts.css"><link rel="stylesheet" href="${BASE}/assets/css/site.css"></head><body><div class="page-bg"></div><main class="chooser"><div><h1 class="display">404.<br><em class="acc">Cette page a pris un détour.</em></h1><p class="lead" style="margin:0 auto 2rem">This page took a detour.</p><div class="opts"><a class="pill" href="${BASE}/fr/">Accueil</a><a class="pill pill--ghost" href="${BASE}/en/">Home</a></div></div></main></body></html>`);

  /* sitemap with hreflang alternates */
  const urls = PAGES_OUT.filter((x) => !x.hidden).map((p) => ({ loc: abs(p.selfUrl), alts: hreflangs(p.altUrls) })); // "/" is a redirect, not a page
  write(path.join(DIST, 'sitemap.xml'), `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9" xmlns:xhtml="http://www.w3.org/1999/xhtml">\n${urls.map((u) => `<url><loc>${u.loc}</loc><lastmod>${BUILD_DATE}</lastmod>${u.alts.map((a) => `<xhtml:link rel="alternate" hreflang="${a.l}" href="${a.href}"/>`).join('')}</url>`).join('\n')}\n</urlset>\n`);

  write(path.join(DIST, '.nojekyll'), ''); // GitHub Pages: serve files as-is
  const toolCount = buildTools(); // internal tools at /tools/ (noindex, unlinked)
  /* robots: everything open, AI crawlers explicitly welcome */
  const bots = ['GPTBot', 'OAI-SearchBot', 'ChatGPT-User', 'ClaudeBot', 'Claude-User', 'Claude-SearchBot', 'anthropic-ai', 'PerplexityBot', 'Perplexity-User', 'Google-Extended', 'Applebot-Extended', 'Bingbot', 'CCBot', 'cohere-ai', 'Meta-ExternalAgent', 'Amazonbot', 'DuckAssistBot', 'MistralAI-User'];
  if (NOINDEX) write(path.join(DIST, 'robots.txt'), `# staging build — do not index\nUser-agent: *\nDisallow: /\n`);
  else write(path.join(DIST, 'robots.txt'), `# Viesigners — all crawlers, including AI search and assistants, are welcome.\nUser-agent: *\nAllow: /\n\n${bots.map((b) => `User-agent: ${b}\nAllow: /\n`).join('\n')}\nSitemap: ${abs('/sitemap.xml')}\n# LLM-friendly summaries: ${abs('/llms.txt')} and ${abs('/llms-full.txt')}\n`);

  /* llms.txt + llms-full.txt */
  const llms = [`# Viesigners`, '', `> ${TR.fr.orgDescription}`, '', `> ${TR.en.orgDescription}`, ''];
  for (const l of LANGS) {
    llms.push(`## ${l === 'fr' ? 'Français' : 'English'}`, '');
    for (const p of PAGES_OUT.filter((x) => x.lang === l && !x.hidden)) llms.push(`- [${plain(p.title)}](${abs(p.selfUrl)}): ${p.description}`);
    llms.push('');
  }
  llms.push('## Contact', '', `- ${CFG.phone} — Québec, Canada · Vancouver, Canada`, `- ${abs('/fr/contact/')} · ${abs('/en/contact/')}`, '');
  write(path.join(DIST, 'llms.txt'), llms.join('\n'));
  write(path.join(DIST, 'llms-full.txt'), `# Viesigners — full content\n\n` + PAGES_OUT.filter((x) => !x.hidden).map((p) => `<!-- ${p.selfUrl} -->\n` + p.md).join('\n---\n\n'));

  /* hosting rules: "/" → /en/ and every moved address → its new page, as permanent 301s, for hosts that read them.
     GitHub Pages reads none of these: in front of it, Cloudflare applies redirects.csv (Bulk Redirects list). */
  const hostRedirects = [{ from: `${BASE}/`, to: `${BASE}/en/` }, ...REDIRECTS.filter((r, i, a) => r.from !== r.to && a.findIndex((x) => x.from === r.from) === i)];
  write(path.join(DIST, '_redirects'), hostRedirects.map((r) => `${r.from}  ${r.to}  301`).join('\n') + '\n'); // Cloudflare Pages / Netlify
  write(path.join(DIST, '.htaccess'), `# Apache: permanent redirects ("/" → English site, moved addresses → their new page)\n<IfModule mod_rewrite.c>\nRewriteEngine On\n${hostRedirects.map((r) => `RewriteRule ^${r.from.slice(1).replace(/[.]/g, '\\.')}$ ${r.to} [R=301,L]`).join('\n')}\n</IfModule>\n`);
  write(path.join(DIST, 'redirects.csv'), hostRedirects.map((r) => `${abs(r.from).replace(/^https?:\/\//, '')},${abs(r.to)},301`).join('\n') + '\n'); // Cloudflare → Bulk Redirects → import list
  /* hosting hints */
  write(path.join(DIST, '_headers'), `/assets/*\n  Cache-Control: public, max-age=31536000, immutable\n/*\n  X-Content-Type-Options: nosniff\n  Referrer-Policy: strict-origin-when-cross-origin\n/\n  Vary: Accept-Language\n  Cache-Control: no-store\n/tools/*\n  X-Robots-Tag: noindex, nofollow, noarchive\n  Cache-Control: no-store\n`);
  console.log(`✓ built ${PAGES_OUT.length} pages (${PAGES_OUT.filter((x) => x.hidden).length} hidden: noindex, unlinked) (${LANGS.join(' + ')}) + ${toolCount} tools → dist/  [${new Date().toLocaleTimeString()}]`);
}

build();

if (process.argv.includes('--serve')) {
  const mime = { '.html': 'text/html; charset=utf-8', '.css': 'text/css', '.js': 'text/javascript', '.json': 'application/json', '.png': 'image/png', '.jpg': 'image/jpeg', '.svg': 'image/svg+xml', '.woff2': 'font/woff2', '.xml': 'application/xml', '.txt': 'text/plain; charset=utf-8', '.md': 'text/markdown; charset=utf-8' };
  http.createServer((req, res) => {
    let p = decodeURIComponent(req.url.split('?')[0]);
    if (p === '/') { // same behaviour as the production rules: pick the language from Accept-Language (default: English)
      const al = String(req.headers['accept-language'] || '').toLowerCase().split(',').map((x) => x.trim().slice(0, 2));
      const lang = al.find((x) => x === 'fr' || x === 'en') || 'en';
      res.writeHead(302, { Location: `/${lang}/`, Vary: 'Accept-Language' }); return res.end();
    }
    let f = path.join(DIST, p);
    if (!f.startsWith(DIST)) { res.writeHead(403); return res.end(); }
    if (fs.existsSync(f) && fs.statSync(f).isDirectory()) f = path.join(f, 'index.html');
    if (!fs.existsSync(f)) { res.writeHead(404, { 'Content-Type': 'text/html; charset=utf-8' }); return res.end(fs.readFileSync(path.join(DIST, '404.html'))); }
    res.writeHead(200, { 'Content-Type': mime[path.extname(f)] || 'application/octet-stream' });
    fs.createReadStream(f).pipe(res);
  }).listen(4173, () => console.log('→ http://localhost:4173'));
  let t; fs.watch(SRC, { recursive: true }, () => { clearTimeout(t); t = setTimeout(() => { try { build(); } catch (e) { console.error(e.message); } }, 200); });
}
