// Parser/modelo de XSD (roda no navegador, sem dependências).
'use strict';

const XS_NS = 'http://www.w3.org/2001/XMLSchema';
const PARTICLES = new Set(['element', 'sequence', 'choice', 'all', 'group', 'any']);

function xkids(el, name) {
  const r = [];
  for (const c of el.children) if (c.namespaceURI === XS_NS && (!name || c.localName === name)) r.push(c);
  return r;
}
function xkid(el, name) {
  for (const c of el.children) if (c.namespaceURI === XS_NS && c.localName === name) return c;
  return null;
}
function localOf(q) { if (!q) return ''; const i = q.indexOf(':'); return i >= 0 ? q.slice(i + 1) : q; }
function docText(el) {
  if (!el) return '';
  const a = xkid(el, 'annotation');
  if (!a) return '';
  return xkids(a, 'documentation').map(d => d.textContent.replace(/\s+/g, ' ').trim()).filter(Boolean).join('\n');
}
function occ(el) {
  return { min: el.getAttribute('minOccurs') ?? '1', max: el.getAttribute('maxOccurs') ?? '1' };
}

/** Decodifica bytes de um XML respeitando o encoding declarado. */
function decodeXml(buf) {
  const bytes = new Uint8Array(buf);
  if (bytes[0] === 0xEF && bytes[1] === 0xBB && bytes[2] === 0xBF) return new TextDecoder('utf-8').decode(bytes);
  if (bytes[0] === 0xFF && bytes[1] === 0xFE) return new TextDecoder('utf-16le').decode(bytes);
  if (bytes[0] === 0xFE && bytes[1] === 0xFF) return new TextDecoder('utf-16be').decode(bytes);
  const head = new TextDecoder('latin1').decode(bytes.slice(0, 300));
  const m = head.match(/encoding\s*=\s*["']([\w.:-]+)["']/i);
  let enc = m ? m[1].toLowerCase() : 'utf-8';
  try { return new TextDecoder(enc).decode(bytes); } catch { return new TextDecoder('utf-8').decode(bytes); }
}

class SchemaSet {
  constructor() {
    this.files = [];
    this.errors = [];
    this.missing = new Set();
    this.sources = new Map(); // arquivo -> { file, text, dom } (visão de código)
    this.comp = { element: new Map(), type: new Map(), group: new Map(), attributeGroup: new Map(), attribute: new Map() };
    this.local = { element: new Map(), type: new Map(), group: new Map(), attributeGroup: new Map(), attribute: new Map() };
  }

  add(file, text) {
    const dom = new DOMParser().parseFromString(text, 'application/xml');
    const perr = dom.getElementsByTagName('parsererror')[0];
    this.sources.set(file, { file, text: text.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n'), dom: perr ? null : dom });
    if (perr) { this.errors.push(`${file}: XML inválido — ${perr.textContent.trim().slice(0, 200)}`); return; }
    let root = dom.documentElement;
    const schemas = (root.namespaceURI === XS_NS && root.localName === 'schema')
      ? [root]
      : Array.from(dom.getElementsByTagNameNS(XS_NS, 'schema')); // ex.: WSDL com schemas embutidos
    if (!schemas.length && /\.wsdl$/i.test(file)) return; // WSDL sem schema embutido: nada a mostrar
    if (!schemas.length) { this.errors.push(`${file}: não contém xs:schema`); return; }
    for (const s of schemas) {
      const tns = s.getAttribute('targetNamespace') || '';
      this.files.push({ file, tns, el: s });
      const regs = [...xkids(s)];
      for (const r of xkids(s)) if (r.localName === 'redefine' || r.localName === 'override') regs.push(...xkids(r));
      for (const c of regs) {
        const kind = { element: 'element', complexType: 'type', simpleType: 'type', group: 'group', attributeGroup: 'attributeGroup', attribute: 'attribute' }[c.localName];
        const name = c.getAttribute('name');
        if (!kind || !name) continue;
        const rec = { kind, name, ns: tns, el: c, file };
        const key = tns + '|' + name;
        if (!this.comp[kind].has(key)) this.comp[kind].set(key, rec);
        const l = this.local[kind].get(name);
        if (l) l.push(rec); else this.local[kind].set(name, [rec]);
      }
    }
  }

  resolve(kind, ctxEl, qname, quiet) {
    if (!qname) return null;
    const i = qname.indexOf(':');
    const prefix = i >= 0 ? qname.slice(0, i) : null;
    const local = i >= 0 ? qname.slice(i + 1) : qname;
    const ns = ctxEl.lookupNamespaceURI(prefix) || '';
    if (kind === 'type' && ns === XS_NS) return { builtin: true, name: local, label: 'xs:' + local };
    let r = this.comp[kind].get(ns + '|' + local);
    if (!r) { const l = this.local[kind].get(local); if (l) r = l[0]; }
    if (!r) { if (!quiet) this.missing.add(`${kind}: ${qname}`); return { missing: true, name: local, label: qname }; }
    return r;
  }
}

let NODE_SEQ = 0;
class Node {
  constructor(o) { Object.assign(this, o); this.id = ++NODE_SEQ; this.kids = null; }
  children() {
    if (this.kids === null) {
      try { this.kids = this._kids ? this._kids() : []; }
      catch (e) { console.error(e); this.kids = []; this.error = String(e); }
      this.kids.forEach((k, i) => { k.parent = this; k.index = i; });
    }
    return this.kids;
  }
  get expandable() { return this.children().length > 0; }
}

class Model {
  constructor(set) { this.S = set; this.simpleCache = new Map(); }

  // ---------- raízes ----------
  roots(opts = {}) {
    const out = [];
    for (const f of this.S.files) {
      if (opts.file && f.file !== opts.file) continue;
      for (const c of xkids(f.el, 'element')) {
        if (!c.getAttribute('name')) continue;
        out.push(this.elementNode(c, { rel: null, anc: [], path: '', root: true }));
      }
    }
    if (opts.types) {
      for (const f of this.S.files) {
        if (opts.file && f.file !== opts.file) continue;
        for (const c of xkids(f.el)) {
          if ((c.localName === 'complexType' || c.localName === 'simpleType') && c.getAttribute('name')) {
            out.push(this.typeRootNode(c, f));
          }
        }
      }
    }
    out.forEach((k, i) => { k.index = i; k.parent = null; });
    return out;
  }

  typeRootNode(c, f) {
    const name = c.getAttribute('name');
    const key = 'T|' + f.tns + '|' + name;
    const isComplex = c.localName === 'complexType';
    const n = new Node({
      kind: 'type', name, path: name, file: f.file, min: '', max: '', doc: docText(c),
      typeLabel: isComplex ? 'complexType' : 'simpleType', rel: [], el: c, src: c,
    });
    if (isComplex) {
      const info = this.complexInfo(c);
      n.deriv = info.deriv; n.simple = info.simple; n.mixed = info.mixed;
      n._kids = () => this.contentNodes(info, { anc: [key], path: name });
    } else {
      n.simple = this.simpleInfo(c);
      if (n.simple.variety !== 'atomic') n.rel.push(n.simple.variety);
    }
    return n;
  }

  // ---------- tipos ----------
  typeOf(decl, isAttr) {
    const S = this.S;
    if (decl.hasAttribute('type')) {
      const r = S.resolve('type', decl, decl.getAttribute('type'));
      if (r.builtin) return { label: r.label, simple: this.builtinInfo(r.name) };
      if (r.missing) return { label: r.label, missing: true, simple: { variety: 'atomic', primitive: '?', facets: {}, enums: [], chain: [] } };
      const label = r.name;
      if (r.el.localName === 'complexType') return { label, tEl: r.el, ctEl: r.el, key: 'T|' + r.ns + '|' + r.name, named: true, file: r.file, tdoc: docText(r.el) };
      return { label, tEl: r.el, simple: this.simpleInfo(r.el), named: true, file: r.file, tdoc: docText(r.el) };
    }
    const ct = isAttr ? null : xkid(decl, 'complexType');
    if (ct) return { label: '(complexo anônimo)', ctEl: ct, anon: true };
    const st = xkid(decl, 'simpleType');
    if (st) {
      const si = this.simpleInfo(st);
      return { label: si.primitive ? `${si.primitive} (anônimo)` : '(simples anônimo)', simple: si, anon: true };
    }
    return isAttr ? { label: 'xs:anySimpleType', simple: this.builtinInfo('anySimpleType') } : { label: 'xs:anyType', anyType: true };
  }

  builtinInfo(name) {
    return { variety: 'atomic', primitive: 'xs:' + name, facets: {}, enums: [], chain: ['xs:' + name] };
  }

  infoFromRef(r) {
    if (!r) return null;
    if (r.builtin) return this.builtinInfo(r.name);
    if (r.missing) return { variety: 'atomic', primitive: r.label + ' (não encontrado)', facets: {}, enums: [], chain: [r.label] };
    if (r.el.localName === 'simpleType') {
      const si = this.simpleInfo(r.el);
      return { ...si, chain: [r.name, ...si.chain.filter(c => c !== r.name)] };
    }
    return null;
  }

  simpleInfo(st, guard = new Set()) {
    if (this.simpleCache.has(st)) return this.simpleCache.get(st);
    if (guard.has(st)) return { variety: 'atomic', primitive: '?', facets: {}, enums: [], chain: [] };
    guard.add(st);
    let info = { variety: 'atomic', primitive: '', facets: {}, enums: [], chain: [] };
    const name = st.getAttribute('name');
    const restr = xkid(st, 'restriction'), list = xkid(st, 'list'), union = xkid(st, 'union');
    if (restr) {
      let base = null;
      if (restr.hasAttribute('base')) {
        const r = this.S.resolve('type', restr, restr.getAttribute('base'));
        base = r.builtin || r.missing ? this.infoFromRef(r) : (r.el.localName === 'simpleType' ? this.simpleInfo(r.el, guard) : null);
      } else if (xkid(restr, 'simpleType')) {
        base = this.simpleInfo(xkid(restr, 'simpleType'), guard);
      }
      if (base) info = { ...base, facets: { ...base.facets }, enums: base.enums.slice(), chain: base.chain.slice() };
      this.applyFacets(info, restr);
    } else if (list) {
      const it = list.hasAttribute('itemType')
        ? this.infoFromRef(this.S.resolve('type', list, list.getAttribute('itemType')))
        : (xkid(list, 'simpleType') ? this.simpleInfo(xkid(list, 'simpleType'), guard) : null);
      const itLabel = list.hasAttribute('itemType') ? list.getAttribute('itemType') : (it?.primitive || 'anônimo');
      info = { variety: 'list', primitive: `list de ${itLabel}`, itemType: itLabel, item: it, facets: {}, enums: [], chain: [] };
    } else if (union) {
      const members = (union.getAttribute('memberTypes') || '').split(/\s+/).filter(Boolean);
      for (const s of xkids(union, 'simpleType')) members.push(this.simpleInfo(s, guard).primitive || 'anônimo');
      info = { variety: 'union', primitive: `union (${members.join(' | ')})`, members, facets: {}, enums: [], chain: [] };
    }
    if (name && !info.chain.includes(name)) info.chain = [name, ...info.chain];
    this.simpleCache.set(st, info);
    return info;
  }

  applyFacets(info, restr) {
    let enumsHere = [];
    const patterns = [];
    for (const f of xkids(restr)) {
      const v = f.getAttribute('value');
      switch (f.localName) {
        case 'enumeration': enumsHere.push({ value: v, doc: docText(f) }); break;
        case 'pattern': patterns.push(v); break;
        case 'simpleType': case 'annotation': case 'attribute': case 'attributeGroup': case 'anyAttribute': break;
        default: info.facets[f.localName] = v;
      }
    }
    if (enumsHere.length) info.enums = enumsHere;
    if (patterns.length) info.facets.pattern = patterns.join(' | ');
  }

  complexInfo(ct, guard = new Set()) {
    const r = { attrs: new Map(), particles: [], simple: null, deriv: [], mixed: ct.getAttribute('mixed') === 'true' };
    const cc = xkid(ct, 'complexContent'), sc = xkid(ct, 'simpleContent');
    const cont = cc || sc;
    if (cont) {
      if (cc && cc.getAttribute('mixed') === 'true') r.mixed = true;
      const d = xkid(cont, 'extension') || xkid(cont, 'restriction');
      if (d) {
        const isExt = d.localName === 'extension';
        const base = this.S.resolve('type', d, d.getAttribute('base'));
        r.deriv.push(`${isExt ? 'extensão' : 'restrição'} de ${base.builtin ? base.label : base.name}`);
        if (base.el && base.el.localName === 'complexType' && !guard.has(base.el)) {
          guard.add(base.el);
          const b = this.complexInfo(base.el, guard);
          for (const [k, v] of b.attrs) r.attrs.set(k, v);
          r.deriv.push(...b.deriv);
          r.simple = b.simple;
          if (isExt && cc) r.particles.push(...b.particles);
          if (b.mixed) r.mixed = true;
        }
        if (sc) {
          const si = this.infoFromRef(base);
          if (si) r.simple = si;
          if (!isExt) {
            const s = r.simple ? { ...r.simple, facets: { ...r.simple.facets }, enums: r.simple.enums.slice() } : this.builtinInfo('anySimpleType');
            const inner = xkid(d, 'simpleType');
            r.simple = inner ? this.simpleInfo(inner) : s;
            this.applyFacets(r.simple, d);
          }
        }
        if (cc) for (const p of xkids(d)) if (PARTICLES.has(p.localName)) { r.particles.push(p); break; }
        this.collectAttrs(d, r.attrs, new Set());
      }
    } else {
      for (const p of xkids(ct)) if (PARTICLES.has(p.localName)) { r.particles.push(p); break; }
      this.collectAttrs(ct, r.attrs, new Set());
    }
    return r;
  }

  collectAttrs(container, out, seen) {
    for (const c of xkids(container)) {
      if (c.localName === 'attribute') {
        const n = c.getAttribute('name') || localOf(c.getAttribute('ref'));
        if (c.getAttribute('use') === 'prohibited') out.delete(n); else out.set(n, c);
      } else if (c.localName === 'attributeGroup' && c.hasAttribute('ref')) {
        const g = this.S.resolve('attributeGroup', c, c.getAttribute('ref'));
        if (g.el && !seen.has(g.el)) { seen.add(g.el); this.collectAttrs(g.el, out, seen); }
      } else if (c.localName === 'anyAttribute') {
        out.set('*anyAttribute', c);
      }
    }
  }

  // ---------- nós ----------
  contentNodes(info, ctx) {
    const out = [];
    for (const a of info.attrs.values()) out.push(this.attrNode(a, ctx));
    for (const p of info.particles) {
      const o = occ(p);
      if (p.localName === 'sequence' && o.min === '1' && o.max === '1') {
        for (const c of xkids(p)) if (PARTICLES.has(c.localName)) out.push(...this.particleNodes(c, { ...ctx, rel: 'sequence' }));
      } else {
        out.push(...this.particleNodes(p, { ...ctx, rel: null }));
      }
    }
    return out;
  }

  particleNodes(p, ctx) {
    switch (p.localName) {
      case 'element': return [this.elementNode(p, ctx)];
      case 'sequence': case 'choice': case 'all': return [this.compositorNode(p, p, ctx, null)];
      case 'group': {
        const g = this.S.resolve('group', p, p.getAttribute('ref'));
        if (!g || g.missing) return [new Node({ src: p, kind: 'missing', name: `grupo ${p.getAttribute('ref')}`, typeLabel: 'não encontrado', min: '', max: '', rel: [], path: ctx.path })];
        const comp = xkids(g.el).find(c => c.localName === 'sequence' || c.localName === 'choice' || c.localName === 'all');
        if (!comp) return [];
        const key = 'G|' + g.ns + '|' + g.name;
        if (ctx.anc.includes(key)) return [new Node({ src: p, kind: comp.localName, name: comp.localName, groupName: g.name, recursive: true, ...occ(p), rel: ['recursivo'], path: ctx.path })];
        return [this.compositorNode(comp, p, { ...ctx, anc: [...ctx.anc, key] }, g)];
      }
      case 'any': {
        const o = occ(p);
        return [new Node({
          src: p, kind: 'any', name: 'xs:any', ...o, typeLabel: p.getAttribute('namespace') || '##any',
          rel: ctx.rel ? [ctx.rel] : [], parentRel: ctx.rel, doc: docText(p), path: ctx.path + '/*',
          processContents: p.getAttribute('processContents') || 'strict',
        })];
      }
    }
    return [];
  }

  compositorNode(comp, occEl, ctx, group) {
    const o = occ(occEl);
    const kind = comp.localName;
    const rel = [kind];
    if (ctx.rel && ctx.rel !== 'sequence') rel.push('em ' + ctx.rel);
    const n = new Node({
      src: comp, kind, name: kind, groupName: group ? group.name : null, ...o, rel, parentRel: ctx.rel,
      doc: docText(comp) || (group ? docText(group.el) : ''), path: ctx.path, file: group?.file,
    });
    n._kids = () => {
      const out = [];
      for (const c of xkids(comp)) if (PARTICLES.has(c.localName)) out.push(...this.particleNodes(c, { ...ctx, rel: kind }));
      return out;
    };
    return n;
  }

  elementNode(el, ctx) {
    let decl = el, isRef = false, gKey = null, file = null;
    const o = ctx.root ? { min: '1', max: '1' } : occ(el);
    if (el.hasAttribute('ref')) {
      const g = this.S.resolve('element', el, el.getAttribute('ref'));
      if (g.missing) {
        return new Node({ src: el, kind: 'element', name: localOf(el.getAttribute('ref')), missing: true, typeLabel: 'referência não encontrada', ...o, rel: ctx.rel ? [ctx.rel] : [], parentRel: ctx.rel, path: ctx.path + '/' + localOf(el.getAttribute('ref')) });
      }
      decl = g.el; isRef = true; gKey = 'E|' + g.ns + '|' + g.name; file = g.file;
    } else if (ctx.root) {
      gKey = 'E|' + findTns(el) + '|' + el.getAttribute('name');
    }
    const name = decl.getAttribute('name') || '?';
    const t = this.typeOf(decl, false);
    const rel = [];
    if (ctx.rel && ctx.rel !== 'sequence') rel.push(ctx.rel === 'choice' ? 'opção (choice)' : ctx.rel);
    if (t.simple && t.simple.variety !== 'atomic') rel.push(t.simple.variety);
    const path = ctx.path + '/' + name;
    const n = new Node({
      src: el, kind: 'element', name, ...o, rel, parentRel: ctx.rel, typeLabel: t.label, typeInfo: t, path,
      doc: docText(decl) || docText(el) || t.tdoc || '', isRef, refName: isRef ? el.getAttribute('ref') : null,
      nillable: decl.getAttribute('nillable') === 'true', def: decl.getAttribute('default'), fixed: decl.getAttribute('fixed'),
      abstract: decl.getAttribute('abstract') === 'true', substitutionGroup: decl.getAttribute('substitutionGroup'),
      file: file || ownerFile(this.S, decl), typeFile: t.file, missing: !!t.missing,
    });
    n.simple = t.simple || null;
    if (t.ctEl) {
      const keys = [gKey, t.key].filter(Boolean);
      const recursive = keys.some(k => ctx.anc.includes(k));
      n.recursive = recursive;
      if (recursive) n.rel.push('recursivo');
      const info = this.complexInfo(t.ctEl);
      n.deriv = info.deriv; n.mixed = info.mixed;
      if (info.simple) { n.simple = info.simple; if (info.simple.variety !== 'atomic') n.rel.push(info.simple.variety); }
      if (info.deriv.length && /extensão/.test(info.deriv[0])) n.rel.push('extensão');
      const anc = [...ctx.anc, ...keys];
      n._kids = () => this.contentNodes(info, { anc, path, rel: null });
    }
    return n;
  }

  attrNode(a, ctx) {
    if (a.localName === 'anyAttribute') {
      return new Node({ src: a, kind: 'anyAttribute', name: '@*', typeLabel: a.getAttribute('namespace') || '##any', min: '0', max: '1', rel: [], path: ctx.path + '/@*', doc: docText(a) });
    }
    let decl = a;
    if (a.hasAttribute('ref')) {
      const g = this.S.resolve('attribute', a, a.getAttribute('ref'));
      if (g.el) decl = g.el;
      else return new Node({ src: a, kind: 'attribute', name: localOf(a.getAttribute('ref')), missing: true, typeLabel: a.getAttribute('ref'), min: '0', max: '1', rel: [], path: ctx.path + '/@' + localOf(a.getAttribute('ref')), use: a.getAttribute('use') || 'optional' });
    }
    const name = decl.getAttribute('name') || localOf(a.getAttribute('ref'));
    const use = a.getAttribute('use') || decl.getAttribute('use') || 'optional';
    const t = this.typeOf(decl, true);
    const rel = [];
    if (t.simple && t.simple.variety !== 'atomic') rel.push(t.simple.variety);
    return new Node({
      src: a, kind: 'attribute', name, use, min: use === 'required' ? '1' : '0', max: '1', typeLabel: t.label, typeInfo: t,
      simple: t.simple, rel, path: ctx.path + '/@' + name, doc: docText(decl) || docText(a) || t.tdoc || '',
      def: a.getAttribute('default') ?? decl.getAttribute('default'), fixed: a.getAttribute('fixed') ?? decl.getAttribute('fixed'),
      file: ownerFile(this.S, decl), typeFile: t.file,
    });
  }
}

function findTns(el) {
  let p = el;
  while (p && !(p.namespaceURI === XS_NS && p.localName === 'schema')) p = p.parentElement;
  return p ? (p.getAttribute('targetNamespace') || '') : '';
}
function ownerFile(S, el) {
  let p = el;
  while (p && !(p.namespaceURI === XS_NS && p.localName === 'schema')) p = p.parentElement;
  const f = S.files.find(x => x.el === p);
  return f ? f.file : null;
}

window.Xsd = { SchemaSet, Model, Node, decodeXml };
