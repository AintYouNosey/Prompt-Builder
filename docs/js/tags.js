// Tag database: tolerant tags.json loader, harvesting from styles, and search.
import { splitTags, normTag } from './prompt.js';

const DANBOORU_CATS = { 0: 'General', 1: 'Artist', 3: 'Copyright', 4: 'Character', 5: 'Meta' };

function asList(v) {
  if (!v) return [];
  if (Array.isArray(v)) return v.map(x => (typeof x === 'string' ? x : x && (x.name || x.tag) || '')).filter(Boolean);
  if (typeof v === 'string') return v.split(/[,|;]/).map(s => s.trim()).filter(Boolean);
  return [];
}

function catName(c) {
  if (c === undefined || c === null || c === '') return '';
  if (typeof c === 'number' || /^\d+$/.test(String(c))) return DANBOORU_CATS[Number(c)] || `Type ${c}`;
  return String(c);
}

function fromObject(o, nameHint) {
  if (typeof o === 'string') return { name: o };
  if (typeof o === 'number') return { name: nameHint, count: o };
  if (Array.isArray(o)) return { name: nameHint, syn: asList(o) };
  if (!o || typeof o !== 'object') return null;
  const name = o.name || o.tag || o.label || o.title || o.term || nameHint;
  if (!name) return null;
  return {
    name: String(name),
    syn: asList(o.synonyms || o.aliases || o.similar || o.alias || o.related || o.similar_tags),
    cat: catName(o.category ?? o.type ?? o.group ?? o.semantic_category),
    desc: String(o.description || o.desc || o.wiki || o.meaning || o.definition || '').slice(0, 300),
    count: Number(o.post_count ?? o.count ?? o.frequency ?? 0) || 0,
  };
}

// Accepts arrays of strings/objects, {tags:[...]}, or {name: data} maps.
export function parseTagsJSON(data) {
  let items = [];
  if (Array.isArray(data)) items = data.map(x => fromObject(x));
  else if (data && typeof data === 'object') {
    const inner = data.tags || data.data || data.items;
    if (Array.isArray(inner)) items = inner.map(x => fromObject(x));
    else items = Object.entries(inner && typeof inner === 'object' ? inner : data).map(([k, v]) => fromObject(v, k));
  }
  const seen = new Set();
  const out = [];
  for (const t of items) {
    if (!t || !t.name) continue;
    const name = t.name.replace(/_/g, ' ').trim();
    const key = name.toLowerCase();
    if (!name || seen.has(key)) continue;
    seen.add(key);
    out.push({ name, syn: (t.syn || []).map(s => s.replace(/_/g, ' ')), cat: t.cat || '', desc: t.desc || '', count: t.count || 0 });
  }
  return out;
}

// Build a tag list from loaded style prompts when no tags.json is imported.
export function harvestTags(texts) {
  const counts = new Map();
  for (const text of texts) {
    for (const t of splitTags(text)) {
      for (const part of normTag(t).split(',')) {
        const n = part.trim();
        if (!n || n === 'break' || n.length > 60) continue;
        counts.set(n, (counts.get(n) || 0) + 1);
      }
    }
  }
  return [...counts].sort((a, b) => b[1] - a[1]).map(([name, count]) => ({ name, syn: [], cat: '', desc: '', count, harvested: true }));
}

export class TagIndex {
  constructor(tags = []) { this.setTags(tags); }
  setTags(tags) {
    this.tags = tags;
    this.low = tags.map(t => t.name.toLowerCase());
    this.synLow = tags.map(t => (t.syn || []).join('|').toLowerCase());
    this.categories = [...new Set(tags.map(t => t.cat).filter(Boolean))].sort();
  }
  search(query, { similar = false, category = '', limit = 12 } = {}) {
    const q = query.toLowerCase().replace(/_/g, ' ').trim();
    if (!q) return [];
    const starts = [], contains = [], syn = [];
    for (let i = 0; i < this.tags.length; i++) {
      if (category && this.tags[i].cat !== category) continue;
      const n = this.low[i];
      if (n.startsWith(q)) starts.push(i);
      else if (contains.length < limit * 4 && n.includes(q)) contains.push(i);
      else if (similar && syn.length < limit * 4 && this.synLow[i] && this.synLow[i].includes(q)) syn.push(i);
      if (starts.length >= limit * 4) break;
    }
    const byCount = (a, b) => (this.tags[b].count || 0) - (this.tags[a].count || 0);
    starts.sort(byCount);
    return [...starts, ...contains.sort(byCount), ...syn.sort(byCount)].slice(0, limit).map(i => this.tags[i]);
  }
  random(n, rng = Math.random) {
    const pool = this.tags.filter(t => t.cat !== 'Artist' && t.cat !== 'Meta');
    const out = new Set();
    const max = Math.min(n, pool.length);
    let guard = 0;
    while (out.size < max && guard++ < max * 20) out.add(pool[Math.floor(rng() * pool.length)].name);
    return [...out];
  }
}
