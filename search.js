// VaYu Prism Assist - knowledge base parser and search
// Copyright (c) 2026 VaYu Trade (www.vayutrade.com)
//
// Splits a Markdown knowledge base into sections (by heading), then ranks
// sections for a question with BM25, heading boosts, phrase bonuses and a
// small trading-term synonym list. Runs entirely in the browser.

export const STOP = new Set((
  'a an and are as at be but by can do does did for from has have how i if in into is it its ' +
  'me my of on or so than that the their them then there these they this to was we what when ' +
  'where which while who why will with would you your should could about after before again ' +
  'any also all just only very please must tell explain show give need want get got does doing done ' +
  'happen happens happened work works working use used using'
).split(/\s+/));

// Query expansion. Keys are tokens the user may type; values are extra
// tokens searched with lower weight.
const SYNONYMS = {
  sl: ['stop', 'loss', 'stoploss'],
  stoploss: ['sl', 'stop', 'loss'],
  tp: ['take', 'profit', 'takeprofit'],
  takeprofit: ['tp', 'take', 'profit'],
  be: ['breakeven', 'beven'],
  breakeven: ['beven', 'be'],
  beven: ['breakeven'],
  hotkey: ['key', 'keyboard', 'shortcut'],
  shortcut: ['hotkey', 'key'],
  key: ['hotkey'],
  buy: ['long'],
  long: ['buy'],
  sell: ['short'],
  short: ['sell'],
  default: ['defaults', 'input'],
  setting: ['input', 'settings'],
  input: ['setting', 'inputs'],
  trail: ['trailing'],
  trailing: ['trail'],
  lot: ['lots', 'volume'],
  brick: ['bricks', 'renko'],
  renko: ['brick'],
  candle: ['candles', 'bar'],
  bar: ['bars', 'candle'],
  exit: ['close', 'exits'],
  close: ['exit'],
  entry: ['entries', 'enter'],
  enter: ['entry'],
  reverse: ['reversal', 'flip'],
  pending: ['order'],
  delete: ['deleted', 'remove', 'cancel'],
  cancel: ['delete', 'esc'],
  filter: ['filters'],
  // How traders say it vs how the knowledge base names it
  flip: ['loop', 'reverse', 'reversal'],
  round: ['loop', 'cycle'],
  cycle: ['loop', 'round'],
  loop: ['cycle'],
  recovery: ['loop', 'cycle'],
  martingale: ['loop', 'lot', 'step'],
  increase: ['grow', 'step', 'bigger'],
  grow: ['increase', 'step'],
  double: ['step', 'grow'],
  line: ['w', 'e', 'level'],
  level: ['line'],
  box: ['g', 'range'],
  range: ['box'],
  target: ['tp'],
  profit: ['tp'],
  stop: ['sl'],
  protect: ['protection', 'lock'],
  setup: ['setting', 'start'],
  start: ['setup'],
  why: ['reason'],
  wait: ['block', 'resume'],
};

function stem(w) {
  if (w.length > 5 && w.endsWith('ing')) return w.slice(0, -3);
  if (w.length > 4 && w.endsWith('ies')) return w.slice(0, -3) + 'y';
  if (w.length > 4 && /(ss|x|z|ch|sh)es$/.test(w)) return w.slice(0, -2);
  if (w.length > 3 && w.endsWith('s') && !w.endsWith('ss')) return w.slice(0, -1);
  if (w.length > 5 && w.endsWith('ed')) return w.slice(0, -2);
  return w;
}

// Tokenizes text. Compounds such as "E-EXIT", "MOM_v2", "InpEExitWakeUp",
// "W/E/D" give the whole compound (joined) and its parts.
export function tokenize(text, { keepStop = false } = {}) {
  const out = [];
  const raw = String(text).match(/[A-Za-z0-9][A-Za-z0-9_\-./+]*[A-Za-z0-9]|[A-Za-z0-9]/g) || [];
  for (const r of raw) {
    const joined = r.toLowerCase().replace(/[_\-./+]/g, '');
    const parts = r
      .replace(/([a-z])([A-Z])/g, '$1 $2')
      .replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2')
      .split(/[_\-./+\s]+/)
      .map(p => p.toLowerCase())
      .filter(Boolean);
    const push = t => {
      if (!t) return;
      if (!keepStop && STOP.has(t)) return;
      out.push(/^\d/.test(t) ? t : stem(t));
    };
    if (parts.length > 1) {
      push(joined);
      for (const p of parts) push(p);
    } else {
      push(parts[0] || joined);
    }
  }
  return out;
}

