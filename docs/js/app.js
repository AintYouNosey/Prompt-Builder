// Prompt Builder web app. Runs entirely in the browser; no network calls beyond this site's own files.
import { parseStylesCSV, toStylesCSV, parseWildcardText, categoryOf, displayName } from './csv.js';
import {
  splitTags, normTag, findWeights, applyWeights, assemble, blockFormat, detectConflicts,
  CHARACTER_FIELDS, formatCharacter, pickRandom, pickDifferentIndex,
} from './prompt.js';
import { parseTagsJSON, harvestTags, TagIndex } from './tags.js';
import { idbGet, idbSet, idbClear, loadPrefs, savePrefs, clearPrefs } from './store.js';

// ---------- State ----------
const DEFAULT_PREFS = {
  version: 1,
  seeded: false,
  enabledSources: {},
  favorites: [],
  recents: [],
  usage: {},
  collapsed: {},
  filters: { fav: false, recent: false, category: '', search: '' },
  selected: [],
  tab: 'styles',
  quality: '',
  qualityEnabled: true,
  character: { fields: {}, furry: false, enabled: true },
  characters: {},
  wildcards: { active: {}, linked: false },
  weights: {},
  chaos: { tags: [], n: 8 },
  manual: null,
  settings: { weightSyntax: 'invoke', dedupe: false, descriptions: true },
  tagMode: { similar: false, category: false, cat: '', weighted: false, brute: false },
  builderTarget: '',
  editorSource: '',
};

let prefs = loadPrefs(DEFAULT_PREFS);
let sources = [];        // [{ name, bundled, styles: [style] }]
let wildcards = {};      // name -> { pos: [], neg: [], bundled }
let importedTags = [];   // from tags.json
const tagIndex = new TagIndex();
const byKey = new Map(); // "source::name" -> style

const $ = (s, el = document) => el.querySelector(s);
const $$ = (s, el = document) => [...el.querySelectorAll(s)];
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const keyOf = (src, name) => `${src}::${name}`;
const persist = () => savePrefs(prefs);

// ---------- Data helpers ----------
function decorate(style, srcName) {
  style.src = srcName;
  style.key = keyOf(srcName, style.name);
  style.cat = categoryOf(style);
  return style;
}

function rebuildIndex() {
  byKey.clear();
  for (const src of sources) for (const s of src.styles) byKey.set(decorate(s, src.name).key, s);
  scheduleTagIndex();
}

let tagTimer = null;
function scheduleTagIndex() {
  clearTimeout(tagTimer);
  tagTimer = setTimeout(() => {
    const texts = [];
    for (const src of sources) for (const s of src.styles) texts.push(s.prompt, s.negative_prompt);
    for (const w of Object.values(wildcards)) texts.push(...w.pos, ...w.neg);
    const known = new Set(importedTags.map(t => t.name.toLowerCase()));
    tagIndex.setTags(importedTags.concat(harvestTags(texts).filter(t => !known.has(t.name))));
    renderTagInfo();
  }, 50);
}

const plain = s => ({ name: s.name, prompt: s.prompt, negative_prompt: s.negative_prompt, description: s.description || '', category: s.category || '' });

async function saveSources() {
  rebuildIndex();
  await idbSet('sources', sources.map(src => ({ name: src.name, bundled: !!src.bundled, styles: src.styles.map(plain) })));
}
async function saveWildcards() { scheduleTagIndex(); await idbSet('wildcards', wildcards); }

function getSource(name) { return sources.find(s => s.name === name); }
function isEnabled(name) { return prefs.enabledSources[name] !== false; }

function upsertSource(name, styles, { bundled = false } = {}) {
  let src = getSource(name);
  if (!src) { src = { name, bundled, styles: [] }; sources.push(src); }
  src.bundled = bundled;
  src.styles = styles.map(plain);
  return src;
}

function addWildcardFile(filename, lines, bundled = false) {
  const base = filename.replace(/\.txt$/i, '');
  const isNeg = /_negative$/i.test(base);
  const name = isNeg ? base.replace(/_negative$/i, '') : base;
  const w = wildcards[name] || (wildcards[name] = { pos: [], neg: [], bundled });
  w[isNeg ? 'neg' : 'pos'] = lines;
  if (!bundled) w.bundled = false;
  return name;
}

function renameKeys(mapFn) {
  const m = k => mapFn(k) ?? k;
  prefs.selected = [...new Set(prefs.selected.map(m))];
  prefs.favorites = [...new Set(prefs.favorites.map(m))];
  prefs.recents = [...new Set(prefs.recents.map(m))];
  const usage = {};
  for (const [k, v] of Object.entries(prefs.usage)) usage[m(k)] = (usage[m(k)] || 0) + v;
  prefs.usage = usage;
}

function dropKeys(pred) {
  prefs.selected = prefs.selected.filter(k => !pred(k));
  prefs.favorites = prefs.favorites.filter(k => !pred(k));
  prefs.recents = prefs.recents.filter(k => !pred(k));
  for (const k of Object.keys(prefs.usage)) if (pred(k)) delete prefs.usage[k];
}

// ---------- Bundled presets ----------
async function fetchText(path) {
  const r = await fetch(path, { cache: 'no-cache' });
  if (!r.ok) throw new Error(`${path}: HTTP ${r.status}`);
  return r.text();
}

async function loadBundled() {
  const manifest = JSON.parse(await fetchText('data/manifest.json'));
  for (const f of manifest.styles || []) {
    const { styles } = parseStylesCSV(await fetchText(`data/styles/${f}`));
    upsertSource(f, styles, { bundled: true });
  }
  const texts = await Promise.all((manifest.wildcards || []).map(f => fetchText(`data/wildcards/${f}`).then(t => [f, t])));
  for (const [f, t] of texts) addWildcardFile(f, parseWildcardText(t), true);
  if (!prefs.quality && manifest.quality_words) prefs.quality = manifest.quality_words;
}

// ---------- UI utilities ----------
function toast(msg, err = false) {
  const el = document.createElement('div');
  el.className = 'toast' + (err ? ' err' : '');
  el.textContent = msg;
  $('#toasts').append(el);
  setTimeout(() => el.remove(), err ? 5000 : 2200);
}

async function copyText(text, what = 'Copied') {
  if (!text) { toast('Nothing to copy'); return; }
  try {
    await navigator.clipboard.writeText(text);
  } catch {
    const ta = document.createElement('textarea');
    ta.value = text; ta.setAttribute('readonly', ''); ta.style.position = 'fixed'; ta.style.opacity = '0';
    document.body.append(ta); ta.select();
    const ok = document.execCommand('copy');
    ta.remove();
    if (!ok) { toast('Clipboard blocked by the browser; select the text and copy manually', true); return; }
  }
  toast(what);
}

