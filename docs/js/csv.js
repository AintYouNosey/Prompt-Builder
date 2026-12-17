// CSV parsing and writing for Forge/A1111 style files.
// Format: name,prompt,negative_prompt[,description,category]

export function parseCSV(text) {
  if (text.charCodeAt(0) === 0xfeff) text = text.slice(1);
  const rows = [];
  let row = [];
  let field = '';
  let inQuotes = false;
  let i = 0;
  const n = text.length;
  while (i < n) {
    const c = text[i];
    if (inQuotes) {
      if (c === '"') {
        if (text[i + 1] === '"') { field += '"'; i += 2; continue; }
        inQuotes = false; i++; continue;
      }
      field += c; i++; continue;
    }
    if (c === '"') { inQuotes = true; i++; continue; }
    if (c === ',') { row.push(field); field = ''; i++; continue; }
    if (c === '\r' || c === '\n') {
      row.push(field); field = '';
      rows.push(row); row = [];
      if (c === '\r' && text[i + 1] === '\n') i++;
      i++; continue;
    }
    field += c; i++;
  }
  if (field !== '' || row.length) { row.push(field); rows.push(row); }
  return rows.filter(r => !(r.length === 1 && r[0].trim() === ''));
}

const HEADER_ALIASES = {
  name: ['name', 'style', 'style_name', 'title'],
  prompt: ['prompt', 'positive', 'positive_prompt'],
  negative_prompt: ['negative_prompt', 'negative', 'neg', 'negative prompt'],
  description: ['description', 'desc', 'notes'],
  category: ['category', 'cat', 'group'],
};

export function parseStylesCSV(text) {
  const rows = parseCSV(text);
  const warnings = [];
  if (!rows.length) return { styles: [], warnings: ['File is empty'] };
  const head = rows[0].map(h => h.trim().toLowerCase());
  let map = null;
  if (HEADER_ALIASES.name.some(a => head.includes(a))) {
    map = {};
    for (const [key, aliases] of Object.entries(HEADER_ALIASES)) {
      const idx = head.findIndex(h => aliases.includes(h));
      if (idx >= 0) map[key] = idx;
    }
  }
  const body = map ? rows.slice(1) : rows;
  if (!map) {
    map = { name: 0, prompt: 1, negative_prompt: 2, description: 3, category: 4 };
    warnings.push('No header row found; assumed name,prompt,negative_prompt order');
  }
  const styles = [];
  const seen = new Set();
  body.forEach((r, i) => {
    const get = k => (map[k] !== undefined && r[map[k]] !== undefined ? r[map[k]] : '').trim();
    const name = get('name');
    if (!name) return;
    if (seen.has(name)) warnings.push(`Row ${i + 2}: duplicate name "${name}" kept`);
    seen.add(name);
    styles.push({
      name,
      prompt: get('prompt'),
      negative_prompt: get('negative_prompt'),
      description: get('description'),
      category: get('category'),
    });
  });
  return { styles, warnings };
}

function q(v) {
  v = v == null ? '' : String(v);
  return /[",\r\n]/.test(v) || /^\s|\s$/.test(v) ? '"' + v.replace(/"/g, '""') + '"' : v;
}

export function toStylesCSV(styles) {
  const lines = ['name,prompt,negative_prompt,description,category'];
  for (const s of styles) {
    lines.push([s.name, s.prompt, s.negative_prompt, s.description || '', s.category || ''].map(q).join(','));
  }
  return lines.join('\r\n') + '\r\n';
}

export function parseWildcardText(text) {
  if (text.charCodeAt(0) === 0xfeff) text = text.slice(1);
  return text.split(/\r\n|\r|\n/).map(l => l.trim()).filter(l => l && !l.startsWith('#'));
}

// Category from explicit column, else the name prefix before the first underscore.
export function categoryOf(style) {
  if (style.category && style.category.trim()) return style.category.trim().toUpperCase();
  const i = style.name.indexOf('_');
  return i > 0 ? style.name.slice(0, i).toUpperCase() : 'UNCATEGORISED';
}

export function displayName(style) {
  const cat = categoryOf(style);
  let n = style.name;
  if (n.toUpperCase().startsWith(cat + '_')) n = n.slice(cat.length + 1);
  return n.replace(/_/g, ' ');
}
