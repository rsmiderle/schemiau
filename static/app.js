'use strict';
(() => {
  const $ = id => document.getElementById(id);
  const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const enc = s => s.split('/').map(encodeURIComponent).join('/');

  // preferências gravadas com o nome antigo do app (XSD Viewer, até a versão 2.5)
  for (const k of Object.keys(localStorage)) if (k.startsWith('xsdv.')) {
    const n = 'schemiau.' + k.slice(5);
    if (localStorage.getItem(n) === null) localStorage.setItem(n, localStorage.getItem(k));
    localStorage.removeItem(k);
  }

  const state = {
    projects: [],
    current: null,       // nome do projeto
    cache: new Map(),    // nome -> { sig, set, model }
    roots: [],
    selected: null,
    index: null,         // [{node, n, t, d}]
    indexKey: '',
    indexTruncated: false,
    hits: [],
    hitPos: -1,
    view: 'tree',        // 'tree' | 'diagram'
    dgen: 0,             // geração do DOM do diagrama
    dfocus: null,        // nó raiz do diagrama (null = todas as raízes)
    zoom: 1,
  };
  const INDEX_MAX_NODES = 300000, INDEX_MAX_DEPTH = 40, RESULT_MAX = 2000;

  // ---------------- API ----------------
  async function api(method, url, body, raw) {
    const opt = { method, headers: {} };
    if (body !== undefined) {
      if (raw) opt.body = body; else { opt.body = JSON.stringify(body); opt.headers['Content-Type'] = 'application/json'; }
    }
    const r = await fetch(url, opt);
    if (raw === 'bytes' || (method === 'GET' && url.includes('/files/'))) {
      if (!r.ok) throw new Error((await r.json().catch(() => ({}))).error || r.statusText);
      return r.arrayBuffer();
    }
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(j.error || r.statusText);
    return j;
  }

  function toast(msg, err) {
    const t = $('toast');
    t.textContent = msg; t.className = err ? 'err' : ''; t.hidden = false;
    clearTimeout(toast._t); toast._t = setTimeout(() => (t.hidden = true), err ? 5000 : 2500);
  }

  // ---------------- projetos ----------------
  async function loadProjects() {
    state.projects = await api('GET', '/api/projects');
    renderProjects();
  }

  function renderProjects() {
    const ul = $('projectList');
    ul.innerHTML = '';
    if (!state.projects.length) ul.innerHTML = '<li class="muted" style="cursor:default">Nenhum projeto ainda</li>';
    for (const p of state.projects) {
      const li = document.createElement('li');
      li.className = p.name === state.current ? 'active' : '';
      li.innerHTML = `<span class="grow">${esc(p.name)}</span>${p.source ? `<span class="lk" title="Lê da pasta ${esc(p.source)}">pasta</span>` : ''}<span class="count">${p.files.length} xsd</span>`;
      li.onclick = () => openProject(p.name);
      ul.appendChild(li);
    }
  }

  // ----- novo projeto (cópia ou pasta vinculada) -----
  async function pickFolder() {
    try {
      const r = await api('GET', '/api/pick-folder');
      return r.path || null;
    } catch (e) { toast(e.message, true); return null; }
  }

  function newProject() {
    $('npName').value = '';
    $('npFolder').value = '';
    document.querySelector('input[name=npMode][value=copy]').checked = true;
    $('npFolderRow').hidden = true;
    $('newProj').showModal();
    $('npName').focus();
  }
  document.querySelectorAll('input[name=npMode]').forEach(r => r.onchange = () => {
    $('npFolderRow').hidden = document.querySelector('input[name=npMode]:checked').value !== 'link';
  });
  $('npPick').onclick = async () => {
    const p = await pickFolder();
    if (p) {
      $('npFolder').value = p;
      if (!$('npName').value.trim()) $('npName').value = p.split(/[\\/]/).filter(Boolean).pop() || '';
    }
  };
  $('npCancel').onclick = () => $('newProj').close();
  $('newProjForm').addEventListener('submit', async e => {
    e.preventDefault();
    const name = $('npName').value.trim();
    const link = document.querySelector('input[name=npMode]:checked').value === 'link';
    const source = $('npFolder').value.trim();
    if (!name) { $('npName').focus(); return; }
    if (link && !source) { toast('Informe a pasta com os XSD', true); return; }
    try {
      const r = await api('POST', '/api/projects', link ? { name, source } : { name });
      $('newProj').close();
      await loadProjects();
      openProject(r.name);
    } catch (err) { toast(err.message, true); }
  });

  async function changeFolder() {
    const p = await pickFolder();
    if (!p) return;
    try {
      await api('PATCH', `/api/projects/${encodeURIComponent(state.current)}`, { source: p });
      toast('Pasta alterada');
      await refreshCurrent();
    } catch (e) { toast(e.message, true); }
  }

  // projeto vinculado: ao voltar para a janela, relê a pasta e atualiza se algo mudou
  let refreshing = false;
  async function refreshIfChanged() {
    if (refreshing || !state.current || document.querySelector('dialog[open]')) return;
    refreshing = true;
    try {
      const before = JSON.stringify(project()?.files || []);
      state.projects = await api('GET', '/api/projects');
      renderProjects();
      const p = project();
      if (p && JSON.stringify(p.files) !== before) {
        renderProjectBlock();
        await buildProject(false);
        toast('Arquivos atualizados');
      }
    } catch { /* ignora */ } finally { refreshing = false; }
  }
  window.addEventListener('focus', refreshIfChanged);
  document.addEventListener('visibilitychange', () => { if (!document.hidden) refreshIfChanged(); });

  async function renameProject() {
    const name = prompt('Novo nome do projeto:', state.current);
    if (!name || !name.trim() || name.trim() === state.current) return;
    try {
      const r = await api('PATCH', `/api/projects/${encodeURIComponent(state.current)}`, { name: name.trim() });
      const c = state.cache.get(state.current); state.cache.delete(state.current);
      if (c) state.cache.set(r.name, c);
      state.current = r.name; localStorage.setItem('schemiau.project', r.name);
      await loadProjects(); renderProjectBlock();
    } catch (e) { toast(e.message, true); }
  }

  async function deleteProject() {
    const linked = !!project()?.source;
    if (!confirm(linked
      ? `Remover o projeto "${state.current}"?\nA pasta ${project().source} e os arquivos dela NÃO serão apagados.`
      : `Excluir o projeto "${state.current}" e todos os seus XSD?`)) return;
    try {
      await api('DELETE', `/api/projects/${encodeURIComponent(state.current)}`);
      state.cache.delete(state.current);
      state.current = null; localStorage.removeItem('schemiau.project');
      await loadProjects();
      $('projectBlock').hidden = true;
      resetView('Crie ou selecione um projeto à esquerda e envie os XSD.');
    } catch (e) { toast(e.message, true); }
  }

  function project() { return state.projects.find(p => p.name === state.current); }

  function renderProjectBlock() {
    const p = project();
    $('projectBlock').hidden = !p;
    if (!p) return;
    $('projectTitle').textContent = p.name;
    const linked = !!p.source;
    $('linkBox').hidden = !linked;
    $('dropZone').hidden = linked;
    $('btnDeleteProject').title = linked ? 'Remover projeto (a pasta não é apagada)' : 'Excluir projeto';
    if (linked) {
      $('linkPath').textContent = p.source;
      $('linkMissing').hidden = !p.missing;
    }
    const ul = $('fileList');
    ul.innerHTML = '';
    if (linked && !p.missing && !p.files.length) ul.innerHTML = '<li class="muted">Nenhum .xsd nesta pasta</li>';
    for (const f of p.files) {
      const li = document.createElement('li');
      li.innerHTML = `<span class="grow" title="${esc(f.path)}">${esc(f.path)}</span><span class="count">${(f.size / 1024).toFixed(0)} KB</span>` +
        (linked ? '' : '<button class="icon-btn danger x" title="Remover">×</button>');
      li.classList.add('open-code');
      li.firstChild.title = f.path + '\nClique para ver o código';
      li.onclick = () => openCodeFile('', f.path);
      if (!linked) li.querySelector('.x').onclick = e => { e.stopPropagation(); deleteFile(f.path); };
      ul.appendChild(li);
    }
    const sel = $('rootFile'), prev = sel.value;
    sel.innerHTML = '<option value="">Todos os arquivos</option>' + p.files.map(f => `<option>${esc(f.path)}</option>`).join('');
    sel.value = p.files.some(f => f.path === prev) ? prev : '';
  }

  async function deleteFile(path) {
    if (!confirm(`Remover ${path} do projeto?`)) return;
    try {
      await api('DELETE', `/api/projects/${encodeURIComponent(state.current)}/files/${enc(path)}`);
      await refreshCurrent();
    } catch (e) { toast(e.message, true); }
  }

  async function uploadFiles(files) {
    if (!state.current || !files.length) return;
    let n = 0;
    for (const f of files) {
      const rel = f.webkitRelativePath || f.name;
      try {
        const r = await api('PUT', `/api/projects/${encodeURIComponent(state.current)}/files/${enc(rel)}`, await f.arrayBuffer(), true);
        n += r.saved.length;
      } catch (e) { toast(`${f.name}: ${e.message}`, true); }
    }
    if (n) toast(`${n} arquivo(s) adicionados`);
    await refreshCurrent();
  }

  async function refreshCurrent() {
    await loadProjects();
    renderProjectBlock();
    await buildProject(true);
  }

  async function openProject(name) {
    if (state.cmp) exitCompare(false);
    // relê a lista: projetos vinculados podem ter mudado na pasta
    try { state.projects = await api('GET', '/api/projects'); } catch { /* usa a lista atual */ }
    state.current = name;
    localStorage.setItem('schemiau.project', name);
    renderProjects();
    renderProjectBlock();
    const opts = JSON.parse(localStorage.getItem('schemiau.opts.' + name) || '{}');
    $('showTypes').checked = !!opts.types;
    if (opts.file !== undefined && [...$('rootFile').options].some(o => o.value === opts.file)) $('rootFile').value = opts.file;
    await buildProject(false);
  }

  // ---------------- schema ----------------
  async function buildProject(force) {
    const p = project();
    if (!p) return;
    if (!p.files.length) {
      state.cache.delete(p.name);
      resetView('Projeto vazio. Arraste arquivos .xsd (ou um .zip) para a área à esquerda.');
      renderWarnings(null);
      return;
    }
    const c = state.cache.get(p.name);
    if (!c || c.sig !== JSON.stringify(p.files) || force) $('tree').innerHTML = '<div class="loading">Carregando schemas…</div>';
    await ensureCache(p, force);
    if (p.name !== state.current || state.cmp) return;
    renderRoots();
  }

  /** Lê (ou reaproveita do cache) os schemas de um projeto. */
  async function ensureCache(p, force) {
    const sig = JSON.stringify(p.files);
    let c = state.cache.get(p.name);
    if (c && c.sig === sig && !force) return c;
    const set = new Xsd.SchemaSet();
    const bufs = await Promise.all(p.files.map(f =>
      api('GET', `/api/projects/${encodeURIComponent(p.name)}/files/${enc(f.path)}`).then(b => [f.path, b], e => [f.path, e])));
    for (const [path, b] of bufs) {
      if (b instanceof Error) set.errors.push(`${path}: ${b.message}`);
      else set.add(path, Xsd.decodeXml(b));
    }
    c = { sig, set, model: new Xsd.Model(set) };
    state.cache.set(p.name, c);
    return c;
  }

  function rootOpts() { return { file: $('rootFile').value || null, types: $('showTypes').checked }; }

  function renderRoots() {
    if (state.cmp) return renderCmpRoots();
    const c = state.cache.get(state.current);
    if (!c) return;
    const opts = rootOpts();
    localStorage.setItem('schemiau.opts.' + state.current, JSON.stringify(opts));
    // reaproveita a árvore já construída se as opções forem as mesmas
    const key = JSON.stringify(opts);
    if (!c.rootsByKey) c.rootsByKey = new Map();
    if (!c.rootsByKey.has(key)) c.rootsByKey.set(key, { roots: c.model.roots(opts), index: null, truncated: false });
    const entry = c.rootsByKey.get(key);
    showRoots(entry, c.set, opts.file ? 'Nenhum elemento global encontrado neste arquivo.<br>Marque “Incluir tipos globais como raiz” para ver os tipos.' : 'Nenhum elemento global encontrado.<br>Marque “Incluir tipos globais como raiz” para ver os tipos.');
  }

  function showRoots(entry, set, emptyMsg) {
    state.entry = entry;
    state.roots = entry.roots;
    state.selected = null;
    clearSearchMarks();
    state.hits = []; state.hitPos = -1;
    const tree = $('tree');
    tree.innerHTML = '';
    if (!state.roots.length) {
      tree.innerHTML = `<div class="empty">${emptyMsg}</div>`;
    }
    const frag = document.createDocumentFragment();
    for (const n of state.roots) { n.dom = null; n.open = false; frag.appendChild(renderNode(n, 0)); }
    tree.appendChild(frag);
    for (const n of state.roots) resetDom(n);
    state.dgen++; state.dfocus = null;
    if (state.view === 'diagram') renderDiagram();
    if (state.view === 'code') renderCode();
    renderDetail(null);
    renderWarnings(set);
    $('search').disabled = false;
    if ($('search').value.trim()) runSearch();
    else $('results').hidden = true;
    if (state.vxml) runValidation();
  }

  function resetDom(n) {
    // nós de raiz recriados: filhos já materializados perdem o DOM antigo
    if (n.kids) for (const k of n.kids) { if (k.dom) { k.dom = null; k.open = false; resetDom(k); } }
  }

  function renderWarnings(set) {
    const w = $('warnings');
    w.innerHTML = '';
    if (!set) return;
    if (set.errors.length) w.innerHTML += `<details class="err" open><summary>${set.errors.length} erro(s) de leitura</summary><ul>${set.errors.map(e => `<li>${esc(e)}</li>`).join('')}</ul></details>`;
    if (set.missing.size) w.innerHTML += `<details><summary>${set.missing.size} referência(s) não resolvida(s)</summary><ul>${[...set.missing].map(e => `<li>${esc(e)}</li>`).join('')}</ul><div class="muted" style="margin-top:4px">Envie ao projeto os XSD importados/incluídos que faltam.</div></details>`;
  }

  function resetView(msg) {
    state.roots = []; state.selected = null; state.entry = null;
    $('tree').innerHTML = `<div class="empty">${esc(msg)}</div>`;
    state.dgen++; state.dfocus = null;
    $('canvas').innerHTML = `<div class="empty">${esc(msg)}</div>`;
    $('crumbs').innerHTML = '';
    $('results').hidden = true;
    $('search').disabled = !state.current;
    renderDetail(null);
    if (state.view === 'code') renderCode();
    if (state.vxml) runValidation();
  }

  // ---------------- árvore ----------------
  const domMap = new WeakMap(); // linha DOM -> nó
  const ICON = { element: 'E', attribute: 'A', anyAttribute: 'A*', sequence: 'S', choice: 'C', all: 'All', any: '*', type: 'T', missing: '?' };

  function card(n) {
    if (n.min === '' || n.min == null) return '';
    const max = n.max === 'unbounded' ? '∞' : n.max;
    return `${n.min}..${max}`;
  }

  function reqInfo(n) {
    if (n.kind === 'type') return '';
    if (n.kind === 'attribute') return n.use === 'required' ? '<span class="req y">obrigatório</span>' : (n.use === 'prohibited' ? '<span class="req n">proibido</span>' : '<span class="req n">opcional</span>');
    if (n.min === '' || n.min == null) return '';
    if (Number(n.min) >= 1) {
      if (n.parentRel === 'choice') return '<span class="req c" title="Obrigatório se esta opção do choice for escolhida">se escolhido</span>';
      return '<span class="req y">obrigatório</span>';
    }
    return '<span class="req n">opcional</span>';
  }

  function relTags(n) {
    return (n.rel || []).map(r => `<span class="tag ${esc(r.split(' ')[0])}">${esc(r)}</span>`).join('') +
      (n.groupName ? `<span class="tag">grupo ${esc(n.groupName)}</span>` : '');
  }

  // filhos visíveis (no modo comparação com "só diferenças", esconde o que não mudou)
  const vkids = n => (state.cmp?.only ? n.children().filter(k => k.diff || k.descDiff) : n.children());
  const vexp = n => vkids(n).length > 0;
  const dcls = n => (!state.cmp ? '' : n.diff === 'added' ? ' d-add' : n.diff === 'removed' ? ' d-rem' : n.diff === 'changed' ? ' d-chg' : n.descDiff ? ' d-desc' : '');
  function dbadge(n) {
    if (!state.cmp) return '';
    if (n.diff && n.parent?.diff === n.diff && n.diff !== 'changed') return '';
    if (n.diff === 'added') return '<span class="dbadge add">novo</span>';
    if (n.diff === 'removed') return '<span class="dbadge rem">removido</span>';
    if (n.diff === 'changed') return `<span class="dbadge chg" title="${esc(n.changes.filter(c => !c.minor).map(c => c.label).join(', '))}">alterado</span>`;
    if (n.descDiff) return '<span class="ddot" title="Contém alterações"></span>';
    return '';
  }
  const chg = (n, label) => (state.cmp ? n.changes?.find(c => c.label === label) : null);

  function ancestors(n) { const a = []; let p = n.parent; while (p) { a.unshift(p); p = p.parent; } return a; }

  function renderNode(n, depth) {
    const wrap = document.createElement('div');
    wrap.className = 'node';
    const row = document.createElement('div');
    row.className = `row k-${n.kind}${n.missing ? ' missing' : ''}${n.hit ? ' hit' : ''}${dcls(n)}`;
    row.dataset.id = n.id;
    const guides = ancestors(n).map(a => `<span class="guide${a.kind === 'choice' ? ' choice' : ''}"></span>`).join('');
    const exp = vexp(n);
    const label = n.kind === 'attribute' ? '@' + n.name : (n.groupName && (n.kind === 'sequence' || n.kind === 'choice' || n.kind === 'all') ? `${n.name} · ${n.groupName}` : n.name);
    const typeTitle = n.simple ? simpleSummary(n.simple) : '';
    row.innerHTML =
      `<div class="c-name">${guides}<span class="tg${n.open ? ' open' : ''}">${exp ? '▶' : ''}</span><span class="ic ${n.kind}">${ICON[n.kind] || '?'}</span><span class="nm" title="${esc(label)}">${esc(label)}</span>${dbadge(n)}</div>` +
      `<div class="c-type" title="${esc(typeTitle || n.typeLabel || '')}">${(c => (c ? `<span class="was">${esc(c.a)}</span> → ${esc(c.b)}` : esc(n.typeLabel || '')))(chg(n, 'Tipo'))}</div>` +
      `<div class="c-card">${(c => (c ? `<span class="was">${esc(c.a.replace('unbounded', '∞'))}</span> → ${esc(c.b)}` : card(n)))(chg(n, 'Cardinalidade'))}</div>` +
      `<div class="c-req">${reqInfo(n)}</div>` +
      `<div class="c-rel">${relTags(n)}</div>`;
    wrap.appendChild(row);
    domMap.set(row, n);
    const kids = document.createElement('div');
    kids.className = 'kids';
    kids.hidden = true;
    wrap.appendChild(kids);
    n.dom = wrap;
    n.depth = depth;
    return wrap;
  }

  function expand(n) {
    if (!n.dom || n.open || !vexp(n)) return;
    const kids = n.dom.lastChild;
    if (!kids.childNodes.length) {
      const frag = document.createDocumentFragment();
      for (const k of vkids(n)) frag.appendChild(renderNode(k, n.depth + 1));
      kids.appendChild(frag);
    }
    kids.hidden = false;
    n.open = true;
    n.dom.firstChild.querySelector('.tg').classList.add('open');
  }

  function collapse(n) {
    if (!n.dom || !n.open) return;
    n.dom.lastChild.hidden = true;
    n.open = false;
    n.dom.firstChild.querySelector('.tg').classList.remove('open');
  }

  function toggle(n) { n.open ? collapse(n) : expand(n); }

  function collapseAll() {
    const walk = list => { for (const n of list) if (n.kids && n.dom) { walk(n.kids); collapse(n); } };
    walk(state.roots);
  }

  // elementos visuais de um nó nas duas visões
  function els(n) {
    const a = [];
    if (n?.dom) a.push(n.dom.firstChild);
    const c = dcard(n);
    if (c) a.push(c);
    return a;
  }
  function cls(n, name, on) { for (const e of els(n)) e.classList.toggle(name, on); }

  function select(n, scroll) {
    if (state.selected) cls(state.selected, 'sel', false);
    state.selected = n;
    if (n) {
      cls(n, 'sel', true);
      if (scroll && state.view === 'tree' && n.dom) n.dom.firstChild.scrollIntoView({ block: scroll === 'center' ? 'center' : 'nearest' });
    }
    renderDetail(n);
  }

  function reveal(n) {
    if (state.view === 'diagram') return dReveal(n);
    if (state.view === 'code') { select(n); return codeReveal(n); }
    const chain = [...ancestors(n), n];
    if (!chain[0].dom) return;
    for (const a of chain.slice(0, -1)) expand(a);
    select(n, 'center');
    const row = n.dom?.firstChild;
    if (row) { row.classList.remove('flash'); void row.offsetWidth; row.classList.add('flash'); }
  }

  $('tree').addEventListener('click', e => {
    const row = e.target.closest('.row');
    if (!row) return;
    const n = domMap.get(row);
    if (!n) return;
    if (e.target.closest('.tg') || e.detail === 2) toggle(n);
    select(n);
  });
  $('tree').addEventListener('dblclick', e => e.preventDefault());

  function visibleRows() {
    return [...$('tree').querySelectorAll('.row')].filter(r => r.offsetParent !== null);
  }

  $('tree').addEventListener('keydown', e => {
    const n = state.selected;
    const rows = visibleRows();
    if (!rows.length) return;
    let i = n?.dom ? rows.indexOf(n.dom.firstChild) : -1;
    const go = r => { if (r) select(domMap.get(r), 'near'); e.preventDefault(); };
    switch (e.key) {
      case 'ArrowDown': go(rows[Math.min(rows.length - 1, i + 1)]); break;
      case 'ArrowUp': go(rows[Math.max(0, i - 1)]); break;
      case 'ArrowRight': if (n) { if (!n.open && vexp(n)) expand(n); else if (n.open) go(rows[i + 1]); } e.preventDefault(); break;
      case 'ArrowLeft': if (n) { if (n.open) collapse(n); else if (n.parent) select(n.parent, 'near'); } e.preventDefault(); break;
      case 'Enter': case ' ': if (n) toggle(n); e.preventDefault(); break;
    }
  });

  // ---------------- detalhes ----------------
  function simpleSummary(s) {
    if (!s) return '';
    const parts = [];
    if (s.chain?.length) parts.push(s.chain.join(' → '));
    if (s.primitive && !s.chain?.includes(s.primitive)) parts.push(s.primitive);
    for (const [k, v] of Object.entries(s.facets || {})) parts.push(`${k}=${v}`);
    if (s.enums?.length) parts.push(`enum(${s.enums.length})`);
    return parts.join('  ');
  }

  const KIND_NAME = { element: 'Elemento', attribute: 'Atributo', anyAttribute: 'Atributo curinga', sequence: 'Sequência (sequence)', choice: 'Escolha (choice)', all: 'Todos (all)', any: 'Elemento curinga (any)', type: 'Tipo global', missing: 'Não encontrado' };
  const FACET_NAME = { minLength: 'tamanho mínimo', maxLength: 'tamanho máximo', length: 'tamanho', pattern: 'padrão (regex)', minInclusive: 'mínimo (incl.)', maxInclusive: 'máximo (incl.)', minExclusive: 'mínimo (excl.)', maxExclusive: 'máximo (excl.)', totalDigits: 'total de dígitos', fractionDigits: 'casas decimais', whiteSpace: 'espaços' };

  function renderDetail(n) {
    const d = $('detail');
    if (!n) { d.innerHTML = '<div class="empty">Selecione um nó para ver os detalhes.</div>'; return; }
    const rows = [];
    const add = (k, v) => { if (v !== undefined && v !== null && v !== '') rows.push(`<tr><th>${k}</th><td>${v}</td></tr>`); };
    add('Tipo', esc(n.typeLabel));
    if (n.typeInfo?.anon) add('Definição', 'anônima (inline)');
    if (n.deriv?.length) add('Derivação', esc(n.deriv.join(' → ')));
    if (n.simple) {
      add('Tipo base', esc((n.simple.chain || []).join(' → ') || n.simple.primitive));
      if (n.simple.variety !== 'atomic') add('Variedade', esc(n.simple.variety === 'list' ? `list de ${n.simple.itemType}` : n.simple.primitive));
    }
    if (n.min !== '') add('Cardinalidade', `${esc(card(n))}  <span class="muted">(min ${esc(n.min)}, max ${esc(n.max)})</span>`);
    const req = reqInfo(n);
    if (req) add('Obrigatoriedade', req);
    if (n.parentRel) add('Contido em', esc(n.parentRel));
    if (n.rel?.length || n.groupName) add('Relação', relTags(n));
    if (n.isRef) add('Referência', esc(n.refName));
    if (n.def != null) add('Default', esc(n.def));
    if (n.fixed != null) add('Fixo', esc(n.fixed));
    if (n.nillable) add('Nillable', 'sim');
    if (n.abstract) add('Abstrato', 'sim');
    if (n.mixed) add('Conteúdo misto', 'sim');
    if (n.substitutionGroup) add('Substitution group', esc(n.substitutionGroup));
    if (n.processContents) add('processContents', esc(n.processContents));
    if (n.recursive) add('Recursivo', 'sim — o tipo já aparece entre os ancestrais');
    if (n.kind !== 'sequence' && n.kind !== 'choice' && n.kind !== 'all') {
      const kids = n.children();
      if (kids.length) add('Filhos', `${kids.filter(k => k.kind === 'attribute').length} atributo(s), ${kids.filter(k => k.kind !== 'attribute').length} item(ns) de conteúdo`);
    }
    add('Arquivo', esc(n.file || ''));
    if (n.typeFile && n.typeFile !== n.file) add('Arquivo do tipo', esc(n.typeFile));

    let facets = '';
    if (n.simple && Object.keys(n.simple.facets || {}).length) {
      facets = '<h3>Restrições</h3><table>' + Object.entries(n.simple.facets).map(([k, v]) => `<tr><th>${esc(FACET_NAME[k] || k)}</th><td>${esc(v)}</td></tr>`).join('') + '</table>';
    }
    let enums = '';
    if (n.simple?.enums?.length) {
      enums = `<h3>Valores permitidos (${n.simple.enums.length})</h3><div class="enums">` +
        n.simple.enums.map(e => `<div><code>${esc(e.value)}</code>${e.doc ? ` <span class="muted">— ${esc(e.doc)}</span>` : ''}</div>`).join('') + '</div>';
    }
    const doc = n.doc ? `<h3>Documentação</h3><div class="doc">${esc(n.doc)}</div>` : '';
    const title = n.kind === 'attribute' ? '@' + n.name : n.name;
    const canFocus = n.kind !== 'attribute' && n.kind !== 'anyAttribute' && n.expandable;
    d.innerHTML = `<h2>${esc(title)}</h2><div class="sub">${esc(KIND_NAME[n.kind] || n.kind)}</div>` + diffHtml(n) +
      `<div class="dt-actions">${codeButtons(n)}${canFocus ? '<button class="btn" id="btnFocus">Abrir no diagrama a partir daqui</button>' : ''}</div>` +
      `<table>${rows.join('')}</table>` +
      (n.path ? `<h3>Caminho</h3><div class="doc copy" title="Clique para copiar">${esc(n.path)}</div>` : '') +
      doc + facets + enums;
    const cp = d.querySelector('.copy');
    if (cp) cp.onclick = () => navigator.clipboard?.writeText(n.path).then(() => toast('Caminho copiado'));
    for (const b of d.querySelectorAll('[data-code]')) b.onclick = () => {
      const x = b.dataset.code === 'old' ? n.diffA : n;
      showEl(b.dataset.code === 'type' ? x.typeInfo.tEl : x.src);
    };
    const bf = d.querySelector('#btnFocus');
    if (bf) bf.onclick = () => { setView('diagram', true); focusDiagram(n); };
  }

  // ---------------- diagrama ----------------
  const isComp = n => n.kind === 'sequence' || n.kind === 'choice' || n.kind === 'all';
  const isAttr = n => n.kind === 'attribute' || n.kind === 'anyAttribute';
  const dMap = new WeakMap(); // elemento DOM -> nó
  function dcard(n) { return n && n.dgen === state.dgen ? n.dcard : null; }
  function dnode(n) { return n && n.dgen === state.dgen ? n.ddom : null; }

  function symHtml(kind) {
    const cl = kind === 'choice' ? 'choice' : kind === 'all' ? 'all' : 'seq';
    return `<span class="sym ${cl}"><i></i><i></i><i></i></span>`;
  }

  function typeLine(n) {
    if (n.kind === 'any') return `any ${n.typeLabel || ''}`;
    if (n.kind === 'type') return n.deriv?.length ? n.deriv[0] : n.typeLabel;
    const t = n.typeInfo;
    if (t?.anon) {
      if (n.deriv?.length) return n.deriv[0].replace('extensão de', 'extends').replace('restrição de', 'restricts');
      return t.simple ? n.typeLabel : '';
    }
    return n.typeLabel ? `type ${n.typeLabel}` : '';
  }

  function dRender(n) {
    const w = document.createElement('div');
    w.className = 'dn';
    const cw = document.createElement('div');
    cw.className = 'dcw';
    const exp = vexp(n);
    const opt = n.min === '0';
    const multi = n.max === 'unbounded' || Number(n.max) > 1;
    const c = document.createElement('div');
    const cardTxt = card(n);
    if (isComp(n)) {
      c.className = `dsymcard k-${n.kind}${opt ? ' opt' : ''}${multi ? ' multi' : ''}${dcls(n)}`;
      c.title = `${n.kind}${n.groupName ? ' (grupo ' + n.groupName + ')' : ''} ${cardTxt}`;
      c.innerHTML = symHtml(n.kind);
    } else {
      c.className = `dcard k-${n.kind}${opt ? ' opt' : ''}${multi ? ' multi' : ''}${n.missing ? ' missing' : ''}${n.hit ? ' hit' : ''}${dcls(n)}`;
      const flags = (n.recursive ? '<span class="dflag">↻ recursivo</span>' : '') + (n.isRef ? '<span class="dflag">ref</span>' : '');
      const tl = typeLine(n);
      const ct = chg(n, 'Tipo');
      c.innerHTML = `<span class="dname" title="${esc(n.name)}">${esc(n.name)}${flags}${dbadge(n)}</span>` + (ct ? `<div class="dtype" title="${esc(ct.a + ' → ' + ct.b)}"><span class="was">${esc(ct.a)}</span> → ${esc(ct.b)}</div>` : tl ? `<div class="dtype" title="${esc(tl)}">${esc(tl)}</div>` : '');
    }
    if (state.selected === n) c.classList.add('sel');
    if (exp) {
      const b = document.createElement('button');
      b.className = 'dtg';
      b.textContent = '+';
      b.title = 'Expandir (Shift+clique: 3 níveis)';
      c.appendChild(b);
    }
    cw.appendChild(c);
    if (cardTxt && cardTxt !== '1..1') {
      const k = document.createElement('span');
      k.className = 'dcardn';
      k.textContent = cardTxt.replace('..', ':');
      cw.appendChild(k);
    }
    w.appendChild(cw);
    n.dgen = state.dgen; n.dcard = c; n.ddom = w; n.dopen = false; n.dkids = null; n.dattrs = null;
    dMap.set(c, n);
    if (isComp(n) && exp && !n.recursive) dExpand(n); // compositores já abrem
    return w;
  }

  function childrenCol(list) {
    const col = document.createElement('div');
    col.className = 'dchildren';
    for (const k of list) {
      const ch = document.createElement('div');
      ch.className = 'dchild' + (k.min === '0' ? ' opt-line' : '');
      ch.appendChild(dRender(k));
      col.appendChild(ch);
    }
    return col;
  }

  function dExpand(n, depth = 0) {
    const w = dnode(n);
    if (!w || !vexp(n)) return;
    if (!n.dopen) {
      if (!n.dkids && !n.dattrs) {
        const kids = vkids(n);
        const attrs = kids.filter(isAttr), content = kids.filter(k => !isAttr(k));
        if (attrs.length && !isComp(n)) {
          const box = document.createElement('div');
          box.className = 'dattrs';
          box.innerHTML = '<div class="dah">atributos</div>';
          for (const a of attrs) {
            const r = document.createElement('div');
            r.className = `da${a.use === 'required' ? '' : ' opt'}${a.hit ? ' hit' : ''}${state.selected === a ? ' sel' : ''}${dcls(a)}`;
            r.innerHTML = `<span class="an">${esc(a.name)}${a.use === 'required' ? '' : '?'}${dbadge(a)}</span><span class="at">${esc(a.typeLabel || '')}</span>`;
            a.dgen = state.dgen; a.dcard = r; a.ddom = null;
            dMap.set(r, a);
            box.appendChild(r);
          }
          n.dcard.insertBefore(box, n.dcard.querySelector('.dtg'));
          n.dattrs = box;
        }
        if (content.length) {
          const k = document.createElement('div');
          k.className = 'dkids';
          let host = k;
          const boxName = isComp(n) ? (n.groupName ? 'grupo ' + n.groupName : null)
            : (n.typeInfo?.named && n.typeInfo.ctEl ? n.typeLabel : (n.kind === 'type' ? n.name : null));
          if (boxName) {
            const tb = document.createElement('div');
            tb.className = 'tbox';
            tb.innerHTML = `<div class="tbh" title="${esc(boxName)}">${esc(boxName)}</div>`;
            const body = document.createElement('div');
            body.className = 'tbb';
            tb.appendChild(body);
            k.appendChild(tb);
            host = body;
          }
          if (!isComp(n) && !(content.length === 1 && isComp(content[0]))) {
            const s = document.createElement('div');
            s.className = 'dsym';
            s.title = 'sequence';
            s.innerHTML = symHtml('sequence');
            host.appendChild(s);
            host.classList.add('after-sym');
          }
          host.appendChild(childrenCol(content));
          w.appendChild(k);
          n.dkids = k;
        }
      } else {
        if (n.dkids) n.dkids.hidden = false;
        if (n.dattrs) n.dattrs.hidden = false;
      }
      n.dopen = true;
      const b = n.dcard.querySelector(':scope > .dtg');
      if (b) b.textContent = '−';
    }
    if (depth > 0) for (const k of vkids(n)) if (!isAttr(k) && !k.recursive) dExpand(k, isComp(k) ? depth : depth - 1);
  }

  function dCollapse(n) {
    if (!dnode(n) || !n.dopen) return;
    if (n.dkids) n.dkids.hidden = true;
    if (n.dattrs) n.dattrs.hidden = true;
    n.dopen = false;
    const b = n.dcard.querySelector(':scope > .dtg');
    if (b) b.textContent = '+';
  }

  function renderDiagram() {
    state.dgen++;
    const cv = $('canvas');
    cv.innerHTML = '';
    const list = state.dfocus ? [state.dfocus] : state.roots;
    if (!list.length) cv.innerHTML = `<div class="empty">${state.current ? 'Nenhuma raiz para mostrar.' : 'Crie ou selecione um projeto à esquerda.'}</div>`;
    const frag = document.createDocumentFragment();
    for (const n of list) frag.appendChild(dRender(n));
    cv.appendChild(frag);
    if (state.dfocus) dExpand(state.dfocus);
    renderCrumbs();
    if (state.selected) cls(state.selected, 'sel', true);
  }

  function renderCrumbs() {
    const cr = $('crumbs');
    if (!state.dfocus) { cr.innerHTML = `<span class="muted">${state.roots.length} raiz(es) — clique em + para expandir; arraste o fundo para mover</span>`; return; }
    const chain = [...ancestors(state.dfocus), state.dfocus].filter(a => !isComp(a));
    cr.innerHTML = '<a data-i="-1">Todas as raízes</a>' + chain.map((a, i) =>
      `<span class="sep">›</span>${i === chain.length - 1 ? `<b>${esc(a.name)}</b>` : `<a data-i="${i}">${esc(a.name)}</a>`}`).join('');
    cr.querySelectorAll('a').forEach(el => el.onclick = () => {
      const i = Number(el.dataset.i);
      focusDiagram(i < 0 ? null : chain[i]);
    });
  }

  function focusDiagram(n) {
    state.dfocus = n;
    renderDiagram();
    $('diagram').scrollTo(0, 0);
  }

  function dReveal(n) {
    let chain = [...ancestors(n), n];
    if (state.dfocus && !chain.includes(state.dfocus)) { state.dfocus = null; renderDiagram(); }
    if (state.dfocus) chain = chain.slice(chain.indexOf(state.dfocus));
    if (!dnode(chain[0]) && !dcard(chain[0])) renderDiagram();
    for (const a of chain.slice(0, -1)) dExpand(a);
    select(n);
    const c = dcard(n);
    if (c) {
      c.scrollIntoView({ block: 'center', inline: 'center' });
      c.classList.remove('flash'); void c.offsetWidth; c.classList.add('flash');
    }
  }

  // eventos do diagrama
  $('canvas').addEventListener('click', e => {
    if (dragMoved) return;
    const tg = e.target.closest('.dtg');
    const target = e.target.closest('.da, .dcard, .dsymcard');
    if (!target) return;
    const n = dMap.get(target);
    if (!n) return;
    if (tg) {
      if (e.shiftKey) dExpand(n, 3);
      else if (n.dopen) dCollapse(n); else dExpand(n);
      e.stopPropagation();
      return;
    }
    select(n);
  });
  $('canvas').addEventListener('dblclick', e => {
    const target = e.target.closest('.dcard, .dsymcard');
    if (!target || e.target.closest('.da, .dtg')) return;
    const n = dMap.get(target);
    if (n) { n.dopen ? dCollapse(n) : dExpand(n); }
  });

  // arrastar para mover
  let drag = null, dragMoved = false;
  $('diagram').addEventListener('mousedown', e => {
    if (e.button !== 0 || e.target.closest('.dcard, .dsymcard, .da, .dtg')) { dragMoved = false; return; }
    drag = { x: e.clientX, y: e.clientY, l: $('diagram').scrollLeft, t: $('diagram').scrollTop };
    dragMoved = false;
  });
  window.addEventListener('mousemove', e => {
    if (!drag) return;
    const dx = e.clientX - drag.x, dy = e.clientY - drag.y;
    if (Math.abs(dx) + Math.abs(dy) > 3) { dragMoved = true; $('diagram').classList.add('drag'); }
    $('diagram').scrollLeft = drag.l - dx;
    $('diagram').scrollTop = drag.t - dy;
  });
  window.addEventListener('mouseup', () => { drag = null; $('diagram').classList.remove('drag'); });

  // zoom
  function setZoom(z) {
    state.zoom = Math.min(2, Math.max(0.3, Math.round(z * 10) / 10));
    $('canvas').style.zoom = state.zoom;
    $('zoomVal').textContent = Math.round(state.zoom * 100) + '%';
    localStorage.setItem('schemiau.zoom', state.zoom);
  }
  $('zoomIn').onclick = () => setZoom(state.zoom + 0.1);
  $('zoomOut').onclick = () => setZoom(state.zoom - 0.1);
  $('zoomReset').onclick = () => setZoom(1);
  $('diagram').addEventListener('wheel', e => {
    if (!e.ctrlKey) return;
    e.preventDefault();
    setZoom(state.zoom + (e.deltaY < 0 ? 0.1 : -0.1));
  }, { passive: false });

  // alternância de visão
  function setView(v, keepScroll) {
    state.view = v;
    localStorage.setItem('schemiau.view', v);
    document.body.classList.toggle('v-diagram', v === 'diagram');
    document.body.classList.toggle('v-validate', v === 'validate');
    $('dbar').hidden = $('diagram').hidden = v !== 'diagram';
    document.body.classList.toggle('v-code', v === 'code');
    $('validator').hidden = v !== 'validate';
    $('code').hidden = v !== 'code';
    for (const b of $('viewSeg').children) b.classList.toggle('on', b.dataset.view === v);
    if (v === 'validate') { showValidation(); return; }
    if (state.cmp?.res) { renderCmpPairs(); updateCmpBar(); }
    if (v === 'code') {
      renderCode();
      // posiciona no nó selecionado, se ele mudou desde a última vez no código
      if (state.selected && !keepScroll && state.selected !== code.sel) codeReveal(state.selected);
      return;
    }
    if (v === 'diagram') {
      if (!dnode(state.roots[0]) && !state.dfocus) renderDiagram();
      else if (state.dfocus && !dnode(state.dfocus)) renderDiagram();
      if (state.selected && !keepScroll) dReveal(state.selected);
    } else if (state.selected && !keepScroll) {
      reveal(state.selected);
    }
  }
  $('viewSeg').addEventListener('click', e => { const b = e.target.closest('button'); if (b) setView(b.dataset.view); });

  // ---------------- busca ----------------
  function buildIndex(entry) {
    if (entry.index) return entry.index;
    const idx = [];
    let count = 0, truncated = false;
    const stack = [];
    for (let i = state.roots.length - 1; i >= 0; i--) stack.push([state.roots[i], 0]);
    while (stack.length) {
      const [n, depth] = stack.pop();
      if (++count > INDEX_MAX_NODES) { truncated = true; break; }
      idx.push({
        node: n,
        n: (n.kind === 'attribute' ? '@' : '') + (n.name || '').toLowerCase(),
        nn: (n.name || '').toLowerCase(),
        t: (n.typeLabel || '').toLowerCase(),
        d: (n.doc || '').toLowerCase(),
      });
      if (n.recursive) continue;
      if (depth >= INDEX_MAX_DEPTH) { truncated = true; continue; }
      const kids = n.children();
      for (let i = kids.length - 1; i >= 0; i--) stack.push([kids[i], depth + 1]);
    }
    entry.index = idx;
    entry.truncated = truncated;
    return idx;
  }

  function clearSearchMarks() {
    for (const h of state.hits) { h.hit = false; cls(h, 'hit', false); cls(h, 'cur', false); }
  }

  let searchTimer = null;
  function runSearch() {
    const q = $('search').value.trim().toLowerCase();
    clearSearchMarks();
    state.hits = []; state.hitPos = -1;
    const res = $('results');
    if (!q || !state.entry) { res.hidden = true; $('searchCount').textContent = ''; setNav(); return; }
    const idx = buildIndex(state.entry);
    const useType = $('optType').checked, useDoc = $('optDoc').checked;
    const kindOk = e => e.node.kind !== 'sequence' && e.node.kind !== 'choice' && e.node.kind !== 'all';
    const hits = [];
    for (const e of idx) {
      if (!kindOk(e)) continue;
      if (e.nn.includes(q) || e.n.includes(q) || (useType && e.t.includes(q)) || (useDoc && e.d.includes(q))) hits.push(e.node);
    }
    // nomes exatos primeiro, depois prefixo, depois o resto (mantendo a ordem do documento)
    const rank = n => { const nm = (n.name || '').toLowerCase(); return nm === q ? 0 : nm.startsWith(q) ? 1 : 2; };
    hits.sort((a, b) => rank(a) - rank(b));
    state.hits = hits;
    for (const h of hits) { h.hit = true; cls(h, 'hit', true); }
    $('searchCount').textContent = hits.length ? `${hits.length}${state.entry.truncated ? '+' : ''} resultado(s)` : 'nenhum resultado';
    res.innerHTML = hits.slice(0, RESULT_MAX).map((h, i) =>
      `<div class="r" data-i="${i}"><span class="rn">${esc(h.kind === 'attribute' ? '@' + h.name : h.name)}</span><span class="muted">${esc(h.typeLabel || '')}</span><span class="rp" title="${esc(h.path)}">${esc(h.path)}</span></div>`).join('') +
      (hits.length > RESULT_MAX ? `<div class="note">Mostrando ${RESULT_MAX} de ${hits.length}. Refine a busca.</div>` : '') +
      (state.entry.truncated ? `<div class="note">Índice limitado (estrutura muito grande ou recursiva); alguns nós profundos podem não aparecer.</div>` : '');
    res.hidden = !hits.length && !state.entry.truncated;
    setNav();
  }

  function setNav() {
    const has = state.hits.length > 0;
    $('btnPrev').disabled = $('btnNext').disabled = !has;
  }

  function gotoHit(i) {
    if (!state.hits.length) return;
    i = (i + state.hits.length) % state.hits.length;
    const prev = state.hits[state.hitPos];
    if (prev) cls(prev, 'cur', false);
    const prevR = $('results').querySelector('.r.cur');
    if (prevR) prevR.classList.remove('cur');
    state.hitPos = i;
    const n = state.hits[i];
    if (state.view === 'validate') setView('tree', true);
    reveal(n);
    cls(n, 'cur', true);
    const r = $('results').querySelector(`.r[data-i="${i}"]`);
    if (r) { r.classList.add('cur'); r.scrollIntoView({ block: 'nearest' }); }
    $('searchCount').textContent = `${i + 1} de ${state.hits.length}${state.entry.truncated ? '+' : ''}`;
  }

  $('search').addEventListener('input', () => { clearTimeout(searchTimer); searchTimer = setTimeout(runSearch, 220); });
  $('search').addEventListener('keydown', e => {
    if (e.key === 'Enter') {
      e.preventDefault();
      clearTimeout(searchTimer);
      if (!state.hits.length || state._lastQ !== $('search').value) { runSearch(); state._lastQ = $('search').value; }
      gotoHit(e.shiftKey ? state.hitPos - 1 : state.hitPos + 1);
    } else if (e.key === 'Escape') {
      $('search').value = ''; runSearch();
    }
  });
  $('results').addEventListener('click', e => {
    const r = e.target.closest('.r');
    if (r) gotoHit(Number(r.dataset.i));
  });
  $('btnNext').onclick = () => gotoHit(state.hitPos + 1);
  $('btnPrev').onclick = () => gotoHit(state.hitPos - 1);
  $('optType').onchange = $('optDoc').onchange = runSearch;
  $('btnCollapse').onclick = () => (state.view === 'code' ? code.view.doc && code.view.foldAll() : state.view === 'diagram' ? renderDiagram() : collapseAll());

  // ---------------- validador de XML ----------------
  // state.vxml = { name, text }; state.vres = resultado; state.vsel = índice do erro selecionado
  function readXmlFile(file) {
    file.arrayBuffer().then(buf => {
      state.vxml = { name: file.name, text: Xsd.decodeXml(buf) };
      if (state.view !== 'validate') setView('validate');
      runValidation();
    }, e => toast('Não foi possível ler o arquivo: ' + e.message, true));
  }

  function runValidation() {
    if (!state.vxml) return;
    const c = state.cache.get(state.current);
    $('vRun').disabled = false;
    $('vFileName').textContent = state.vxml.name;
    $('vFileName').title = state.vxml.name;
    if (!c || !c.set.files.length) {
      state.vres = null;
      $('vSummary').className = 'bad';
      $('vSummary').textContent = 'O projeto aberto não tem schemas. Abra ou crie um projeto com os XSD para validar.';
      $('vErrors').innerHTML = '';
      $('vSource').innerHTML = '';
      return;
    }
    $('vSummary').className = '';
    $('vSummary').textContent = 'Validando…';
    setTimeout(() => {
      try { state.vres = XmlValidator.validate(c.set, state.vxml.text); }
      catch (e) { console.error(e); state.vres = { errors: [{ line: null, col: null, path: '', plainPath: '', msg: 'Falha interna ao validar: ' + e.message }], warnings: [], wellFormed: false, elements: 0, ms: 0 }; }
      state.vsel = -1;
      state.vlines = null;
      if (state.view === 'validate') showValidation();
    }, 10);
  }

  function showValidation() {
    if (!state.vxml) {
      $('vSummary').textContent = '';
      $('vSummary').className = '';
      $('vErrors').innerHTML = '<div class="empty">Nenhum XML carregado.<br>Use <b>Abrir XML…</b>, arraste um arquivo para cá ou <b>Colar XML</b>.<br>O XML é validado contra os schemas do projeto aberto' + (state.current ? ` (<b>${esc(state.current)}</b>)` : '') + '.</div>';
      $('vSource').innerHTML = '';
      return;
    }
    const r = state.vres;
    if (!r) return;
    const sum = $('vSummary');
    const meta = `<span class="muted">${esc(state.vxml.name)} · projeto ${esc(state.current)} · ${r.elements} elemento(s) · ${Math.round(r.ms)} ms</span>`;
    const warns = r.warnings.map(w => `<span class="warn">⚠ ${esc(w)}</span>`).join('');
    if (!r.errors.length) {
      sum.className = 'ok';
      sum.innerHTML = `✓ XML válido segundo o schema${meta}${warns}`;
      $('vErrors').innerHTML = '<div class="empty">Nenhum erro encontrado.</div>';
      showSource(-1);
      return;
    }
    sum.className = 'bad';
    sum.innerHTML = `✗ ${r.errors.length}${r.errors.length >= 1000 ? '+' : ''} erro(s) encontrado(s)${meta}${warns}`;
    $('vErrors').innerHTML = r.errors.map((e, i) =>
      `<div class="ve" data-i="${i}"><span class="vl">${e.line ? `linha ${e.line}<br>col ${e.col}` : ''}</span>` +
      `<span class="vm">${esc(e.msg)}${e.path ? `<span class="vp">${esc(e.path)}</span>` : ''}</span>` +
      (e.plainPath && schemaNode(e.plainPath) ? '<button class="btn vgo" title="Abrir este nó na árvore do schema">Ver no schema</button>' : '<span></span>') + '</div>').join('');
    selectError(state.vsel >= 0 ? state.vsel : 0);
  }

  function schemaNode(plainPath) {
    const entry = state.entry;
    if (!entry || !plainPath) return null;
    if (!entry.byPath) {
      entry.byPath = new Map();
      for (const x of buildIndex(entry)) {
        const n = x.node;
        if ((n.kind === 'element' || n.kind === 'attribute') && !entry.byPath.has(n.path)) entry.byPath.set(n.path, n);
      }
    }
    return entry.byPath.get(plainPath) || null;
  }

  function selectError(i) {
    const r = state.vres;
    if (!r || !r.errors[i]) return;
    state.vsel = i;
    for (const el of $('vErrors').querySelectorAll('.ve.sel')) el.classList.remove('sel');
    const row = $('vErrors').querySelector(`.ve[data-i="${i}"]`);
    if (row) { row.classList.add('sel'); row.scrollIntoView({ block: 'nearest' }); }
    const n = schemaNode(r.errors[i].plainPath);
    if (n) renderDetail(n);
    showSource(i);
  }

  function showSource(i) {
    const box = $('vSource');
    const e = state.vres?.errors[i];
    if (!state.vlines) state.vlines = state.vxml.text.split(/\r\n|\r|\n/);
    const lines = state.vlines;
    const cut = l => (l.length > 2000 ? l.slice(0, 2000) + ' …' : l);
    if (!e || !e.line) {
      const total = lines.length;
      const upto = Math.min(total, 200);
      box.innerHTML = (e ? '<div class="src-note">Este erro não tem posição no arquivo.</div>' : '') +
        lines.slice(0, upto).map((l, k) => `<div class="sl"><span class="ln">${k + 1}</span>${esc(cut(l))}</div>`).join('') +
        (total > upto ? `<div class="src-note">… mais ${total - upto} linha(s)</div>` : '');
      box.scrollTop = 0;
      return;
    }
    const from = Math.max(1, e.line - 12), to = Math.min(lines.length, e.line + 25);
    let html = from > 1 ? `<div class="src-note">… ${from - 1} linha(s) acima</div>` : '';
    for (let k = from; k <= to; k++) {
      const l = lines[k - 1] ?? '';
      html += `<div class="sl${k === e.line ? ' cur' : ''}"><span class="ln">${k}</span>${esc(cut(l))}</div>`;
      if (k === e.line && e.col && e.col < 2000) html += `<div class="sl caret"><span class="ln"></span>${' '.repeat(Math.max(0, e.col - 1))}^</div>`;
    }
    if (to < lines.length) html += `<div class="src-note">… mais ${lines.length - to} linha(s)</div>`;
    box.innerHTML = html;
    const cur = box.querySelector('.sl.cur');
    if (cur) box.scrollTop = cur.offsetTop - box.clientHeight / 3;
    box.scrollLeft = e.col > 80 ? Math.max(0, (e.col - 40) * 7) : 0;
  }

  $('vErrors').addEventListener('click', e => {
    const row = e.target.closest('.ve');
    if (!row) return;
    const i = Number(row.dataset.i);
    selectError(i);
    if (e.target.closest('.vgo')) {
      const n = schemaNode(state.vres.errors[i].plainPath);
      if (n) { setView('tree', true); reveal(n); }
    }
  });
  $('vErrors').tabIndex = 0;
  $('vErrors').addEventListener('keydown', e => {
    if (e.key === 'ArrowDown') { selectError(state.vsel + 1); e.preventDefault(); }
    else if (e.key === 'ArrowUp') { selectError(state.vsel - 1); e.preventDefault(); }
  });
  $('vOpen').onclick = () => $('vFile').click();
  $('vFile').onchange = e => { const f = e.target.files[0]; if (f) readXmlFile(f); e.target.value = ''; };
  $('vRun').onclick = runValidation;
  $('vPasteBtn').onclick = () => { $('vPasteText').value = ''; $('vPasteDlg').showModal(); $('vPasteText').focus(); };
  $('vPasteCancel').onclick = () => $('vPasteDlg').close();
  $('vPasteForm').addEventListener('submit', e => {
    e.preventDefault();
    const t = $('vPasteText').value;
    if (!t.trim()) { $('vPasteText').focus(); return; }
    $('vPasteDlg').close();
    state.vxml = { name: 'XML colado', text: t };
    runValidation();
  });
  const vz = $('validator');
  vz.addEventListener('dragover', e => { e.preventDefault(); vz.classList.add('over'); });
  vz.addEventListener('dragleave', e => { if (!vz.contains(e.relatedTarget)) vz.classList.remove('over'); });
  vz.addEventListener('drop', e => { e.preventDefault(); vz.classList.remove('over'); const f = e.dataTransfer.files[0]; if (f) readXmlFile(f); });

  // ---------------- código ----------------
  // code.key: '|' + arquivo (projeto aberto) ou 'd|' + índice do par de arquivos (comparação)
  // code.unit: o arquivo (item de set.sources) ou o par mostrado; guarda a opção Formatar
  const code = { key: null, unit: null, sel: null, hist: [], hpos: -1, hits: [], hpick: -1, view: null };
  code.view = new XmlCode.CodeView($('cBox'), {
    isLink: (d, t, a, v) => !!codeTarget(d, t, a, v),
    onLink: (d, t, a, v) => { const r = codeTarget(d, t, a, v); if (r) (r.el ? showEl(r.el) : openCodeFile(sideOfDoc(d), r.file)); },
    onPick: el => renderCodeCrumbs(el),
  });

  function codeSets() {
    const m = state.cmp ? { b: state.cmp.cb.set, a: state.cmp.ca.set } : { '': state.cache.get(state.current)?.set };
    return Object.entries(m).filter(([, s]) => s);
  }
  const sideOfDoc = d => codeSets().find(([, set]) => set.sources.get(d.src.file) === d.src)?.[0];
  /** Pares de arquivos da comparação, incluindo os que não têm schema (WSDL). */
  function codePairs() {
    const c = state.cmp;
    if (!c.cpairs) {
      const A = c.ca.set.sources, B = c.cb.set.sources;
      c.cpairs = XsdDiff.pairFiles([...A.keys()], [...B.keys()]).map((x, i) => ({ ...x, key: 'd|' + i, sa: A.get(x.a), sb: B.get(x.b) }));
    }
    return c.cpairs;
  }
  function codeKey(side, file) {
    if (!state.cmp) return '|' + file;
    return codePairs().find(x => (side === 'a' ? x.a : x.b) === file)?.key || null;
  }
  function codeUnits() { return state.cmp ? codePairs() : [...(codeSets()[0]?.[1].sources.values() || [])].map(s => Object.assign(s, { key: '|' + s.file })); }
  function codeUnit(key) { return (key && codeUnits().find(u => u.key === key)) || null; }
  function codeDoc(src, fmt) {
    const k = fmt ? 'docF' : 'doc';
    if (!src[k]) {
      const d = src[k] = new XmlCode.Doc(fmt ? XmlCode.format(src.text) : src.text);
      const dom = src.dom ? Array.from(src.dom.getElementsByTagName('*')) : [];
      // o n-ésimo elemento do DOM é a n-ésima tag do texto
      d.dom = dom.length === d.els.length ? dom : [];
      d.byEl = new Map(d.dom.map((el, i) => [el, i]));
      d.src = src;
    }
    return src[k];
  }
  /** Linhas a mostrar de um arquivo, ou de um par já comparado. */
  function codeModel(u) {
    const pair = !!(u.sa || u.sb), srcs = pair ? [u.sb, u.sa] : [u];
    if (u.fmt === undefined) u.fmt = srcs.some(s => s && codeDoc(s, false).maxLen > 1000); // arquivo sem quebras de linha
    const k = u.fmt ? 'modelF' : 'model';
    return u[k] || (u[k] = new XmlCode.Model(...[0, 1].map(i => (srcs[i] ? codeDoc(srcs[i], u.fmt) : null)), pair));
  }
  const lineStats = st => [st.added && `+${st.added}`, st.removed && `−${st.removed}`, st.changed && `~${st.changed}`].filter(Boolean).join(' ') || 'igual';

  function renderCode() {
    const c = state.cmp, units = codeUnits();
    let u = codeUnit(code.key);
    if (!u) {
      const want = $('rootFile').value;
      u = (c ? units.find(x => x.a && x.b && codeModel(x).hunks.length) || units.find(x => codeModel(x).hunks.length) : units.find(x => x.file === want) || units.find(x => x.file === codeSets()[0][1].files[0]?.file)) || units[0] || null;
      code.key = u?.key || null;
    }
    $('cFile').innerHTML = units.map(x => {
      if (!c) return `<option value="${esc(x.key)}">${esc(x.file)}</option>`;
      const m = codeModel(x);
      if (c.only && !m.hunks.length && x !== u) return '';
      const how = !x.a ? 'só no novo' : !x.b ? 'só no antigo' : lineStats(m.stats);
      return `<option value="${esc(x.key)}">${esc(x.b || x.a)}  (${how})</option>`;
    }).join('');
    $('cFile').value = code.key || '';
    $('cFile').disabled = !u;
    if (!u) {
      code.unit = null;
      code.view.message('Nenhum XSD para mostrar. Abra um projeto com arquivos.');
      renderCodeCrumbs(null); findInCode(); codeNav();
      return;
    }
    const model = codeModel(u);
    $('cFormat').checked = u.fmt;
    if (code.view.model !== model) {
      // o mesmo arquivo relido do disco mantém a posição
      const keep = !c && code.unit && code.unit.file === u.file && code.unit !== u ? $('cBox').scrollTop : 0;
      code.view.show(model, !!c?.only);
      $('cBox').scrollTop = keep; $('cBox').scrollLeft = 0;
      code.view.draw(true);
      code.unit = u;
      renderCodeCrumbs(null);
      findInCode();
    } else {
      code.view.setOnly(!!c?.only);
      code.view.draw(true);
      if (!code.view.mark) renderCodeCrumbs(null);
    }
    codeNav();
    if (c) updateCmpBar();
  }

  function codePos() {
    const v = code.view;
    if (!v.model) return null;
    if (v.mark) return { key: code.key, old: v.markDoc === v.model.alt, line: v.mark.line };
    const r = v.model.rows[v.topRow()];
    return { key: code.key, old: r.d === v.model.alt, line: r.l };
  }
  function codeJump(key, act) {
    const from = codePos();
    if (state.view !== 'code') setView('code', true);
    if (from && code.hpos < 0) { code.hist = [from]; code.hpos = 0; } else if (from) code.hist[code.hpos] = from;
    code.key = key;
    renderCode();
    act?.();
    const to = codePos();
    if (to && (!from || to.key !== from.key || to.line !== from.line || to.old !== from.old)) {
      code.hist = [...code.hist.slice(0, code.hpos + 1), to].slice(-200);
      code.hpos = code.hist.length - 1;
    }
    codeNav();
  }
  function codeHistory(d) {
    const h = code.hist[code.hpos + d];
    if (!h) return;
    code.hist[code.hpos] = codePos() || code.hist[code.hpos];
    code.hpos += d;
    if (codeUnit(h.key)) {
      code.key = h.key;
      renderCode();
      const v = code.view, doc = h.old && v.model.alt ? v.model.alt : v.doc, line = Math.min(h.line, doc.lines - 1);
      v.setMark(doc.elementAt(line), doc);
      v.goto(v.model.rowOf(doc, line)); renderCodeCrumbs(v.mark);
    }
    codeNav();
  }
  function codeReset() { code.key = null; code.sel = null; code.hist = []; code.hpos = -1; }
  function codeNav() {
    $('cBack').disabled = code.hpos <= 0;
    $('cFwd').disabled = code.hpos >= code.hist.length - 1;
  }

  function openCodeFile(side, file) { codeJump(codeKey(side, file)); }

  /** Abre o código na definição de um elemento do DOM do schema. */
  function showEl(el) {
    for (const [side, set] of codeSets()) for (const src of set.sources.values()) {
      if (!el || src.dom !== el.ownerDocument) continue;
      codeJump(codeKey(side, src.file), () => {
        const v = code.view, doc = v.doc.src === src ? v.doc : v.model.alt;
        const i = doc.byEl.get(el);
        if (i === undefined) { toast('Não foi possível localizar a linha deste elemento', true); return; }
        v.gotoEl(doc, i);
        renderCodeCrumbs(v.mark);
      });
      return;
    }
    toast('Este nó não tem código no projeto', true);
  }
  function codeReveal(n) { code.sel = n; if (n.src) showEl(n.src); }

  // diferenças de linhas (na comparação): todas, ou só as do arquivo mostrado quando há um par escolhido
  function codeHunks() {
    const list = state.cmp.sel === -1 ? codePairs() : [codeUnit(code.key)].filter(Boolean);
    return list.flatMap(u => codeModel(u).hunks.map(h => ({ key: u.key, h })));
  }
  function gotoHunk(step) {
    const v = code.view, L = codeHunks();
    if (!L.length || !v.model) return;
    let i = v.hunk && v.visible(v.hunk.r0) ? L.findIndex(x => x.h === v.hunk) : -1;
    if (i >= 0) i += step;
    else {
      // sem diferença atual na tela: a partir do que está visível
      const order = new Map(codePairs().map((u, n) => [u.key, n])), me = order.get(code.key), top = v.topRow();
      const after = L.findIndex(x => order.get(x.key) > me || (x.key === code.key && x.h.r0 >= top));
      i = step > 0 ? (after < 0 ? 0 : after) : (after < 0 ? L.length : after) - 1;
    }
    const { key, h } = L[(i + L.length) % L.length];
    codeJump(key, () => {
      // marca o primeiro elemento que começa no trecho (de preferência no arquivo novo), senão o que o contém
      const rows = v.model.rows.slice(h.r0, h.r1 + 1), starts = r => r.d.elementAt(r.l)?.line === r.l;
      const r = rows.find(x => x.k !== '~-' && x.k !== '-' && starts(x)) || rows.find(starts) || rows[0];
      v.setMark(r.d.elementAt(r.l), r.d, true);
      v.hunk = h;
      v.goto(h.r0);
      renderCodeCrumbs(v.mark);
    });
    updateCmpBar();
  }

  function codeButtons(n) {
    return (n.src ? `<button class="btn" data-code="use">${n.diffA && n.diffB ? 'Ver código (novo)' : 'Ver no código'}</button>` : '') +
      (n.diffA?.src && n.diffB ? '<button class="btn" data-code="old">Ver código (antigo)</button>' : '') +
      (n.typeInfo?.tEl ? '<button class="btn" data-code="type">Ver o tipo no código</button>' : '');
  }

  /** Destino de um valor clicável: { el } (definição) ou { file } (schemaLocation). */
  function codeTarget(d, t, attr, value) {
    const el = d.dom[t];
    const set = codeSets().find(([, s]) => s.sources.get(d.src.file) === d.src)?.[1];
    if (!el || !set) return null;
    if (attr === 'schemaLocation') {
      const f = [...set.sources.keys()].find(k => baseName(k).toLowerCase() === baseName(value.replace(/\\/g, '/')).toLowerCase());
      return f ? { file: f } : null;
    }
    const kind = attr === 'ref' ? { element: 'element', attribute: 'attribute', group: 'group', attributeGroup: 'attributeGroup' }[el.localName]
      : attr === 'substitutionGroup' || attr === 'element' ? 'element' : 'type';
    if (!kind) return null;
    const r = set.resolve(kind, el, value, true);
    return r?.el ? { el: r.el } : null;
  }

  function renderCodeCrumbs(m) {
    const box = $('cCrumbs'), v = code.view, d = (m && v.markDoc) || v.doc;
    const el = m && d?.dom[m.i];
    $('cTree').disabled = !el;
    if (!el) { box.innerHTML = d ? `<span class="muted">${v.model.isDiff ? cmpFileLabel() : `${d.lines} linha(s)`}${d.dom.length ? ' — clique numa linha para localizar o elemento; nomes sublinhados levam à definição' : ' — XML inválido: sem links'}</span>` : ''; return; }
    const chain = [];
    for (let e = el; e && e.nodeType === 1; e = e.parentElement) chain.unshift(e);
    box.innerHTML = chain.map((e, i) => {
      const nm = e.getAttribute('name') || e.getAttribute('ref') || (e.localName === 'enumeration' ? e.getAttribute('value') : '');
      const txt = esc(e.localName) + (nm ? ` <b>${esc(nm)}</b>` : '');
      return i === chain.length - 1 ? `<span>${txt}</span>` : `<a data-i="${d.byEl.get(e)}">${txt}</a>`;
    }).join('<span class="sep">›</span>') + `<span class="muted"> · linha ${m.line + 1}${d === v.model.alt ? ' do arquivo antigo' : ''}</span>`;
  }

  function cmpFileLabel() {
    const u = code.unit && code.unit.key === code.key ? code.unit : codeUnit(code.key);
    const st = codeModel(u).stats, none = !st.added && !st.removed && !st.changed;
    return `<b>${esc(baseName(u.a) || '—')}</b> → <b>${esc(baseName(u.b) || '—')}</b>: ${none ? 'nenhuma linha diferente' : lineStats(st) + ' linha(s)'}`;
  }

  /** Do código para a árvore: o nó do elemento marcado, ou do ancestral mais próximo que apareça nela. */
  function codeToTree() {
    const m = code.view.mark, el = m && code.view.markDoc.dom[m.i];
    if (!el || !state.entry) return;
    const entry = state.entry;
    if (!entry.byEl) {
      const use = new Map(), type = new Map();
      const put = (map, k, n) => { if (k && !map.has(k)) map.set(k, n); };
      for (const { node: n } of buildIndex(entry)) {
        for (const x of [n, n.diffA]) if (x) { put(use, x.src, n); put(type, x.typeInfo?.tEl || x.typeInfo?.ctEl, n); }
      }
      entry.byEl = { use, type };
    }
    for (let e = el; e; e = e.parentElement) {
      const n = entry.byEl.use.get(e) || entry.byEl.type.get(e);
      if (n && (!state.cmp?.only || n.diff || n.descDiff)) { code.sel = n; setView('tree', true); reveal(n); return; }
    }
    toast('Este trecho não aparece na árvore atual. Tente “Todos os arquivos” ou “Incluir tipos globais como raiz”.', true);
  }

  // busca no texto
  let findTimer = null;
  function setHits() {
    const v = code.view;
    v.hits = new Map();
    for (const h of code.hits) if (h.key === code.key) { if (!v.hits.has(h.d)) v.hits.set(h.d, []); v.hits.get(h.d).push(h); }
  }
  function findInCode(go) {
    const q = $('cFind').value;
    const v = code.view;
    code.hits = []; code.hpick = -1; v.hit = null;
    const line = /^:(\d+)$/.exec(q.trim());
    if (q && !line && code.unit) {
      const re = new RegExp(q.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'gi');
      for (const u of $('cAll').checked ? codeUnits() : [code.unit]) {
        const m = codeModel(u), found = [];
        for (const d of m.alt ? [m.doc, m.alt] : [m.doc]) for (const x of d.text.matchAll(re)) {
          if (code.hits.length + found.length >= 50000) break;
          const r = m.rowOf(d, d.lineOf(x.index));
          // do antigo, só o que não está igual no novo
          if (d === m.doc || m.rows[r].d === d) found.push({ key: u.key, d, r, s: x.index, e: x.index + x[0].length });
        }
        if (m.alt) found.sort((x, y) => x.r - y.r || x.s - y.s);
        for (const x of found) code.hits.push(x);
      }
    }
    setHits();
    findLabel();
    if (v.doc) v.draw(true);
    if (go && line && v.doc) { v.setMark(null); v.goto(v.model.rowOf(v.doc, Math.max(0, Math.min(v.doc.lines, Number(line[1])) - 1))); }
    else if (go && code.hits.length) {
      const top = v.topRow();
      const first = code.hits.findIndex(h => h.key === code.key && h.r >= top);
      gotoFind(first >= 0 ? first : Math.max(0, code.hits.findIndex(h => h.key === code.key)));
    }
  }
  function findLabel() {
    const n = code.hits.length;
    $('cCount').textContent = !$('cFind').value || $('cFind').value.trim().startsWith(':') ? '' : n ? (code.hpick >= 0 ? `${code.hpick + 1} de ${n}` : `${n}`) : 'nada encontrado';
    $('cPrev').disabled = $('cNext').disabled = !n;
  }
  function gotoFind(i) {
    if (!code.hits.length) return;
    const hits = code.hits;
    i = (i + hits.length) % hits.length;
    const h = hits[i], v = code.view;
    if (h.key !== code.key) {
      code.key = h.key;
      renderCode(); // troca o arquivo e refaz a busca com as mesmas ocorrências
      code.hits = hits;
      setHits();
    }
    code.hpick = i;
    v.hit = h; v.setMark(null); renderCodeCrumbs(null);
    v.goto(h.r, h.s - h.d.starts[h.d.lineOf(h.s)]);
    findLabel();
  }

  $('cFile').onchange = () => codeJump($('cFile').value);
  $('cBack').onclick = () => codeHistory(-1);
  $('cFwd').onclick = () => codeHistory(1);
  $('cFind').addEventListener('input', () => { clearTimeout(findTimer); findTimer = setTimeout(() => findInCode(true), 200); });
  $('cFind').addEventListener('keydown', e => {
    if (e.key === 'Enter') {
      e.preventDefault();
      clearTimeout(findTimer);
      if (code.hpick < 0) findInCode(true); else gotoFind(code.hpick + (e.shiftKey ? -1 : 1));
    } else if (e.key === 'Escape') { $('cFind').value = ''; findInCode(); }
  });
  $('cPrev').onclick = () => gotoFind(code.hpick - 1);
  $('cNext').onclick = () => gotoFind(code.hpick + 1);
  $('cAll').onchange = () => findInCode(true);
  $('cFormat').onchange = () => {
    const v = code.view;
    if (!code.unit || !v.model) return;
    const r = v.model.rows[v.topRow()], old = (v.mark ? v.markDoc : r.d) === v.model.alt;
    const i = (v.mark || r.d.elementAt(r.l))?.i;
    code.unit.fmt = $('cFormat').checked;
    renderCode();
    if (i !== undefined) { v.gotoEl(old ? v.model.alt : v.doc, i); renderCodeCrumbs(v.mark); }
  };
  $('cUnfold').onclick = () => code.view.doc && code.view.unfoldAll();
  $('cTree').onclick = codeToTree;
  $('cCopy').onclick = () => {
    const m = code.view.mark, d = m ? code.view.markDoc : code.view.doc;
    if (!d) return;
    navigator.clipboard?.writeText(m ? d.text.slice(m.s, m.e) : d.text).then(() => toast(m ? 'Trecho marcado copiado' : 'Arquivo inteiro copiado'), () => toast('Não foi possível copiar', true));
  };
  $('cCrumbs').addEventListener('click', e => {
    const a = e.target.closest('a[data-i]');
    if (a) codeJump(code.key, () => { code.view.gotoEl(code.view.markDoc || code.view.doc, Number(a.dataset.i)); renderCodeCrumbs(code.view.mark); });
  });

  // ---------------- manual ----------------
  function openManual(section) {
    const toc = $('manToc'), txt = $('manText');
    if (!toc.childElementCount) {
      for (const s of txt.querySelectorAll('section')) {
        const a = document.createElement('a');
        a.href = '#' + s.id;
        a.textContent = s.querySelector('h3').textContent;
        toc.appendChild(a);
      }
      const go = e => {
        const a = e.target.closest('a[href^="#m-"]');
        if (!a) return;
        e.preventDefault();
        const s = document.getElementById(a.getAttribute('href').slice(1));
        if (s) txt.scrollTop = s.offsetTop - txt.offsetTop;
      };
      toc.addEventListener('click', go);
      txt.addEventListener('click', go);
      txt.addEventListener('scroll', () => {
        let cur = null;
        for (const s of txt.querySelectorAll('section')) if (s.offsetTop - txt.offsetTop <= txt.scrollTop + 40) cur = s.id;
        for (const a of toc.children) a.classList.toggle('on', a.getAttribute('href') === '#' + cur);
      });
    }
    if (!$('manual').open) $('manual').showModal();
    const s = section && document.getElementById(section);
    txt.scrollTop = s ? s.offsetTop - txt.offsetTop : 0;
    txt.dispatchEvent(new Event('scroll'));
  }
  $('btnManual').onclick = () => openManual({ validate: 'm-validar', code: 'm-codigo' }[state.view]);

  // ---------------- comparação de projetos ----------------
  // state.cmp = { a, b, pairs: [{a, b, how, res}], sel (-1 = todos), res, only, pos, memo }
  const baseName = f => (f || '').split('/').pop();

  function openCompareDialog() {
    if (state.projects.length < 2) { toast('Crie pelo menos dois projetos para comparar', true); return; }
    const names = state.projects.map(p => p.name);
    const opt = sel => names.map(n => `<option${n === sel ? ' selected' : ''}>${esc(n)}</option>`).join('');
    const a = state.cmp?.a || names.find(n => n !== state.current) || names[0];
    const b = state.cmp?.b || (state.current && state.current !== a ? state.current : names.find(n => n !== a));
    $('cmpA').innerHTML = opt(a);
    $('cmpB').innerHTML = opt(b);
    previewPairs();
    $('cmpDlg').showModal();
  }

  function previewPairs() {
    const pa = state.projects.find(p => p.name === $('cmpA').value), pb = state.projects.find(p => p.name === $('cmpB').value);
    const ul = $('cmpPreview');
    if (pa === pb) { ul.innerHTML = '<li class="muted">Escolha dois projetos diferentes.</li>'; return; }
    const pairs = XsdDiff.pairFiles(pa.files.map(f => f.path), pb.files.map(f => f.path));
    ul.innerHTML = pairs.map(x => `<li><span class="pa">${esc(x.a || '—')}</span><span class="arrow">→</span><span class="pb">${esc(x.b || '—')}</span><span class="how ${x.a && x.b ? '' : x.a ? 'rem' : 'add'}">${esc(x.how)}</span></li>`).join('') || '<li class="muted">Nenhum arquivo.</li>';
  }

  async function startCompare(nameA, nameB) {
    try { state.projects = await api('GET', '/api/projects'); } catch { /* usa a lista atual */ }
    const pa = state.projects.find(p => p.name === nameA), pb = state.projects.find(p => p.name === nameB);
    if (!pa || !pb || pa === pb) { toast('Escolha dois projetos diferentes', true); return; }
    $('tree').innerHTML = '<div class="loading">Comparando schemas…</div>';
    $('canvas').innerHTML = '<div class="empty">Comparando schemas…</div>';
    await new Promise(r => setTimeout(r, 20));
    const t0 = performance.now();
    const [ca, cb] = [await ensureCache(pa), await ensureCache(pb)];
    const filesOf = c => [...new Set(c.set.files.map(f => f.file))];
    const memo = new Map();
    const pairs = XsdDiff.pairFiles(filesOf(ca), filesOf(cb)).map(x => ({
      ...x,
      res: XsdDiff.compareRoots(x.a ? ca.model.roots({ file: x.a, types: true }) : [], x.b ? cb.model.roots({ file: x.b, types: true }) : [], memo),
    }));
    state.cmp = { a: nameA, b: nameB, ca, cb, pairs, memo, only: $('cmpOnly').checked, pos: -1, sel: 0, ms: performance.now() - t0 };
    clearSearchMarks();
    // continua no arquivo que estava aberto no código
    const was = code.unit?.file;
    codeReset();
    const same = was && codeUnit(codeKey('b', was) || codeKey('a', was));
    if (same && codeModel(same).hunks.length) code.key = same.key;
    document.body.classList.add('comparing');
    $('projectBlock').hidden = true;
    $('cmpBlock').hidden = false;
    $('cmpBar').hidden = false;
    $('cmpTitle').innerHTML = `<b>${esc(nameA)}</b> <span class="muted">(antigo)</span><br>→ <b>${esc(nameB)}</b> <span class="muted">(novo)</span>`;
    renderProjects();
    // abre na estrutura completa (as mesmas raízes da visão normal), só destacando as diferenças
    selectPair(-1);
  }

  function codeStats() {
    const t = { added: 0, removed: 0, changed: 0 };
    for (const u of codePairs()) for (const k in t) t[k] += codeModel(u).stats[k];
    return t;
  }

  function pairStats(st) {
    if (!st) return '<span class="muted">…</span>';
    const parts = [];
    if (st.added) parts.push(`<span class="s-add">+${st.added}</span>`);
    if (st.removed) parts.push(`<span class="s-rem">−${st.removed}</span>`);
    if (st.changed) parts.push(`<span class="s-chg">~${st.changed}</span>`);
    return parts.join(' ') || '<span class="muted">igual</span>';
  }

  function renderCmpPairs() {
    const c = state.cmp, inCode = state.view === 'code';
    const lines = x => pairStats(codeModel(codeUnit(codeKey(x.b ? 'b' : 'a', x.b || x.a))).stats);
    const ul = $('cmpPairs');
    ul.innerHTML = `<li data-i="-1" class="${c.sel === -1 ? 'active' : ''}"><span class="grow"><span class="pname">Estrutura completa</span><span class="psub">todos os arquivos</span></span><span class="count">${inCode ? pairStats(codeStats()) : c.all ? pairStats(c.all.stats) : ''}</span></li>` +
      c.pairs.map((x, i) => {
        if (!x.res.roots.length && !inCode) return ''; // ex.: WSDL sem schema
        const name = baseName(x.b || x.a);
        const sub = !x.b ? '<span class="dbadge rem">só no antigo</span>' : !x.a ? '<span class="dbadge add">só no novo</span>'
          : baseName(x.a) !== baseName(x.b) ? `<span class="psub">antes: ${esc(baseName(x.a))}</span>` : '';
        return `<li data-i="${i}" class="${c.sel === i ? 'active' : ''}" title="${esc((x.a || '—') + ' → ' + (x.b || '—'))}"><span class="grow"><span class="pname">${esc(name)}</span>${sub}</span><span class="count">${inCode ? lines(x) : pairStats(x.res.stats)}</span></li>`;
      }).join('');
  }

  function selectPair(i) {
    const c = state.cmp;
    c.sel = i;
    if (i === -1 && !c.all) {
      $('tree').innerHTML = '<div class="loading">Comparando todos os arquivos…</div>';
      const types = $('cmpTypes').checked;
      c.all = XsdDiff.compareRoots(c.ca.model.roots({ types }), c.cb.model.roots({ types }), c.memo);
      // se não houver elementos globais (só tipos), mostra os tipos
      if (!c.all.roots.length && !types) c.all = XsdDiff.compareRoots(c.ca.model.roots({ types: true }), c.cb.model.roots({ types: true }), c.memo);
    }
    c.res = i === -1 ? c.all : c.pairs[i].res;
    if (c.cur) cls(c.cur, 'dcur', false);
    c.pos = -1; c.cur = null;
    state.dfocus = null;
    renderCmpPairs();
    if (i >= 0) { const x = c.pairs[i]; code.key = codeKey(x.b ? 'b' : 'a', x.b || x.a); }
    renderRoots();
  }

  function renderCmpRoots() {
    const c = state.cmp, r = c.res;
    const entry = r.entry || (r.entry = { roots: null, index: null });
    entry.roots = c.only ? r.roots.filter(n => n.diff || n.descDiff) : r.roots;
    entry.index = null; entry.byPath = null; entry.byEl = null;
    showRoots(entry, null, c.only ? 'Nenhuma diferença neste arquivo.' : 'Nenhum elemento ou tipo global neste arquivo.');
    updateCmpBar();
  }

  function updateCmpBar() {
    const c = state.cmp;
    if (!c) return;
    if (state.view === 'code') {
      const all = c.sel === -1, st = all ? codeStats() : codeModel(codeUnit(code.key) || codePairs()[0]).stats;
      const L = codeHunks(), at = code.view.hunk ? L.findIndex(x => x.h === code.view.hunk) : -1;
      $('cmpStats').innerHTML = `Linhas: <span class="s-add">${st.added} nova(s)</span> · <span class="s-rem">${st.removed} removida(s)</span> · <span class="s-chg">${st.changed} alterada(s)</span>` +
        ` <span class="muted">${all ? 'em todos os arquivos' : 'neste arquivo'}</span>`;
      $('cmpPos').textContent = !L.length ? 'sem diferenças' : at >= 0 ? `${at + 1} de ${L.length}` : `${L.length} trecho(s)`;
      $('cmpPrev').disabled = $('cmpNext').disabled = !L.length;
      return;
    }
    const st = c.res.stats, n = c.res.list.length;
    $('cmpStats').innerHTML = `<span class="s-add">${st.added} novo(s)</span> · <span class="s-rem">${st.removed} removido(s)</span> · <span class="s-chg">${st.changed} alterado(s)</span>` +
      (st.doc ? ` · <span class="muted" title="Nós em que só a documentação mudou; não contam como diferença">${st.doc} só documentação</span>` : '') +
      (c.res.truncated ? ' · <span class="s-rem" title="A estrutura é grande demais ou muito profunda; parte dela não foi comparada">comparação parcial</span>' : '');
    $('cmpPos').textContent = n ? (c.pos >= 0 ? `${c.pos + 1} de ${n}` : `${n} diferença(s)`) : 'sem diferenças';
    $('cmpPrev').disabled = $('cmpNext').disabled = !n;
  }

  function gotoDiff(step) {
    const c = state.cmp;
    if (state.view === 'code') { gotoHunk(step); return; }
    let i = c.pos < 0 && step < 0 ? -1 : c.pos + step;
    const L = c?.res.list;
    if (!L?.length) return;
    i = (i + L.length) % L.length;
    if (c.cur) cls(c.cur, 'dcur', false);
    c.pos = i;
    const n = L[i];
    c.cur = n;
    if (state.view === 'validate') setView('tree', true);
    reveal(n);
    cls(n, 'dcur', true);
    updateCmpBar();
  }

  function exitCompare(render = true) {
    if (!state.cmp) return;
    if (state.cmp.cur) cls(state.cmp.cur, 'dcur', false);
    state.cmp = null;
    codeReset();
    document.body.classList.remove('comparing');
    $('cmpBlock').hidden = true;
    $('cmpBar').hidden = true;
    state.dfocus = null;
    state.dgen++;
    $('canvas').innerHTML = '';
    $('tree').innerHTML = '';
    if (render) {
      renderProjects();
      renderProjectBlock();
      if (state.current) buildProject(false); else resetView('Crie ou selecione um projeto à esquerda e envie os XSD.');
    }
  }

  function diffHtml(n) {
    const c = state.cmp;
    if (!c || (!n.diff && !n.changes?.length && !n.descDiff)) return '';
    let h = '<div class="dsec">';
    if (n.diff === 'added') h += `<div><span class="dbadge add">novo</span> Existe só em <b>${esc(c.b)}</b>.</div>`;
    else if (n.diff === 'removed') h += `<div><span class="dbadge rem">removido</span> Existia em <b>${esc(c.a)}</b> e não existe em <b>${esc(c.b)}</b>.</div>`;
    else if (n.diff === 'changed') h += '<div><span class="dbadge chg">alterado</span> Propriedades diferentes entre as versões.</div>';
    else if (n.docOnly) h += '<div class="muted">Só a documentação mudou.</div>';
    if (n.descDiff && n.diff !== 'added' && n.diff !== 'removed') h += '<div class="muted"><span class="ddot"></span> Contém alterações nos filhos.</div>';
    const rows = (n.changes || []).filter(x => x.label !== 'Documentação' && x.label !== 'Descrição de valores');
    if (rows.length) {
      h += `<table class="dtab"><tr><th></th><th>${esc(c.a)}</th><th>${esc(c.b)}</th></tr>` +
        rows.map(x => `<tr><th>${esc(x.label)}</th><td class="was">${esc(x.a) || '<span class="muted">—</span>'}</td><td class="now">${esc(x.b) || '<span class="muted">—</span>'}</td></tr>`).join('') + '</table>';
    }
    const en = (n.changes || []).find(x => x.enumAdded);
    if (en) {
      const li = (list, k) => list.map(e => `<div class="${k}"><code>${esc(e.value)}</code>${e.doc ? ` <span class="muted">— ${esc(e.doc)}</span>` : ''}</div>`).join('');
      if (en.enumAdded.length) h += `<h3>Valores incluídos (${en.enumAdded.length})</h3><div class="enums">${li(en.enumAdded, 'e-add')}</div>`;
      if (en.enumRemoved.length) h += `<h3>Valores excluídos (${en.enumRemoved.length})</h3><div class="enums">${li(en.enumRemoved, 'e-rem')}</div>`;
    }
    const ed = (n.changes || []).find(x => x.enumDoc);
    if (ed) h += `<h3>Descrição alterada (${ed.enumDoc.length})</h3><div class="enums">${ed.enumDoc.map(e => `<div><code>${esc(e.value)}</code> <span class="was">${esc(e.a || '—')}</span> → ${esc(e.b || '—')}</div>`).join('')}</div>`;
    const doc = (n.changes || []).find(x => x.label === 'Documentação');
    if (doc) h += `<h3>Documentação anterior</h3><div class="doc was">${esc(doc.a) || '<span class="muted">(vazia)</span>'}</div>`;
    return h + '</div>';
  }

  $('btnCompare').onclick = openCompareDialog;
  $('btnCmpEdit').onclick = openCompareDialog;
  $('btnCmpExit').onclick = () => exitCompare();
  $('cmpA').onchange = $('cmpB').onchange = previewPairs;
  $('cmpSwap').onclick = () => { const a = $('cmpA').value; $('cmpA').value = $('cmpB').value; $('cmpB').value = a; previewPairs(); };
  $('cmpCancel').onclick = () => $('cmpDlg').close();
  $('cmpForm').addEventListener('submit', e => {
    e.preventDefault();
    if ($('cmpA').value === $('cmpB').value) { toast('Escolha dois projetos diferentes', true); return; }
    $('cmpDlg').close();
    startCompare($('cmpA').value, $('cmpB').value);
  });
  $('cmpTypes').onchange = () => { if (state.cmp) { state.cmp.all = null; if (state.cmp.sel === -1) selectPair(-1); } };
  $('cmpPairs').addEventListener('click', e => { const li = e.target.closest('li[data-i]'); if (li) selectPair(Number(li.dataset.i)); });
  $('cmpOnly').onchange = () => { if (state.cmp) { state.cmp.only = $('cmpOnly').checked; const cur = state.cmp.cur; renderRoots(); if (cur && state.view !== 'code') { state.cmp.cur = cur; reveal(cur); cls(cur, 'dcur', true); } } };
  $('cmpNext').onclick = () => gotoDiff(1);
  $('cmpPrev').onclick = () => gotoDiff(-1);

  // ---------------- eventos gerais ----------------
  $('btnAbout').onclick = () => $('about').showModal();
  $('btnChangeFolder').onclick = changeFolder;
  $('btnReload').onclick = async () => { await refreshCurrent(); toast('Pasta relida'); };
  $('btnNewProject').onclick = newProject;
  $('btnDeleteProject').onclick = deleteProject;
  $('btnRenameProject').onclick = renameProject;
  $('rootFile').onchange = renderRoots;
  $('showTypes').onchange = renderRoots;
  $('fileInput').onchange = e => { uploadFiles([...e.target.files]); e.target.value = ''; };
  const dz = $('dropZone');
  dz.addEventListener('dragover', e => { e.preventDefault(); dz.classList.add('over'); });
  dz.addEventListener('dragleave', () => dz.classList.remove('over'));
  dz.addEventListener('drop', e => { e.preventDefault(); dz.classList.remove('over'); uploadFiles([...e.dataTransfer.files]); });
  document.addEventListener('keydown', e => {
    if (e.key === 'F1') { e.preventDefault(); openManual(); return; }
    if (state.view === 'code' && !document.querySelector('dialog[open]')) {
      if (e.altKey && (e.key === 'ArrowLeft' || e.key === 'ArrowRight')) { e.preventDefault(); codeHistory(e.key === 'ArrowLeft' ? -1 : 1); return; }
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'f') { e.preventDefault(); $('cFind').focus(); $('cFind').select(); return; }
    }
    if (e.key === 'F8' && state.cmp) { e.preventDefault(); gotoDiff(e.shiftKey ? -1 : 1); return; }
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'f' && !$('search').disabled) { e.preventDefault(); $('search').focus(); $('search').select(); }
  });

  // ---------------- início ----------------
  (async () => {
    setZoom(Number(localStorage.getItem('schemiau.zoom')) || 1);
    const v0 = localStorage.getItem('schemiau.view');
    setView(v0 === 'diagram' || v0 === 'validate' || v0 === 'code' ? v0 : 'tree', true);
    try {
      await loadProjects();
      const last = localStorage.getItem('schemiau.project');
      const pick = state.projects.find(p => p.name === last) || state.projects[0];
      if (pick) await openProject(pick.name);
    } catch (e) { toast('Falha ao carregar os projetos: ' + e.message, true); }
  })();
})();