function download(filename, text, type = 'text/plain') {
  const url = URL.createObjectURL(new Blob([text], { type: type + ';charset=utf-8' }));
  const a = document.createElement('a');
  a.href = url; a.download = filename; document.body.append(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

const stamp = () => new Date().toISOString().slice(0, 16).replace(/[-:]/g, '').replace('T', '-');

// Small promise-based dialog: text input, select, or plain confirm.
function ask({ title, text = '', input = null, options = null, ok = 'OK', danger = false }) {
  const dlg = $('#promptDialog');
  $('#pdTitle').textContent = title;
  $('#pdText').textContent = text;
  const inp = $('#pdInput'), sel = $('#pdSelect'), okBtn = $('#pdOk');
  inp.hidden = input === null; sel.hidden = !options;
  inp.value = input ?? '';
  if (options) sel.innerHTML = options.map(o => `<option value="${esc(o.value)}">${esc(o.label)}</option>`).join('');
  okBtn.textContent = ok;
  okBtn.classList.toggle('danger', danger);
  dlg.returnValue = '';
  return new Promise(resolve => {
    dlg.addEventListener('close', () => {
      if (dlg.returnValue !== 'ok') return resolve(null);
      resolve(input !== null ? inp.value.trim() : options ? sel.value : true);
    }, { once: true });
    dlg.showModal();
    if (input !== null) { inp.focus(); inp.select(); }
  });
}

let openMenuEl = null, menuOpenedAt = 0;
function openMenu(menu, x, y) {
  closeMenu();
  menuOpenedAt = performance.now();
  menu.hidden = false;
  const r = menu.getBoundingClientRect();
  menu.style.left = Math.max(6, Math.min(x, innerWidth - r.width - 6)) + 'px';
  menu.style.top = Math.max(6, Math.min(y, innerHeight - r.height - 6)) + 'px';
  openMenuEl = menu;
  menu.querySelector('button')?.focus({ preventScroll: true });
}
function closeMenu() { if (openMenuEl) { openMenuEl.hidden = true; openMenuEl = null; } }

// ---------- Visual card helpers ----------
const CAT_ICONS = {
  BASE: '⚙️', SCENE: '🏞️', ARCHETYPE: '🎭', STYLE: '🖌️', OUTFIT: '👗', POSE: '🧍', ATMOSPHERE: '🌫️', LIGHTING: '💡',
  RACE: '🧝', ACTIVITY: '🏃', THEME: '📜', ACCESSORY: '💍', MOOD: '🎵', BODY: '💪', CAMERA: '📷', EXPRESSION: '😊',
  EFFECTS: '✨', COMPANION: '🐾', HAIR: '💇', PROPS: '🗡️', ANIMAL: '🦊', ERA: '🏛️', PALETTE: '🎨', CHARACTER: '👤',
  REGIONAL: '🗺️', EYES: '👁️', FORMAT: '🖼️', QUALITY: '⭐', WEATHER: '🌦️', COLOR: '🎨', COLOUR: '🎨',
};
const COLOR_WORDS = {
  red: '#d9434b', crimson: '#a3162b', scarlet: '#e0302a', ruby: '#b3123a', orange: '#f08a2b', amber: '#f5b031', gold: '#d4a73a', golden: '#d9a83f',
  yellow: '#ecd34a', lime: '#9ed63f', green: '#3fae5a', emerald: '#1e9c69', jade: '#3aa37a', teal: '#1fa3a0', cyan: '#2ec4d6', turquoise: '#35c7b8',
  blue: '#3a6fdc', azure: '#3f9be0', cobalt: '#2449b8', navy: '#22356e', indigo: '#4b3fb0', purple: '#8a4fd0', violet: '#8f5be8', lavender: '#b39ae8',
  magenta: '#d43fb0', pink: '#ee7fb4', rose: '#e0607e', pastel: '#f2c6de', brown: '#7a5233', sepia: '#9b7650', beige: '#cdb892', cream: '#e8dcbc',
  white: '#e8e8ee', silver: '#b8bcc8', grey: '#7c808c', gray: '#7c808c', black: '#1a1a1f', neon: '#39ff88', sunset: '#f2784b', copper: '#b8733a',
};
const COLOR_RX = new RegExp(`\\b(${Object.keys(COLOR_WORDS).join('|')})\\b`, 'g');

function hueOf(str) { let h = 0; for (const c of str) h = (h * 31 + c.charCodeAt(0)) >>> 0; return h % 360; }
function catColor(cat) { return `hsl(${hueOf(cat)} 55% 58%)`; }

function swatchFor(s) {
  const cols = [];
  for (const m of s.prompt.toLowerCase().matchAll(COLOR_RX)) {
    const c = COLOR_WORDS[m[1]];
    if (!cols.includes(c)) cols.push(c);
    if (cols.length === 3) break;
  }
  if (cols.length >= 2) return `linear-gradient(135deg, ${cols.join(', ')})`;
  if (cols.length === 1) return `linear-gradient(135deg, ${cols[0]}, #1d1f27)`;
  const h = hueOf(s.cat + s.name.length);
  const h0 = hueOf(s.cat);
  return `linear-gradient(135deg, hsl(${h0} 45% 34%), hsl(${(h0 + 30 + (h % 40)) % 360} 50% 20%))`;
}

// ---------- Styles view ----------
function visibleStyles({ ignoreCategory = false } = {}) {
  const q = prefs.filters.search.trim().toLowerCase();
  const favs = new Set(prefs.favorites);
  const rec = new Set(prefs.recents);
  const cat = ignoreCategory ? '' : prefs.filters.category;
  const out = [];
  for (const src of sources) {
    if (!isEnabled(src.name)) continue;
    for (const s of src.styles) {
      if (prefs.filters.fav && !favs.has(s.key)) continue;
      if (prefs.filters.recent && !rec.has(s.key)) continue;
      if (cat && s.cat !== cat) continue;
      if (q && !(s.name.toLowerCase().includes(q) || s.prompt.toLowerCase().includes(q) || (s.description || '').toLowerCase().includes(q))) continue;
      out.push(s);
    }
  }
  return out;
}

function sortCats(cats) {
  return cats.sort((a, b) => (a === 'BASE' ? -1 : b === 'BASE' ? 1 : a.localeCompare(b)));
}

function cardHTML(s, selSet, favSet) {
  const sel = selSet.has(s.key);
  const fav = favSet.has(s.key);
  const icon = CAT_ICONS[s.cat] || '◆';
  return `<div class="card${sel ? ' sel' : ''}" role="button" tabindex="0" aria-pressed="${sel}" data-key="${esc(s.key)}" title="${esc(s.name)}">
<div class="swatch" style="background:${swatchFor(s)}">${icon}<span class="badge-sel">✓</span></div>
<div class="tools"><button class="fav${fav ? ' on' : ''}" data-act="fav" aria-label="Favourite" title="Favourite">${fav ? '★' : '☆'}</button><button data-act="menu" aria-label="More actions" title="More">⋯</button></div>
<div class="body"><div class="name">${esc(displayName(s))}</div>
${s.description ? `<div class="desc">${esc(s.description)}</div>` : ''}
<div class="pp">${esc(s.prompt || '(negative only)')}</div>
<div class="meta">${s.negative_prompt ? '<span class="neg-flag" title="Has a negative prompt">− neg</span>' : ''}<span class="src">${esc(s.src)}</span></div></div></div>`;
}

function renderStyles() {
  const list = visibleStyles();
  const groups = new Map();
  for (const s of list) { if (!groups.has(s.cat)) groups.set(s.cat, []); groups.get(s.cat).push(s); }
  const selSet = new Set(prefs.selected);
  const favSet = new Set(prefs.favorites);
  let html = '';
  if (prefs.filters.recent) {
    const order = new Map(prefs.recents.map((k, i) => [k, i]));
    for (const arr of groups.values()) arr.sort((a, b) => order.get(a.key) - order.get(b.key));
  }
  for (const cat of sortCats([...groups.keys()])) {
    const arr = groups.get(cat);
    const collapsed = !!prefs.collapsed[cat] && !prefs.filters.search;
    html += `<section class="group"><button class="group-h" data-cat="${esc(cat)}" aria-expanded="${!collapsed}"><span class="caret">${collapsed ? '▶' : '▼'}</span><span class="dot" style="background:${catColor(cat)}"></span>${esc(cat)} <span class="n">${arr.length}</span></button>`;
    if (!collapsed) html += `<div class="grid">${arr.map(s => cardHTML(s, selSet, favSet)).join('')}</div>`;
    html += '</section>';
  }
  const enabledCount = sources.filter(s => isEnabled(s.name)).length;
  if (!list.length) {
    html = `<div class="empty">${!sources.length ? 'No styles loaded. Import a CSV with ⋮ Data → Import, or drop a file here.'
      : !enabledCount ? 'All sources are switched off. Turn one on in the sidebar.'
        : 'No styles match the current filters.'}</div>`;
  }
  const box = $('#styleGroups');
  box.innerHTML = html;
  box.classList.toggle('no-desc', !prefs.settings.descriptions);
  const parts = [`${list.length} style${list.length === 1 ? '' : 's'}`];
  if (prefs.filters.category) parts.push(`in ${prefs.filters.category}`);
  if (prefs.filters.fav) parts.push('★ favourites');
  if (prefs.filters.recent) parts.push('🕑 recent');
  if (prefs.filters.search) parts.push(`matching “${prefs.filters.search}”`);
  $('#viewInfo').textContent = parts.join(' · ');
}

function renderSidebar() {
  const counts = {};
  for (const s of visibleStyles({ ignoreCategory: true })) counts[s.cat] = (counts[s.cat] || 0) + 1;
  $('#sourcePills').innerHTML = sources.length
    ? sources.map(src => `<button class="pill" aria-pressed="${isEnabled(src.name)}" data-src="${esc(src.name)}" title="${esc(src.name)}${src.bundled ? ' (bundled)' : ''}">${esc(src.name.replace(/\.csv$/i, ''))}<span class="n">${src.styles.length}</span></button>`).join('')
    : '<span class="muted small">None loaded</span>';
  const total = Object.values(counts).reduce((a, b) => a + b, 0);
  const cats = sortCats(Object.keys(counts));
  if (prefs.filters.category && !counts[prefs.filters.category]) cats.unshift(prefs.filters.category);
  $('#catList').innerHTML = `<li><button data-cat="" aria-current="${!prefs.filters.category}"><span class="dot" style="background:var(--muted)"></span>All<span class="n">${total}</span></button></li>`
    + cats.map(c => `<li><button data-cat="${esc(c)}" aria-current="${prefs.filters.category === c}"><span class="dot" style="background:${catColor(c)}"></span>${esc(c)}<span class="n">${counts[c] || 0}</span></button></li>`).join('');
  $('#filterFav').setAttribute('aria-pressed', prefs.filters.fav);
  $('#filterRecent').setAttribute('aria-pressed', prefs.filters.recent);
}

function updateCardState(key) {
  const sel = prefs.selected.includes(key);
  const fav = prefs.favorites.includes(key);
  for (const card of $$('.card', $('#styleGroups'))) {
    if (card.dataset.key !== key) continue;
    card.classList.toggle('sel', sel);
    card.setAttribute('aria-pressed', sel);
    const f = $('.fav', card);
    f.classList.toggle('on', fav);
    f.textContent = fav ? '★' : '☆';
  }
}

function toggleStyle(key, force) {
  const has = prefs.selected.includes(key);
  const want = force ?? !has;
  if (want === has) return;
  if (want) {
    prefs.selected.push(key);
    prefs.recents = [key, ...prefs.recents.filter(k => k !== key)].slice(0, 50);
    prefs.usage[key] = (prefs.usage[key] || 0) + 1;
  } else {
    prefs.selected = prefs.selected.filter(k => k !== key);
  }
  persist();
  updateCardState(key);
  renderPrompt();
}

function toggleFav(key) {
  prefs.favorites = prefs.favorites.includes(key) ? prefs.favorites.filter(k => k !== key) : [...prefs.favorites, key];
  persist();
  if (prefs.filters.fav) { renderStyles(); renderSidebar(); } else updateCardState(key);
}

function revealStyle(key) {
  const s = byKey.get(key);
  if (!s) return;
  if (prefs.collapsed[s.cat]) { delete prefs.collapsed[s.cat]; persist(); renderStyles(); }
  switchTab('styles');
  const card = $$('.card', $('#styleGroups')).find(c => c.dataset.key === key);
  card?.scrollIntoView({ block: 'center' });
}

function pickStyle(constrained) {
  const sel = new Set(prefs.selected);
  const cats = new Set(prefs.selected.map(k => byKey.get(k)?.cat).filter(Boolean));
  const pool = visibleStyles().filter(s => !sel.has(s.key) && (!constrained || !cats.has(s.cat)));
  const s = pickRandom(pool);
  if (!s) { toast(constrained ? 'No unselected style in an unused category in this view' : 'No unselected styles in this view'); return; }
  toggleStyle(s.key, true);
  revealStyle(s.key);
  toast(`Added ${displayName(s)} (${s.cat})`);
}

// ---------- Prompt assembly ----------
function wcLine(name, side) {
  const w = wildcards[name];
  const idx = prefs.wildcards.active[name]?.[side];
  return w && idx >= 0 && idx < w[side].length ? w[side][idx] : '';
}

function contributors() {
  const list = [];
  if (prefs.qualityEnabled && prefs.quality.trim()) list.push({ label: 'Quality words', pos: prefs.quality, kind: 'q' });
  if (prefs.character.enabled) {
    const pos = formatCharacter(prefs.character.fields, prefs.character.furry);
    const neg = (prefs.character.fields.charNeg || '').trim();
    if (pos || neg) list.push({ label: 'Character', pos, neg, kind: 'c' });
  }
  for (const key of prefs.selected) {
    const s = byKey.get(key);
    if (s) list.push({ label: displayName(s), name: s.name, key, pos: s.prompt, neg: s.negative_prompt, description: s.description, kind: 's' });
  }
  for (const name of Object.keys(prefs.wildcards.active)) {
    const pos = wcLine(name, 'pos'), neg = wcLine(name, 'neg');
    if (pos || neg) list.push({ label: `__${name}__`, wc: name, pos, neg, kind: 'w' });
  }
  if (prefs.chaos.tags.length) list.push({ label: 'Chaos', pos: prefs.chaos.tags.join(', '), kind: 'x' });
  return list;
}

function weightOverrides(side) {
  const o = {};
  for (const [k, v] of Object.entries(prefs.weights)) if (k.startsWith(side + '|')) o[k.slice(side.length + 1)] = v;
  return o;
}

function autoPrompt(list = contributors()) {
  const pO = weightOverrides('pos'), nO = weightOverrides('neg');
  const weighted = list.map(c => ({ ...c, pos: applyWeights(c.pos, pO), neg: applyWeights(c.neg, nO) }));
  return assemble(weighted, { dedupe: prefs.settings.dedupe });
}

function tagCount(v) { const n = splitTags(v).length; return n ? `${n} tag${n === 1 ? '' : 's'} · ${v.length} chars` : ''; }

function renderPromptText(list) {
  const auto = autoPrompt(list);
  const pos = $('#outPositive'), neg = $('#outNegative');
  const val = prefs.manual || auto;
  if (pos.value !== val.positive) pos.value = val.positive;
  if (neg.value !== val.negative) neg.value = val.negative;
  $('#manualNote').hidden = !prefs.manual;
  $('#posCount').textContent = tagCount(pos.value);
  $('#negCount').textContent = tagCount(neg.value);
}

function renderPrompt() {
  const list = contributors();
  renderPromptText(list);

  // Selected chips
  $('#selectedChips').innerHTML = list.filter(c => c.kind === 's' || c.kind === 'w' || c.kind === 'x').map(c => {
    const cls = c.kind === 'w' ? 'chip wc' : c.kind === 'x' ? 'chip ch' : 'chip';
    const data = c.kind === 's' ? `data-key="${esc(c.key)}"` : c.kind === 'w' ? `data-wc="${esc(c.wc)}"` : 'data-chaos="1"';
    return `<span class="${cls}" title="${esc(c.name || c.label)}"><span>${esc(c.label)}</span><button ${data} aria-label="Remove ${esc(c.label)}">×</button></span>`;
  }).join('');
  const nStyles = prefs.selected.filter(k => byKey.has(k)).length;
  $('#promptBadge').textContent = nStyles || '';

  // Conflicts
  const msgs = detectConflicts(list.filter(c => c.kind !== 'q'));
  const box = $('#conflicts');
  box.hidden = !msgs.length;
  box.innerHTML = msgs.length ? `<b>⚠ ${msgs.length} conflict${msgs.length === 1 ? '' : 's'}</b><ul>${msgs.map(m => `<li>${esc(m)}</li>`).join('')}</ul>` : '';

  // Weight editor (weighted tags in selected styles)
  const found = new Map();
  for (const c of list) {
    if (c.kind !== 's') continue;
    for (const side of ['pos', 'neg']) {
      for (const w of findWeights(c[side])) {
        const k = `${side}|${w.norm}`;
        if (!found.has(k)) found.set(k, { ...w, side, k });
      }
    }
  }
  const wbox = $('#weightsBox');
  wbox.hidden = !found.size;
  $('#weightsCount').textContent = found.size ? `(${found.size})` : '';
  $('#weightList').innerHTML = [...found.values()].map(w => {
    const cur = prefs.weights[w.k] ?? w.weight;
    const changed = prefs.weights[w.k] !== undefined;
    return `<div class="weight-row" data-k="${esc(w.k)}" data-orig="${w.weight}"><span class="wt${w.side === 'neg' ? ' neg' : ''}" title="${esc(w.tag)}${w.side === 'neg' ? ' (negative)' : ''}">${w.side === 'neg' ? '− ' : ''}${esc(w.tag)}</span><input type="range" min="0" max="2" step="0.05" value="${cur}" aria-label="Weight for ${esc(w.tag)}"><output>${cur.toFixed(2)}</output><button title="Reset" aria-label="Reset weight" ${changed ? '' : 'disabled'}>↺</button></div>`;
  }).join('');

  // Chaos
  const cbox = $('#chaosBox');
  cbox.hidden = !prefs.chaos.tags.length;
  if (prefs.chaos.tags.length) cbox.innerHTML = `<div class="row gap"><b>💥 Chaos</b><span class="grow"></span><button class="btn small" id="chaosReroll">🎲 Re-roll</button><button class="btn small ghost" id="chaosClear">×</button></div><div class="mono">${esc(prefs.chaos.tags.join(', '))}</div>`;
}

function getPrompt() { return { positive: $('#outPositive').value.trim(), negative: $('#outNegative').value.trim() }; }

// ---------- Character builder ----------
function renderCharacterForm() {
  const groups = {};
  for (const f of CHARACTER_FIELDS) (groups[f.group] ||= []).push(f);
  $('#charFields').innerHTML = Object.entries(groups).map(([g, fields]) => `<fieldset><legend>${esc(g)}</legend>${fields.map(f => `<label class="field"><span data-label="${f.key}">${esc(f.label)}</span><input data-field="${f.key}" autocomplete="off"></label>`).join('')}</fieldset>`).join('');
  syncCharacterForm();
}

function syncCharacterForm() {
  const c = prefs.character;
  for (const inp of $$('[data-field]')) inp.value = c.fields[inp.dataset.field] || '';
  $('#charExtra').value = c.fields.extraPositive || '';
  $('#charNeg').value = c.fields.charNeg || '';
  $('#furryMode').checked = !!c.furry;
  $('#charEnabled').checked = c.enabled !== false;
  $('#qualityWords').value = prefs.quality;
  $('#qualityEnabled').checked = prefs.qualityEnabled;
  const skin = $('[data-label="skin"]');
  if (skin) skin.textContent = c.furry ? 'Fur colour' : 'Skin';
  renderCharPreview();
  renderCharacterList();
}

function renderCharPreview() {
  const pos = formatCharacter(prefs.character.fields, prefs.character.furry);
  const neg = (prefs.character.fields.charNeg || '').trim();
  $('#charPreview').textContent = (pos || '(empty)') + (neg ? `\nNegative: ${neg}` : '');
}

function renderCharacterList() {
  const names = Object.keys(prefs.characters).sort((a, b) => a.localeCompare(b));
  $('#charSelect').innerHTML = '<option value="">Load saved character…</option>' + names.map(n => `<option>${esc(n)}</option>`).join('');
}

// ---------- Style builder / CSV editor ----------
function allCategories() { return [...new Set([...byKey.values()].map(s => s.cat))].sort(); }

function renderBuilder() {
  $('#categoryOptions').innerHTML = allCategories().map(c => `<option value="${esc(c)}">`).join('');
  const opts = sources.map(s => `<option value="${esc(s.name)}">${esc(s.name)} (${s.styles.length})</option>`).join('');
  const tgt = $('#bTarget'), ed = $('#editorSource'), es = $('#eSource');
  tgt.innerHTML = opts || '<option value="">No CSV yet: create one</option>';
  ed.innerHTML = opts || '<option value="">No CSV loaded</option>';
  es.innerHTML = opts;
  if (getSource(prefs.builderTarget)) tgt.value = prefs.builderTarget;
  if (getSource(prefs.editorSource)) ed.value = prefs.editorSource;
  updateFullName();
  renderEditorRows();
  renderTagInfo();
}

function builderFullName() {
  const cat = $('#bCategory').value.trim().toUpperCase().replace(/\s+/g, '_');
  const name = $('#bName').value.trim().replace(/\s+/g, '_');
  return { cat, full: cat && name ? `${cat}_${name}` : name };
}
function updateFullName() { $('#bFullName').textContent = builderFullName().full || '(type a category and name)'; }

function renderEditorRows() {
  const src = getSource($('#editorSource').value);
  const q = $('#editorFilter').value.trim().toLowerCase();
  const rows = src ? src.styles.filter(s => !q || s.name.toLowerCase().includes(q) || s.prompt.toLowerCase().includes(q)) : [];
  $('#editorRows').innerHTML = rows.length
    ? rows.map(s => `<tr><td>${esc(s.name)}</td><td title="${esc(s.prompt)}">${esc(s.prompt)}</td><td><button class="btn small ghost" data-edit="${esc(s.key)}">✎</button> <button class="btn small ghost danger" data-del="${esc(s.key)}">🗑</button></td></tr>`).join('')
    : `<tr><td colspan="3" class="muted">${src ? 'No styles' : 'Load or create a CSV first'}</td></tr>`;
}

function renderTagInfo() {
  const el = $('#tagSourceInfo');
  if (!el) return;
  el.textContent = importedTags.length
    ? `${importedTags.length.toLocaleString()} tags from tags.json`
    : `${tagIndex.tags.length.toLocaleString()} tags from loaded styles (import tags.json for more)`;
  const sel = $('#tagCategory');
  const cats = tagIndex.categories;
  sel.innerHTML = cats.length ? cats.map(c => `<option>${esc(c)}</option>`).join('') : '<option value="">No tag categories (needs tags.json)</option>';
  if (cats.includes(prefs.tagMode.cat)) sel.value = prefs.tagMode.cat;
  sel.hidden = !prefs.tagMode.category;
}

// ---------- Tag autocomplete ----------
const ac = document.createElement('div');
ac.className = 'ac'; ac.hidden = true; ac.setAttribute('role', 'listbox');
let acTarget = null, acItems = [], acIdx = 0, acTok = null;

function tokenAt(ta) {
  const v = ta.value, pos = ta.selectionStart;
  const start = v.lastIndexOf(',', pos - 1) + 1;
  const raw = v.slice(start, pos);
  const lead = raw.match(/^\s*\(?/)[0];
  return { start: start + lead.length, end: pos, q: raw.slice(lead.length) };
}

function tagInsertText(t) {
  const m = prefs.tagMode;
  if (m.brute && t.syn && t.syn.length) return [t.name, ...t.syn].join(', ');
  if (m.weighted) return prefs.settings.weightSyntax === 'a1111' ? `(${t.name}:1.0)` : `(${t.name})1.0`;
  return t.name;
}

function acUpdate(ta) {
  const tok = tokenAt(ta);
  const q = tok.q.trim();
  if (q.length < 2) return acHide();
  const m = prefs.tagMode;
  acItems = tagIndex.search(q, { similar: m.similar, category: m.category ? m.cat : '', limit: 12 });
  if (!acItems.length) return acHide();
  acTarget = ta; acTok = tok; acIdx = 0;
  ac.innerHTML = acItems.map((t, i) => `<button type="button" role="option" aria-selected="${i === 0}" data-i="${i}"><span class="t">${esc(t.name)}</span>${t.cat ? `<span class="c">${esc(t.cat)}</span>` : ''}<span class="d">${esc(t.desc || (t.syn?.length ? '≈ ' + t.syn.slice(0, 4).join(', ') : ''))}</span></button>`).join('');
  const r = ta.getBoundingClientRect();
  ac.hidden = false;
  ac.style.left = Math.max(4, Math.min(r.left, innerWidth - Math.max(r.width, 260) - 4)) + 'px';
  ac.style.width = Math.max(260, Math.min(r.width, 520)) + 'px';
  const below = innerHeight - r.bottom;
  ac.style.top = (below > 200 ? r.bottom + 2 : Math.max(4, r.top - ac.offsetHeight - 2)) + 'px';
}
function acHide() { ac.hidden = true; acTarget = null; acItems = []; }
function acMove(d) {
  acIdx = (acIdx + d + acItems.length) % acItems.length;
  $$('button', ac).forEach((b, i) => b.setAttribute('aria-selected', i === acIdx));
  $$('button', ac)[acIdx]?.scrollIntoView({ block: 'nearest' });
}
function acChoose(i) {
  const t = acItems[i], ta = acTarget, tok = acTok;
  if (!t || !ta) return;
  const before = ta.value.slice(0, tok.start);
  const rest = ta.value.slice(tok.end).replace(/^[^,]*/, ''); // '' or ', next tags…'
  const ins = tagInsertText(t);
  let caret;
  if (rest) { ta.value = before + ins + rest; caret = (before + ins).length + rest.match(/^,\s*/)[0].length; }
  else { ta.value = before + ins + ', '; caret = ta.value.length; }
  ta.setSelectionRange(caret, caret);
  acHide();
  ta.focus();
}

function attachAutocomplete(ta) {
  ta.addEventListener('input', () => acUpdate(ta));
  ta.addEventListener('keydown', e => {
    if (ac.hidden || acTarget !== ta) return;
    if (e.key === 'ArrowDown') { e.preventDefault(); acMove(1); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); acMove(-1); }
    else if (e.key === 'Enter' || e.key === 'Tab') { e.preventDefault(); acChoose(acIdx); }
    else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); acHide(); }
  });
  ta.addEventListener('blur', () => setTimeout(() => { if (acTarget === ta && document.activeElement !== ta && !ac.matches(':hover')) acHide(); }, 150));
}

