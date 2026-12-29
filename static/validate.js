// Validador de XML contra os XSD do projeto (roda no navegador, sem dependências).
// Cobre: estrutura (sequence/choice/all/group/any, cardinalidade, substitutionGroup),
// atributos (obrigatórios, não declarados, fixed), tipos simples (tipos nativos,
// restrições, list, union e facets), conteúdo simples/misto/vazio, xsi:type e xsi:nil.
// Não cobre: identity constraints (key/unique/keyref) e unicidade de ID/IDREF.
'use strict';
(() => {
  const XS = 'http://www.w3.org/2001/XMLSchema';
  const XSI = 'http://www.w3.org/2001/XMLSchema-instance';
  const XMLNS = 'http://www.w3.org/2000/xmlns/';
  const MAX_ERRORS = 1000;
  const STEP_LIMIT = 2_000_000;

  const xkids = (el, name) => [...el.children].filter(c => c.namespaceURI === XS && (!name || c.localName === name));
  const xkid = (el, name) => { for (const c of el.children) if (c.namespaceURI === XS && c.localName === name) return c; return null; };
  const localOf = q => { const i = (q || '').indexOf(':'); return i >= 0 ? q.slice(i + 1) : (q || ''); };
  const toMax = v => (v === 'unbounded' ? Infinity : Number(v));
  const occurs = el => ({ min: Number(el.getAttribute('minOccurs') ?? '1'), max: toMax(el.getAttribute('maxOccurs') ?? '1') });

  // ------------------------------------------------------------ posições no texto
  /** Offsets dos start tags em ordem de documento (mesma ordem de getElementsByTagName('*')). */
  function tagOffsets(text) {
    const out = [];
    let i = 0;
    const n = text.length;
    const skipTo = (from, s) => { const j = text.indexOf(s, from); return j < 0 ? n : j + s.length; };
    while (i < n) {
      i = text.indexOf('<', i);
      if (i < 0) break;
      const c = text[i + 1];
      if (text.startsWith('<!--', i)) i = skipTo(i + 4, '-->');
      else if (text.startsWith('<![CDATA[', i)) i = skipTo(i + 9, ']]>');
      else if (c === '?') i = skipTo(i + 2, '?>');
      else if (c === '!') { // DOCTYPE, com possível subconjunto interno
        let j = i + 2, depth = 0;
        for (; j < n; j++) { const ch = text[j]; if (ch === '[') depth++; else if (ch === ']') depth--; else if (ch === '>' && depth <= 0) break; }
        i = j + 1;
      } else if (c === '/') i = skipTo(i + 2, '>');
      else {
        out.push(i);
        let j = i + 1, q = null;
        for (; j < n; j++) { const ch = text[j]; if (q) { if (ch === q) q = null; } else if (ch === '"' || ch === "'") q = ch; else if (ch === '>') break; }
        i = j + 1;
      }
    }
    return out;
  }

  function lineIndex(text) {
    const starts = [0];
    for (let i = text.indexOf('\n'); i >= 0; i = text.indexOf('\n', i + 1)) starts.push(i + 1);
    return off => {
      let lo = 0, hi = starts.length - 1;
      while (lo < hi) { const m = (lo + hi + 1) >> 1; if (starts[m] <= off) lo = m; else hi = m - 1; }
      return { line: lo + 1, col: off - starts[lo] + 1 };
    };
  }

  // ------------------------------------------------------------ tipos nativos
  const NUMERIC = new Set(['decimal', 'integer', 'nonNegativeInteger', 'positiveInteger', 'nonPositiveInteger', 'negativeInteger',
    'long', 'int', 'short', 'byte', 'unsignedLong', 'unsignedInt', 'unsignedShort', 'unsignedByte', 'float', 'double']);
  const DATELIKE = new Set(['date', 'dateTime', 'time', 'gYear', 'gYearMonth', 'gMonth', 'gDay', 'gMonthDay']);
  const INT_RANGE = {
    integer: [null, null], nonNegativeInteger: [0n, null], positiveInteger: [1n, null], nonPositiveInteger: [null, 0n],
    negativeInteger: [null, -1n], long: [-(2n ** 63n), 2n ** 63n - 1n], int: [-2147483648n, 2147483647n],
    short: [-32768n, 32767n], byte: [-128n, 127n], unsignedLong: [0n, 2n ** 64n - 1n], unsignedInt: [0n, 4294967295n],
    unsignedShort: [0n, 65535n], unsignedByte: [0n, 255n],
  };
  const LIST_BUILTINS = { NMTOKENS: 'NMTOKEN', IDREFS: 'IDREF', ENTITIES: 'ENTITY' };
  const TZ = '(Z|[+-](0\\d|1[0-4]):[0-5]\\d)?';
  const RE = {
    boolean: /^(true|false|1|0)$/,
    decimal: /^[+-]?(\d+(\.\d*)?|\.\d+)$/,
    integer: /^[+-]?\d+$/,
    float: /^([+-]?(\d+(\.\d*)?|\.\d+)([eE][+-]?\d+)?|[+-]?INF|NaN)$/,
    date: new RegExp(`^-?\\d{4,}-\\d{2}-\\d{2}${TZ}$`),
    dateTime: new RegExp(`^-?\\d{4,}-\\d{2}-\\d{2}T\\d{2}:\\d{2}:\\d{2}(\\.\\d+)?${TZ}$`),
    time: new RegExp(`^\\d{2}:\\d{2}:\\d{2}(\\.\\d+)?${TZ}$`),
    gYear: new RegExp(`^-?\\d{4,}${TZ}$`),
    gYearMonth: new RegExp(`^-?\\d{4,}-\\d{2}${TZ}$`),
    gMonth: new RegExp(`^--\\d{2}${TZ}$`),
    gDay: new RegExp(`^---\\d{2}${TZ}$`),
    gMonthDay: new RegExp(`^--\\d{2}-\\d{2}${TZ}$`),
    duration: /^-?P(?=\d|T\d)(\d+Y)?(\d+M)?(\d+D)?(T(?=\d)(\d+H)?(\d+M)?(\d+(\.\d+)?S)?)?$/,
    hexBinary: /^([0-9a-fA-F]{2})*$/,
    base64Binary: /^[A-Za-z0-9+/]*={0,2}$/,
    NCName: /^[\p{L}_][\p{L}\p{N}\p{M}_.\-·]*$/u,
    Name: /^[\p{L}_:][\p{L}\p{N}\p{M}_.:\-·]*$/u,
    QName: /^([\p{L}_][\p{L}\p{N}\p{M}_.\-·]*:)?[\p{L}_][\p{L}\p{N}\p{M}_.\-·]*$/u,
    NMTOKEN: /^[\p{L}\p{N}\p{M}_.:\-·]+$/u,
    language: /^[a-zA-Z]{1,8}(-[a-zA-Z0-9]{1,8})*$/,
  };
  const BUILTIN_HINT = { float: 'número', double: 'número', decimal: 'número decimal, ex.: 10.50', boolean: 'true ou false',
    date: 'data no formato AAAA-MM-DD', dateTime: 'data e hora no formato AAAA-MM-DDThh:mm:ss', time: 'hora no formato hh:mm:ss',
    gYear: 'ano, ex.: 2026', gYearMonth: 'ano e mês, ex.: 2026-12', duration: 'duração, ex.: P1DT2H' };

  function daysIn(y, m) { return [31, (y % 4 === 0 && y % 100 !== 0) || y % 400 === 0 ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][m - 1]; }
  function dateOk(v) {
    const m = v.match(/^(-?\d{4,})-(\d{2})-(\d{2})/);
    if (!m) return true;
    const y = Number(m[1]), mo = Number(m[2]), d = Number(m[3]);
    return mo >= 1 && mo <= 12 && d >= 1 && d <= daysIn(y, mo);
  }
  function timeOk(v) {
    const m = v.match(/(\d{2}):(\d{2}):(\d{2})(\.\d+)?/);
    if (!m) return true;
    const h = Number(m[1]), mi = Number(m[2]), s = Number(m[3]);
    if (h === 24) return mi === 0 && s === 0 && !(m[4] && /[1-9]/.test(m[4]));
    return h < 24 && mi < 60 && s < 60;
  }

  /** Erro (texto) ou null para o valor já normalizado de um tipo nativo. */
  function checkBuiltin(name, v) {
    const bad = () => `valor "${v}" inválido para xs:${name}${BUILTIN_HINT[name] ? ` (${BUILTIN_HINT[name]})` : ''}`;
    switch (name) {
      case 'string': case 'anySimpleType': case 'anyType': case 'anyURI': case 'NOTATION': case 'anyAtomicType': return null;
      case 'normalizedString': return /[\r\n\t]/.test(v) ? 'não pode conter quebra de linha nem tabulação' : null;
      case 'token': return null; // já colapsado
      case 'boolean': case 'decimal': case 'hexBinary': case 'language':
        return RE[name].test(v) ? null : bad();
      case 'float': case 'double': return RE.float.test(v) ? null : bad();
      case 'base64Binary': { const s = v.replace(/\s+/g, ''); return RE.base64Binary.test(s) && s.length % 4 === 0 ? null : bad(); }
      case 'date': return RE.date.test(v) && dateOk(v) ? null : bad();
      case 'dateTime': return RE.dateTime.test(v) && dateOk(v) && timeOk(v.slice(v.indexOf('T') + 1)) ? null : bad();
      case 'time': return RE.time.test(v) && timeOk(v) ? null : bad();
      case 'gYear': case 'gYearMonth': case 'gMonth': case 'gDay': case 'gMonthDay': case 'duration':
        return RE[name].test(v) ? null : bad();
      case 'NCName': case 'ID': case 'IDREF': case 'ENTITY': return RE.NCName.test(v) ? null : bad();
      case 'Name': case 'QName': case 'NMTOKEN': return RE[name].test(v) ? null : bad();
    }
    if (name in INT_RANGE) {
      if (!RE.integer.test(v)) return `valor "${v}" inválido para xs:${name} (número inteiro)`;
      const [lo, hi] = INT_RANGE[name], b = BigInt(v);
      if ((lo !== null && b < lo) || (hi !== null && b > hi)) return `valor ${v} fora do intervalo de xs:${name}`;
      return null;
    }
    return null; // tipo nativo desconhecido: aceita
  }

  // ------------------------------------------------------------ regex do XSD -> JS
  function xsdRegex(p) {
    let out = '', inClass = 0;
    for (let i = 0; i < p.length; i++) {
      const ch = p[i];
      if (ch === '\\') {
        const nx = p[i + 1];
        i++;
        if (nx === 'p' || nx === 'P') {
          const end = p.indexOf('}', i);
          const prop = p.slice(i + 2, end);
          i = end;
          if (/^Is/.test(prop)) {
            if (prop === 'IsBasicLatin') out += nx === 'p' ? (inClass ? '\\u0000-\\u007F' : '[\\u0000-\\u007F]') : '[^\\u0000-\\u007F]';
            else throw new Error('bloco Unicode não suportado: ' + prop);
          } else out += `\\${nx}{${prop}}`;
        } else if (nx === 'i') out += inClass ? '\\p{L}_:' : '[\\p{L}_:]';
        else if (nx === 'I') out += '[^\\p{L}_:]';
        else if (nx === 'c') out += inClass ? '\\p{L}\\p{N}\\p{M}_.:\\-\\u00B7' : '[\\p{L}\\p{N}\\p{M}_.:\\-\\u00B7]';
        else if (nx === 'C') out += '[^\\p{L}\\p{N}\\p{M}_.:\\-\\u00B7]';
        else if (nx === '-' && !inClass) out += '-';
        else out += '\\' + nx;
        continue;
      }
      if (ch === '[') {
        if (inClass && p[i - 1] === '-') { out = out.slice(0, -1) + '--['; inClass++; continue; } // subtração
        inClass++; out += ch; continue;
      }
      if (ch === ']' && inClass) { inClass--; out += ch; continue; }
      if (!inClass && (ch === '^' || ch === '$')) { out += '\\' + ch; continue; }
      out += ch;
    }
    const src = '^(?:' + out + ')$';
    if (out.includes('--[')) return new RegExp(src, 'v');
    try { return new RegExp(src, 'u'); } catch { return new RegExp(src); }
  }

  // ------------------------------------------------------------ validador
  class Validator {
    constructor(set) {
      this.S = set;
      this.simpleCache = new WeakMap();
      this.complexCache = new WeakMap();
      this.particleCache = new WeakMap();
      this.schemaInfo = new WeakMap();
      this.badPatterns = new Set();
      this.subs = null;
    }

    schemaOf(el) {
      let p = el;
      while (p && !(p.namespaceURI === XS && p.localName === 'schema')) p = p.parentElement;
      if (!p) return { tns: '', efd: 'unqualified', afd: 'unqualified' };
      let i = this.schemaInfo.get(p);
      if (!i) {
        i = { tns: p.getAttribute('targetNamespace') || '', efd: p.getAttribute('elementFormDefault') || 'unqualified', afd: p.getAttribute('attributeFormDefault') || 'unqualified' };
        this.schemaInfo.set(p, i);
      }
      return i;
    }
    isGlobal(el) { const p = el.parentElement; return p && p.namespaceURI === XS && (p.localName === 'schema' || p.localName === 'redefine' || p.localName === 'override'); }

    // ---------- tipos simples ----------
    builtin(name) {
      if (LIST_BUILTINS[name]) return { variety: 'list', item: this.builtin(LIST_BUILTINS[name]), steps: [], label: 'xs:' + name };
      return { variety: 'atomic', base: name, steps: [], label: 'xs:' + name };
    }
    simpleFromRef(ctxEl, qname) {
      const r = this.S.resolve('type', ctxEl, qname);
      if (r.builtin) return this.builtin(r.name);
      if (r.missing) return this.builtin('anySimpleType');
      if (r.el.localName === 'simpleType') return this.simple(r.el);
      const ct = this.complex(r.el); // complexType com simpleContent usado como base
      return ct.simple || this.builtin('anySimpleType');
    }
    simple(st, guard = new Set()) {
      const hit = this.simpleCache.get(st);
      if (hit) return hit;
      if (guard.has(st)) return this.builtin('anySimpleType');
      guard.add(st);
      let t;
      const restr = xkid(st, 'restriction'), list = xkid(st, 'list'), union = xkid(st, 'union');
      if (restr) {
        const base = restr.hasAttribute('base') ? this.simpleFromRef(restr, restr.getAttribute('base'))
          : xkid(restr, 'simpleType') ? this.simple(xkid(restr, 'simpleType'), guard) : this.builtin('anySimpleType');
        t = { ...base, steps: [...base.steps, this.facets(restr)] };
      } else if (list) {
        const item = list.hasAttribute('itemType') ? this.simpleFromRef(list, list.getAttribute('itemType'))
          : xkid(list, 'simpleType') ? this.simple(xkid(list, 'simpleType'), guard) : this.builtin('anySimpleType');
        t = { variety: 'list', item, steps: [] };
      } else if (union) {
        const members = (union.getAttribute('memberTypes') || '').split(/\s+/).filter(Boolean).map(q => this.simpleFromRef(union, q));
        for (const s of xkids(union, 'simpleType')) members.push(this.simple(s, guard));
        t = { variety: 'union', members, steps: [] };
      } else t = this.builtin('anySimpleType');
      t.label = st.getAttribute('name') || t.label || 'tipo anônimo';
      this.simpleCache.set(st, t);
      return t;
    }
    facets(restr) {
      const f = { patterns: [], patternSrc: [], enums: [] };
      for (const c of xkids(restr)) {
        const v = c.getAttribute('value');
        switch (c.localName) {
          case 'enumeration': f.enums.push(v); break;
          case 'pattern':
            try { f.patterns.push(xsdRegex(v)); f.patternSrc.push(v); } catch (e) { this.badPatterns.add(`${v} (${e.message})`); }
            break;
          case 'length': case 'minLength': case 'maxLength': case 'totalDigits': case 'fractionDigits': f[c.localName] = Number(v); break;
          case 'minInclusive': case 'maxInclusive': case 'minExclusive': case 'maxExclusive': case 'whiteSpace': f[c.localName] = v; break;
        }
      }
      return f;
    }

    whiteSpace(t) {
      for (let i = t.steps.length - 1; i >= 0; i--) if (t.steps[i].whiteSpace) return t.steps[i].whiteSpace;
      if (t.variety !== 'atomic') return 'collapse';
      if (t.base === 'string' || t.base === 'anySimpleType' || t.base === 'anyType') return 'preserve';
      if (t.base === 'normalizedString') return 'replace';
      return 'collapse';
    }

    /** Erro (texto) ou null. */
    checkSimple(t, raw) {
      const mode = this.whiteSpace(t);
      const v = mode === 'preserve' ? raw : mode === 'replace' ? raw.replace(/[\t\n\r]/g, ' ') : raw.replace(/[\t\n\r ]+/g, ' ').trim();
      if (t.variety === 'list') {
        const items = v ? v.split(' ') : [];
        for (const it of items) { const e = this.checkSimple(t.item, it); if (e) return `item "${it}" da lista: ${e}`; }
        return this.checkSteps(t, v, items.length, null);
      }
      if (t.variety === 'union') {
        if (!t.members.some(m => !this.checkSimple(m, raw))) return `valor "${v}" não corresponde a nenhum dos tipos permitidos (union)`;
        return this.checkSteps(t, v, null, null);
      }
      const e = checkBuiltin(t.base, v);
      if (e) return e;
      let len = [...v].length;
      if (t.base === 'hexBinary') len = v.length / 2;
      else if (t.base === 'base64Binary') { const s = v.replace(/\s+/g, ''); len = Math.floor(s.length * 3 / 4) - (s.match(/=+$/)?.[0].length || 0); }
      return this.checkSteps(t, v, len, t.base);
    }

    checkSteps(t, v, len, base) {
      const numeric = base && NUMERIC.has(base);
      const cmp = (a, b) => {
        if (numeric) { const x = Number(a), y = Number(b); return Number.isNaN(x) || Number.isNaN(y) ? null : x - y; }
        if (base && DATELIKE.has(base)) return a.length === b.length ? (a < b ? -1 : a > b ? 1 : 0) : null;
        return null;
      };
      for (const f of t.steps) {
        if (f.enums.length) {
          const ok = f.enums.some(e => (numeric ? Number(e) === Number(v) : e.replace(/\s+/g, ' ').trim() === v || e === v));
          if (!ok) {
            const shown = f.enums.slice(0, 15).map(x => `"${x}"`).join(', ') + (f.enums.length > 15 ? `… (${f.enums.length} valores)` : '');
            return `valor "${v}" não está na lista de valores permitidos: ${shown}`;
          }
        }
        if (f.patterns.length && !f.patterns.some(r => r.test(v))) return `valor "${v}" não segue o padrão ${f.patternSrc.join(' | ')}`;
        if (len !== null) {
          if (f.length !== undefined && len !== f.length) return `tamanho ${len}; o exigido é exatamente ${f.length}`;
          if (f.minLength !== undefined && len < f.minLength) return `tamanho ${len}; o mínimo é ${f.minLength}`;
          if (f.maxLength !== undefined && len > f.maxLength) return `tamanho ${len}; o máximo é ${f.maxLength}`;
        }
        if (f.minInclusive !== undefined) { const c = cmp(v, f.minInclusive); if (c !== null && c < 0) return `valor ${v} menor que o mínimo ${f.minInclusive}`; }
        if (f.maxInclusive !== undefined) { const c = cmp(v, f.maxInclusive); if (c !== null && c > 0) return `valor ${v} maior que o máximo ${f.maxInclusive}`; }
        if (f.minExclusive !== undefined) { const c = cmp(v, f.minExclusive); if (c !== null && c <= 0) return `valor ${v} deve ser maior que ${f.minExclusive}`; }
        if (f.maxExclusive !== undefined) { const c = cmp(v, f.maxExclusive); if (c !== null && c >= 0) return `valor ${v} deve ser menor que ${f.maxExclusive}`; }
        if ((f.totalDigits !== undefined || f.fractionDigits !== undefined) && RE.decimal.test(v)) {
          const [ip, fp = ''] = v.replace(/^[+-]/, '').split('.');
          const frac = fp.replace(/0+$/, ''), int = ip.replace(/^0+/, '');
          if (f.totalDigits !== undefined && int.length + frac.length > f.totalDigits) return `valor ${v} tem ${int.length + frac.length} dígitos; o máximo é ${f.totalDigits}`;
          if (f.fractionDigits !== undefined && frac.length > f.fractionDigits) return `valor ${v} tem ${frac.length} casas decimais; o máximo é ${f.fractionDigits}`;
        }
      }
      return null;
    }

    // ---------- tipos complexos ----------
    /** Tipo de uma declaração de elemento: { complex } | { simple } | { anyType: true }. */
    typeOfElement(decl, guard = 0) {
      if (decl.hasAttribute('type')) return this.typeFromRef(decl, decl.getAttribute('type'));
      const ct = xkid(decl, 'complexType');
      if (ct) return { complex: this.complex(ct) };
      const st = xkid(decl, 'simpleType');
      if (st) return { simple: this.simple(st) };
      if (decl.hasAttribute('substitutionGroup') && guard < 20) {
        const h = this.S.resolve('element', decl, decl.getAttribute('substitutionGroup'));
        if (h.el) return this.typeOfElement(h.el, guard + 1);
      }
      return { anyType: true };
    }
    typeFromRef(ctxEl, qname) {
      const r = this.S.resolve('type', ctxEl, qname);
      if (r.builtin) return r.name === 'anyType' ? { anyType: true } : { simple: this.builtin(r.name) };
      if (r.missing) return { anyType: true, missing: qname };
      return r.el.localName === 'complexType' ? { complex: this.complex(r.el) } : { simple: this.simple(r.el) };
    }

    complex(ct, guard = new Set()) {
      const hit = this.complexCache.get(ct);
      if (hit) return hit;
      const t = { mixed: ct.getAttribute('mixed') === 'true', simple: null, particle: null, attrs: new Map(), anyAttr: null, label: ct.getAttribute('name') || 'tipo anônimo' };
      if (guard.has(ct)) return t;
      guard.add(ct);
      this.complexCache.set(ct, t); // evita laço em tipos recursivos
      const cc = xkid(ct, 'complexContent'), sc = xkid(ct, 'simpleContent');
      const own = el => { for (const p of xkids(el)) if (['sequence', 'choice', 'all', 'group'].includes(p.localName)) return this.particle(p); return null; };
      if (cc || sc) {
        if (cc && cc.getAttribute('mixed') === 'true') t.mixed = true;
        const d = xkid(cc || sc, 'extension') || xkid(cc || sc, 'restriction');
        if (d) {
          const isExt = d.localName === 'extension';
          const r = this.S.resolve('type', d, d.getAttribute('base'));
          const base = r.el && r.el.localName === 'complexType' ? this.complex(r.el, guard) : null;
          if (base) { for (const [k, v] of base.attrs) t.attrs.set(k, v); t.anyAttr = base.anyAttr; if (base.mixed && isExt) t.mixed = true; }
          if (sc) {
            let s = base ? base.simple : r.builtin ? this.builtin(r.name) : r.el && r.el.localName === 'simpleType' ? this.simple(r.el) : null;
            if (!s) s = this.builtin('anySimpleType');
            if (!isExt) {
              const inner = xkid(d, 'simpleType');
              if (inner) s = this.simple(inner);
              s = { ...s, steps: [...s.steps, this.facets(d)] };
            }
            t.simple = s;
          } else {
            const mine = own(d);
            if (isExt && base && base.particle && mine) t.particle = { t: 'sequence', min: 1, max: 1, items: [base.particle, mine] };
            else t.particle = mine || (isExt && base ? base.particle : null);
          }
          this.attrs(d, t);
        }
      } else {
        t.particle = own(ct);
        this.attrs(ct, t);
      }
      return t;
    }

    attrs(container, t, seen = new Set()) {
      for (const c of xkids(container)) {
        if (c.localName === 'attribute') {
          let decl = c, ns;
          if (c.hasAttribute('ref')) {
            const g = this.S.resolve('attribute', c, c.getAttribute('ref'));
            if (!g.el) continue;
            decl = g.el; ns = g.ns;
          } else {
            const si = this.schemaOf(c);
            const form = c.getAttribute('form') || (this.isGlobal(c) ? 'qualified' : si.afd);
            ns = form === 'qualified' ? si.tns : '';
          }
          const name = decl.getAttribute('name');
          const key = ns + '|' + name;
          const use = c.getAttribute('use') || 'optional';
          if (use === 'prohibited') { t.attrs.delete(key); continue; }
          t.attrs.set(key, {
            name, ns, use, decl,
            fixed: c.getAttribute('fixed') ?? decl.getAttribute('fixed'),
            type: decl.hasAttribute('type') ? this.simpleFromRef(decl, decl.getAttribute('type'))
              : xkid(decl, 'simpleType') ? this.simple(xkid(decl, 'simpleType')) : this.builtin('anySimpleType'),
          });
        } else if (c.localName === 'attributeGroup' && c.hasAttribute('ref')) {
          const g = this.S.resolve('attributeGroup', c, c.getAttribute('ref'));
          if (g.el && !seen.has(g.el)) { seen.add(g.el); this.attrs(g.el, t, seen); }
        } else if (c.localName === 'anyAttribute') {
          t.anyAttr = { ns: c.getAttribute('namespace') || '##any', tns: this.schemaOf(c).tns };
        }
      }
    }

    // ---------- partículas ----------
    particle(p, depth = 0) {
      const hit = this.particleCache.get(p);
      if (hit) return hit;
      const o = occurs(p);
      let r;
      switch (p.localName) {
        case 'element': {
          if (p.hasAttribute('ref')) {
            const g = this.S.resolve('element', p, p.getAttribute('ref'));
            r = g.el ? { t: 'el', ...o, name: g.name, ns: g.ns, decl: g.el, global: true }
              : { t: 'el', ...o, name: localOf(p.getAttribute('ref')), ns: null, decl: null, missing: true };
          } else {
            const si = this.schemaOf(p);
            const form = p.getAttribute('form') || si.efd;
            r = { t: 'el', ...o, name: p.getAttribute('name'), ns: form === 'qualified' ? si.tns : '', decl: p, global: false };
          }
          break;
        }
        case 'sequence': case 'choice': case 'all':
          r = { t: p.localName, ...o, items: depth > 60 ? [] : xkids(p).filter(c => ['element', 'sequence', 'choice', 'all', 'group', 'any'].includes(c.localName)).map(c => this.particle(c, depth + 1)) };
          break;
        case 'group': {
          const g = this.S.resolve('group', p, p.getAttribute('ref'));
          const comp = g.el && xkids(g.el).find(c => ['sequence', 'choice', 'all'].includes(c.localName));
          if (!comp || depth > 60) { r = { t: 'sequence', min: 0, max: 1, items: [] }; break; }
          const inner = this.particle(comp, depth + 1);
          r = { ...inner, ...o };
          break;
        }
        case 'any':
          r = { t: 'any', ...o, ns: p.getAttribute('namespace') || '##any', tns: this.schemaOf(p).tns, process: p.getAttribute('processContents') || 'strict' };
          break;
        default: r = { t: 'sequence', min: 0, max: 1, items: [] };
      }
      this.particleCache.set(p, r);
      return r;
    }

    nsAllowed(spec, tns, ns) {
      for (const tok of spec.split(/\s+/)) {
        if (tok === '##any') return true;
        if (tok === '##other') return ns !== tns && ns !== '';
        if (tok === '##local' && ns === '') return true;
        if (tok === '##targetNamespace' && ns === tns) return true;
        if (tok === ns) return true;
      }
      return false;
    }

    /** Membros (transitivos) do substitutionGroup cuja cabeça é o elemento global decl. */
    substitutes(decl) {
      if (!this.subs) {
        this.subs = new Map();
        for (const rec of this.S.comp.element.values()) {
          const h = rec.el.getAttribute('substitutionGroup');
          if (!h) continue;
          for (const q of h.split(/\s+/)) {
            const head = this.S.resolve('element', rec.el, q);
            if (!head.el) continue;
            if (!this.subs.has(head.el)) this.subs.set(head.el, []);
            this.subs.get(head.el).push(rec);
          }
        }
      }
      const out = [], seen = new Set([decl]), stack = [decl];
      while (stack.length) {
        for (const rec of this.subs.get(stack.pop()) || []) if (!seen.has(rec.el)) { seen.add(rec.el); out.push(rec); stack.push(rec.el); }
      }
      return out;
    }

    /** Casa um elemento da instância com uma partícula elemento/any. */
    matchOne(p, kid) {
      const ns = kid.namespaceURI || '', name = kid.localName;
      if (p.t === 'any') {
        if (!this.nsAllowed(p.ns, p.tns, ns)) return null;
        return { any: p };
      }
      if (p.missing) return name === p.name ? { skip: true } : null;
      if (name === p.name && ns === p.ns) return { decl: p.decl, name, ns };
      if (p.global) {
        for (const rec of this.substitutes(p.decl)) if (rec.name === name && rec.ns === ns) return { decl: rec.el, name, ns };
      }
      return null;
    }

    label(p) {
      if (p.t === 'any') return 'qualquer elemento (xs:any)';
      return p.name;
    }

    /** Casa a sequência de filhos com o modelo de conteúdo. */
    matchContent(model, kids) {
      const assign = new Array(kids.length);
      let far = -1, exp = new Set(), endFar = -1, steps = 0;
      const note = (pos, lbl) => { if (pos > far) { far = pos; exp = new Set(); } if (pos === far) exp.add(lbl); };
      const self = this;

      function m(p, pos, k) {
        if (++steps > STEP_LIMIT) throw new Error('budget');
        if (p.t === 'el' || p.t === 'any') {
          const hits = [];
          while (hits.length < p.max && pos + hits.length < kids.length) {
            const r = self.matchOne(p, kids[pos + hits.length]);
            if (!r) break;
            hits.push(r);
          }
          if (hits.length < p.max) note(pos + hits.length, self.label(p));
          for (let n = hits.length; n >= p.min; n--) {
            for (let j = 0; j < n; j++) assign[pos + j] = hits[j];
            if (k(pos + n)) return true;
          }
          return false;
        }
        return rep(p, pos, 0, k);
      }
      function rep(p, pos, count, k) {
        if (count < p.max) {
          const done = one(p, pos, np => (np === pos ? k(np) : rep(p, np, count + 1, k)));
          if (done) return true;
        }
        return count >= p.min ? k(pos) : false;
      }
      function one(p, pos, k) {
        if (p.t === 'sequence') {
          const seq = (i, q) => (i === p.items.length ? k(q) : m(p.items[i], q, nq => seq(i + 1, nq)));
          return seq(0, pos);
        }
        if (p.t === 'choice') {
          for (const it of p.items) if (m(it, pos, k)) return true;
          return false;
        }
        // all: cada membro no máximo uma vez, em qualquer ordem
        const used = new Set();
        let q = pos;
        for (;;) {
          if (q >= kids.length) break;
          const it = p.items.find(i => !used.has(i) && self.matchOne(i, kids[q]));
          if (!it) break;
          assign[q] = self.matchOne(it, kids[q]);
          used.add(it); q++;
        }
        const missing = p.items.filter(i => !used.has(i) && i.min > 0);
        for (const it of missing.length ? missing : p.items.filter(i => !used.has(i))) note(q, self.label(it));
        if (missing.length) return false;
        return k(q);
      }

      const top = q => { if (q > endFar) endFar = q; return q === kids.length; };
      let ok;
      try { ok = m(model, 0, top); }
      catch (e) {
        if (e instanceof RangeError || e.message === 'budget') return { ok: false, complex: true, assign };
        throw e;
      }
      return { ok, assign, far, exp, endFar };
    }

    /** Todas as partículas elemento de um modelo, para validar filhos mesmo quando a estrutura falha. */
    byName(model) {
      if (model._byName) return model._byName;
      const map = new Map();
      const walk = (p, d) => {
        if (d > 80) return;
        if (p.t === 'el') {
          if (!p.missing && !map.has(p.ns + '|' + p.name)) map.set(p.ns + '|' + p.name, p);
          if (p.global) for (const rec of this.substitutes(p.decl)) if (!map.has(rec.ns + '|' + rec.name)) map.set(rec.ns + '|' + rec.name, { ...p, name: rec.name, ns: rec.ns, decl: rec.el });
        } else if (p.items) p.items.forEach(i => walk(i, d + 1));
      };
      walk(model, 0);
      model._byName = map;
      return map;
    }
  }

  // ------------------------------------------------------------ execução
  function validate(set, text) {
    const t0 = performance.now();
    const V = new Validator(set);
    const errors = [], warnings = [];
    const doc = new DOMParser().parseFromString(text, 'application/xml');
    const perr = doc.getElementsByTagName('parsererror')[0];
    if (perr) {
      const msg = perr.textContent.replace(/\s+/g, ' ').trim();
      const m = msg.match(/line (\d+) at column (\d+)/i);
      const detail = msg.replace(/^.*?error on line \d+ at column \d+:\s*/i, '').replace(/Below is a rendering.*$/i, '').trim();
      errors.push({ line: m ? Number(m[1]) : null, col: m ? Number(m[2]) : null, path: '', plainPath: '', kind: 'xml', msg: 'XML mal formado: ' + detail });
      return { errors, warnings, wellFormed: false, elements: 0, ms: performance.now() - t0 };
    }

    const offsets = tagOffsets(text);
    const lc = lineIndex(text);
    const all = doc.getElementsByTagName('*');
    const posOf = new Map();
    for (let i = 0; i < all.length && i < offsets.length; i++) posOf.set(all[i], offsets[i]);
    const where = (el, attrName) => {
      let off = posOf.get(el);
      if (off === undefined) return { line: null, col: null };
      if (attrName) {
        const end = text.indexOf('>', off);
        const tag = text.slice(off, end < 0 ? undefined : end);
        const m = tag.match(new RegExp(`\\s${attrName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*=`));
        if (m) off += m.index + 1;
      }
      return lc(off);
    };
    let truncated = false;
    const err = (el, path, msg, attr, plain) => {
      if (errors.length >= MAX_ERRORS) { truncated = true; return; }
      errors.push({ ...where(el, attr), path, plainPath: plain, msg, kind: 'schema' });
    };

    const root = doc.documentElement;
    const rns = root.namespaceURI || '';
    let rec = set.comp.element.get(rns + '|' + root.localName);
    if (!rec) {
      const other = set.local.element.get(root.localName);
      if (other) err(root, '/' + root.localName, `O elemento raiz "${root.localName}" está no namespace "${rns || '(nenhum)'}", mas o schema o declara no namespace "${other[0].ns || '(nenhum)'}".`, null, '/' + root.localName);
      else {
        const names = [...set.comp.element.values()].slice(0, 12).map(r => r.name).join(', ');
        err(root, '/' + root.localName, `O elemento raiz "${root.localName}" não está declarado nos schemas do projeto.${names ? ' Elementos globais disponíveis: ' + names + '…' : ''}`, null, '/' + root.localName);
      }
      return { errors, warnings, wellFormed: true, elements: all.length, ms: performance.now() - t0, root: root.localName };
    }

    let count = 0;
    const textOf = el => { let s = ''; for (const c of el.childNodes) if (c.nodeType === 3 || c.nodeType === 4) s += c.nodeValue; return s; };

    function checkAttrs(el, ct, path, plain) {
      for (const a of el.attributes) {
        const ans = a.namespaceURI || '';
        if (ans === XMLNS || a.name === 'xmlns' || a.name.startsWith('xmlns:') || ans === XSI) continue;
        const key = ans + '|' + a.localName;
        const d = ct ? ct.attrs.get(key) : null;
        if (d) {
          const e = V.checkSimple(d.type, a.value);
          if (e) err(el, `${path}/@${a.name}`, `Atributo "${a.name}": ${e}`, a.name, `${plain}/@${a.localName}`);
          else if (d.fixed != null && a.value.trim() !== d.fixed.trim()) err(el, `${path}/@${a.name}`, `Atributo "${a.name}" deve ter o valor fixo "${d.fixed}"`, a.name, `${plain}/@${a.localName}`);
        } else if (!(ct && ct.anyAttr && V.nsAllowed(ct.anyAttr.ns, ct.anyAttr.tns, ans))) {
          const near = ct ? [...ct.attrs.values()].find(x => x.name === a.localName) : null;
          err(el, `${path}/@${a.name}`, near ? `Atributo "${a.name}" no namespace errado (esperado "${near.ns || 'nenhum'}")`
            : `Atributo "${a.name}" não é permitido em "${el.localName}"${ct && ct.attrs.size ? '. Permitidos: ' + [...ct.attrs.values()].map(x => x.name).join(', ') : ''}`, a.name, `${plain}/@${a.localName}`);
        }
      }
      if (ct) for (const d of ct.attrs.values()) {
        if (d.use === 'required' && !el.hasAttributeNS(d.ns || null, d.name)) err(el, path, `Falta o atributo obrigatório "${d.name}" em "${el.localName}"`, null, plain);
      }
    }

    function validateElement(el, decl, path, plain, depth) {
      count++;
      if (depth > 200) return;
      if (decl.getAttribute('abstract') === 'true') err(el, path, `"${el.localName}" é abstrato e não pode aparecer no XML; use um dos elementos que o substituem`, null, plain);
      let type = V.typeOfElement(decl);
      const xt = el.getAttributeNS(XSI, 'type');
      if (xt) {
        const i = xt.indexOf(':');
        const ns = el.lookupNamespaceURI(i >= 0 ? xt.slice(0, i) : null) || '';
        const local = i >= 0 ? xt.slice(i + 1) : xt;
        if (ns === XS) type = local === 'anyType' ? { anyType: true } : { simple: V.builtin(local) };
        else {
          const r = set.comp.type.get(ns + '|' + local);
          if (!r) err(el, path, `xsi:type "${xt}" não encontrado nos schemas do projeto`, 'xsi:type', plain);
          else type = r.el.localName === 'complexType' ? { complex: V.complex(r.el) } : { simple: V.simple(r.el) };
        }
      }
      const nil = el.getAttributeNS(XSI, 'nil');
      if (nil === 'true' || nil === '1') {
        if (decl.getAttribute('nillable') !== 'true') err(el, path, `"${el.localName}" não aceita xsi:nil (não é nillable)`, 'xsi:nil', plain);
        else if (el.children.length || textOf(el).trim()) err(el, path, `"${el.localName}" tem xsi:nil="true" e por isso deve estar vazio`, null, plain);
        checkAttrs(el, type.complex || null, path, plain);
        return;
      }
      const fixed = decl.getAttribute('fixed');
      if (type.anyType) return;
      if (type.simple) {
        checkAttrs(el, null, path, plain);
        if (el.children.length) { err(el.children[0], path + '/' + el.children[0].localName, `"${el.localName}" é de tipo simples (${type.simple.label}) e não pode ter elementos filhos`, null, plain); return; }
        checkText(el, type.simple, fixed, decl, path, plain);
        return;
      }
      const ct = type.complex;
      checkAttrs(el, ct, path, plain);
      if (ct.simple) {
        if (el.children.length) { err(el.children[0], path, `"${el.localName}" só aceita texto, não elementos filhos`, null, plain); return; }
        checkText(el, ct.simple, fixed, decl, path, plain);
        return;
      }
      if (!ct.mixed) {
        for (const c of el.childNodes) {
          if ((c.nodeType === 3 || c.nodeType === 4) && c.nodeValue.trim()) {
            err(el, path, `"${el.localName}" só aceita elementos filhos; o texto "${c.nodeValue.trim().slice(0, 40)}" não é permitido`, null, plain);
            break;
          }
        }
      }
      validateChildren(el, ct.particle, path, plain, depth);
    }

    function checkText(el, st, fixed, decl, path, plain) {
      let v = textOf(el);
      if (!v && decl.hasAttribute('default')) v = decl.getAttribute('default');
      if (!v && fixed != null) v = fixed;
      const e = V.checkSimple(st, v);
      if (e) err(el, path, `"${el.localName}": ${e}`, null, plain);
      else if (fixed != null && v.trim() !== fixed.trim()) err(el, path, `"${el.localName}" deve ter o valor fixo "${fixed}"`, null, plain);
    }

    function validateChildren(el, model, path, plain, depth) {
      const kids = [...el.children];
      const total = new Map(), seen = new Map();
      for (const k of kids) total.set(k.localName, (total.get(k.localName) || 0) + 1);
      const childPath = k => {
        const n = (seen.get(k.localName) || 0) + 1;
        seen.set(k.localName, n);
        return { path: path + '/' + k.localName + (total.get(k.localName) > 1 ? `[${n}]` : ''), plain: plain + '/' + k.localName };
      };
      if (!model) {
        if (kids.length) err(kids[0], path + '/' + kids[0].localName, `"${el.localName}" deve ser vazio; o elemento "${kids[0].localName}" não é permitido`, null, plain + '/' + kids[0].localName);
        return;
      }
      const r = V.matchContent(model, kids);
      let assign = r.assign;
      if (!r.ok) {
        if (r.complex) warnings.push(`A estrutura de "${path}" é grande ou ambígua demais para conferir a ordem dos elementos; só o conteúdo de cada filho foi validado.`);
        else {
          const errPos = Math.max(r.far, r.endFar);
          const exp = r.far === errPos ? [...r.exp] : [];
          const list = exp.length ? exp.map(x => `"${x}"`).join(exp.length > 2 ? ', ' : ' ou ') : '';
          if (errPos < kids.length) {
            const k = kids[errPos];
            const wrongNs = exp.includes(k.localName);
            err(k, path + '/' + k.localName, wrongNs
              ? `Elemento "${k.localName}" no namespace errado ("${k.namespaceURI || 'nenhum'}")`
              : list ? `Elemento "${k.localName}" não esperado aqui. Esperado: ${list}` : `Elemento "${k.localName}" não é permitido aqui (o conteúdo de "${el.localName}" já deveria ter terminado)`,
            null, plain + '/' + k.localName);
          } else {
            err(el, path, `Conteúdo incompleto em "${el.localName}": falta ${list || 'um elemento obrigatório'}`, null, plain);
          }
        }
        // valida os filhos mesmo assim, identificando-os pelo nome
        const map = V.byName(model);
        assign = kids.map(k => { const p = map.get((k.namespaceURI || '') + '|' + k.localName); return p ? { decl: p.decl } : null; });
      }
      kids.forEach((k, i) => {
        const cp = childPath(k);
        const a = assign[i];
        if (!a || a.skip) return;
        if (a.any) {
          if (a.any.process === 'skip') return;
          const g = set.comp.element.get((k.namespaceURI || '') + '|' + k.localName);
          if (g) validateElement(k, g.el, cp.path, cp.plain, depth + 1);
          else if (a.any.process === 'strict') err(k, cp.path, `Elemento "${k.localName}" aceito por xs:any, mas não há declaração dele nos schemas do projeto`, null, cp.plain);
          return;
        }
        if (a.decl) validateElement(k, a.decl, cp.path, cp.plain, depth + 1);
      });
    }

    validateElement(root, rec.el, '/' + root.localName, '/' + root.localName, 0);
    if (V.badPatterns.size) warnings.push(`Padrões (pattern) que não puderam ser conferidos: ${[...V.badPatterns].join('; ')}`);
    if (truncated) warnings.push(`Mostrando só os primeiros ${MAX_ERRORS} erros.`);
    errors.sort((a, b) => (a.line ?? 0) - (b.line ?? 0) || (a.col ?? 0) - (b.col ?? 0));
    return { errors, warnings: [...new Set(warnings)], wellFormed: true, elements: count, ms: performance.now() - t0, root: root.localName };
  }

  window.XmlValidator = { validate, _xsdRegex: xsdRegex };
})();
