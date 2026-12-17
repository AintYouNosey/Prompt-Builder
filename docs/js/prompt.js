// Prompt assembly, weights, conflict detection and character formatting.

// Split a prompt into tags on top-level commas (commas inside brackets are kept).
export function splitTags(str) {
  if (!str) return [];
  const out = [];
  let depth = 0, cur = '';
  for (const ch of str) {
    if (ch === '(' || ch === '[' || ch === '{') depth++;
    else if ((ch === ')' || ch === ']' || ch === '}') && depth > 0) depth--;
    if (ch === ',' && depth === 0) { if (cur.trim()) out.push(cur.trim()); cur = ''; continue; }
    cur += ch;
  }
  if (cur.trim()) out.push(cur.trim());
  return out;
}

// Comparable form of a tag: no weights, brackets or underscores, lower case.
export function normTag(tag) {
  return String(tag)
    .toLowerCase()
    .replace(/\\([()])/g, '$1')
    .replace(/:\s*-?\d*\.?\d+\s*\)/g, ')')
    .replace(/\)\s*-?\d*\.?\d+/g, ')')
    .replace(/\)[+-]+/g, ')')
    .replace(/[()[\]{}]/g, '')
    .replace(/_/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function cleanPart(s) {
  return (s || '').trim().replace(/^[,\s]+|[,\s]+$/g, '');
}

export function joinParts(parts) {
  return parts.map(cleanPart).filter(Boolean).join(', ');
}

const RX_A1111 = /\(([^():]+?):\s*(-?\d*\.?\d+)\)/g;
const RX_INVOKE = /\(([^():]+?)\)(-?\d*\.?\d+)/g;

// Weighted tags such as (watercolor:1.3) or (watercolor)1.3
export function findWeights(text) {
  const found = [];
  if (!text) return found;
  for (const m of text.matchAll(RX_A1111)) found.push({ tag: m[1].trim(), norm: normTag(m[1]), weight: parseFloat(m[2]), form: 'a1111' });
  for (const m of text.matchAll(RX_INVOKE)) found.push({ tag: m[1].trim(), norm: normTag(m[1]), weight: parseFloat(m[2]), form: 'invoke' });
  return found;
}

export function fmtWeight(w) {
  return (Math.round(w * 100) / 100).toFixed(2).replace(/0$/, '');
}

// overrides: { normTag: weight }
export function applyWeights(text, overrides) {
  if (!text || !overrides || !Object.keys(overrides).length) return text || '';
  return text
    .replace(RX_A1111, (all, tag) => {
      const w = overrides[normTag(tag)];
      return w === undefined ? all : `(${tag}:${fmtWeight(w)})`;
    })
    .replace(RX_INVOKE, (all, tag) => {
      const w = overrides[normTag(tag)];
      return w === undefined ? all : `(${tag})${fmtWeight(w)}`;
    });
}

export function dedupeTags(text) {
  const seen = new Set();
  const out = [];
  for (const t of splitTags(text)) {
    const n = normTag(t);
    if (n === 'break') { out.push(t); continue; }
    if (seen.has(n)) continue;
    seen.add(n);
    out.push(t);
  }
  return out.join(', ');
}

// contributors: [{ label, pos, neg }]
export function assemble(contributors, { overrides = {}, dedupe = false } = {}) {
  let positive = joinParts(contributors.map(c => applyWeights(c.pos, overrides)));
  let negative = joinParts(contributors.map(c => applyWeights(c.neg, overrides)));
  if (dedupe) { positive = dedupeTags(positive); negative = dedupeTags(negative); }
  return { positive, negative };
}

export function blockFormat(positive, negative) {
  return `POSITIVE:\n${positive}\n\nNEGATIVE:\n${negative}`;
}

// Style names listed after "Conflicts:" in a description.
export function declaredConflicts(description) {
  const i = (description || '').indexOf('Conflicts:');
  if (i < 0) return [];
  return [...description.slice(i + 10).matchAll(/[A-Z][A-Z0-9]*_[A-Za-z0-9_]+/g)].map(m => m[0]);
}

// contributors: [{ label, name?, pos, neg, description? }]
export function detectConflicts(contributors) {
  const msgs = [];
  const seen = new Set();
  const names = new Set(contributors.map(c => c.name).filter(Boolean));
  for (const c of contributors) {
    for (const other of declaredConflicts(c.description)) {
      if (names.has(other)) {
        const key = [c.name, other].sort().join('|') + '|declared';
        if (!seen.has(key)) { seen.add(key); msgs.push(`${c.label} is marked as conflicting with ${other}`); }
      }
    }
  }
  const negs = contributors.map(c => new Set(splitTags(c.neg).map(normTag).filter(t => t && t !== 'break')));
  contributors.forEach((a, ai) => {
    const posTags = splitTags(a.pos).map(t => [t, normTag(t)]);
    contributors.forEach((b, bi) => {
      if (ai === bi) return;
      const clash = [];
      for (const [raw, n] of posTags) if (n && n !== 'break' && negs[bi].has(n)) clash.push(n);
      if (clash.length) {
        const key = `${ai}>${bi}`;
        if (!seen.has(key)) {
          seen.add(key);
          const shown = [...new Set(clash)].slice(0, 4).join(', ');
          msgs.push(`${a.label} adds "${shown}" but ${b.label} excludes it`);
        }
      }
    });
  });
  return msgs;
}

// ---- Character builder ----

export const CHARACTER_FIELDS = [
  { group: 'Body', key: 'gender', label: 'Gender' },
  { group: 'Body', key: 'species', label: 'Species' },
  { group: 'Body', key: 'age', label: 'Age' },
  { group: 'Body', key: 'build', label: 'Build' },
  { group: 'Body', key: 'height', label: 'Height' },
  { group: 'Body', key: 'skin', label: 'Skin', furryLabel: 'Fur colour' },
  { group: 'Face', key: 'eyeColour', label: 'Eye colour' },
  { group: 'Face', key: 'eyeShape', label: 'Eye shape' },
  { group: 'Face', key: 'nose', label: 'Nose' },
  { group: 'Face', key: 'lips', label: 'Lips' },
  { group: 'Face', key: 'facialHair', label: 'Facial hair' },
  { group: 'Face', key: 'expression', label: 'Expression' },
  { group: 'Hair', key: 'hairColour', label: 'Colour' },
  { group: 'Hair', key: 'hairStyle', label: 'Style' },
  { group: 'Hair', key: 'hairLength', label: 'Length' },
  { group: 'Hair', key: 'hairTexture', label: 'Texture' },
  { group: 'Clothing', key: 'top', label: 'Top' },
  { group: 'Clothing', key: 'bottom', label: 'Bottom' },
  { group: 'Clothing', key: 'footwear', label: 'Footwear' },
  { group: 'Clothing', key: 'accessories', label: 'Accessories' },
  { group: 'Clothing', key: 'outfitStyle', label: 'Outfit style' },
];

function suffix(v, word, alsoSkip = []) {
  const low = v.toLowerCase();
  if (low.includes(word) || alsoSkip.some(w => low.includes(w))) return v;
  return `${v} ${word}`;
}

export function formatCharacter(fields = {}, furry = false) {
  const f = k => (fields[k] || '').trim();
  const out = [];
  const push = v => { if (v) out.push(v); };
  if (furry && !f('species')) push('anthro');
  push(f('gender'));
  push(f('species'));
  if (f('age')) push(/^\d+(\.\d+)?$/.test(f('age')) ? `${f('age')} years old` : f('age'));
  if (f('build')) push(suffix(f('build'), 'build', ['body', 'figure', 'physique']));
  if (f('height')) push(/(\d|cm|ft|')\s*"?$/.test(f('height')) ? `${f('height')} tall` : f('height'));
  if (f('skin')) push(furry ? suffix(f('skin'), 'fur') : suffix(f('skin'), 'skin'));
  if (f('eyeColour')) push(suffix(f('eyeColour'), 'eyes'));
  if (f('eyeShape')) push(suffix(f('eyeShape'), 'eyes'));
  if (f('nose')) push(suffix(f('nose'), 'nose'));
  if (f('lips')) push(suffix(f('lips'), 'lips'));
  if (f('facialHair')) push(suffix(f('facialHair'), 'facial hair', ['beard', 'moustache', 'mustache', 'stubble', 'goatee', 'sideburns', 'clean-shaven', 'clean shaven']));
  push(f('expression'));
  if (f('hairColour')) push(suffix(f('hairColour'), 'hair'));
  if (f('hairStyle')) push(suffix(f('hairStyle'), 'hairstyle', ['hair', 'braid', 'ponytail', 'bun', 'twintails', 'bob', 'mohawk', 'dreadlocks']));
  if (f('hairLength')) push(suffix(f('hairLength'), 'hair'));
  if (f('hairTexture')) push(suffix(f('hairTexture'), 'hair'));
  push(f('top'));
  push(f('bottom'));
  push(f('footwear'));
  push(f('accessories'));
  if (f('outfitStyle')) push(suffix(f('outfitStyle'), 'outfit', ['clothes', 'clothing', 'attire', 'fashion', 'uniform', 'costume', 'wear']));
  push(cleanPart(f('extraPositive')));
  return out.join(', ');
}

// ---- Randomness ----

export function pickRandom(arr, rng = Math.random) {
  return arr.length ? arr[Math.floor(rng() * arr.length)] : undefined;
}

// Random index different from `current` when the list allows it.
export function pickDifferentIndex(len, current, rng = Math.random) {
  if (len <= 0) return -1;
  if (len === 1) return 0;
  if (!(current >= 0 && current < len)) return Math.floor(rng() * len);
  let i = Math.floor(rng() * (len - 1));
  if (i >= current) i++;
  return i;
}