// ---------- Wildcards ----------
function renderWildcards() {
  const q = $('#wcFilter').value.trim().toLowerCase();
  const names = Object.keys(wildcards).sort((a, b) => a.localeCompare(b)).filter(n => !q || n.toLowerCase().includes(q));
  $('#wcLinked').checked = !!prefs.wildcards.linked;
  $('#wcList').innerHTML = names.length ? names.map(name => {
    const w = wildcards[name];
    const a = prefs.wildcards.active[name] || {};
    const pOn = a.pos >= 0, nOn = a.neg >= 0;
    const p = wcLine(name, 'pos'), n = wcLine(name, 'neg');
    return `<div class="wc-row${pOn ? ' pos' : ''}${nOn ? ' neg' : ''}" data-wc="${esc(name)}">
<div class="wc-name">${esc(name)}<small>${w.pos.length} + / ${w.neg.length} − ${w.bundled ? '' : '· imported'}</small></div>
<div class="wc-btns"><button class="p${pOn ? ' on' : ''}" data-act="pos" ${w.pos.length ? '' : 'disabled'} title="${pOn ? 'Re-roll' : 'Add'} positive" aria-label="Positive">＋</button><button class="m${nOn ? ' on' : ''}" data-act="neg" ${w.neg.length ? '' : 'disabled'} title="${nOn ? 'Re-roll' : 'Add'} negative" aria-label="Negative">－</button>${pOn ? '<button class="x" data-act="xpos" title="Remove positive">×＋</button>' : ''}${nOn ? '<button class="x" data-act="xneg" title="Remove negative">×－</button>' : ''}<button class="x" data-act="dl" title="Download .txt files">⬇</button>${w.bundled ? '' : '<button class="x" data-act="del" title="Delete imported wildcard">🗑</button>'}</div>
<div class="wc-picks">${p ? `<div class="pp" title="${esc(p)}">+ ${esc(p)}</div>` : ''}${n ? `<div class="np" title="${esc(n)}">− ${esc(n)}</div>` : ''}</div></div>`;
  }).join('') : '<div class="empty">No wildcards loaded. Import .txt files (one option per line).</div>';
}

