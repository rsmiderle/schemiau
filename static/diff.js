// Comparação de schemas entre dois projetos (roda no navegador, sem dependências).
// Monta uma árvore "mesclada" de nós (mesma interface dos nós do Model) marcando
// cada nó como novo (added), removido (removed) ou alterado (changed).
'use strict';
(() => {
  const MAX_NODES = 400000, MAX_DEPTH = 40;
  const FACET_NAME = { minLength: 'tamanho mínimo', maxLength: 'tamanho máximo', length: 'tamanho', pattern: 'padrão (regex)', minInclusive: 'mínimo (incl.)', maxInclusive: 'máximo (incl.)', minExclusive: 'mínimo (excl.)', maxExclusive: 'máximo (excl.)', totalDigits: 'total de dígitos', fractionDigits: 'casas decimais', whiteSpace: 'espaços' };
  // estado de tela/navegação que não deve ser copiado de um nó do Model
  const SKIP = new Set(['id', 'kids', 'parent', 'index', 'dom', 'open', 'depth', 'dgen', 'dcard', 'ddom', 'dopen', 'dkids', 'dattrs', 'hit', '_kids']);

  // ---------------------------------------------------------------- arquivos
  const baseName = p => p.split('/').pop();
  /** Nome sem extensão e sem o sufixo de versão: tissGuiasV4_03_00.xsd -> tissguias. */
  function fileKey(p) {
    const b = baseName(p).replace(/\.(xsd|wsdl|xml)$/i, '').toLowerCase();
    const k = b.replace(/[_.\- ]?v?\d+([_.\-]\d+)*$/i, '');
    return k || b;
  }

  /** Pares de arquivos equivalentes: mesmo nome, ou mesmo prefixo com sufixo diferente. */
  function pairFiles(filesA, filesB) {
    const pairs = [];
    const restA = filesA.slice(), restB = filesB.slice();
    const take = (list, f) => list.splice(list.indexOf(f), 1);
    for (const fa of filesA) {
      const fb = restB.find(f => baseName(f).toLowerCase() === baseName(fa).toLowerCase());
      if (fb) { pairs.push({ a: fa, b: fb, how: 'nome' }); take(restA, fa); take(restB, fb); }
    }
    for (const fa of restA.slice().sort()) {
      const k = fileKey(fa);
      const fb = restB.slice().sort().find(f => fileKey(f) === k);
      if (fb) { pairs.push({ a: fa, b: fb, how: 'prefixo' }); take(restA, fa); take(restB, fb); }
    }
    for (const fa of restA) pairs.push({ a: fa, b: null, how: 'só no antigo' });
    for (const fb of restB) pairs.push({ a: null, b: fb, how: 'só no novo' });
    pairs.sort((x, y) => (x.b || x.a).toLowerCase().localeCompare((y.b || y.a).toLowerCase()));
    return pairs;
  }

  // ---------------------------------------------------------------- nós
  const card = n => (n.min === '' || n.min == null ? '' : `${n.min}..${n.max === 'unbounded' ? '∞' : n.max}`);

  function changesOf(a, b) {
    const ch = [];
    const cmp = (label, x, y, minor) => {
      x = x == null ? '' : String(x); y = y == null ? '' : String(y);
      if (x !== y) ch.push({ label, a: x, b: y, minor: !!minor });
    };
    cmp('Tipo', a.typeLabel, b.typeLabel);
    cmp('Cardinalidade', card(a), card(b));
    if (a.kind === 'attribute') cmp('Uso', a.use, b.use);
    cmp('Default', a.def, b.def);
    cmp('Fixo', a.fixed, b.fixed);
    cmp('Nillable', a.nillable ? 'sim' : '', b.nillable ? 'sim' : '');
    cmp('Abstrato', a.abstract ? 'sim' : '', b.abstract ? 'sim' : '');
    cmp('Conteúdo misto', a.mixed ? 'sim' : '', b.mixed ? 'sim' : '');
    cmp('Grupo', a.groupName, b.groupName);
    cmp('Contido em', a.parentRel, b.parentRel);
    cmp('Derivação', (a.deriv || []).join(' → '), (b.deriv || []).join(' → '));
    const sa = a.simple, sb = b.simple;
    if (sa || sb) {
      cmp('Tipo base', sa?.primitive, sb?.primitive);
      const fa = sa?.facets || {}, fb = sb?.facets || {};
      for (const k of new Set([...Object.keys(fa), ...Object.keys(fb)])) cmp(FACET_NAME[k] || k, fa[k], fb[k]);
      const ea = new Map((sa?.enums || []).map(e => [e.value, e.doc])), eb = new Map((sb?.enums || []).map(e => [e.value, e.doc]));
      const added = [...eb.keys()].filter(v => !ea.has(v)), removed = [...ea.keys()].filter(v => !eb.has(v));
      if (added.length || removed.length) {
        ch.push({ label: 'Valores permitidos', a: `${ea.size} valor(es)`, b: `${eb.size} valor(es)`, enumAdded: added.map(v => ({ value: v, doc: eb.get(v) })), enumRemoved: removed.map(v => ({ value: v, doc: ea.get(v) })) });
      }
      const docChanged = [...eb.keys()].filter(v => ea.has(v) && (ea.get(v) || '') !== (eb.get(v) || ''));
      if (docChanged.length) ch.push({ label: 'Descrição de valores', a: '', b: `${docChanged.length} valor(es) com descrição alterada`, minor: true, enumDoc: docChanged.map(v => ({ value: v, a: ea.get(v), b: eb.get(v) })) });
    }
    cmp('Documentação', a.doc, b.doc, true);
    return ch;
  }

  function childKey(k) {
    if (k.kind === 'element' || k.kind === 'attribute' || k.kind === 'type') return k.kind + '|' + k.name;
    if (k.kind === 'any' || k.kind === 'anyAttribute') return k.kind;
    return k.kind + '|' + (k.groupName || '');
  }

  /** Une duas listas de nós (antigo/novo) mantendo a ordem do novo e encaixando os removidos. */
  function mergeList(la, lb, inherit) {
    const keyed = list => { const cnt = new Map(); return list.map(n => { const b = childKey(n); const c = (cnt.get(b) || 0) + 1; cnt.set(b, c); return [b + '#' + c, n]; }); };
    const ka = keyed(la), kb = keyed(lb);
    const mapA = new Map(ka.map(([k, n], i) => [k, i]));
    const usedA = new Set();
    const out = [];
    let nextA = 0;
    for (const [k, nb] of kb) {
      const ia = mapA.get(k);
      if (ia !== undefined) {
        for (; nextA < ia; nextA++) if (!usedA.has(nextA) && !kb.some(([kk]) => kk === ka[nextA][0])) { out.push(mk(ka[nextA][1], null, inherit)); usedA.add(nextA); }
        out.push(mk(ka[ia][1], nb, inherit));
        usedA.add(ia);
        if (ia >= nextA) nextA = ia + 1;
      } else out.push(mk(null, nb, inherit));
    }
    ka.forEach(([, na], i) => { if (!usedA.has(i)) out.push(mk(na, null, inherit)); });
    return out;
  }

  function mk(a, b, inherit) {
    const base = b || a;
    const props = {};
    for (const k of Object.keys(base)) if (!SKIP.has(k)) props[k] = base[k];
    const n = new Xsd.Node(props);
    n.diffA = a; n.diffB = b;
    if (inherit) { n.diff = inherit; n.changes = []; }
    else if (!a) { n.diff = 'added'; n.changes = []; }
    else if (!b) { n.diff = 'removed'; n.changes = []; }
    else {
      n.changes = changesOf(a, b);
      n.diff = n.changes.some(c => !c.minor) ? 'changed' : null;
      n.docOnly = !n.diff && n.changes.length > 0;
    }
    const sub = n.diff === 'added' || n.diff === 'removed' ? n.diff : null;
    // dentro de um nó novo/removido, todos os descendentes herdam a marcação
    n._kids = () => mergeList(a ? a.children() : [], b ? b.children() : [], sub);
    return n;
  }

  // ---------------------------------------------------------------- comparação
  /**
   * Compara duas listas de raízes. Percorre a estrutura inteira (com limites) para
   * marcar os ancestrais de cada diferença e montar a lista de navegação.
   * memo: Map compartilhado entre pares para pular tipos idênticos já conferidos.
   */
  function compareRoots(rootsA, rootsB, memo = new Map()) {
    const roots = mergeList(rootsA, rootsB, null);
    roots.forEach((r, i) => { r.parent = null; r.index = i; });
    const list = [];
    const stats = { added: 0, removed: 0, changed: 0, doc: 0 };
    let count = 0, truncated = false;
    const typeEl = x => (x?.kind === 'type' ? x.el : x?.typeInfo?.ctEl) || null;
    const memoHas = (ea, eb) => memo.get(ea)?.has(eb);
    const memoAdd = (ea, eb) => { if (!memo.has(ea)) memo.set(ea, new Set()); memo.get(ea).add(eb); };

    function walk(n, depth) {
      if (++count > MAX_NODES) { truncated = true; return false; }
      if (n.diff) { list.push(n); stats[n.diff]++; }
      else if (n.docOnly) stats.doc++;
      if (n.diff === 'added' || n.diff === 'removed') return true;
      const a = n.diffA, b = n.diffB;
      if (a.recursive || b.recursive) return !!n.diff;
      if (depth >= MAX_DEPTH) { truncated = true; return !!n.diff; }
      const ea = typeEl(a), eb = typeEl(b);
      if (ea && eb && memoHas(ea, eb)) return !!n.diff;
      let inside = false;
      for (const k of n.children()) if (walk(k, depth + 1)) inside = true;
      if (inside) n.descDiff = true;
      else if (ea && eb && !truncated) memoAdd(ea, eb);
      return inside || !!n.diff;
    }
    for (const r of roots) if (walk(r, 0)) { if (!r.diff) r.descDiff = true; }
    return { roots, list, stats, truncated, count };
  }

  window.XsdDiff = { pairFiles, fileKey, compareRoots, changesOf };
})();
