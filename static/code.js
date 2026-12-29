// Visualizador de código XML/XSD: realce, dobras, links e rolagem virtual (sem dependências).
'use strict';
(() => {
  const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const TOKEN = /<!--[\s\S]*?(?:-->|$)|<!\[CDATA\[[\s\S]*?(?:\]\]>|$)|<\?[\s\S]*?(?:\?>|$)|<!DOCTYPE(?:"[^"]*"|'[^']*'|\[[\s\S]*?\]\s*(?=>)|[^\[>"'])*>|<\/[^>]*>|<[^\s<>\/!?](?:"[^"]*"|'[^']*'|[^>"'])*>/g;
  const LINK_ATTRS = new Set(['type', 'ref', 'base', 'itemType', 'memberTypes', 'substitutionGroup', 'element', 'schemaLocation']);
  const LH = 19, EXTRA = 60, MAX_LINE = 20000;

  function tokenize(text) {
    const out = [];
    for (const m of text.matchAll(TOKEN)) {
      const t = m[0];
      const k = t.startsWith('<!--') ? 'com' : t.startsWith('<![') ? 'cdata' : t.startsWith('<?') || t.startsWith('<!') ? 'pi' : t[1] === '/' ? 'close' : 'tag';
      out.push({ s: m.index, e: m.index + t.length, k, self: k === 'tag' && t.endsWith('/>') });
    }
    return out;
  }

  /** Quebra e indenta as tags; não mexe em textos, comentários nem atributos. */
  function format(text) {
    let out = '', depth = 0, pos = 0, prev = null;
    for (const t of tokenize(text)) {
      const gap = text.slice(pos, t.s), raw = text.slice(t.s, t.e);
      if (t.k === 'close') depth = Math.max(0, depth - 1);
      if (gap.trim() || t.k === 'cdata' || prev?.k === 'cdata') out += gap + raw;
      else if (prev && !(t.k === 'close' && prev.k === 'tag' && !prev.self)) out += '\n' + '  '.repeat(depth) + raw;
      else out += raw;
      if (t.k === 'tag' && !t.self) depth++;
      pos = t.e; prev = t;
    }
    return out + text.slice(pos).trimEnd();
  }

  /** Texto indexado: linhas, tokens e elementos (na mesma ordem do DOM). */
  class Doc {
    constructor(text) {
      this.text = text;
      this.starts = [0];
      this.maxLen = 0;
      for (let i = text.indexOf('\n'); i >= 0; i = text.indexOf('\n', i + 1)) {
        this.maxLen = Math.max(this.maxLen, i - this.starts[this.starts.length - 1]);
        this.starts.push(i + 1);
      }
      this.maxLen = Math.max(this.maxLen, text.length - this.starts[this.starts.length - 1]);
      this.tokens = tokenize(text);
      this.els = [];
      this.folds = new Map(); // linha inicial -> elemento mais externo que começa nela
      const stack = [];
      for (const t of this.tokens) {
        if (t.k === 'tag') {
          const el = { i: this.els.length, s: t.s, e: t.e, line: this.lineOf(t.s), endLine: this.lineOf(t.e - 1), tagEnd: this.lineOf(t.e - 1), depth: stack.length, p: stack.length ? stack[stack.length - 1].i : -1 };
          t.i = el.i;
          this.els.push(el);
          if (!t.self) stack.push(el);
        } else if (t.k === 'close' && stack.length) {
          const el = stack.pop();
          el.e = t.e; el.endLine = this.lineOf(t.e - 1);
        }
      }
      for (const el of this.els) if (el.endLine > el.line && !this.folds.has(el.line)) this.folds.set(el.line, el);
    }
    get lines() { return this.starts.length; }
    lineOf(off) {
      let a = 0, b = this.starts.length - 1;
      while (a < b) { const m = (a + b + 1) >> 1; if (this.starts[m] <= off) a = m; else b = m - 1; }
      return a;
    }
    lineEnd(l) { return l + 1 < this.starts.length ? this.starts[l + 1] - 1 : this.text.length; }
    lineText(l) { return this.text.slice(this.starts[l], this.lineEnd(l)); }
    /** Para cada linha, o elemento mais interno já aberto quando ela começa (-1 = nenhum). */
    ctx() {
      if (!this._ctx) {
        this._ctx = new Int32Array(this.lines).fill(-1);
        for (const el of this.els) this._ctx.fill(el.i, el.line + 1, el.endLine + 1);
      }
      return this._ctx;
    }
    /** Elemento de uma linha: o primeiro que começa nela, senão o mais interno que a contém. */
    elementAt(line) {
      let best = null;
      for (const el of this.els) {
        if (el.line > line) break;
        if (el.line === line) return el;
        if (el.endLine >= line) best = el;
      }
      return best;
    }
    firstToken(off) {
      let a = 0, b = this.tokens.length;
      while (a < b) { const m = (a + b) >> 1; if (this.tokens[m].e <= off) a = m + 1; else b = m; }
      return a;
    }
    /** Partes coloridas de um token: [início, fim, classe, atributo?] */
    pieces(t) {
      if (t.p) return t.p;
      if (t.k !== 'tag' && t.k !== 'close') return (t.p = [[t.s, t.e, 'x-' + t.k]]);
      const raw = this.text.slice(t.s, t.e), p = [];
      const name = /^<\/?[^\s\/>]+/.exec(raw)?.[0] || raw;
      let pos = name.length;
      p.push([t.s, t.s + pos, 'x-tag']);
      if (t.k === 'tag') {
        for (const m of raw.slice(pos).matchAll(/([^\s=\/>"']+)(\s*=\s*)("[^"]*"|'[^']*')/g)) {
          const s = t.s + name.length + m.index, v = s + m[1].length + m[2].length;
          if (s > t.s + pos) p.push([t.s + pos, s, 'x-tag']);
          p.push([s, s + m[1].length, 'x-att'], [s + m[1].length, v + 1, 'x-pun']);
          const val = m[3].slice(1, -1), end = v + m[3].length;
          if (LINK_ATTRS.has(m[1])) {
            for (const w of m[1] === 'memberTypes' ? val.matchAll(/\S+|\s+/g) : val ? [Object.assign([val], { index: 0 })] : []) {
              p.push([v + 1 + w.index, v + 1 + w.index + w[0].length, 'x-val', w[0].trim() ? m[1] : null]);
            }
          } else if (val) p.push([v + 1, end - 1, m[1] === 'name' ? 'x-name' : 'x-val']);
          p.push([end - 1, end, 'x-pun']);
          pos = end - t.s;
        }
      }
      if (t.s + pos < t.e) p.push([t.s + pos, t.e, 'x-tag']);
      return (t.p = p);
    }
  }

  // ---------------------------------------------------------------- comparação de linhas
  /** Casa duas listas de números (linhas) em ordem: âncoras únicas + Myers nos trechos restantes. */
  function matchLines(A, B) {
    const mA = new Int32Array(A.length).fill(-1), mB = new Int32Array(B.length).fill(-1);
    const pair = (a, b) => { mA[a] = b; mB[b] = a; };
    const todo = [[0, A.length, 0, B.length]];
    while (todo.length) {
      let [a0, a1, b0, b1] = todo.pop();
      while (a0 < a1 && b0 < b1 && A[a0] === B[b0]) pair(a0++, b0++);
      while (a0 < a1 && b0 < b1 && A[a1 - 1] === B[b1 - 1]) pair(--a1, --b1);
      if (a0 === a1 || b0 === b1) continue;
      const seen = new Map(); // linha -> [vezes em A, vezes em B, posição em B]
      for (let i = a0; i < a1; i++) { const s = seen.get(A[i]); s ? s[0]++ : seen.set(A[i], [1, 0, 0]); }
      for (let j = b0; j < b1; j++) { const s = seen.get(B[j]); if (s) { s[1]++; s[2] = j; } }
      const cand = [];
      for (let i = a0; i < a1; i++) { const s = seen.get(A[i]); if (s[0] === 1 && s[1] === 1) cand.push([i, s[2]]); }
      if (cand.length) {
        // maior sequência crescente das âncoras
        const tails = [], prev = new Int32Array(cand.length).fill(-1);
        cand.forEach(([, b], i) => {
          let lo = 0, hi = tails.length;
          while (lo < hi) { const m = (lo + hi) >> 1; if (cand[tails[m]][1] < b) lo = m + 1; else hi = m; }
          if (lo) prev[i] = tails[lo - 1];
          tails[lo] = i;
        });
        let ea = a1, eb = b1;
        for (let i = tails[tails.length - 1]; i >= 0; i = prev[i]) {
          const [a, b] = cand[i];
          pair(a, b);
          todo.push([a + 1, ea, b + 1, eb]);
          ea = a; eb = b;
        }
        todo.push([a0, ea, b0, eb]);
      } else myers(A, B, a0, a1, b0, b1, pair);
    }
    return [mA, mB];
  }

  function myers(A, B, a0, a1, b0, b1, pair) {
    const n = a1 - a0, m = b1 - b0, max = Math.min(n + m, 1000), off = max + 1;
    const V = new Int32Array(2 * max + 3), trace = [];
    for (let d = 0; d <= max; d++) {
      trace.push(V.slice(off - d - 1, off + d + 2));
      for (let k = -d; k <= d; k += 2) {
        let x = k === -d || (k !== d && V[off + k - 1] < V[off + k + 1]) ? V[off + k + 1] : V[off + k - 1] + 1;
        while (x < n && x - k < m && A[a0 + x] === B[b0 + x - k]) x++;
        V[off + k] = x;
        if (x < n || x - k < m) continue;
        let y = m; x = n;
        for (let e = d; e > 0; e--) {
          const T = trace[e], at = q => T[q + e + 1], q = x - y;
          const pk = q === -e || (q !== e && at(q - 1) < at(q + 1)) ? q + 1 : q - 1;
          const px = at(pk), py = px - pk;
          while (x > px && y > py) pair(a0 + --x, b0 + --y);
          x = px; y = py;
        }
        while (x > 0 && y > 0) pair(a0 + --x, b0 + --y);
        return;
      }
    }
    // diferentes demais: fica tudo como removido + incluído
  }

  /** Desliza um bloco só incluído (ou só removido) para que comece na abertura de um elemento. */
  function slide(X, mX, mY, doc) {
    const ctx = doc.ctx();
    for (let s = 0; s < X.length; s++) {
      if (mX[s] >= 0) continue;
      let e = s;
      while (e < X.length && mX[e] < 0) e++;
      const before = s ? mX[s - 1] : -1, after = e < X.length ? mX[e] : mY.length;
      if (before + 1 === after) {
        let up = 0, down = 0;
        while (s - 1 - up >= 0 && mX[s - 1 - up] >= 0 && X[s - 1 - up] === X[e - 1 - up]) up++;
        while (e + down < X.length && mX[e + down] >= 0 && X[s + down] === X[e + down]) down++;
        let best = 0, score = Infinity;
        for (let k = -up; k <= down; k++) {
          const t = doc.lineText(s + k).trim(), el = ctx[s + k];
          const v = (!t || t.startsWith('</') ? 1000 : 0) + (el < 0 ? 0 : doc.els[el].depth + 1);
          if (v <= score) { score = v; best = k; }
        }
        const move = (from, to) => { mX[to] = mX[from]; mY[mX[to]] = to; mX[from] = -1; };
        for (; best < 0; best++) move(--s, --e);
        for (; best > 0; best--) move(e++, s++);
      }
      s = e;
    }
  }

  const words = s => s.match(/[\p{L}\p{N}_.\-]+|\s+|[^\p{L}\p{N}_.\-\s]/gu) || [];
  function lineSig(raw) {
    const t = raw.trim();
    const cnt = new Map();
    for (const w of words(t)) if (/[\p{L}\p{N}]/u.test(w)) cnt.set(w, (cnt.get(w) || 0) + 1);
    let n = 0;
    for (const c of cnt.values()) n += c;
    return { t: t.replace(/\s+/g, ' '), tag: /^<(\/?[^\s\/>]+)/.exec(t)?.[1] || '', id: /\s(?:name|ref|value)\s*=\s*["']([^"']*)/.exec(t)?.[1], cnt, n };
  }
  /** Semelhança de duas linhas; 0 = não são versões da mesma linha. */
  function similar(x, y) {
    if (x.t === y.t) return 3;
    if (x.tag !== y.tag || x.id !== y.id || !x.t || !y.t) return 0;
    let c = 0;
    for (const [w, k] of x.cnt) c += Math.min(k, y.cnt.get(w) || 0);
    const dice = x.n + y.n ? (2 * c) / (x.n + y.n) : 0;
    return x.id !== undefined ? 1 + dice : dice >= 0.4 ? dice : 0;
  }
  /** Dentro de um trecho trocado, junta a linha antiga com a sua versão nova. */
  function alignHunk(X, Y) {
    const n = X.length, m = Y.length, out = [];
    if (!n || !m) return out;
    if (n * m > 250000) {
      const ids = new Map(), num = s => { const k = s.id === undefined ? s.t : s.tag + '|' + s.id; if (!ids.has(k)) ids.set(k, ids.size); return ids.get(k); };
      matchLines(X.map(num), Y.map(num))[0].forEach((b, a) => { if (b >= 0) out.push([a, b]); });
      return out;
    }
    const W = m + 1, S = new Float64Array((n + 1) * W), sim = new Float64Array(n * m);
    for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) {
      const v = sim[i * m + j] = similar(X[i], Y[j]);
      S[i * W + j] = Math.max(S[(i + 1) * W + j], S[i * W + j + 1], v ? v + S[(i + 1) * W + j + 1] : 0);
    }
    for (let i = 0, j = 0; i < n && j < m;) {
      const v = sim[i * m + j], c = S[i * W + j];
      if (v && c === v + S[(i + 1) * W + j + 1]) out.push([i++, j++]);
      else if (c === S[(i + 1) * W + j]) i++;
      else j++;
    }
    return out;
  }
  /** Partes que mudaram entre duas versões da linha: [[ini, fim]...] de cada lado. */
  function inlineDiff(sa, sb) {
    const A = words(sa), B = words(sb), ids = new Map();
    const num = w => { const k = /^\s+$/.test(w) ? ' ' : w; if (!ids.has(k)) ids.set(k, ids.size); return ids.get(k); };
    const [mA, mB] = matchLines(A.map(num), B.map(num));
    const ranges = (W, m) => {
      const r = [];
      let p = 0;
      W.forEach((w, i) => {
        if (m[i] < 0 && w.trim()) { const l = r[r.length - 1]; if (l && l[1] === p) l[1] = p + w.length; else r.push([p, p + w.length]); }
        p += w.length;
      });
      return r;
    };
    return [ranges(A, mA), ranges(B, mB)];
  }

  /**
   * O que a tela mostra: uma lista de linhas. Com um só Doc, as linhas dele; com dois,
   * as do novo com as removidas/antigas encaixadas no lugar.
   * linha = { k: '' | '+' | '-' | '~-' | '~+', d: Doc, l: linha, o: linha igual no antigo (ou -1), w: partes alteradas }
   */
  class Model {
    constructor(doc, old, isDiff) {
      this.doc = doc || old;
      this.alt = doc && old ? old : null;
      this.isDiff = !!isDiff;
      this.rows = [];
      this.hunks = [];
      this.stats = { added: 0, removed: 0, changed: 0 };
      this.folded = new Set();
      if (this.alt) this.compare(old, doc);
      else {
        const k = !isDiff ? '' : doc ? '+' : '-';
        for (let l = 0; l < this.doc.lines; l++) this.add(k && this.doc.lineText(l).trim() ? k : '', this.doc, l, -1);
      }
      this.rowNew = new Int32Array(this.doc.lines);
      this.rowOld = this.alt && new Int32Array(this.alt.lines).fill(-1);
      this.rows.forEach((r, i) => {
        if (r.d === this.doc) { this.rowNew[r.l] = i; if (r.o >= 0) this.rowOld[r.o] = i; } else this.rowOld[r.l] = i;
      });
      // linhas em branco que só existiam no antigo não aparecem: usam a linha anterior
      this.rowOld?.forEach((v, i, a) => { if (v < 0) a[i] = i ? a[i - 1] : 0; });
      let h = null;
      this.rows.forEach((r, i) => {
        if (r.k) { if (h) h.r1 = i; else this.hunks.push(h = { r0: i, r1: i }); } else if (r.d.lineText(r.l).trim()) h = null;
        if (r.k === '+') this.stats.added++; else if (r.k === '-') this.stats.removed++; else if (r.k === '~+') this.stats.changed++;
      });
    }
    add(k, d, l, o, w) { this.rows.push({ k, d, l, o, w }); }
    compare(a, b) {
      const ids = new Map([['', 0]]);
      const nums = d => Int32Array.from({ length: d.lines }, (_, l) => {
        const t = d.lineText(l).trim().replace(/\s+/g, ' ');
        if (!ids.has(t)) ids.set(t, ids.size);
        return ids.get(t);
      });
      const A = nums(a), B = nums(b);
      const [mA, mB] = matchLines(A, B);
      slide(B, mB, mA, b);
      slide(A, mA, mB, a);
      const del = i => { if (A[i]) this.add('-', a, i, -1); };
      const ins = j => this.add(B[j] ? '+' : '', b, j, -1);
      for (let i = 0, j = 0; i < A.length || j < B.length;) {
        const i0 = i, j0 = j;
        while (i < A.length && mA[i] < 0) i++;
        while (j < B.length && mB[j] < 0) j++;
        const sig = (d, s, e) => Array.from({ length: e - s }, (_, q) => lineSig(d.lineText(s + q)));
        let pi = i0, pj = j0;
        for (const [x, y] of i > i0 && j > j0 ? alignHunk(sig(a, i0, i), sig(b, j0, j)) : []) {
          while (pi < i0 + x) del(pi++);
          while (pj < j0 + y) ins(pj++);
          if (A[pi] === B[pj]) this.add('', b, pj, pi);
          else {
            const [wa, wb] = inlineDiff(a.lineText(pi), b.lineText(pj));
            const at = (d, l, w) => w.map(([s, e]) => ({ s: d.starts[l] + s, e: d.starts[l] + e }));
            this.add('~-', a, pi, -1, at(a, pi, wa));
            this.add('~+', b, pj, -1, at(b, pj, wb));
          }
          pi++; pj++;
        }
        while (pi < i) del(pi++);
        while (pj < j) ins(pj++);
        if (i < A.length && j < B.length) this.add('', b, j++, i++);
      }
    }
    rowOf(doc, line) { return doc === this.alt ? this.rowOld[line] : this.rowNew[line]; }
    /** Linha de uma row no doc pedido, ou -1. */
    lineIn(r, doc) { return r.d === doc ? r.l : doc === this.alt ? r.o : -1; }
    /** Marca em keep a linha e as tags de abertura e fechamento de todos os seus ancestrais. */
    keepChain(keep, i, seen) {
      const r = this.rows[i], ctx = r.d.ctx();
      keep[i] = 1;
      for (let e = ctx[r.l]; e >= 0; e = r.d.els[e].p) {
        const el = r.d.els[e];
        if (seen?.has(el)) break;
        seen?.add(el);
        for (let l = el.line; l <= el.tagEnd; l++) keep[this.rowOf(r.d, l)] = 1;
        keep[this.rowOf(r.d, el.endLine)] = 1;
      }
    }
    onlyDiffs() {
      const keep = new Uint8Array(this.rows.length), seen = new Set();
      this.rows.forEach((r, i) => { if (r.k) this.keepChain(keep, i, seen); });
      return keep;
    }
  }

  /** Componente que mostra um Model numa caixa com rolagem virtual. */
  class CodeView {
    /** opts: isLink(doc, tag, attr, valor), onLink(doc, tag, attr, valor), onPick(elemento) */
    constructor(box, opts) {
      this.box = box; this.opts = opts;
      this.model = this.doc = null; this.hits = new Map(); this.hit = null; this.mark = this.markDoc = null;
      this.keep = null; this.hunk = null;
      this.sizer = document.createElement('div'); this.sizer.className = 'cv-sizer';
      this.win = document.createElement('div'); this.win.className = 'cv-win';
      this.sizer.appendChild(this.win);
      box.addEventListener('scroll', () => this.draw());
      new ResizeObserver(() => this.draw()).observe(box);
      box.addEventListener('click', e => this.click(e));
    }

    /** only: mostra só as linhas alteradas e o caminho delas até a raiz. */
    show(model, only) {
      this.model = model; this.doc = model.doc; this.folded = model.folded;
      this.mark = this.markDoc = this.hit = this.hunk = null; this.hits = new Map();
      this.keep = only ? model.onlyDiffs() : null;
      this.box.innerHTML = '';
      this.box.appendChild(this.sizer);
      this.box.classList.toggle('cmp', model.isDiff);
      const len = Math.max(model.doc.maxLen, model.alt?.maxLen || 0);
      this.sizer.style.width = `calc(${Math.min(len, MAX_LINE) + 14}ch + 150px)`;
      this.layout();
    }
    setOnly(only) {
      if (!!this.keep === !!only) return;
      const i = this.mark && this.visible(this.markRow()) ? this.markRow() : this.topRow();
      const dy = (this.visOf(i)) * LH - this.box.scrollTop;
      this.keep = only ? this.model.onlyDiffs() : null;
      this.layout();
      this.box.scrollTop = Math.max(0, this.visOf(i) * LH - dy);
      this.draw(true);
    }
    message(html) { this.model = this.doc = this.mark = this.markDoc = null; this.box.innerHTML = `<div class="empty">${html}</div>`; }

    layout() {
      const m = this.model, d = this.doc;
      this.vis = []; // número da linha, ou { from, to } para um trecho igual escondido
      for (let i = 0; i < m.rows.length; i++) {
        if (this.keep && !this.keep[i]) {
          const from = i;
          let text = false;
          for (; i < m.rows.length && !this.keep[i]; i++) text = text || !!m.rows[i].d.lineText(m.rows[i].l).trim();
          i--;
          if (text) this.vis.push({ from, to: i });
          continue;
        }
        this.vis.push(i);
        const r = m.rows[i];
        if (r.d === d && this.folded.has(r.l)) i = m.rowNew[d.folds.get(r.l).endLine];
      }
      this.sizer.style.height = this.vis.length * LH + 'px';
      this.draw(true);
    }

    draw(force) {
      if (!this.doc || !this.box.clientHeight) return;
      const top = Math.floor(this.box.scrollTop / LH), n = Math.ceil(this.box.clientHeight / LH);
      if (!force && top >= this.from + (this.from ? 10 : 0) && top + n <= this.to - (this.to < this.vis.length ? 10 : 0)) return;
      this.from = Math.max(0, top - EXTRA);
      this.to = Math.min(this.vis.length, top + n + EXTRA);
      let h = '';
      for (let i = this.from; i < this.to; i++) {
        const v = this.vis[i];
        h += typeof v === 'number' ? this.lineHtml(v)
          : `<div class="cl gap" data-v="${i}" title="Mostrar estas linhas"><span class="cg"></span>⋯ ${v.to - v.from + 1} linha(s) sem alteração</div>`;
      }
      this.win.style.top = this.from * LH + 'px';
      this.win.innerHTML = h;
    }

    lineHtml(i) {
      const mod = this.model, r = mod.rows[i], d = r.d, l = r.l;
      const ls = d.starts[l], full = d.lineEnd(l), le = Math.min(full, ls + MAX_LINE);
      let h = '', pos = ls;
      const over = [...this.hitsIn(d, ls, le), ...(r.w || [])];
      const text = (s, e) => {
        if (!over.length) return esc(d.text.slice(s, e));
        const cuts = [...new Set([s, e, ...over.flatMap(x => [x.s, x.e]).filter(p => p > s && p < e)])].sort((a, b) => a - b);
        let out = '';
        for (let c = 0; c + 1 < cuts.length; c++) {
          const a = cuts[c], b = cuts[c + 1], on = over.filter(x => x.s <= a && x.e >= b);
          let t = esc(d.text.slice(a, b));
          const hit = on.find(x => !r.w?.includes(x));
          if (hit) t = `<mark${hit === this.hit ? ' class="cur"' : ''}>${t}</mark>`;
          if (on.some(x => r.w?.includes(x))) t = `<span class="dw">${t}</span>`;
          out += t;
        }
        return out;
      };
      const emit = (s, e, c, attr, ti) => {
        const link = attr && this.opts.isLink(d, ti, attr, d.text.slice(s, e));
        const inner = text(s, e);
        h += c || ti != null ? `<span class="${c}${link ? ' x-link' : ''}"${ti != null ? ` data-t="${ti}"` : ''}${link ? ` data-a="${attr}" title="Ir para a definição"` : ''}>${inner}</span>` : inner;
      };
      for (let q = d.firstToken(ls); q < d.tokens.length && d.tokens[q].s < le; q++) {
        const t = d.tokens[q];
        if (t.s > pos) emit(pos, t.s, '');
        for (const [s, e, c, attr] of d.pieces(t)) {
          const a = Math.max(s, ls), b = Math.min(e, le);
          if (a < b) emit(a, b, c, attr, t.i);
        }
        pos = Math.min(Math.max(pos, t.e), le);
      }
      if (pos < le) emit(pos, le, '');
      const f = d === this.doc ? d.folds.get(l) : null, closed = f && this.folded.has(l);
      if (closed) {
        const end = mod.rowNew[f.endLine], diff = mod.hunks.some(x => x.r1 > i && x.r0 <= end);
        h += `<span class="cv-more${diff ? ' diff' : ''}" title="Abrir">… ${f.endLine - l} linha(s)${diff ? ', com diferenças' : ''}</span>`;
      }
      if (full > le) h += '<span class="cv-more">… linha muito longa; marque Formatar</span>';
      const m = this.mark, ml = m ? mod.lineIn(r, this.markDoc) : -1;
      let c = m && ml >= m.line && ml <= m.endLine ? (ml <= m.tagEnd ? ' on' : this.quiet ? '' : ' in') : '';
      c += { '+': ' l-add', '-': ' l-rem', '~-': ' l-old', '~+': ' l-new' }[r.k] || '';
      if (this.hunk && i >= this.hunk.r0 && i <= this.hunk.r1) c += ' hcur';
      const old = r.k === '-' || r.k === '~-';
      const nums = mod.isDiff
        ? `<span class="cn">${old ? l + 1 : r.o >= 0 ? r.o + 1 : ''}</span><span class="cn">${old ? '' : l + 1}</span><span class="cs">${r.k === '-' ? '−' : r.k[0] || ''}</span>`
        : `<span class="cn">${l + 1}</span>`;
      return `<div class="cl${c}" data-r="${i}"><span class="cg">${nums}<span class="cf">${f ? (closed ? '▸' : '▾') : ''}</span></span>${h}</div>`;
    }

    hitsIn(doc, s, e) {
      const H = this.hits.get(doc);
      if (!H) return [];
      let a = 0, b = H.length;
      while (a < b) { const m = (a + b) >> 1; if (H[m].e <= s) a = m + 1; else b = m; }
      const r = [];
      for (; a < H.length && H[a].s < e; a++) r.push(H[a]);
      return r;
    }

    click(e) {
      const row = e.target.closest('.cl');
      if (!row || !this.doc) return;
      if (row.dataset.v) { const g = this.vis[row.dataset.v]; this.keep.fill(1, g.from, g.to + 1); this.layout(); return; }
      const r = this.model.rows[row.dataset.r];
      if (e.target.closest('.cf') || e.target.closest('.cv-more')) { if (r.d === this.doc) this.toggle(r.l); return; }
      if (String(getSelection())) return; // está selecionando texto para copiar
      const sp = e.target.closest('[data-t]');
      const lk = e.target.closest('.x-link');
      if (lk) { this.opts.onLink(r.d, Number(lk.dataset.t), lk.dataset.a, lk.textContent); return; }
      const el = sp ? r.d.els[Number(sp.dataset.t)] : r.d.elementAt(r.l);
      if (el) { this.setMark(el, r.d); this.draw(true); }
      this.opts.onPick(el || null);
    }

    /** quiet: só o elemento é marcado, sem sombrear o conteúdo dele. */
    setMark(el, doc, quiet) { this.quiet = !!quiet; this.mark = el || null; this.markDoc = el ? doc : null; }
    markRow() { return this.model.rowOf(this.markDoc, this.mark.line); }

    toggle(l) {
      if (!this.doc.folds.has(l)) return;
      this.folded.has(l) ? this.folded.delete(l) : this.folded.add(l);
      this.layout();
    }
    foldAll() {
      this.folded.clear();
      for (const [l, el] of this.doc.folds) if (el.depth === 1) this.folded.add(l);
      this.layout();
      this.box.scrollTop = 0;
    }
    unfoldAll() { const i = this.topRow(); this.folded.clear(); this.layout(); this.box.scrollTop = this.visOf(i) * LH; }
    topRow() {
      const v = this.vis[Math.min(this.vis.length - 1, Math.floor(this.box.scrollTop / LH))] ?? 0;
      return typeof v === 'number' ? v : v.from;
    }
    /** Posição na tela da linha (ou da última visível antes dela). */
    visOf(i) {
      let a = 0, b = this.vis.length - 1;
      while (a < b) { const m = (a + b + 1) >> 1, v = this.vis[m]; if ((typeof v === 'number' ? v : v.from) <= i) a = m; else b = m - 1; }
      return a;
    }
    visible(i) { const y = this.visOf(i) * LH; return y + LH > this.box.scrollTop && y < this.box.scrollTop + this.box.clientHeight; }

    /** Rola até a linha, abrindo as dobras e os trechos que a escondem. */
    goto(i, col = 0) {
      const m = this.model;
      i = Math.max(0, Math.min(m.rows.length - 1, i));
      let changed = false;
      for (const f of [...this.folded]) if (m.rowNew[f] < i && m.rowNew[this.doc.folds.get(f).endLine] >= i) { this.folded.delete(f); changed = true; }
      if (this.keep && !this.keep[i]) {
        this.keep.fill(1, Math.max(0, i - 3), i + 4);
        m.keepChain(this.keep, i);
        changed = true;
      }
      if (changed) this.layout();
      this.box.scrollTop = Math.max(0, this.visOf(i) * LH - this.box.clientHeight / 3);
      this.box.scrollLeft = col > 90 ? (col - 50) * 7 : 0;
      this.draw(true);
    }
    gotoEl(doc, i) {
      const el = doc.els[i];
      if (!el) return;
      this.setMark(el, doc);
      this.goto(this.markRow());
    }
  }

  window.XmlCode = { Doc, Model, CodeView, format };
})();