function rollWildcard(name, side) {
  const w = wildcards[name];
  if (!w || !w[side].length) return;
  const a = prefs.wildcards.active[name] || (prefs.wildcards.active[name] = { pos: -1, neg: -1 });
  a.pos ??= -1; a.neg ??= -1;
  const idx = pickDifferentIndex(w[side].length, a[side]);
  a[side] = idx;
  const other = side === 'pos' ? 'neg' : 'pos';
  if (prefs.wildcards.linked && a[other] >= 0 && idx < w[other].length) a[other] = idx;
}

function rerollAllWildcards() {
  let n = 0;
  for (const [name, a] of Object.entries(prefs.wildcards.active)) {
    const w = wildcards[name];
    if (!w) continue;
    if (a.pos >= 0) { rollWildcard(name, 'pos'); n++; if (a.neg >= 0 && !prefs.wildcards.linked) rollWildcard(name, 'neg'); }
    else if (a.neg >= 0) { rollWildcard(name, 'neg'); n++; }
  }
  return n;
}

function removeWildcardSide(name, side) {
  const a = prefs.wildcards.active[name];
  if (!a) return;
  a[side] = -1;
  if (!(a.pos >= 0) && !(a.neg >= 0)) delete prefs.wildcards.active[name];
}

// ---------- Duplicates ----------
function findDuplicates() {
  const byName = new Map(), byPrompt = new Map();
  for (const s of byKey.values()) {
    const n = s.name.toLowerCase();
    (byName.get(n) || byName.set(n, []).get(n)).push(s);
    if (s.prompt.trim() || s.negative_prompt.trim()) {
      const p = splitTags(s.prompt).map(normTag).join(',') + '|' + splitTags(s.negative_prompt).map(normTag).join(',');
      (byPrompt.get(p) || byPrompt.set(p, []).get(p)).push(s);
    }
  }
  return {
    names: [...byName.values()].filter(a => a.length > 1),
    prompts: [...byPrompt.values()].filter(a => a.length > 1 && new Set(a.map(s => s.name.toLowerCase())).size > 1),
  };
}