// Splits on headings. Each section keeps its heading path (breadcrumb).
// Long sections are split on blank lines into parts of about maxChars.
const BOLD_LEAD = /^\*\*([^*\n]{3,200}?)\*\*/;

export function parseKnowledgeBase(md, { maxChars = 2200 } = {}) {
  const lines = String(md).replace(/\r\n?/g, '\n').split('\n');
  const sections = [];
  const stack = []; // {level, title}
  let cur = { level: 0, title: 'Introduction', path: [], body: [] };
  let inFence = false;

  const push = (level, title, path, body) => {
    const pieces = splitBody(body, maxChars);
    pieces.forEach((text, i) => {
      sections.push({
        id: sections.length,
        level,
        title: title + (pieces.length > 1 ? ` (part ${i + 1})` : ''),
        baseTitle: title,
        path: path.slice(),
        text,
      });
    });
  };
  const flush = () => {
    const body = cur.body.join('\n').trim();
    if (!body) return;
    // FAQ style: paragraphs that open with a bold question or statement
    // become entries of their own (with any table or note that follows).
    const blocks = body.split(/\n\s*\n/);
    const isLead = b => BOLD_LEAD.test(b.trim());
    if (blocks.filter(isLead).length >= 2) {
      const groups = [];
      let intro = [];
      for (const b of blocks) {
        if (isLead(b)) groups.push({ title: BOLD_LEAD.exec(b.trim())[1].trim(), blocks: [b] });
        else if (groups.length) groups[groups.length - 1].blocks.push(b);
        else intro.push(b);
      }
      if (intro.join('').trim()) push(cur.level, cur.title, cur.path, intro.join('\n\n').trim());
      for (const g of groups) {
        const t = g.title.replace(/[*_`]/g, '').slice(0, 140);
        push(cur.level + 1, t, [...cur.path, cur.title], g.blocks.join('\n\n').trim());
      }
      return;
    }
    push(cur.level, cur.title, cur.path, body);
  };

  for (const line of lines) {
    if (/^\s*(```|~~~)/.test(line)) inFence = !inFence;
    const m = !inFence && /^(#{1,6})\s+(.*?)\s*#*\s*$/.exec(line);
    if (m) {
      flush();
      const level = m[1].length;
      const title = m[2].replace(/\*\*|__|`/g, '').trim() || 'Untitled';
      while (stack.length && stack[stack.length - 1].level >= level) stack.pop();
      const path = stack.map(s => s.title);
      stack.push({ level, title });
      cur = { level, title, path, body: [] };
    } else {
      cur.body.push(line);
    }
  }
  flush();
  return sections;
}

function splitBody(body, maxChars) {
  if (body.length <= maxChars) return [body];
  const blocks = body.split(/\n\s*\n/);
  const out = [];
  let buf = '';
  for (const b of blocks) {
    if (buf && buf.length + b.length + 2 > maxChars) {
      out.push(buf.trim());
      buf = '';
    }
    if (b.length > maxChars * 1.6) {
      // A very long block (e.g. a big table): split by lines.
      const ls = b.split('\n');
      const header = /^\s*\|/.test(ls[0]) && /^\s*\|?\s*:?-{2,}/.test(ls[1] || '') ? ls.slice(0, 2).join('\n') + '\n' : '';
      let chunk = buf ? buf + '\n\n' : '';
      buf = '';
      for (let i = 0; i < ls.length; i++) {
        if (chunk.length + ls[i].length > maxChars && chunk.trim()) {
          out.push(chunk.trim());
          chunk = header && i > 1 ? header : '';
        }
        chunk += ls[i] + '\n';
      }
      buf = chunk;
    } else {
      buf += (buf ? '\n\n' : '') + b;
    }
  }
  if (buf.trim()) out.push(buf.trim());
  return out;
}

export class KnowledgeIndex {
  constructor(sections) {
    this.sections = sections;
    this.docs = sections.map(s => {
      const titleTokens = tokenize(s.baseTitle);
      const pathTokens = tokenize(s.path.join(' '));
      const bodyTokens = tokenize(s.text);
      const tf = new Map();
      const add = (t, w) => tf.set(t, (tf.get(t) || 0) + w);
      for (const t of bodyTokens) add(t, 1);
      for (const t of titleTokens) add(t, 3);
      for (const t of new Set(pathTokens)) add(t, 1);
      const len = bodyTokens.length + titleTokens.length * 3 + pathTokens.length;
      return { tf, len, titleSet: new Set(titleTokens), lower: (s.title + '\n' + s.text).toLowerCase() };
    });
    this.df = new Map();
    for (const d of this.docs) for (const t of d.tf.keys()) this.df.set(t, (this.df.get(t) || 0) + 1);
    this.avgLen = this.docs.reduce((a, d) => a + d.len, 0) / Math.max(1, this.docs.length);
    this.N = this.docs.length;
    // Topic of each entry: its own heading, or the heading it sits under.
    this.groupKey = sections.map(s => (s.level >= 3 && s.path.length ? s.path[s.path.length - 1] : s.baseTitle).toLowerCase());
  }

  idf(t) {
    const df = this.df.get(t) || 0;
    return Math.log(1 + (this.N - df + 0.5) / (df + 0.5));
  }

  search(query, { limit = 6 } = {}) {
    const qTokens = [...new Set(tokenize(query))];
    if (!qTokens.length) return [];
    const weights = new Map();
    for (const t of qTokens) weights.set(t, 1);
    for (const t of qTokens) {
      for (const s of SYNONYMS[t] || []) {
        const st = stem(s);
        if (!weights.has(st)) weights.set(st, 0.45);
      }
    }
    // Exact phrases from the query: quoted text, and adjacent word pairs.
    const words = (String(query).toLowerCase().match(/[a-z0-9][a-z0-9_\-./]*/g) || []).filter(w => !STOP.has(w));
    const phrases = [];
    for (const q of String(query).matchAll(/"([^"]+)"/g)) phrases.push(q[1].toLowerCase());
    for (let i = 0; i + 1 < words.length; i++) phrases.push(words[i] + ' ' + words[i + 1]);
    const rawTerms = (String(query).match(/[A-Za-z0-9][A-Za-z0-9_]*/g) || [])
      .filter(w => w.length > 3 && /[a-z][A-Z]|_|[A-Za-z]\d/.test(w))
      .map(w => w.toLowerCase());

    const k1 = 1.2, b = 0.75;
    const scored = [];
    this.docs.forEach((d, i) => {
      let score = 0;
      let matched = 0;
      for (const [t, w] of weights) {
        const f = d.tf.get(t);
        if (!f) continue;
        if (w === 1) matched++;
        const norm = f * (k1 + 1) / (f + k1 * (1 - b + b * d.len / this.avgLen));
        score += w * this.idf(t) * norm;
      }
      if (!score) return;
      for (const p of phrases) if (d.lower.includes(p)) score += 1.5;
      // Exact identifiers (e.g. InpEExitWakeUp) typed by the user.
      for (const r of rawTerms) if (d.lower.includes(r)) score += 2;
      // Reward covering more of the question's distinct terms.
      score *= 0.6 + 0.4 * (matched / qTokens.length);
      // A heading that says what the question asks is a strong sign.
      const inTitle = qTokens.filter(t => d.titleSet.has(t)).length / qTokens.length;
      if (inTitle >= 0.5) score += 8 * inTitle * inTitle;
      scored.push({ index: i, score });
    });
    // Topic boost: entries under a heading where many entries match (for
    // example the FLIP ON LOOP FAQ) rank higher together.
    const groups = new Map();
    for (const r of scored) {
      const key = this.groupKey[r.index];
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(r.score);
    }
    const strength = new Map();
    for (const [k, arr] of groups) {
      arr.sort((x, y) => y - x);
      strength.set(k, arr.slice(0, 4).reduce((a, v) => a + v, 0));
    }
    for (const r of scored) {
      const g = strength.get(this.groupKey[r.index]) || 0;
      r.score += 0.14 * (g - r.score);
    }
    scored.sort((a, b2) => b2.score - a.score);
    const top = scored.slice(0, limit);
    const best = top.length ? top[0].score : 0;
    return top.map(r => ({ ...this.sections[r.index], score: r.score, relative: best ? r.score / best : 0, terms: [...weights.keys()] }));
  }
}

// Guesses the build from the file name or first heading, e.g.
// VaYu_Prism360_v5_539_KnowledgeBase.md -> "v5 build 5.39".
export function guessBuild(fileName, md) {
  const m = /v(\d)[_\s-]+(\d)(\d{2})/i.exec(fileName || '');
  if (m) return `v${m[1]} build ${m[2]}.${m[3]}`;
  const h = /^#\s+(.*)$/m.exec(md || '');
  return h ? h[1].slice(0, 60) : '';
}