function renderDuplicates() {
  const { names, prompts } = findDuplicates();
  const item = s => `<div class="dup-item"><span>${esc(s.name)}</span><span class="muted">${esc(s.src)}</span><span class="mono" title="${esc(s.prompt)}">${esc(s.prompt)}</span><button class="btn small ghost danger" data-del="${esc(s.key)}">Delete</button></div>`;
  let html = '';
  html += `<h3>Same name (${names.length})</h3>` + (names.length ? names.map(g => `<div class="dup-group"><h4>${esc(g[0].name)}</h4>${g.map(item).join('')}</div>`).join('') : '<p class="muted">None.</p>');
  html += `<h3>Identical prompts (${prompts.length})</h3>` + (prompts.length ? prompts.map(g => `<div class="dup-group">${g.map(item).join('')}</div>`).join('') : '<p class="muted">None.</p>');
  $('#dupBody').innerHTML = html;
}

// ---------- Edit / delete ----------
let editingKey = null;
function openEdit(key) {
  const s = byKey.get(key);
  if (!s) return;
  editingKey = key;
  renderBuilder();
  $('#eName').value = s.name;
  $('#eCategory').value = s.category || '';
  $('#eSource').value = s.src;
  $('#ePrompt').value = s.prompt;
  $('#eNegative').value = s.negative_prompt;
  $('#eDescription').value = s.description || '';
  $('#editDialog').returnValue = '';
  $('#editDialog').showModal();
}

async function saveEdit() {
  const old = byKey.get(editingKey);
  if (!old) return;
  const name = $('#eName').value.trim();
  const target = getSource($('#eSource').value);
  if (!name || !target) return;
  const oldSrc = getSource(old.src);
  const clash = target.styles.find(s => s.name === name && s !== old);
  if (clash && !(await ask({ title: 'Replace existing style?', text: `${target.name} already has "${name}". Replace it?`, ok: 'Replace', danger: true }))) return;
  const updated = { name, prompt: $('#ePrompt').value.trim(), negative_prompt: $('#eNegative').value.trim(), description: $('#eDescription').value.trim(), category: $('#eCategory').value.trim() };
  const pos = oldSrc.styles.indexOf(old);
  oldSrc.styles.splice(pos, 1);
  if (clash) target.styles.splice(target.styles.indexOf(clash), 1, updated);
  else if (target === oldSrc) target.styles.splice(pos, 0, updated);
  else target.styles.push(updated);
  const newKey = keyOf(target.name, name);
  if (clash) dropKeys(k => k === newKey);
  renameKeys(k => (k === editingKey ? newKey : null));
  await saveSources();
  persist();
  refreshAll();
  toast(`Saved ${name}`);
}

async function deleteStyle(key, confirmFirst = true) {
  const s = byKey.get(key);
  if (!s) return false;
  if (confirmFirst && !(await ask({ title: 'Delete style?', text: `Delete "${s.name}" from ${s.src}? Export a backup first if you might want it back.`, ok: 'Delete', danger: true }))) return false;
  const src = getSource(s.src);
  src.styles.splice(src.styles.indexOf(s), 1);
  dropKeys(k => k === key);
  await saveSources();
  persist();
  refreshAll();
  toast(`Deleted ${s.name}`);
  return true;
}

// ---------- Import / export ----------
async function importCSV(filename, text) {
  const { styles, warnings } = parseStylesCSV(text);
  if (!styles.length) { toast(`${filename}: no styles found`, true); return false; }
  let name = filename.endsWith('.csv') ? filename : filename + '.csv';
  if (getSource(name)) {
    const choice = await ask({ title: `${name} is already loaded`, text: 'Replace it, or keep both?', options: [{ value: 'replace', label: 'Replace the loaded copy' }, { value: 'copy', label: 'Keep both (import as a copy)' }] });
    if (!choice) return false;
    if (choice === 'copy') { let i = 2; const base = name.replace(/\.csv$/i, ''); while (getSource(`${base} (${i}).csv`)) i++; name = `${base} (${i}).csv`; }
    else {
      const keep = new Set(styles.map(s => keyOf(name, s.name)));
      dropKeys(k => k.startsWith(name + '::') && !keep.has(k));
    }
  }
  upsertSource(name, styles);
  prefs.enabledSources[name] = true;
  toast(`Imported ${styles.length} styles from ${name}${warnings.length ? ` (${warnings.length} warning${warnings.length > 1 ? 's' : ''})` : ''}`);
  if (warnings.length) console.info(`${name} import notes:`, warnings);
  return true;
}

function mapFavourite(f) {
  if (byKey.has(f)) return [f];
  return [...byKey.values()].filter(s => s.name === f).map(s => s.key);
}

async function importDataJSON(data, filename) {
  const srcs = data.sources && typeof data.sources === 'object' ? Object.entries(data.sources) : [];
  const clashes = srcs.filter(([n]) => getSource(n)).map(([n]) => n);
  if (clashes.length && !(await ask({ title: 'Replace loaded CSVs?', text: `${filename} contains ${clashes.length} CSV(s) that are already loaded (${clashes.slice(0, 4).join(', ')}${clashes.length > 4 ? '…' : ''}). They will be replaced.`, ok: 'Replace', danger: true }))) return false;
  let count = 0;
  for (const [name, list] of srcs) {
    if (!Array.isArray(list)) continue;
    const styles = list.filter(s => s && s.name).map(s => ({ name: String(s.name), prompt: String(s.prompt || ''), negative_prompt: String(s.negative_prompt || ''), description: String(s.description || ''), category: String(s.category || '') }));
    upsertSource(name, styles);
    prefs.enabledSources[name] = true;
    count += styles.length;
  }
  rebuildIndex();
  if (data.wildcards && typeof data.wildcards === 'object') {
    for (const [name, w] of Object.entries(data.wildcards)) {
      if (!w) continue;
      wildcards[name] = { pos: (w.pos || []).map(String), neg: (w.neg || []).map(String), bundled: false };
    }
    await saveWildcards();
  }
  const fav = new Set(prefs.favorites);
  for (const f of data.favorites || []) mapFavourite(String(f)).forEach(k => fav.add(k));
  prefs.favorites = [...fav];
  const rec = [];
  for (const r of data.recents || []) mapFavourite(String(r)).forEach(k => rec.push(k));
  prefs.recents = [...new Set([...rec, ...prefs.recents])].slice(0, 50);
  for (const [k, v] of Object.entries(data.usage || {})) for (const key of mapFavourite(k)) prefs.usage[key] = (prefs.usage[key] || 0) + (Number(v) || 0);
  for (const [name, ch] of Object.entries(data.characters || {})) {
    if (!ch || typeof ch !== 'object') continue;
    prefs.characters[name] = ch.fields ? { fields: { ...ch.fields }, furry: !!ch.furry } : { fields: { ...ch }, furry: !!(ch.furry || ch.furry_mode) };
  }
  if (typeof data.quality_words === 'string' && data.quality_words.trim()) prefs.quality = data.quality_words;
  if (data.settings && typeof data.settings === 'object') Object.assign(prefs.settings, data.settings);
  toast(`Imported ${srcs.length} CSV(s), ${count} styles from ${filename}`);
  return true;
}

async function importTags(data, filename) {
  const tags = parseTagsJSON(data);
  if (!tags.length) { toast(`${filename}: no tags recognised`, true); return false; }
  importedTags = tags;
  await idbSet('tags', importedTags);
  scheduleTagIndex();
  toast(`Loaded ${tags.length.toLocaleString()} tags from ${filename}`);
  return true;
}

async function importFiles(files, { tagsOnly = false } = {}) {
  let changedSources = false, changedWc = false;
  for (const file of files) {
    const ext = (file.name.split('.').pop() || '').toLowerCase();
    try {
      const text = await file.text();
      if (tagsOnly) { await importTags(JSON.parse(text), file.name); continue; }
      if (ext === 'csv') changedSources = (await importCSV(file.name, text)) || changedSources;
      else if (ext === 'txt') {
        const lines = parseWildcardText(text);
        if (!lines.length) { toast(`${file.name}: empty`, true); continue; }
        const name = addWildcardFile(file.name, lines, false);
        changedWc = true;
        toast(`Wildcard ${name}: ${lines.length} lines`);
      } else if (ext === 'json') {
        const data = JSON.parse(text);
        if (data && !Array.isArray(data) && data.sources && typeof data.sources === 'object') changedSources = (await importDataJSON(data, file.name)) || changedSources;
        else await importTags(data, file.name);
      } else toast(`${file.name}: unsupported file type`, true);
    } catch (e) {
      console.error(e);
      toast(`${file.name}: ${e.message || 'could not read file'}`, true);
    }
  }
  if (changedSources) await saveSources();
  if (changedWc) await saveWildcards();
  persist();
  syncCharacterForm();
  refreshAll();
}

function exportBackup() {
  const data = {
    app: 'prompt-builder-web', version: 1, exported: new Date().toISOString(),
    sources: Object.fromEntries(sources.map(src => [src.name, src.styles.map(s => ({ ...plain(s), source: src.name }))])),
    favorites: prefs.favorites, usage: prefs.usage, recents: prefs.recents,
    characters: prefs.characters, quality_words: prefs.quality,
    wildcards: Object.fromEntries(Object.entries(wildcards).map(([n, w]) => [n, { pos: w.pos, neg: w.neg }])),
    settings: prefs.settings,
  };
  download(`prompt_builder_backup_${stamp()}.json`, JSON.stringify(data, null, 2), 'application/json');
}

function exportCSV(name) {
  const src = getSource(name);
  if (!src) return;
  download(src.name.endsWith('.csv') ? src.name : src.name + '.csv', toStylesCSV(src.styles), 'text/csv');
}

// ---------- Tabs / layout ----------
function switchTab(tab) {
  prefs.tab = tab; persist();
  for (const b of $$('.tabs button')) b.setAttribute('aria-selected', b.dataset.tab === tab);
  for (const p of $$('.panel')) p.hidden = p.dataset.panel !== tab;
  if (tab !== switchTab.last) $('#main').scrollTop = 0;
  switchTab.last = tab;
  if (tab === 'builder') renderBuilder();
  if (tab === 'wildcards') renderWildcards();
}

function setSidebar(open) {
  $('#sidebar').classList.toggle('open', open);
  $('#scrim').hidden = !open;
}

function refreshAll() {
  rebuildIndex();
  prefs.selected = prefs.selected.filter(k => byKey.has(k));
  renderSidebar();
  renderStyles();
  renderPrompt();
  if (prefs.tab === 'builder' || $('#editDialog').open) renderBuilder();
  renderWildcards();
}

// ---------- Events ----------
function bindEvents() {
  document.body.append(ac);
  // Cancel buttons are type=button so Enter submits the primary action, not Cancel.
  document.addEventListener('click', e => { const c = e.target.closest('[data-close]'); if (c) c.closest('dialog').close('cancel'); });
  ac.addEventListener('mousedown', e => e.preventDefault());
  ac.addEventListener('click', e => { const b = e.target.closest('button[data-i]'); if (b) acChoose(+b.dataset.i); });
  $$('textarea[data-autocomplete]').forEach(attachAutocomplete);
  addEventListener('resize', acHide);

  // Tabs
  $('.tabs').addEventListener('click', e => { const b = e.target.closest('[data-tab]'); if (b) switchTab(b.dataset.tab); });

  // Sidebar
  $('#btnSidebar').addEventListener('click', () => setSidebar(!$('#sidebar').classList.contains('open')));
  $('#scrim').addEventListener('click', () => setSidebar(false));
  let searchTimer;
  $('#search').addEventListener('input', e => {
    clearTimeout(searchTimer);
    searchTimer = setTimeout(() => { prefs.filters.search = e.target.value; persist(); renderStyles(); renderSidebar(); }, 120);
  });
  $('#filterFav').addEventListener('click', () => { prefs.filters.fav = !prefs.filters.fav; persist(); renderSidebar(); renderStyles(); });
  $('#filterRecent').addEventListener('click', () => { prefs.filters.recent = !prefs.filters.recent; persist(); renderSidebar(); renderStyles(); });
  $('#sourcePills').addEventListener('click', e => {
    const b = e.target.closest('[data-src]');
    if (!b) return;
    prefs.enabledSources[b.dataset.src] = !isEnabled(b.dataset.src);
    persist(); renderSidebar(); renderStyles();
  });
  $('#catList').addEventListener('click', e => {
    const b = e.target.closest('[data-cat]');
    if (!b) return;
    prefs.filters.category = b.dataset.cat;
    persist(); renderSidebar(); renderStyles();
    switchTab('styles');
    $('#main').scrollTop = 0;
    if (matchMedia('(max-width: 760px)').matches) setSidebar(false);
  });

  // Style cards
  const groups = $('#styleGroups');
  groups.addEventListener('click', e => {
    const h = e.target.closest('.group-h');
    if (h) {
      const cat = h.dataset.cat;
      if (prefs.collapsed[cat]) delete prefs.collapsed[cat]; else prefs.collapsed[cat] = true;
      persist(); renderStyles(); return;
    }
    const card = e.target.closest('.card');
    if (!card) return;
    const act = e.target.closest('[data-act]')?.dataset.act;
    if (act === 'fav') return toggleFav(card.dataset.key);
    if (act === 'menu') { const r = e.target.getBoundingClientRect(); return openCardMenu(card.dataset.key, r.left, r.bottom + 4); }
    toggleStyle(card.dataset.key);
  });
  groups.addEventListener('keydown', e => {
    const card = e.target.closest('.card');
    if (!card || e.target !== card) return;
    if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); toggleStyle(card.dataset.key); }
    if (e.key === 'ContextMenu' || (e.shiftKey && e.key === 'F10')) { e.preventDefault(); const r = card.getBoundingClientRect(); openCardMenu(card.dataset.key, r.left + 10, r.top + 30); }
  });
  groups.addEventListener('contextmenu', e => {
    const card = e.target.closest('.card');
    if (!card) return;
    e.preventDefault();
    openCardMenu(card.dataset.key, e.clientX, e.clientY);
  });
  $('#btnCollapseAll').addEventListener('click', () => { for (const s of visibleStyles()) prefs.collapsed[s.cat] = true; persist(); renderStyles(); });
  $('#btnExpandAll').addEventListener('click', () => { prefs.collapsed = {}; persist(); renderStyles(); });

  // Menus
  let menuKey = null;
  function openCardMenu(key, x, y) {
    menuKey = key;
    const s = byKey.get(key);
    $('#cardMenu [data-act="toggle"]').textContent = prefs.selected.includes(key) ? '✓ Deselect' : '＋ Select';
    $('#cardMenu [data-act="fav"]').textContent = prefs.favorites.includes(key) ? '☆ Unfavourite' : '★ Favourite';
    $('#cardMenu [data-act="copy-neg"]').disabled = !s?.negative_prompt;
    openMenu($('#cardMenu'), x, y);
  }
  $('#cardMenu').addEventListener('click', e => {
    const act = e.target.closest('[data-act]')?.dataset.act;
    const s = byKey.get(menuKey);
    closeMenu();
    if (!s || !act) return;
    if (act === 'toggle') toggleStyle(s.key);
    if (act === 'copy-pos') copyText(s.prompt, 'Prompt copied');
    if (act === 'copy-neg') copyText(s.negative_prompt, 'Negative copied');
    if (act === 'fav') toggleFav(s.key);
    if (act === 'edit') openEdit(s.key);
    if (act === 'delete') deleteStyle(s.key);
  });
  $('#btnData').addEventListener('click', e => { const r = e.currentTarget.getBoundingClientRect(); openMenu($('#dataMenu'), r.right - 230, r.bottom + 4); });
  $('#dataMenu').addEventListener('click', async e => {
    const act = e.target.closest('[data-act]')?.dataset.act;
    closeMenu();
    if (act === 'import') $('#fileInput').click();
    if (act === 'import-tags') $('#tagsInput').click();
    if (act === 'export-backup') exportBackup();
    if (act === 'export-csv') {
      if (!sources.length) return toast('No CSVs loaded');
      const name = await ask({ title: 'Export a CSV', options: sources.map(s => ({ value: s.name, label: `${s.name} (${s.styles.length})` })), ok: 'Export' });
      if (name) exportCSV(name);
    }
    if (act === 'settings') openSettings();
    if (act === 'help') $('#helpDialog').showModal();
  });
  document.addEventListener('click', e => { if (openMenuEl && !openMenuEl.contains(e.target) && !e.target.closest('#btnData, [data-act="menu"]')) closeMenu(); });
  document.addEventListener('keydown', e => { if (e.key === 'Escape') { closeMenu(); acHide(); } });
  $('#main').addEventListener('scroll', () => { if (performance.now() - menuOpenedAt > 400) closeMenu(); }, { passive: true });

  // Header tools
  $('#btnRandom').addEventListener('click', () => pickStyle(false));
  $('#btnConstrained').addEventListener('click', () => pickStyle(true));
  $('#btnClearStyles').addEventListener('click', () => {
    const keys = [...prefs.selected];
    prefs.selected = []; persist();
    keys.forEach(updateCardState); renderPrompt();
    toast('Styles cleared');
  });
  $('#btnDuplicates').addEventListener('click', () => { renderDuplicates(); $('#dupDialog').showModal(); });
  $('#dupBody').addEventListener('click', async e => {
    const b = e.target.closest('[data-del]');
    if (b && await deleteStyle(b.dataset.del, false)) renderDuplicates();
  });
  $('#btnChaos').addEventListener('click', () => {
    $('#chaosRange').value = prefs.chaos.n;
    $('#chaosN').textContent = prefs.chaos.n;
    $('#chaosInfo').textContent = importedTags.length
      ? `Pulls random raw tags from your ${importedTags.length.toLocaleString()} imported tags.`
      : `No tags.json imported, so tags come from the ${tagIndex.tags.length.toLocaleString()} found in loaded styles and wildcards.`;
    $('#chaosDialog').returnValue = '';
    $('#chaosDialog').showModal();
  });
  $('#chaosRange').addEventListener('input', e => { $('#chaosN').textContent = e.target.value; });
  $('#chaosDialog').addEventListener('close', () => {
    if ($('#chaosDialog').returnValue !== 'go') return;
    prefs.chaos.n = +$('#chaosRange').value;
    prefs.chaos.tags = tagIndex.random(prefs.chaos.n);
    persist(); renderPrompt();
    openPromptDrawer();
  });

  // Prompt panel
  $('#promptToggle').addEventListener('click', () => {
    const open = !$('#promptPanel').classList.contains('open');
    $('#promptPanel').classList.toggle('open', open);
    $('#promptToggle').setAttribute('aria-expanded', open);
    $('#promptToggle').firstChild.textContent = open ? '▼ Prompt ' : '▲ Prompt ';
  });
  for (const id of ['#outPositive', '#outNegative']) {
    $(id).addEventListener('input', () => {
      prefs.manual = { positive: $('#outPositive').value, negative: $('#outNegative').value };
      persist();
      $('#manualNote').hidden = false;
      $('#posCount').textContent = tagCount($('#outPositive').value);
      $('#negCount').textContent = tagCount($('#outNegative').value);
    });
  }
  $('#btnRebuild').addEventListener('click', () => { prefs.manual = null; persist(); renderPrompt(); });
  $('#promptPanel').addEventListener('click', e => {
    const c = e.target.closest('[data-copy]');
    if (c) {
      const p = getPrompt();
      if (c.dataset.copy === 'positive') copyText(p.positive, 'Positive copied');
      if (c.dataset.copy === 'negative') copyText(p.negative, 'Negative copied');
      if (c.dataset.copy === 'block') copyText(p.positive || p.negative ? blockFormat(p.positive, p.negative) : '', 'Prompt block copied');
      return;
    }
    const chip = e.target.closest('.chip button');
    if (chip) {
      if (chip.dataset.key) toggleStyle(chip.dataset.key, false);
      else if (chip.dataset.wc) { delete prefs.wildcards.active[chip.dataset.wc]; persist(); renderPrompt(); renderWildcards(); }
      else if (chip.dataset.chaos) { prefs.chaos.tags = []; persist(); renderPrompt(); }
      return;
    }
    if (e.target.id === 'chaosReroll') { prefs.chaos.tags = tagIndex.random(prefs.chaos.n); persist(); renderPrompt(); }
    if (e.target.id === 'chaosClear') { prefs.chaos.tags = []; persist(); renderPrompt(); }
  });
  $('#weightList').addEventListener('input', e => {
    const row = e.target.closest('.weight-row');
    if (!row || e.target.type !== 'range') return;
    const v = parseFloat(e.target.value);
    prefs.weights[row.dataset.k] = v;
    $('output', row).textContent = v.toFixed(2);
    $('button', row).disabled = false;
    persist(); renderPromptText(contributors());
  });
  $('#weightList').addEventListener('click', e => {
    const row = e.target.closest('.weight-row');
    if (!row || e.target.tagName !== 'BUTTON') return;
    delete prefs.weights[row.dataset.k];
    persist(); renderPrompt();
  });
  $('#btnRandomise').addEventListener('click', () => {
    let n = rerollAllWildcards();
    if (prefs.chaos.tags.length) { prefs.chaos.tags = tagIndex.random(prefs.chaos.n); n++; }
    persist();
    if (!n) pickStyle(false);
    else { renderPrompt(); renderWildcards(); toast('Re-rolled'); }
  });
  $('#btnClearPrompt').addEventListener('click', () => {
    const keys = [...prefs.selected];
    prefs.selected = []; prefs.wildcards.active = {}; prefs.chaos.tags = []; prefs.manual = null; prefs.weights = {};
    persist(); keys.forEach(updateCardState); renderPrompt(); renderWildcards();
    toast('Prompt cleared');
  });
  $('#btnExportPrompt').addEventListener('click', () => {
    const p = getPrompt();
    if (!p.positive && !p.negative) return toast('Nothing to export');
    download(`prompt_${stamp()}.txt`, blockFormat(p.positive, p.negative) + '\n');
  });

  // Character
  $('#charFields').addEventListener('input', e => {
    const f = e.target.dataset.field;
    if (!f) return;
    prefs.character.fields[f] = e.target.value;
    persist(); renderCharPreview(); renderPrompt();
  });
  $('#charExtra').addEventListener('input', e => { prefs.character.fields.extraPositive = e.target.value; persist(); renderCharPreview(); renderPrompt(); });
  $('#charNeg').addEventListener('input', e => { prefs.character.fields.charNeg = e.target.value; persist(); renderCharPreview(); renderPrompt(); });
  $('#furryMode').addEventListener('change', e => { prefs.character.furry = e.target.checked; persist(); syncCharacterForm(); renderPrompt(); });
  $('#charEnabled').addEventListener('change', e => { prefs.character.enabled = e.target.checked; persist(); renderPrompt(); });
  $('#qualityWords').addEventListener('input', e => { prefs.quality = e.target.value; persist(); renderPrompt(); });
  $('#qualityEnabled').addEventListener('change', e => { prefs.qualityEnabled = e.target.checked; persist(); renderPrompt(); });
  $('#charSave').addEventListener('click', async () => {
    const name = await ask({ title: 'Save character', text: 'Name for this character:', input: $('#charSelect').value || '' , ok: 'Save' });
    if (!name) return;
    if (prefs.characters[name] && !(await ask({ title: 'Overwrite?', text: `Replace saved character "${name}"?`, ok: 'Replace' }))) return;
    prefs.characters[name] = structuredClone({ fields: prefs.character.fields, furry: prefs.character.furry });
    persist(); renderCharacterList(); $('#charSelect').value = name;
    toast(`Saved ${name}`);
  });
  $('#charLoad').addEventListener('click', () => {
    const name = $('#charSelect').value;
    const ch = prefs.characters[name];
    if (!ch) return toast('Pick a saved character first');
    prefs.character.fields = structuredClone(ch.fields || {});
    prefs.character.furry = !!ch.furry;
    persist(); syncCharacterForm(); $('#charSelect').value = name; renderPrompt();
    toast(`Loaded ${name}`);
  });
  $('#charDelete').addEventListener('click', async () => {
    const name = $('#charSelect').value;
    if (!name) return;
    if (!(await ask({ title: 'Delete character?', text: `Delete saved character "${name}"?`, ok: 'Delete', danger: true }))) return;
    delete prefs.characters[name]; persist(); renderCharacterList();
  });
  $('#charClear').addEventListener('click', () => { prefs.character.fields = {}; persist(); syncCharacterForm(); renderPrompt(); });

  // Style builder
  $('#bCategory').addEventListener('input', updateFullName);
  $('#bName').addEventListener('input', updateFullName);
  $('#bTarget').addEventListener('change', e => { prefs.builderTarget = e.target.value; persist(); });
  const modeMap = { modeSimilar: 'similar', modeCategory: 'category', modeWeighted: 'weighted', modeBrute: 'brute' };
  for (const [id, k] of Object.entries(modeMap)) {
    $('#' + id).checked = !!prefs.tagMode[k];
    $('#' + id).addEventListener('change', e => { prefs.tagMode[k] = e.target.checked; persist(); renderTagInfo(); });
  }
  $('#tagCategory').addEventListener('change', e => { prefs.tagMode.cat = e.target.value; persist(); });
  $('#bNewCsv').addEventListener('click', async () => {
    let name = await ask({ title: 'New CSV', text: 'File name for the new style CSV:', input: 'my_styles.csv', ok: 'Create' });
    if (!name) return;
    if (!/\.csv$/i.test(name)) name += '.csv';
    if (getSource(name)) return toast(`${name} already exists`, true);
    sources.push({ name, bundled: false, styles: [] });
    prefs.enabledSources[name] = true; prefs.builderTarget = name; prefs.editorSource = name;
    await saveSources(); persist(); refreshAll(); renderBuilder();
    toast(`Created ${name}`);
  });
  $('#builderForm').addEventListener('submit', async e => {
    e.preventDefault();
    const { cat, full } = builderFullName();
    const target = getSource($('#bTarget').value);
    if (!target) return toast('Create or load a CSV to save into first', true);
    if (!full) return;
    const prompt = $('#bPrompt').value.trim(), neg = $('#bNegative').value.trim();
    if (!prompt && !neg) return toast('Add some positive or negative tags', true);
    const existing = target.styles.find(s => s.name === full);
    if (existing && !(await ask({ title: 'Replace style?', text: `${target.name} already has ${full}. Replace it?`, ok: 'Replace', danger: true }))) return;
    const style = { name: full, prompt, negative_prompt: neg, description: $('#bDescription').value.trim(), category: cat };
    if (existing) target.styles.splice(target.styles.indexOf(existing), 1, style); else target.styles.push(style);
    await saveSources(); refreshAll(); renderBuilder();
    $('#bName').value = ''; $('#bPrompt').value = ''; $('#bNegative').value = ''; $('#bDescription').value = '';
    updateFullName();
    toast(`Added ${full} to ${target.name}`);
  });
  $('#builderForm').addEventListener('reset', () => setTimeout(updateFullName));
  $('#editorSource').addEventListener('change', e => { prefs.editorSource = e.target.value; persist(); renderEditorRows(); });
  $('#editorFilter').addEventListener('input', renderEditorRows);
  $('#editorRows').addEventListener('click', e => {
    const ed = e.target.closest('[data-edit]'), del = e.target.closest('[data-del]');
    if (ed) openEdit(ed.dataset.edit);
    if (del) deleteStyle(del.dataset.del);
  });
  $('#editorExport').addEventListener('click', () => exportCSV($('#editorSource').value));
  $('#editorRename').addEventListener('click', async () => {
    const src = getSource($('#editorSource').value);
    if (!src) return;
    let name = await ask({ title: 'Rename CSV', input: src.name, ok: 'Rename' });
    if (!name || name === src.name) return;
    if (!/\.csv$/i.test(name)) name += '.csv';
    if (getSource(name)) return toast(`${name} already exists`, true);
    const old = src.name;
    src.name = name; src.bundled = false;
    renameKeys(k => (k.startsWith(old + '::') ? name + k.slice(old.length) : null));
    prefs.enabledSources[name] = isEnabled(old); delete prefs.enabledSources[old];
    if (prefs.builderTarget === old) prefs.builderTarget = name;
    prefs.editorSource = name;
    await saveSources(); persist(); refreshAll(); renderBuilder();
  });
  $('#editorDeleteSource').addEventListener('click', async () => {
    const src = getSource($('#editorSource').value);
    if (!src) return;
    if (!(await ask({ title: 'Delete CSV?', text: `Remove ${src.name} and its ${src.styles.length} styles from this browser?${src.bundled ? ' You can bring bundled presets back from Settings.' : ' Export it first if you need a copy.'}`, ok: 'Delete', danger: true }))) return;
    sources.splice(sources.indexOf(src), 1);
    dropKeys(k => k.startsWith(src.name + '::'));
    delete prefs.enabledSources[src.name];
    await saveSources(); persist(); refreshAll(); renderBuilder();
    toast(`Deleted ${src.name}`);
  });
  $('#editDialog').addEventListener('close', () => { acHide(); if ($('#editDialog').returnValue === 'save') saveEdit(); });

  // Wildcards
  $('#wcFilter').addEventListener('input', renderWildcards);
  $('#wcLinked').addEventListener('change', e => { prefs.wildcards.linked = e.target.checked; persist(); });
  $('#wcRerollAll').addEventListener('click', () => {
    const n = rerollAllWildcards();
    persist(); renderWildcards(); renderPrompt();
    toast(n ? `Re-rolled ${n} wildcard${n === 1 ? '' : 's'}` : 'No active wildcards');
  });
  $('#wcClearAll').addEventListener('click', () => { prefs.wildcards.active = {}; persist(); renderWildcards(); renderPrompt(); });
  $('#wcImport').addEventListener('click', () => $('#fileInput').click());
  $('#wcList').addEventListener('click', async e => {
    const b = e.target.closest('[data-act]');
    const row = e.target.closest('[data-wc]');
    if (!b || !row) return;
    const name = row.dataset.wc, act = b.dataset.act;
    if (act === 'pos' || act === 'neg') rollWildcard(name, act);
    if (act === 'xpos') removeWildcardSide(name, 'pos');
    if (act === 'xneg') removeWildcardSide(name, 'neg');
    if (act === 'dl') {
      const w = wildcards[name];
      if (w.pos.length) download(`${name}.txt`, w.pos.join('\n') + '\n');
      if (w.neg.length) setTimeout(() => download(`${name}_negative.txt`, w.neg.join('\n') + '\n'), 300);
      return;
    }
    if (act === 'del') {
      if (!(await ask({ title: 'Delete wildcard?', text: `Remove imported wildcard "${name}" from this browser?`, ok: 'Delete', danger: true }))) return;
      delete wildcards[name]; delete prefs.wildcards.active[name];
      await saveWildcards();
    }
    persist(); renderWildcards(); renderPrompt();
  });

  // Files
  $('#fileInput').addEventListener('change', async e => { await importFiles([...e.target.files]); e.target.value = ''; });
  $('#tagsInput').addEventListener('change', async e => { await importFiles([...e.target.files], { tagsOnly: true }); e.target.value = ''; });
  let dragDepth = 0;
  const hasFiles = e => [...(e.dataTransfer?.types || [])].includes('Files');
  addEventListener('dragenter', e => { if (!hasFiles(e)) return; e.preventDefault(); dragDepth++; $('#dropOverlay').hidden = false; });
  addEventListener('dragover', e => { if (hasFiles(e)) e.preventDefault(); });
  addEventListener('dragleave', e => { if (!hasFiles(e)) return; if (--dragDepth <= 0) { dragDepth = 0; $('#dropOverlay').hidden = true; } });
  addEventListener('drop', e => {
    if (!hasFiles(e)) return;
    e.preventDefault(); dragDepth = 0; $('#dropOverlay').hidden = true;
    importFiles([...e.dataTransfer.files]);
  });

  // Settings
  $('#setWeightSyntax').addEventListener('change', e => { prefs.settings.weightSyntax = e.target.value; persist(); });
  $('#setDedupe').addEventListener('change', e => { prefs.settings.dedupe = e.target.checked; persist(); renderPrompt(); });
  $('#setDescriptions').addEventListener('change', e => { prefs.settings.descriptions = e.target.checked; persist(); renderStyles(); });
  $('#setRestore').addEventListener('click', async () => {
    if (!(await ask({ title: 'Restore bundled presets?', text: 'Bundled CSVs and wildcards are reloaded from the site. Your edits to bundled presets are replaced; imported files are kept.', ok: 'Restore' }))) return;
    try { await loadBundled(); await saveSources(); await saveWildcards(); persist(); refreshAll(); toast('Bundled presets restored'); }
    catch (err) { toast(`Could not load presets: ${err.message}`, true); }
  });
  $('#setReset').addEventListener('click', async () => {
    if (!(await ask({ title: 'Delete all local data?', text: 'This removes every imported CSV, wildcard, tag list, saved character, favourite and setting from this browser. It cannot be undone.', ok: 'Delete everything', danger: true }))) return;
    await idbClear(); clearPrefs();
    location.reload();
  });
}

function openPromptDrawer() {
  if (matchMedia('(max-width: 1100px)').matches && !$('#promptPanel').classList.contains('open')) $('#promptToggle').click();
}

async function openSettings() {
  $('#setWeightSyntax').value = prefs.settings.weightSyntax;
  $('#setDedupe').checked = !!prefs.settings.dedupe;
  $('#setDescriptions').checked = prefs.settings.descriptions !== false;
  const n = sources.reduce((a, s) => a + s.styles.length, 0);
  const info = `${sources.length} CSV(s), ${n} styles, ${Object.keys(wildcards).length} wildcards, ${importedTags.length.toLocaleString()} imported tags.`;
  $('#storageInfo').textContent = info;
  $('#settingsDialog').showModal();
  try {
    const est = await navigator.storage?.estimate?.();
    if (est) $('#storageInfo').textContent = info + ` Using about ${(est.usage / 1048576).toFixed(1)} MB of browser storage.`;
  } catch { /* ignore */ }
}

// ---------- Boot ----------
async function init() {
  bindEvents();
  renderCharacterForm();
  $('#search').value = prefs.filters.search;

  const [savedSources, savedWc, savedTags] = await Promise.all([idbGet('sources'), idbGet('wildcards'), idbGet('tags')]);
  sources = Array.isArray(savedSources) ? savedSources : [];
  wildcards = savedWc && typeof savedWc === 'object' ? savedWc : {};
  importedTags = Array.isArray(savedTags) ? savedTags : [];

  if (!prefs.seeded || !Array.isArray(savedSources)) {
    try {
      await loadBundled();
      prefs.seeded = true;
      await saveSources();
      await saveWildcards();
      persist();
    } catch (e) {
      console.warn('Bundled presets unavailable:', e);
      toast('Could not load bundled presets. If you opened the file directly, serve the folder over http instead. You can still import your own files.', true);
    }
  }
  try { navigator.storage?.persist?.(); } catch { /* optional */ }
  syncCharacterForm();
  refreshAll();
  switchTab(prefs.tab || 'styles');
  document.documentElement.dataset.ready = '1';
}

init();
