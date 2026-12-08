/* Ohùn — a house for every sound you own.
 * One page that runs in a browser ("Use web") and inside the Mac app.
 * Nothing is uploaded: files are read straight from the user's disk.
 */
'use strict';

const $ = s => document.querySelector(s);
const NATIVE = !!(window.webkit && window.webkit.messageHandlers && window.webkit.messageHandlers.ohun);
const AUDIO_EXT = new Set(['wav','wave','bwf','mp3','aif','aiff','aifc','flac','ogg','oga','opus','m4a','aac','caf','webm']);
const ROW_H = 44;
const MAX_COMPARE = 8;
const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });

/* ---------------- small storage layer (localStorage, or the Mac app's own store) ---------------- */
const store = {
  get(k, d) {
    try {
      if (NATIVE) { const v = (window.__OHUN_STORE__ || {})[k]; return v === undefined ? d : JSON.parse(v); }
      const v = localStorage.getItem(k); return v == null ? d : JSON.parse(v);
    } catch { return d; }
  },
  set(k, v) {
    const s = JSON.stringify(v);
    if (NATIVE) { (window.__OHUN_STORE__ = window.__OHUN_STORE__ || {})[k] = s; post({ type: 'store', key: k, value: s }); }
    else try { localStorage.setItem(k, s); } catch {}
  }
};
const WIN = !!window.__OHUN_WIN__;            // the Windows app (Electron) — same bridge as the Mac app
const SHELL_DROPS = NATIVE && !WIN;           // the Mac app takes window drops itself; on Windows the page passes them on
function post(msg) { if (NATIVE) window.webkit.messageHandlers.ohun.postMessage(msg); }

/* ---------------- state ---------------- */
const S = {
  roots: [],          // {id, name, kind:'handle'|'entry'|'files'|'native', handle?, path?}
  files: [],          // {id, rootId, name, base, ext, rel, dir, size, hay, src, dur}
  byId: new Map(),
  tree: { name: '', path: '', kids: new Map(), count: 0 },
  open: new Set(),
  folder: null,       // folder path filter
  project: null,      // project id filter
  q: '',
  view: [],
  cur: -1,
  compare: [],        // file ids
  projects: store.get('ohun.projects', []),
  autoplay: true,
  mode: 'local',
  favs: new Set(store.get('ohun.favs', [])),
  favOnly: false,     // showing the Favourites list      // 'local' = your folders, 'fs' = Freesound search
};
let nextId = 1;

/* ---------------- helpers ---------------- */
const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
function fmt(t, precise) {
  if (t == null || !isFinite(t)) return '';
  const m = Math.floor(t / 60), s = t - m * 60;
  return precise ? `${m}:${s.toFixed(2).padStart(5, '0')}` : `${m}:${String(Math.floor(s)).padStart(2, '0')}`;
}
function toast(msg, ms = 2200) {
  const t = $('#toast'); t.textContent = msg; t.classList.remove('hidden');
  clearTimeout(toast._t); toast._t = setTimeout(() => t.classList.add('hidden'), ms);
}
function loading(on, text) {
  $('#loading').classList.toggle('hidden', !on);
  if (text) $('#loadingText').textContent = text;
}
const extOf = n => (n.lastIndexOf('.') > 0 ? n.slice(n.lastIndexOf('.') + 1).toLowerCase() : '');
const isAudio = n => !n.startsWith('.') && AUDIO_EXT.has(extOf(n));
const tokensOf = q => q.toLowerCase().replace(/[_\-.\/()\[\]]+/g, ' ').split(/\s+/).filter(Boolean);

/* ---------------- library ---------------- */
function addRoot(root, entries) {
  const old = S.roots.find(r => r.name === root.name && (r.path || '') === (root.path || ''));
  if (old) dropRootData(old.id);
  root.id = nextId++;
  S.roots.push(root);
  for (const e of entries) {
    const name = e.rel.slice(e.rel.lastIndexOf('/') + 1);
    if (!isAudio(name)) continue;
    const ext = extOf(name);
    const f = {
      id: nextId++, rootId: root.id, name, ext,
      base: name.slice(0, name.length - ext.length - 1),
      rel: e.rel, dir: e.rel.slice(0, e.rel.length - name.length - 1),
      size: e.size || 0, src: e.src, dur: e.dur ?? null,
    };
    f.hay = f.rel.toLowerCase().replace(/[_\-.\/()\[\]]+/g, ' ');
    f.nameHay = f.base.toLowerCase().replace(/[_\-.()\[\]]+/g, ' ');
    S.files.push(f);
  }
  S.open.add(root.name);
  rebuild();
}
function dropRootData(rootId) {
  S.roots = S.roots.filter(r => r.id !== rootId);
  S.files = S.files.filter(f => f.rootId !== rootId);
}
function removeRoot(rootId) {
  const r = S.roots.find(x => x.id === rootId); if (!r) return;
  if (!confirm(`Remove “${r.name}” from Ohùn?\n\nYour files stay exactly where they are on disk.`)) return;
  if (r.kind === 'handle') idb.del(r.name);
  if (r.kind === 'native') post({ type: 'removeRoot', path: r.path });
  dropRootData(rootId);
  S.compare = S.compare.filter(id => S.files.some(f => f.id === id));
  if (S.folder && (S.folder === r.name || S.folder.startsWith(r.name + '/'))) S.folder = null;
  rebuild();
}
function rebuild() {
  S.files.sort((a, b) => collator.compare(a.rel, b.rel));
  S.byId = new Map(S.files.map(f => [f.id, f]));
  for (const f of FS.byFsId.values()) S.byId.set(f.id, f);
  buildTree();
  renderTree();
  renderProjects();
  applyFilter();
  updateCompareBtn();
  $('#welcome').classList.toggle('hidden', S.files.length > 0 || S.mode === 'fs');
}

/* ---------------- folder tree ---------------- */
function buildTree() {
  const root = { name: '', path: '', kids: new Map(), count: 0 };
  for (const f of S.files) {
    let n = root, p = '';
    n.count++;
    for (const part of f.dir.split('/')) {
      p = p ? p + '/' + part : part;
      let k = n.kids.get(part);
      if (!k) { k = { name: part, path: p, kids: new Map(), count: 0 }; n.kids.set(part, k); }
      k.count++; n = k;
    }
  }
  S.tree = root;
}
function renderTree() {
  const fsNode = `<div class="node fsnode ${S.mode === 'fs' ? 'on' : ''}" data-fs="1"><span class="tw">◎</span><span class="nm">Freesound</span><span class="beta">beta</span></div>`;
  const local = S.mode === 'local' && !S.favOnly;
  const nFav = S.files.reduce((n, f) => n + (S.favs.has(f.rel) ? 1 : 0), 0);
  const favNode = `<div class="node favnode ${S.mode === 'local' && S.favOnly ? 'on' : ''}" data-favs="1"><span class="tw">★</span><span class="nm">Favourites</span><span class="ct">${nFav}</span></div>`;
  const all = fsNode + `<div class="node ${local && !S.folder && !S.project ? 'on' : ''}" data-path=""><span class="tw"></span><span class="nm">All sounds</span><span class="ct">${S.files.length.toLocaleString()}</span></div>` + favNode;
  const rootIdByName = new Map(S.roots.map(r => [r.name, r.id]));
  const draw = (node, depth) => {
    let h = '';
    const kids = [...node.kids.values()].sort((a, b) => collator.compare(a.name, b.name));
    for (const k of kids) {
      const open = S.open.has(k.path), hasKids = k.kids.size > 0;
      const rid = depth === 0 ? rootIdByName.get(k.name) : null;
      h += `<div class="node ${local && S.folder === k.path && !S.project ? 'on' : ''}" data-path="${esc(k.path)}">` +
        `<span class="tw" data-tw="1">${hasKids ? (open ? '▾' : '▸') : ''}</span>` +
        `<span class="nm" title="${esc(k.path)}">${esc(k.name)}</span><span class="ct">${k.count.toLocaleString()}</span>` +
        (rid ? `<button class="x" data-root="${rid}" title="Remove from Ohùn (files stay on disk)">✕</button>` : '') + `</div>`;
      if (hasKids && open) h += `<div class="kids">${draw(k, depth + 1)}</div>`;
    }
    return h;
  };
  $('#tree').innerHTML = all + draw(S.tree, 0);
}
$('#tree').addEventListener('click', e => {
  const x = e.target.closest('[data-root]');
  if (x) { e.stopPropagation(); removeRoot(+x.dataset.root); return; }
  const n = e.target.closest('.node'); if (!n) return;
  if (n.dataset.fs) { enterFs(); return; }
  if (n.dataset.favs) { leaveFs(); closeCompare(); S.favOnly = true; S.folder = null; S.project = null; renderTree(); renderProjects(); applyFilter(); return; }
  const path = n.dataset.path;
  if (e.target.dataset.tw && path) { S.open.has(path) ? S.open.delete(path) : S.open.add(path); renderTree(); return; }
  const here = S.mode === 'local' && !S.project && !S.favOnly && (S.folder || '') === (path || '');
  if (here && path && n.querySelector('.tw').textContent) { S.open.has(path) ? S.open.delete(path) : S.open.add(path); renderTree(); return; }
  leaveFs();
  S.project = null;
  S.folder = path || null;
  S.favOnly = false;
  if (path && !S.open.has(path)) S.open.add(path);
  closeCompare();
  renderTree(); renderProjects(); applyFilter();
});

const ICON_LOOP = '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M3 7V6a2 2 0 0 1 2-2h7M10 2l2 2-2 2M13 9v1a2 2 0 0 1-2 2H4M6 14l-2-2 2-2" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/></svg>';
const ICON_REV = '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M13 4 7 8l6 4zM7 4 1 8l6 4z" fill="currentColor"/></svg>';
document.getElementById('exportBtn').addEventListener('click', () => { const t = exportTarget(); exportPack(t.name, t.files); });
const ICON_EXPORT = '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M8 10V2.5M5 5.2 8 2.2l3 3M3 9.5v3.3h10V9.5" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"/></svg>';
const ICON_DEL = '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M4 4l8 8M12 4l-8 8" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/></svg>';

/* ---------------- favourites ---------------- */
function isFav(f) { return !!(f && f.rel && S.favs.has(f.rel)); }
function toggleFav(f) {
  if (!f || !f.rel) { toast('Add it to your library first, then star it'); return; }
  S.favs.has(f.rel) ? S.favs.delete(f.rel) : S.favs.add(f.rel);
  store.set('ohun.favs', [...S.favs]);
  toast(S.favs.has(f.rel) ? '★ Added to Favourites' : 'Removed from Favourites', 1400);
  Deck.all.forEach(d => d.f === f && d.ui());
  renderTree();
  S.favOnly ? applyFilter(true) : renderList();
}

/* ---------------- projects ---------------- */
function saveProjects() { store.set('ohun.projects', S.projects); renderProjects(); }
function renderProjects() {
  const loaded = new Set(S.files.map(f => f.rel));
  $('#projects').innerHTML = S.projects.length ? S.projects.map(p => {
    const n = p.items.filter(r => loaded.has(r)).length;
    return `<div class="node proj ${S.project === p.id ? 'on' : ''}" data-proj="${p.id}" title="Open ${esc(p.name)}"><span class="tw">♪</span><span class="nm">${esc(p.name)}</span>` +
      `<span class="pr-end"><span class="ct">${n}</span><span class="pr-acts">` +
      `<button class="pa exp" data-share="${p.id}" title="Export “${esc(p.name)}” as one .ohun file you can send to anyone">${ICON_EXPORT}<span>Export</span></button>` +
      `<button class="pa del" data-del="${p.id}" title="Delete this project (the sounds stay on your disk)">${ICON_DEL}</button>` +
      `</span></span></div>`;
  }).join('') : `<div class="node muted" style="cursor:default;font-size:12px">Group sounds for a job — “+ Project” on any sound.</div>`;
}
function newProject(name) {
  name = (name || '').trim(); if (!name) return null;
  const p = { id: 'p' + Date.now().toString(36), name, items: [] };
  S.projects.push(p); saveProjects(); return p;
}
function toggleInProject(pid, f) {
  const p = S.projects.find(x => x.id === pid); if (!p) return;
  const i = p.items.indexOf(f.rel);
  if (i >= 0) { p.items.splice(i, 1); toast(`Removed from ${p.name}`); }
  else { p.items.push(f.rel); toast(`Added to ${p.name}`); }
  saveProjects();
  if (S.project === pid) applyFilter(true);
}
$('#newProj').addEventListener('click', () => { const p = newProject(prompt('New project name')); if (p) toast(`Project “${p.name}” created`); });
$('#projects').addEventListener('click', e => {
  const sh = e.target.closest('[data-share]');
  if (sh) { e.stopPropagation(); exportProject(sh.dataset.share); return; }
  const d = e.target.closest('[data-del]');
  if (d) {
    e.stopPropagation();
    const p = S.projects.find(x => x.id === d.dataset.del);
    if (p && confirm(`Delete project “${p.name}”? The sounds themselves are not touched.`)) {
      S.projects = S.projects.filter(x => x !== p);
      if (S.project === p.id) S.project = null;
      saveProjects(); renderTree(); applyFilter();
    }
    return;
  }
  const n = e.target.closest('[data-proj]'); if (!n) return;
  leaveFs();
  S.project = n.dataset.proj; S.folder = null; S.favOnly = false;
  closeCompare(); renderTree(); renderProjects(); applyFilter();
});
function projectMenu(f, x, y) {
  const items = S.projects.map(p => ({ label: (p.items.includes(f.rel) ? '✓ ' : '　') + p.name, fn: () => toggleInProject(p.id, f) }));
  if (items.length) items.push('-');
  items.push({ label: '+ New project…', fn: () => { const p = newProject(prompt('New project name')); if (p) toggleInProject(p.id, f); } });
  showMenu(items, x, y);
}

/* ---------------- search + list ---------------- */
function applyFilter(keepCur) {
  const curFile = S.view[S.cur];
  if (S.mode === 'fs') {
    S.view = FS.results;
    S.cur = curFile ? S.view.indexOf(curFile) : -1;
    $('#count').textContent = FS.count != null ? `${FS.count.toLocaleString()} on Freesound` : '';
    $('#crumb').textContent = FS.q ? `Freesound  ›  “${FS.q}”` : 'Freesound';
    if (!keepCur) $('#list').scrollTop = 0;
    renderList();
    return;
  }
  const toks = tokensOf(S.q);
  let base = S.files;
  if (S.favOnly) {
    base = S.files.filter(f => S.favs.has(f.rel));
  } else if (S.project) {
    const p = S.projects.find(x => x.id === S.project);
    const order = new Map((p ? p.items : []).map((r, i) => [r, i]));
    base = S.files.filter(f => order.has(f.rel)).sort((a, b) => order.get(a.rel) - order.get(b.rel));
  } else if (S.folder) {
    const pre = S.folder + '/';
    base = base.filter(f => f.dir === S.folder || f.dir.startsWith(pre));
  }
  let v = toks.length ? base.filter(f => toks.every(t => f.hay.includes(t))) : base;
  if (toks.length) {
    // names that match come first; within a group, keep folder order
    const score = f => toks.reduce((s, t) => s + (f.nameHay.includes(t) ? 2 : 0) + (f.nameHay.startsWith(t) ? 1 : 0), 0);
    v = v.map(f => [score(f), f]).sort((a, b) => b[0] - a[0]).map(x => x[1]);
  }
  S.view = v;
  S.cur = keepCur && curFile ? v.indexOf(curFile) : (curFile ? v.indexOf(curFile) : -1);
  $('#count').textContent = S.files.length ? `${v.length.toLocaleString()} of ${S.files.length.toLocaleString()}` : '';
  const proj = S.project && S.projects.find(x => x.id === S.project);
  setTimeout(updateExportBtn);
  $('#crumb').textContent = S.favOnly ? '★ Favourites' : proj ? `Project · ${proj.name}` : (S.folder ? S.folder.split('/').join('  ›  ') : 'All sounds');
  if (!keepCur) $('#list').scrollTop = 0;
  renderList();
}
let searchT;
$('#q').addEventListener('input', e => {
  clearTimeout(searchT);
  if (S.mode === 'fs') { searchT = setTimeout(() => { closeCompare(); fsSearch(e.target.value); }, 450); return; }
  searchT = setTimeout(() => { S.q = e.target.value; closeCompare(); applyFilter(); }, S.files.length > 4000 ? 120 : 30);
});
$('#q').addEventListener('keydown', e => {
  if (e.key === 'ArrowDown' || e.key === 'Enter') { e.preventDefault(); $('#list').focus(); select(Math.max(0, S.cur), true); }
  if (e.key === 'Escape') { e.target.value = ''; S.q = ''; if (S.mode === 'fs') { FS.q = ''; FS.results = []; FS.count = null; } applyFilter(); }
});

function highlight(text) {
  let h = esc(text);
  const toks = tokensOf(S.q).filter(t => t.length > 1);
  if (!toks.length) return h;
  const re = new RegExp('(' + toks.map(t => esc(t).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|') + ')', 'gi');
  return h.replace(re, '<mark>$1</mark>');
}
let listRAF = 0;
function renderList() {
  cancelAnimationFrame(listRAF);
  listRAF = requestAnimationFrame(() => {
    const list = $('#list'), inner = $('#listInner');
    if (!S.view.length) {
      inner.style.height = '0px';
      if (S.mode === 'fs') inner.innerHTML = `<div class="empty-list">${FS.busy ? 'Searching Freesound…' : FS.q ? `Nothing on Freesound for “${esc(FS.q)}”.` : 'Type in the search bar to search Freesound’s free sounds.<br><small>Click a result to preview it · “Add to library” downloads the full-quality file.</small>'}</div>`;
      else if (S.favOnly && !S.q) inner.innerHTML = `<div class="empty-list">No favourites yet.<br><small>Click the ☆ on any sound (or press F) to keep it here.</small></div>`;
      else inner.innerHTML = S.files.length ? `<div class="empty-list">No sounds match “${esc(S.q)}”${S.folder ? ' in this folder' : ''}.</div>` : '';
      return;
    }
    inner.style.height = S.view.length * ROW_H + 'px';
    const top = list.scrollTop, h = list.clientHeight || 600;
    const a = Math.max(0, Math.floor(top / ROW_H) - 6), b = Math.min(S.view.length, Math.ceil((top + h) / ROW_H) + 6);
    const playingId = Deck.playing && Deck.playing.f.id;
    let html = '';
    for (let i = a; i < b; i++) {
      const f = S.view[i], ci = S.compare.indexOf(f.id);
      html += `<div class="row ${i === S.cur ? 'cur' : ''}" style="top:${i * ROW_H}px" data-i="${i}"${NATIVE ? '' : ' draggable="true"'}>` +
        `<button class="pick ${ci >= 0 ? 'on' : ''}" data-act="pick" title="Add to compare (C)">${ci >= 0 ? ci + 1 : ''}</button>` +
        `<button class="star ${isFav(f) ? 'on' : ''}${f.fs ? ' hidden' : ''}" data-act="star" title="Favourite (F)">${isFav(f) ? '★' : '☆'}</button>` +
        `<button class="play" data-act="play">${playingId === f.id ? '❚❚' : '▶'}</button>` +
        `<div class="nm" title="${esc(f.name)}">${highlight(f.base)}</div>` +
        `<div class="fd" title="${esc(f.dir)}"><bdi>${esc(f.dir)}</bdi></div>` +
        `<div class="du">${fmt(f.dur)}</div><div class="ex"${f.fs ? ` title="${esc(f.fs.lic.text)}"` : ''}>${esc(f.fs ? (f.fs.added ? '✓ ' : '') + f.fs.lic.short : f.ext)}</div></div>`;
    }
    inner.innerHTML = html;
    if (S.mode === 'fs') { if (b >= S.view.length - 8 && FS.next && !FS.busy) fsSearch(null, true); }
    else queueDurations(S.view.slice(a, b));
  });
}
$('#list').addEventListener('scroll', renderList, { passive: true });
window.addEventListener('resize', renderList);

$('#listInner').addEventListener('click', e => {
  const row = e.target.closest('.row'); if (!row) return;
  const i = +row.dataset.i, f = S.view[i];
  const act = e.target.closest('[data-act]')?.dataset.act;
  if (act === 'pick') { toggleCompare(f.id); return; }
  if (act === 'star') { toggleFav(f); return; }
  if (act === 'play' && i === S.cur && dockDeck) { dockDeck.toggle(); return; }
  select(i, true);
});
$('#listInner').addEventListener('contextmenu', e => {
  const row = e.target.closest('.row'); if (!row) return;
  e.preventDefault();
  const f = S.view[+row.dataset.i];
  const items = [
    { label: S.compare.includes(f.id) ? 'Remove from compare' : 'Add to compare', fn: () => toggleCompare(f.id) },
    { label: 'Add to project…', fn: () => projectMenu(f, e.clientX, e.clientY) },
  ];
  if (S.project) items.push({ label: 'Remove from this project', fn: () => toggleInProject(S.project, f) });
  items.push('-', { label: 'Save a copy…', fn: () => saveFile(f) });
  if (NATIVE) items.push({ label: WIN ? 'Show in File Explorer' : 'Show in Finder', fn: () => post({ type: 'reveal', path: f.src.path }) });
  showMenu(items, e.clientX, e.clientY);
});
// drag a whole file out of the list (Mac app: arm it, the app starts the real drag when the mouse moves)
$('#listInner').addEventListener('mousedown', e => {
  if (!NATIVE || e.button !== 0) return;
  const row = e.target.closest('.row'); if (!row) return;
  const f = S.view[+row.dataset.i];
  if (f && f.src && f.src.kind === 'native') post({ type: 'arm', path: f.src.path });
});
$('#listInner').addEventListener('dragstart', e => {
  const row = e.target.closest('.row'); if (!row) return;
  const f = S.view[+row.dataset.i];
  startFileDrag(e, f, null, null);
});

let dockDeck = null;
function select(i, play) {
  if (i < 0 || i >= S.view.length) return;
  S.cur = i;
  const f = S.view[i];
  const list = $('#list');
  if (i * ROW_H < list.scrollTop) list.scrollTop = i * ROW_H;
  else if ((i + 1) * ROW_H > list.scrollTop + list.clientHeight) list.scrollTop = (i + 1) * ROW_H - list.clientHeight;
  if (!dockDeck || dockDeck.f !== f) {
    if (dockDeck) dockDeck.destroy();
    $('#dock').classList.remove('hidden');
    dockDeck = new Deck($('#dock'), f, { dock: true });
  }
  if (play && S.autoplay) dockDeck.play(0);
  renderList();
  // warm up the neighbours so arrow-key browsing feels instant
  [S.view[i + 1], S.view[i - 1]].forEach(n => n && setTimeout(() => decode(n).catch(() => {}), 150));
}

/* ---------------- durations (lazy, only for rows on screen) ---------------- */
const durQ = new Set(); let durBusy = false;
function queueDurations(list) {
  for (const f of list) if (f.dur == null && !f._durTried) durQ.add(f);
  pumpDurations();
}
async function pumpDurations() {
  if (durBusy || !durQ.size) return;
  durBusy = true;
  if (NATIVE) {
    const batch = [...durQ].slice(0, 80);
    batch.forEach(f => { durQ.delete(f); f._durTried = true; });
    post({ type: 'durations', paths: batch.map(f => f.src.path) });
    durBusy = false;  // answer arrives via Ohun.nativeDurations
    return;
  }
  while (durQ.size) {
    const f = durQ.values().next().value; durQ.delete(f); f._durTried = true;
    try { f.dur = await probeDuration(f); } catch {}
    renderList();
  }
  durBusy = false;
}
async function fileOf(f) {
  const s = f.src;
  if (f._file) return f._file;
  if (s.kind === 'file') return (f._file = s.file);
  if (s.kind === 'handle') return (f._file = await s.handle.getFile());
  if (s.kind === 'entry') return (f._file = await new Promise((r, j) => s.entry.file(r, j)));
  return null;
}
async function probeDuration(f) {
  const file = await fileOf(f);
  if (!file) return null;
  if (f.ext === 'wav' || f.ext === 'wave' || f.ext === 'bwf') {
    const d = wavInfo(await file.slice(0, 262144).arrayBuffer(), file.size);
    if (d && d.duration) return d.duration;
  }
  return new Promise(res => {
    const a = new Audio(), url = URL.createObjectURL(file);
    const done = v => { clearTimeout(t); URL.revokeObjectURL(url); a.src = ''; res(v); };
    const t = setTimeout(() => done(null), 4000);
    a.preload = 'metadata';
    a.onloadedmetadata = () => done(isFinite(a.duration) ? a.duration : null);
    a.onerror = () => done(null);
    a.src = url;
  });
}
function wavInfo(buf, totalSize) {
  const dv = new DataView(buf);
  if (buf.byteLength < 12) return null;
  const tag = o => String.fromCharCode(dv.getUint8(o), dv.getUint8(o + 1), dv.getUint8(o + 2), dv.getUint8(o + 3));
  if (tag(0) !== 'RIFF' || tag(8) !== 'WAVE') return null;
  let o = 12, rate = 0, byteRate = 0;
  while (o + 8 <= buf.byteLength) {
    const id = tag(o), size = dv.getUint32(o + 4, true);
    if (id === 'fmt ' && o + 20 <= buf.byteLength) { rate = dv.getUint32(o + 12, true); byteRate = dv.getUint32(o + 16, true); }
    if (id === 'data') {
      const dataSize = Math.min(size, (totalSize || Infinity) - o - 8);
      return { rate, duration: byteRate ? dataSize / byteRate : 0 };
    }
    o += 8 + size + (size & 1);
  }
  return rate ? { rate, duration: 0 } : null;
}

/* ---------------- audio decoding ---------------- */
let ctx = null;
function actx() {
  if (!ctx) ctx = new (window.AudioContext || window.webkitAudioContext)({ latencyHint: 'interactive' });
  if (ctx.state !== 'running') ctx.resume().catch(() => {});
  return ctx;
}
// Browsers (and the Mac app's engine) only let sound start from a click or key press. Sounds often finish loading
// a moment after the click, so switch audio on during every click/key — with a silent blip, which unlocks it for good.
function unlockAudio() {
  const c = actx();
  if (unlockAudio.done && c.state === 'running') return;
  try {
    const b = c.createBuffer(1, 1, c.sampleRate), s = c.createBufferSource();
    s.buffer = b; s.connect(c.destination); s.start(0);
    unlockAudio.done = true;
  } catch {}
}
['pointerdown', 'keydown', 'touchstart'].forEach(t => window.addEventListener(t, unlockAudio, { capture: true, passive: true }));
async function bytesOf(f) {
  if (f.src.kind === 'url') {
    const r = await net(f.src.url, { binary: true });
    if (!r.ok) throw new Error('Could not load preview');
    return r.data;
  }
  if (f.src.kind === 'native') {
    const r = await fetch('/__file?p=' + encodeURIComponent(f.src.path));
    if (!r.ok) throw new Error('Could not read file');
    return r.arrayBuffer();
  }
  return (await fileOf(f)).arrayBuffer();
}
const cache = new Map();
function decode(f) {
  if (cache.has(f.id)) { const v = cache.get(f.id); cache.delete(f.id); cache.set(f.id, v); return v; }
  const p = (async () => {
    const bytes = await bytesOf(f);
    // decode at the file's own sample rate where we can, so exports stay untouched
    const info = (f.ext === 'wav' || f.ext === 'wave' || f.ext === 'bwf') ? wavInfo(bytes) : null;
    let buffer;
    try {
      if (!info || !info.rate) throw 0;
      buffer = await new OfflineAudioContext(1, 1, info.rate).decodeAudioData(bytes.slice(0));
    } catch {
      buffer = await actx().decodeAudioData(bytes.slice(0));
    }
    if (f.dur == null) f.dur = buffer.duration;
    return { buffer, peaks: peaksOf(buffer, 3000) };
  })();
  cache.set(f.id, p);
  p.catch(() => cache.delete(f.id));
  p.then(d => { p.mb = d.buffer.length * d.buffer.numberOfChannels * 4 / 1048576; trimCache(); }, () => {});
  trimCache();
  return p;
}
function trimCache() {
  const playingIds = new Set([...Deck.all].map(d => d.f.id));
  let mb = 0; for (const v of cache.values()) mb += v.mb || 0;
  for (const [id, v] of cache) {
    if (cache.size <= 4 || (mb <= 600 && cache.size <= 24)) break;
    if (playingIds.has(id)) continue;
    cache.delete(id); mb -= v.mb || 0;
  }
}
function peaksOf(buffer, n) {
  const ch = Math.min(buffer.numberOfChannels, 2), len = buffer.length;
  n = Math.min(n, len);
  const out = new Float32Array(n), step = len / n;
  for (let c = 0; c < ch; c++) {
    const d = buffer.getChannelData(c);
    for (let i = 0; i < n; i++) {
      const a = Math.floor(i * step), b = Math.min(len, Math.floor((i + 1) * step));
      let m = 0;
      for (let j = a; j < b; j++) { const v = d[j] < 0 ? -d[j] : d[j]; if (v > m) m = v; }
      if (m > out[i]) out[i] = m;
    }
  }
  let max = 0; for (const v of out) if (v > max) max = v;
  if (max > 0 && max < 0.5) for (let i = 0; i < n; i++) out[i] /= max * 1.1; // quiet files still readable
  return out;
}

/* ---------------- WAV export (24-bit, tiny fades at the cut so it never clicks) ---------------- */
function encodeWav(buffer, a, b) {
  const sr = buffer.sampleRate, ch = buffer.numberOfChannels;
  const s0 = Math.max(0, Math.floor(a * sr)), s1 = Math.min(buffer.length, Math.ceil(b * sr)), n = Math.max(0, s1 - s0);
  const whole = s0 === 0 && s1 === buffer.length;
  const fade = whole ? 0 : Math.min(Math.floor(sr * 0.003), Math.floor(n / 4));
  const block = ch * 3, size = n * block;
  const ab = new ArrayBuffer(44 + size), dv = new DataView(ab), u8 = new Uint8Array(ab);
  const w = (o, s) => { for (let i = 0; i < 4; i++) u8[o + i] = s.charCodeAt(i); };
  w(0, 'RIFF'); dv.setUint32(4, 36 + size, true); w(8, 'WAVE'); w(12, 'fmt ');
  dv.setUint32(16, 16, true); dv.setUint16(20, 1, true); dv.setUint16(22, ch, true);
  dv.setUint32(24, sr, true); dv.setUint32(28, sr * block, true); dv.setUint16(32, block, true); dv.setUint16(34, 24, true);
  w(36, 'data'); dv.setUint32(40, size, true);
  const data = []; for (let c = 0; c < ch; c++) data.push(buffer.getChannelData(c));
  let o = 44;
  for (let i = 0; i < n; i++) {
    const g = fade ? Math.min(1, i / fade, (n - 1 - i) / fade) : 1;
    for (let c = 0; c < ch; c++) {
      let v = data[c][s0 + i] * g; v = v > 1 ? 1 : v < -1 ? -1 : v;
      const x = Math.round(v < 0 ? v * 8388608 : v * 8388607);
      u8[o++] = x & 255; u8[o++] = (x >> 8) & 255; u8[o++] = (x >> 16) & 255;
    }
  }
  return ab;
}
function clipName(f, sel, rev, whole) {
  const b = f.base.replace(/[:\/\\]+/g, '_') + (rev ? '_reversed' : '');
  return whole ? `${b}.wav` : `${b}_cut_${sel[0].toFixed(2)}-${sel[1].toFixed(2)}s.wav`;
}
function b64(ab) {
  const u8 = new Uint8Array(ab); let s = '';
  for (let i = 0; i < u8.length; i += 0x8000) s += String.fromCharCode.apply(null, u8.subarray(i, i + 0x8000));
  return btoa(s);
}
// Work out what a drag/save should hand over: the original file, or a freshly cut WAV of the selection.
function exportOf(f, data, sel) {
  const whole = !sel && data && data.rev;   // a reversed sound is always a new file
  if (whole) sel = [0, data.buffer.duration];
  if (sel && data) {
    const ab = encodeWav(data.buffer, sel[0], sel[1]);
    return { name: clipName(f, sel, data.rev, whole), mime: 'audio/wav', bytes: ab };
  }
  if (f.src.kind === 'native') return { name: f.name, path: f.src.path };
  if (f._file) return { name: f.name, mime: f._file.type || 'audio/' + f.ext, blob: f._file };
  return null;
}
function startFileDrag(e, f, data, sel) {
  const x = exportOf(f, data, sel);
  if (f.fs) { e.preventDefault(); toast('Add it to your library first — then drag the full-quality file'); return; }
  if (!x) { e.preventDefault(); fileOf(f); toast('One moment — preparing the file, try again'); return; }
  if (NATIVE) { e.preventDefault(); return; }  // the Mac app drags real files itself (see Deck.arm)
  const blob = x.blob || new Blob([x.bytes], { type: x.mime });
  const url = URL.createObjectURL(blob);
  setTimeout(() => URL.revokeObjectURL(url), 120000);
  e.dataTransfer.effectAllowed = 'copy';
  e.dataTransfer.setData('DownloadURL', `${x.mime}:${x.name}:${url}`);  // Chrome: drop onto Finder/desktop
  e.dataTransfer.setData('text/plain', x.name);
}
async function saveFile(f, data, sel) {
  if (!sel && f.src.kind !== 'native') await fileOf(f);
  const x = exportOf(f, data, sel);
  if (!x) return;
  if (NATIVE) { post(x.path ? { type: 'save', path: x.path, name: x.name } : { type: 'saveData', name: x.name, data: b64(x.bytes) }); return; }
  const blob = x.blob || new Blob([x.bytes], { type: x.mime });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob); a.download = x.name; a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 60000);
  toast(`Saved ${x.name} to Downloads`);
}

/* ---------------- Deck: one waveform player ---------------- */
class Deck {
  constructor(host, f, opts = {}) {
    this.f = f; this.opts = opts; this.sel = null; this.offset = 0; this.loop = store.get('ohun.loop', true); this.rev = false; this.data = null;
    const el = this.el = document.createElement('div');
    el.className = 'deck';
    el.innerHTML =
      `<div class="deck-h">` +
      (opts.num ? `<span class="num">${opts.num}</span>` : '') +
      `<button class="pbtn" title="Play / pause (Space)">▶</button>` +
      `<div class="ttl"><b title="${esc(f.name)}">${esc(f.base)}</b><span title="${esc(f.dir)}">${f.fs ? `by ${esc(f.fs.user)} · ${esc(f.fs.lic.text)} · preview` : `${esc(f.dir)} · ${esc(f.ext.toUpperCase())}`}</span></div>` +
      `<span class="tm"></span>` +
      (f.fs ? '' : `<button class="act favb" title="Favourite (F)">☆</button>`) +
      `<button class="act loopb${this.loop ? ' on' : ''}" title="Loop (on by default)">${ICON_LOOP}Loop</button>` +
      `<button class="act revb" title="Play it backwards">${ICON_REV}Reverse</button>` +
      (opts.dock ? `<button class="act cmpb" title="Add to compare (C)">+ Compare</button>` : '') +
      (f.fs ? `<a class="act" href="${esc(f.fs.url)}" target="_blank" rel="noopener" title="Open on Freesound">Freesound ↗</a>` +
        `<button class="act addb grab" title="Download the full-quality file into your library">${f.fs.added ? '✓ In library' : '⤓ Add to library'}</button>` : '') +
      `<button class="act projb${f.fs ? ' hidden' : ''}">+ Project</button>` +
      `<button class="act saveb${f.fs ? ' hidden' : ''}" title="Save the selection (or whole sound)">Save</button>` +
      `<button class="act grab dragb${f.fs ? ' hidden' : ''}"${NATIVE ? '' : ' draggable="true"'} title="Drag into Premiere, After Effects, Resolve, Finder…">⠿ Drag</button>` +
      (opts.onRemove ? `<button class="act rmb" title="Remove from compare">✕</button>` : '') +
      `</div><div class="wave"><canvas></canvas><div class="chip hidden"${NATIVE ? '' : ' draggable="true"'} title="Drag just this part out">⠿ drag part</div><div class="msg">Loading…</div></div>`;
    host.appendChild(el);
    this.canvas = el.querySelector('canvas');
    this.wave = el.querySelector('.wave');
    this.chip = el.querySelector('.chip');
    this.bind();
    Deck.all.add(this);
    this.ro = new ResizeObserver(() => this.draw());
    this.ro.observe(this.wave);
    this.ready = decode(f).then(d => {
      this.data = d; el.querySelector('.msg').remove(); this.draw(); this.ui();
      if (this.pending != null) { const p = this.pending; this.pending = null; this.play(p); }
      if (this === dockDeck) renderList();
    }).catch(() => { const m = el.querySelector('.msg'); if (m) m.textContent = 'This file can’t be played here.'; });
    this.ui();
  }
  get dur() { return this.data ? this.data.buffer.duration : (this.f.dur || 0); }
  bind() {
    const q = s => this.el.querySelector(s);
    q('.pbtn').onclick = () => this.toggle();
    q('.loopb').onclick = e => {
      this.loop = !this.loop; store.set('ohun.loop', this.loop);
      e.currentTarget.classList.toggle('on', this.loop);
      if (this.playing) this.play(this.pos());
    };
    q('.revb').onclick = e => {
      if (!this.data) return;
      const d = this.dur, was = this.playing, p = this.pos();
      this.rev = !this.rev;
      e.currentTarget.classList.toggle('on', this.rev);
      if (this.sel) this.sel = [d - this.sel[1], d - this.sel[0]];
      this.offset = Math.max(0, d - p);
      this.prepared = null;
      if (was) this.play(this.offset); else { this.stop(true); this.draw(); this.ui(); }
      this.prepareSoon();
    };
    if (q('.favb')) q('.favb').onclick = () => toggleFav(this.f);
    q('.projb').onclick = e => { const r = e.target.getBoundingClientRect(); projectMenu(this.f, r.left, r.bottom + 4); };
    q('.saveb').onclick = () => saveFile(this.f, this.v, this.sel);
    if (q('.cmpb')) q('.cmpb').onclick = () => toggleCompare(this.f.id);
    if (q('.rmb')) q('.rmb').onclick = () => this.opts.onRemove(this);
    if (q('.addb')) q('.addb').onclick = () => fsAdd(this.f);
    const dragOut = e => {
      if (!this.data && this.f.src.kind !== 'native' && !this.f._file) { e.preventDefault(); return; }
      startFileDrag(e, this.f, this.v, this.sel);
    };
    q('.dragb').addEventListener('dragstart', dragOut);
    this.chip.addEventListener('dragstart', dragOut);
    this.chip.addEventListener('mousedown', e => { e.stopPropagation(); if (NATIVE) this.arm(); });
    q('.dragb').addEventListener('mousedown', () => { if (NATIVE) this.arm(); });

    // click = play from here, drag across = select a part, drag an edge = adjust it, double-click = clear
    this.wave.addEventListener('mousedown', e => {
      if (!this.data || e.button !== 0) return;
      const rect = this.wave.getBoundingClientRect();
      const tAt = x => Math.max(0, Math.min(this.dur, ((x - rect.left) / rect.width) * this.dur));
      const px = t => rect.left + (t / this.dur) * rect.width;
      const t0 = tAt(e.clientX);
      let mode = 'new', anchor = t0, moved = false;
      if (this.sel) {
        if (Math.abs(e.clientX - px(this.sel[0])) < 7) { mode = 'edge'; anchor = this.sel[1]; }
        else if (Math.abs(e.clientX - px(this.sel[1])) < 7) { mode = 'edge'; anchor = this.sel[0]; }
        else if (NATIVE && t0 > this.sel[0] && t0 < this.sel[1]) { mode = 'inside'; this.arm(); }  // drag the part itself out
      }
      const move = ev => {
        if (mode === 'inside') return;
        if (!moved && Math.abs(ev.clientX - e.clientX) < 4 && mode === 'new') return;
        moved = true;
        const t = tAt(ev.clientX);
        this.sel = [Math.min(anchor, t), Math.max(anchor, t)];
        this.draw(); this.ui();
      };
      const up = ev => {
        window.removeEventListener('mousemove', move); window.removeEventListener('mouseup', up);
        if (!moved && (mode === 'new' || mode === 'inside')) {
          const t = tAt(ev.clientX);
          if (this.sel && (t < this.sel[0] || t > this.sel[1])) this.sel = null;
          this.play(t);
        } else if (this.sel && this.sel[1] - this.sel[0] < 0.02) {
          this.sel = null; this.draw(); this.ui();
        } else if (this.sel) {
          this.play(this.sel[0]);
        }
        this.prepareSoon();
        Deck.focus = this;
      };
      window.addEventListener('mousemove', move); window.addEventListener('mouseup', up);
      // a file drag out of the Mac app swallows the mouse-up: forget this gesture when it ends
      window.addEventListener('ohun-dragended', () => { window.removeEventListener('mousemove', move); window.removeEventListener('mouseup', up); }, { once: true });
    });
    this.wave.addEventListener('dblclick', () => { this.sel = null; this.draw(); this.ui(); });
  }
  // the sound as it's being heard: forwards, or a reversed copy (made once, then kept)
  get v() {
    if (!this.data) return null;
    if (!this.rev) return this.data;
    if (!this.data.r) {
      const b = this.data.buffer, len = b.length;
      const r = new AudioBuffer({ length: len, numberOfChannels: b.numberOfChannels, sampleRate: b.sampleRate });
      for (let c = 0; c < b.numberOfChannels; c++) {
        const src = b.getChannelData(c), dst = r.getChannelData(c);
        for (let i = 0; i < len; i++) dst[i] = src[len - 1 - i];
      }
      this.data.r = { buffer: r, peaks: Float32Array.from(this.data.peaks).reverse(), rev: true };
    }
    return this.data.r;
  }
  // Mac app: cut the selected part (or the reversed sound) ahead of time, so a drag can start instantly
  prepare() {
    if (!NATIVE || !this.data || this.f.fs) return null;
    const whole = !this.sel && this.rev, sel = this.sel || (this.rev ? [0, this.dur] : null);
    if (!sel) return null;
    const name = clipName(this.f, sel, this.rev, whole);
    if (this.prepared !== name) {
      post({ type: 'prepare', name, data: b64(encodeWav(this.v.buffer, sel[0], sel[1])) });
      this.prepared = name;
    }
    return name;
  }
  // Mac app: tell the app which file a drag starting now should carry
  arm() {
    if (!NATIVE || this.f.fs) return;
    if ((this.sel || this.rev) && this.data) post({ type: 'arm', clip: this.prepare() });
    else if (this.f.src.kind === 'native') post({ type: 'arm', path: this.f.src.path });
  }
  play(from) {
    if (!this.data) { this.pending = from ?? 0; this.ui(); return; }
    Deck.stopAll(this);
    this.stop(true);
    const c = actx(), b = this.v.buffer, sel = this.sel;
    let start = from ?? this.offset;
    if (start >= b.duration - 0.005) start = 0;
    if (sel && (start < sel[0] || start >= sel[1])) start = sel[0];
    const src = c.createBufferSource();
    src.buffer = b; src.connect(c.destination);
    if (this.loop) {
      src.loop = true;
      src.loopStart = sel ? sel[0] : 0; src.loopEnd = sel ? sel[1] : b.duration;
      src.start(0, start);
    } else {
      src.start(0, start, (sel ? sel[1] : b.duration) - start);
    }
    this.src = src; this.t0 = c.currentTime; this.startAt = start; this.playing = true;
    if (NATIVE) post({ type: 'log', msg: `play ctx=${c.state} rate=${c.sampleRate} buf=${b.sampleRate}/${b.numberOfChannels}ch` });
    Deck.playing = this; Deck.focus = this;
    src.onended = () => {
      if (this.src !== src) return;
      this.src = null; this.playing = false; this.offset = this.sel ? this.sel[0] : 0;
      if (Deck.playing === this) Deck.playing = null;
      this.draw(); this.ui(); renderList();
    };
    this.ui(); this.tick(); renderList();
  }
  prepareSoon() { clearTimeout(this.prepT); this.prepT = setTimeout(() => this.prepare(), 350); }
  pos() {
    if (!this.playing || !this.src) return this.offset;
    let p = this.startAt + (actx().currentTime - this.t0);
    if (this.src.loop) {
      const ls = this.src.loopStart, le = this.src.loopEnd;
      if (p > le) p = ls + ((p - ls) % (le - ls));
    }
    return Math.min(p, this.dur);
  }
  stop(silent) {
    if (this.src) {
      this.offset = this.pos();
      const s = this.src; this.src = null; s.onended = null;
      try { s.stop(); } catch {}
    }
    this.playing = false;
    if (Deck.playing === this) Deck.playing = null;
    if (!silent) { this.draw(); this.ui(); renderList(); }
  }
  toggle() {
    // still loading: a second press cancels the queued play instead of stacking another
    if (!this.data) { this.pending = this.pending == null ? (this.offset || 0) : null; this.ui(); return; }
    this.playing ? this.stop() : this.play();
  }
  // one drawing loop per deck, however many times Play is pressed
  tick() {
    if (this.raf) return;
    const step = () => {
      if (!this.playing || !this.el.isConnected) { this.raf = 0; return; }
      this.draw(); this.ui(true);
      this.raf = requestAnimationFrame(step);
    };
    this.raf = requestAnimationFrame(step);
  }
  ui(fast) {
    const q = s => this.el.querySelector(s);
    // only touch text that actually changed: rewriting a button's text every frame makes WebKit drop the click
    const set = (el, t) => { if (el && el.textContent !== t) el.textContent = t; };
    const waiting = !this.data && this.pending != null;
    set(q('.pbtn'), this.playing ? '❚❚' : '▶');
    q('.pbtn').classList.toggle('wait', waiting);
    q('.pbtn').title = waiting ? 'Loading… (press again to cancel)' : this.playing ? 'Pause (Space)' : 'Play (Space)';
    this.el.classList.toggle('playing', !!this.playing);
    const tm = q('.tm');
    if (this.sel) set(tm, `${fmt(this.sel[0], true)} → ${(this.sel[1] - this.sel[0]).toFixed(2)}s`);
    else set(tm, `${fmt(this.pos(), true)} / ${fmt(this.dur, true)}`);
    tm.title = this.sel ? `Selected part ${fmt(this.sel[0], true)} – ${fmt(this.sel[1], true)} (double-click the waveform to clear it)` : '';
    if (fast) return;
    // same label always, so the buttons never jump to a new line; the tooltip says what it carries
    set(q('.dragb'), '⠿ Drag');
    q('.dragb').title = this.sel ? 'Drag the selected part into any app' : this.rev ? 'Drag the reversed sound into any app' : 'Drag this sound into any app';
    q('.dragb').classList.toggle('part', !!(this.sel || this.rev));
    if (q('.favb')) { const on = isFav(this.f); q('.favb').textContent = on ? '★' : '☆'; q('.favb').classList.toggle('on', on); }
    if (q('.addb')) q('.addb').textContent = this.f.fs.added ? '✓ In library' : '⤓ Add to library';
    if (q('.cmpb')) {
      const on = S.compare.includes(this.f.id);
      q('.cmpb').textContent = on ? '✓ In compare' : '+ Compare';
      q('.cmpb').classList.toggle('on', on);
    }
    // the little "drag part" chip sits over the selection
    if (this.sel && this.dur && !this.f.fs) {
      const w = this.wave.clientWidth;
      const mid = ((this.sel[0] + this.sel[1]) / 2 / this.dur) * w;
      this.chip.style.left = Math.max(4, Math.min(w - 90, mid - 43)) + 'px';
      this.chip.classList.remove('hidden');
    } else this.chip.classList.add('hidden');
  }
  draw() {
    const cv = this.canvas, w = this.wave.clientWidth, h = this.wave.clientHeight;
    if (!w || !h) return;
    const dpr = window.devicePixelRatio || 1;
    if (cv.width !== Math.round(w * dpr) || cv.height !== Math.round(h * dpr)) { cv.width = Math.round(w * dpr); cv.height = Math.round(h * dpr); }
    const g = cv.getContext('2d');
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    g.clearRect(0, 0, w, h);
    if (!this.data) return;
    const css = getComputedStyle(document.documentElement);
    const cWave = css.getPropertyValue('--wave').trim(), cPlayed = css.getPropertyValue('--wave-played').trim();
    const cSel = css.getPropertyValue('--sel').trim(), cAcc = css.getPropertyValue('--accent').trim();
    const dur = this.dur, X = t => (t / dur) * w;
    if (this.sel) {
      g.fillStyle = cSel; g.fillRect(X(this.sel[0]), 0, X(this.sel[1]) - X(this.sel[0]), h);
      g.fillStyle = cAcc; g.fillRect(X(this.sel[0]) - 1, 0, 2, h); g.fillRect(X(this.sel[1]) - 1, 0, 2, h);
    }
    const pk = this.v.peaks, n = pk.length, bar = 2, gap = 1, cols = Math.floor(w / (bar + gap));
    const ph = X(this.pos()), mid = h / 2;
    for (let i = 0; i < cols; i++) {
      const a = Math.floor((i / cols) * n), b = Math.max(a + 1, Math.floor(((i + 1) / cols) * n));
      let m = 0; for (let j = a; j < b; j++) if (pk[j] > m) m = pk[j];
      const x = i * (bar + gap), bh = Math.max(1, m * (h * 0.9));
      g.fillStyle = (this.playing || this.offset > 0) && x < ph ? cPlayed : cWave;
      g.fillRect(x, mid - bh / 2, bar, bh);
    }
    if (this.playing || this.offset > 0) { g.fillStyle = cAcc; g.fillRect(ph - 1, 0, 2, h); }
  }
  destroy() {
    this.stop(true);
    this.ro.disconnect();
    Deck.all.delete(this);
    if (Deck.focus === this) Deck.focus = null;
    this.el.remove();
  }
  static stopAll(except) { for (const d of Deck.all) if (d !== except && d.playing) d.stop(); }
}
Deck.all = new Set();
Deck.playing = null;
Deck.focus = null;

/* ---------------- compare ---------------- */
function toggleCompare(id) {
  const i = S.compare.indexOf(id);
  if (i >= 0) S.compare.splice(i, 1);
  else {
    if (S.compare.length >= MAX_COMPARE) { toast(`Compare holds up to ${MAX_COMPARE} sounds`); return; }
    S.compare.push(id);
  }
  updateCompareBtn();
  renderList();
  if (dockDeck) dockDeck.ui();
  if (!$('#compareView').classList.contains('hidden')) S.compare.length ? openCompare() : closeCompare();
}
function updateCompareBtn() {
  $('#cmpN').textContent = S.compare.length;
  $('#compareBtn').disabled = S.compare.length < 1;
  updateExportBtn();
}
let cmpDecks = [];
function openCompare() {
  cmpDecks.forEach(d => d.destroy()); cmpDecks = [];
  const grid = $('#compareGrid');
  grid.innerHTML = '';
  const n = S.compare.length;
  grid.className = 'compare-grid ' + (n <= 2 ? 'n' + n : 'many');
  S.compare.forEach((id, i) => {
    const f = S.byId.get(id); if (!f) return;
    cmpDecks.push(new Deck(grid, f, { num: i + 1, onRemove: d => toggleCompare(d.f.id) }));
  });
  $('#compareTitle').textContent = `Comparing ${n} sound${n === 1 ? '' : 's'}`;
  $('#compareView').classList.remove('hidden');
  $('#dock').classList.add('hidden');
  if (dockDeck) dockDeck.stop();
}
function closeCompare() {
  if ($('#compareView').classList.contains('hidden')) return;
  cmpDecks.forEach(d => d.destroy()); cmpDecks = [];
  $('#compareView').classList.add('hidden');
  if (dockDeck) $('#dock').classList.remove('hidden');
  renderList();
}
$('#compareBtn').onclick = () => S.compare.length && openCompare();
$('#backBtn').onclick = closeCompare;
$('#clearCmp').onclick = () => { S.compare = []; updateCompareBtn(); closeCompare(); };

/* ---------------- keyboard ---------------- */
document.addEventListener('keydown', e => {
  const typing = e.target.matches('input, textarea');
  if (e.key === '/' && !typing) { e.preventDefault(); $('#q').focus(); $('#q').select(); return; }
  if (typing) return;
  const inCompare = !$('#compareView').classList.contains('hidden');
  if (e.key === 'Escape') { if (!$('#menu').classList.contains('hidden')) hideMenu(); else if (inCompare) closeCompare(); return; }
  if (e.key === ' ') {
    e.preventDefault();
    const d = (Deck.focus && Deck.all.has(Deck.focus)) ? Deck.focus : (inCompare ? cmpDecks[0] : dockDeck);
    if (d) d.toggle();
    return;
  }
  if (inCompare) {
    const n = parseInt(e.key, 10);
    if (n >= 1 && n <= cmpDecks.length) { const d = cmpDecks[n - 1]; d.playing ? d.stop() : d.play(); }
    return;
  }
  if (e.key === 'ArrowDown') { e.preventDefault(); select(Math.min(S.view.length - 1, S.cur + 1), true); }
  else if (e.key === 'ArrowUp') { e.preventDefault(); select(Math.max(0, S.cur - 1), true); }
  else if ((e.key === 'c' || e.key === 'C') && S.cur >= 0) toggleCompare(S.view[S.cur].id);
  else if ((e.key === 'f' || e.key === 'F') && S.cur >= 0) toggleFav(S.view[S.cur]);
  else if (e.key === 'Enter' && S.compare.length) openCompare();
});

/* ---------------- menu + modal ---------------- */
function showMenu(items, x, y) {
  const m = $('#menu');
  m.innerHTML = '';
  items.forEach(it => {
    if (it === '-') { m.appendChild(document.createElement('hr')); return; }
    const b = document.createElement('button');
    b.textContent = it.label;
    b.onclick = () => { hideMenu(); it.fn(); };
    m.appendChild(b);
  });
  m.classList.remove('hidden');
  const r = m.getBoundingClientRect();
  m.style.left = Math.min(x, innerWidth - r.width - 8) + 'px';
  m.style.top = Math.min(y, innerHeight - r.height - 8) + 'px';
}
function hideMenu() { $('#menu').classList.add('hidden'); }
document.addEventListener('mousedown', e => { if (!e.target.closest('#menu')) hideMenu(); });
const openFree = e => { e.preventDefault(); $('#freePanel').classList.remove('hidden'); };
$('#freeLink').onclick = openFree; $('#freeLink2').onclick = openFree; $('#freeBtn').onclick = openFree;
$('#freePanel').addEventListener('click', e => {
  if (e.target === e.currentTarget || e.target.matches('[data-close]')) $('#freePanel').classList.add('hidden');
  const a = e.target.closest('a[href^="http"]');
  if (a && NATIVE) { e.preventDefault(); post({ type: 'openURL', url: a.href }); }
});

/* ---------------- theme ---------------- */
function setTheme(t) { document.documentElement.classList.toggle('light', t === 'light'); store.set('ohun.theme', t); Deck.all.forEach(d => d.draw()); }
setTheme(store.get('ohun.theme', 'dark'));
$('#themeBtn').onclick = () => setTheme(document.documentElement.classList.contains('light') ? 'dark' : 'light');

/* ======================================================================
 * Freesound — search and preview online, "Add to library" downloads the original.
 * Each person connects THEIR OWN free Freesound account + API key, so everyone has
 * their own daily allowance and nothing depends on a shared key.
 * ====================================================================== */
const FS_CALLBACK = 'https://freesound.org/home/app_permissions/permission_granted/';
const FS_API = 'https://freesound.org/apiv2';
const FS = { cfg: store.get('ohun.fs', {}), results: [], next: null, q: '', count: null, busy: false, byFsId: new Map(), seq: 0 };
function fsReady() { return !!(FS.cfg.clientId && FS.cfg.secret); }
function fsSave() { store.set('ohun.fs', FS.cfg); }

// network: the browser fetches directly; the Mac app fetches for the page (no cross-site trouble)
const netWait = new Map(); let netSeq = 0;
function net(url, { method = 'GET', headers = {}, body = null, binary = false } = {}) {
  if (!NATIVE) {
    return fetch(url, { method, headers, body }).then(async r => ({ status: r.status, ok: r.ok, data: binary ? await r.arrayBuffer() : await r.text() }));
  }
  return new Promise(res => { const id = ++netSeq; netWait.set(id, { res, binary }); post({ type: 'net', id, url, method, headers, body }); });
}
function b64ToBuf(b) { const s = atob(b || ''); const u = new Uint8Array(s.length); for (let i = 0; i < s.length; i++) u[i] = s.charCodeAt(i); return u.buffer; }
function copyText(t) {
  if (NATIVE) post({ type: 'copy', text: t });
  else (navigator.clipboard ? navigator.clipboard.writeText(t) : Promise.reject()).catch(() => prompt('Copy this:', t));
  toast('Copied');
}
function openLink(url) { if (NATIVE) post({ type: 'openURL', url }); else window.open(url, '_blank', 'noopener'); }

function licenseOf(l = '') {
  const u = String(l).toLowerCase();
  if (u.includes('zero') || u.includes('cc0') || u.includes('creative commons 0')) return { short: 'CC0', text: 'CC0 — free to use, no credit needed' };
  if (u.includes('sampling')) return { short: 'S+', text: 'Sampling+ — credit required' };
  if (u.includes('by-nc') || u.includes('noncommercial')) return { short: 'NC', text: 'CC BY-NC — credit required, not for commercial work' };
  if (u.includes('/by/') || u.includes('attribution')) return { short: 'BY', text: 'CC BY — credit the author' };
  return { short: '?', text: String(l) };
}
function fsItem(r) {
  let f = FS.byFsId.get(r.id);
  if (f) return f;
  const lic = licenseOf(r.license);
  const ext = String(r.type || '').toLowerCase();
  const pv = r.previews || {};
  f = {
    id: nextId++, name: r.name, ext, rel: null, dur: r.duration ?? null,
    base: String(r.name).replace(/\.(wav|wave|mp3|aiff?|flac|ogg|m4a)$/i, ''),
    dir: `Freesound · ${r.username}`,
    src: { kind: 'url', url: pv['preview-hq-mp3'] || pv['preview-lq-mp3'] || pv['preview-hq-ogg'] },
    fs: { id: r.id, user: r.username, lic, url: r.url || `https://freesound.org/s/${r.id}/`, added: false },
  };
  FS.byFsId.set(r.id, f); S.byId.set(f.id, f);
  return f;
}
function fsStatus(msg) { const el = $('#fsStatus'); el.textContent = msg || ''; el.classList.toggle('hidden', !msg); }

function enterFs() {
  S.mode = 'fs'; S.folder = null; S.project = null; S.favOnly = false;
  closeCompare();
  document.body.classList.add('fs-mode');
  $('#q').placeholder = 'Search Freesound…  (free sounds online)';
  $('#q').value = FS.q;
  $('#welcome').classList.add('hidden');
  renderTree(); renderProjects(); applyFilter();
  if (!fsReady()) showFsSetup();
  else $('#q').focus();
}
function leaveFs() {
  if (S.mode !== 'fs') return;
  S.mode = 'local';
  document.body.classList.remove('fs-mode');
  hideFsSetup();
  fsStatus('');
  $('#q').placeholder = 'Search every sound…  (press / )';
  $('#q').value = S.q;
  $('#welcome').classList.toggle('hidden', S.files.length > 0);
}

async function fsSearch(q, more) {
  if (!fsReady()) { showFsSetup(); return; }
  let url;
  if (more) {
    if (!FS.next || FS.busy) return;
    url = FS.next;
  } else {
    FS.q = (q || '').trim(); FS.results = []; FS.next = null; FS.count = null;
    if (!FS.q) { fsStatus(''); applyFilter(); return; }
    url = `${FS_API}/search/text/?query=${encodeURIComponent(FS.q)}&page_size=40&sort=score&fields=id,name,username,duration,license,previews,type,url`;
  }
  const seq = more ? FS.seq : ++FS.seq;
  const u = new URL(url); u.searchParams.set('token', FS.cfg.secret);
  FS.busy = true; if (!more) applyFilter();
  try {
    const r = await net(u.toString());
    if (seq !== FS.seq) return;
    if (r.status === 401 || r.status === 403) { fsStatus('Freesound didn’t accept your API key — open Freesound settings'); return; }
    if (r.status === 429) { fsStatus('Your Freesound allowance for today is used up — try again tomorrow'); return; }
    if (!r.ok) { fsStatus(`Freesound search failed (${r.status})`); return; }
    const j = JSON.parse(r.data);
    FS.results = FS.results.concat((j.results || []).map(fsItem));
    FS.next = j.next; FS.count = j.count;
    fsStatus('');
  } catch (err) {
    console.error(err); fsStatus('Couldn’t reach Freesound — are you online?');
  } finally {
    if (seq === FS.seq) { FS.busy = false; applyFilter(!!more); }
  }
}

/* --- logging in (OAuth2, code is copied from Freesound's page and pasted into Ohùn) --- */
// PKCE (required by Freesound for keys made since November 2026): a random secret + its SHA-256 fingerprint
function sha256(bytes) {
  const K = [0x428a2f98,0x71374491,0xb5c0fbcf,0xe9b5dba5,0x3956c25b,0x59f111f1,0x923f82a4,0xab1c5ed5,0xd807aa98,0x12835b01,0x243185be,0x550c7dc3,0x72be5d74,0x80deb1fe,0x9bdc06a7,0xc19bf174,0xe49b69c1,0xefbe4786,0x0fc19dc6,0x240ca1cc,0x2de92c6f,0x4a7484aa,0x5cb0a9dc,0x76f988da,0x983e5152,0xa831c66d,0xb00327c8,0xbf597fc7,0xc6e00bf3,0xd5a79147,0x06ca6351,0x14292967,0x27b70a85,0x2e1b2138,0x4d2c6dfc,0x53380d13,0x650a7354,0x766a0abb,0x81c2c92e,0x92722c85,0xa2bfe8a1,0xa81a664b,0xc24b8b70,0xc76c51a3,0xd192e819,0xd6990624,0xf40e3585,0x106aa070,0x19a4c116,0x1e376c08,0x2748774c,0x34b0bcb5,0x391c0cb3,0x4ed8aa4a,0x5b9cca4f,0x682e6ff3,0x748f82ee,0x78a5636f,0x84c87814,0x8cc70208,0x90befffa,0xa4506ceb,0xbef9a3f7,0xc67178f2];
  const l = bytes.length, n = ((l + 9 + 63) >> 6) << 6, m = new Uint8Array(n); m.set(bytes); m[l] = 0x80;
  const dv = new DataView(m.buffer); dv.setUint32(n - 4, l * 8);
  let h = [0x6a09e667,0xbb67ae85,0x3c6ef372,0xa54ff53a,0x510e527f,0x9b05688c,0x1f83d9ab,0x5be0cd19];
  const w = new Uint32Array(64), r = (x, k) => (x >>> k) | (x << (32 - k));
  for (let o = 0; o < n; o += 64) {
    for (let i = 0; i < 16; i++) w[i] = dv.getUint32(o + i * 4);
    for (let i = 16; i < 64; i++) w[i] = (r(w[i-2],17) ^ r(w[i-2],19) ^ (w[i-2] >>> 10)) + w[i-7] + (r(w[i-15],7) ^ r(w[i-15],18) ^ (w[i-15] >>> 3)) + w[i-16];
    let [a, b, c, d, e, f, g, hh] = h;
    for (let i = 0; i < 64; i++) {
      const t1 = (hh + (r(e,6) ^ r(e,11) ^ r(e,25)) + ((e & f) ^ (~e & g)) + K[i] + w[i]) >>> 0;
      const t2 = ((r(a,2) ^ r(a,13) ^ r(a,22)) + ((a & b) ^ (a & c) ^ (b & c))) >>> 0;
      hh = g; g = f; f = e; e = (d + t1) >>> 0; d = c; c = b; b = a; a = (t1 + t2) >>> 0;
    }
    h = h.map((v, i) => (v + [a, b, c, d, e, f, g, hh][i]) >>> 0);
  }
  const out = new Uint8Array(32); h.forEach((v, i) => new DataView(out.buffer).setUint32(i * 4, v)); return out;
}
const b64url = u8 => btoa(String.fromCharCode(...u8)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
function fsNewPkce() {
  const rnd = new Uint8Array(48); crypto.getRandomValues(rnd);
  const verifier = b64url(rnd), state = b64url(crypto.getRandomValues(new Uint8Array(12)));
  FS.cfg.pkce = { verifier, state, challenge: b64url(sha256(new TextEncoder().encode(verifier))) }; fsSave();
  return FS.cfg.pkce;
}
async function fsToken(params) {
  // Freesound treats apps as public clients: no secret is sent when logging in
  const body = new URLSearchParams({ client_id: FS.cfg.clientId, ...params }).toString();
  const r = await net(`${FS_API}/oauth2/access_token/`, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body });
  if (!r.ok) throw new Error(`${r.status} ${r.data}`);
  const j = JSON.parse(r.data);
  FS.cfg.access = j.access_token; FS.cfg.refresh = j.refresh_token || FS.cfg.refresh;
  FS.cfg.expires = Date.now() + ((j.expires_in || 86400) - 120) * 1000;
  fsSave();
}
async function fsAccess() {
  if (!FS.cfg.access) return null;
  if (Date.now() > (FS.cfg.expires || 0)) {
    try { await fsToken({ grant_type: 'refresh_token', refresh_token: FS.cfg.refresh }); }
    catch { FS.cfg.access = null; fsSave(); return null; }
  }
  return FS.cfg.access;
}
async function fsWhoAmI() {
  const tok = await fsAccess(); if (!tok) return;
  try {
    const r = await net(`${FS_API}/me/`, { headers: { Authorization: 'Bearer ' + tok } });
    if (r.ok) { FS.cfg.user = JSON.parse(r.data).username; fsSave(); }
  } catch {}
}

/* --- downloading the original into the library, with a credits file --- */
function fsFileName(f) { return `${f.base.replace(/[\\/:*?"<>|]+/g, '_').slice(0, 80)}_${f.fs.id}.${f.ext || 'wav'}`; }
function fsCredit(f) { return `"${f.name}" by ${f.fs.user} — ${f.fs.url} — ${f.fs.lic.text}`; }
function fsMarkAdded(fsid) {
  const f = FS.byFsId.get(fsid); if (!f) return;
  f.fs.added = true;
  Deck.all.forEach(d => d.f === f && d.ui());
  renderList();
}
async function fsAdd(f) {
  if (f.fs.added) { toast('Already in your library — find it under Freesound in the folder list'); return; }
  const tok = await fsAccess();
  if (!tok) { toast('Log in to Freesound to download full-quality files'); showFsSetup(); return; }
  const url = `${FS_API}/sounds/${f.fs.id}/download/`, name = fsFileName(f), credit = fsCredit(f);
  if (NATIVE) { toast(`Downloading “${f.base}”…`, 4000); post({ type: 'fsDownload', fsid: f.fs.id, url, token: tok, name, credit }); return; }

  // browser: Chrome/Edge save into a folder you pick once (it then shows up in your library)
  let dir = null;
  if (window.showDirectoryPicker) {
    dir = (await idb.all()).find(h => h.name === FS.cfg.dirName && h.kind === 'directory') || null;
    try {
      if (!dir) { toast('Pick a folder for your Freesound downloads', 4000); dir = await window.showDirectoryPicker({ id: 'ohun-freesound', mode: 'readwrite' }); }
      if ((await dir.requestPermission({ mode: 'readwrite' })) !== 'granted') dir = null;
    } catch (err) { if (err.name === 'AbortError') return; dir = null; }
  }
  toast(`Downloading “${f.base}”…`, 4000);
  let blob;
  try {
    const r = await fetch(url, { headers: { Authorization: 'Bearer ' + tok } });
    if (r.status === 401) { FS.cfg.access = null; fsSave(); toast('Freesound login expired — log in again'); showFsSetup(); return; }
    if (!r.ok) { toast(`Download failed (${r.status})`); return; }
    blob = await r.blob();
  } catch { toast('Download failed — check your connection'); return; }
  if (dir) {
    const w = await (await dir.getFileHandle(name, { create: true })).createWritable(); await w.write(blob); await w.close();
    const ch = await dir.getFileHandle('Freesound credits.txt', { create: true });
    const old = await (await ch.getFile()).text();
    if (!old.includes(f.fs.url)) { const w2 = await ch.createWritable(); await w2.write(old + credit + '\n'); await w2.close(); }
    FS.cfg.dirName = dir.name; fsSave();
    idb.put(dir.name, dir);
    await addHandleRoot(dir, false);
  } else {
    const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = name; a.click();
    addLooseFiles([new File([blob], name, { type: blob.type })]);
    toast(`Saved to Downloads. Credit: ${f.fs.user} (${f.fs.lic.short})`, 4000);
  }
  fsMarkAdded(f.fs.id);
}

/* --- setup card --- */
function showFsSetup() { renderFsSetup(); $('#fsSetup').classList.remove('hidden'); }
function hideFsSetup() { $('#fsSetup').classList.add('hidden'); }
function renderFsSetup() {
  const c = FS.cfg;
  $('#fsCallback').textContent = FS_CALLBACK;
  $('#fsClientId').value = c.clientId || '';
  $('#fsSecret').value = c.secret || '';
  $('#fsKeyOk').textContent = fsReady() ? '✓ Keys saved — search works' : '';
  $('#fsLoginOk').textContent = c.access ? `✓ Logged in${c.user ? ' as ' + c.user : ''} — full-quality downloads work` : '';
  $('#fsStep4').classList.toggle('dim', !fsReady());
  $('#fsForget').classList.toggle('hidden', !fsReady());
}
$('#fsSetup').addEventListener('click', async e => {
  const a = e.target.closest('a[href^="http"]');
  if (a) { e.preventDefault(); openLink(a.href); return; }
  const id = e.target.id;
  if (id === 'fsCopy') copyText(FS_CALLBACK);
  if (id === 'fsSaveKeys') {
    const clientId = $('#fsClientId').value.trim(), secret = $('#fsSecret').value.trim();
    if (!clientId || !secret) { toast('Paste both the Client ID and the Client secret'); return; }
    $('#fsKeyOk').textContent = 'Checking…';
    try {
      const r = await net(`${FS_API}/search/text/?query=test&page_size=1&fields=id&token=${encodeURIComponent(secret)}`);
      if (!r.ok) { $('#fsKeyOk').textContent = r.status === 401 ? '✕ Freesound didn’t accept that key — copy the “Client secret / API key” column' : `✕ Freesound said ${r.status}`; return; }
    } catch { $('#fsKeyOk').textContent = '✕ Couldn’t reach Freesound — are you online?'; return; }
    FS.cfg = { clientId, secret }; fsSave(); renderFsSetup(); renderTree();
  }
  if (id === 'fsLogin') {
    if (!fsReady()) { toast('Save your keys first (step 3)'); return; }
    const pk = fsNewPkce();
    const q = new URLSearchParams({ client_id: FS.cfg.clientId, response_type: 'code', state: pk.state, code_challenge: pk.challenge, code_challenge_method: 'S256' });
    q.set('redirect_uri', FS_CALLBACK);
    openLink(`${FS_API}/oauth2/authorize/?${q}`);
  }
  if (id === 'fsConnect') {
    const code = $('#fsCode').value.trim();
    if (!code) { toast('Paste the code Freesound showed you'); return; }
    $('#fsLoginOk').textContent = 'Connecting…';
    let code2 = code; const m = code.match(/[?&]code=([^&#]+)/); if (m) code2 = decodeURIComponent(m[1]);  // pasted a whole address? take the code out of it
    try {
      await fsToken({ grant_type: 'authorization_code', code: code2, redirect_uri: FS_CALLBACK, code_verifier: (FS.cfg.pkce || {}).verifier || '' });
      await fsWhoAmI(); $('#fsCode').value = '';
    }
    catch (err) { console.error(err); $('#fsLoginOk').textContent = '✕ That code didn’t work — codes expire after 10 minutes, log in again'; return; }
    renderFsSetup();
  }
  if (id === 'fsForget') {
    if (!confirm('Disconnect Freesound from Ohùn?\n\nSounds you already downloaded stay in your library.')) return;
    FS.cfg = {}; fsSave(); FS.results = []; FS.count = null; renderFsSetup(); renderTree(); applyFilter();
  }
  if (id === 'fsDone') { hideFsSetup(); if (fsReady()) $('#q').focus(); }
});
$('#fsSettings').onclick = showFsSetup;


/* ======================================================================
 * Sharing a project: one .ohun file = the project's sounds + a list (project.json).
 * It's a plain zip inside, so it opens anywhere; Ohùn opens it as a ready project.
 * ====================================================================== */
const CRC_T = (() => { const t = new Uint32Array(256); for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; } return t; })();
function crc32(u8) { let c = 0xFFFFFFFF; for (let i = 0; i < u8.length; i++) c = CRC_T[(c ^ u8[i]) & 255] ^ (c >>> 8); return (c ^ 0xFFFFFFFF) >>> 0; }
function zipStore(entries) {
  const enc = new TextEncoder(), parts = [], central = []; let off = 0, cdSize = 0;
  for (const e of entries) {
    const nm = enc.encode(e.name), crc = crc32(e.data), sz = e.data.length;
    const h = new DataView(new ArrayBuffer(30));
    h.setUint32(0, 0x04034b50, true); h.setUint16(4, 20, true); h.setUint16(6, 0x0800, true); h.setUint16(12, 0x21, true);
    h.setUint32(14, crc, true); h.setUint32(18, sz, true); h.setUint32(22, sz, true); h.setUint16(26, nm.length, true);
    parts.push(h.buffer, nm, e.data);
    const c = new DataView(new ArrayBuffer(46));
    c.setUint32(0, 0x02014b50, true); c.setUint16(4, 20, true); c.setUint16(6, 20, true); c.setUint16(8, 0x0800, true); c.setUint16(14, 0x21, true);
    c.setUint32(16, crc, true); c.setUint32(20, sz, true); c.setUint32(24, sz, true); c.setUint16(28, nm.length, true); c.setUint32(42, off, true);
    central.push(c.buffer, nm); cdSize += 46 + nm.length;
    off += 30 + nm.length + sz;
  }
  const end = new DataView(new ArrayBuffer(22));
  end.setUint32(0, 0x06054b50, true); end.setUint16(8, entries.length, true); end.setUint16(10, entries.length, true);
  end.setUint32(12, cdSize, true); end.setUint32(16, off, true);
  return new Blob([...parts, ...central, end.buffer], { type: 'application/zip' });
}
async function unzipStored(file) {
  const buf = await file.arrayBuffer(), dv = new DataView(buf), dec = new TextDecoder();
  let e = buf.byteLength - 22;
  while (e >= 0 && dv.getUint32(e, true) !== 0x06054b50) e--;
  if (e < 0) throw new Error('not a zip');
  const n = dv.getUint16(e + 10, true); let p = dv.getUint32(e + 16, true); const out = [];
  for (let i = 0; i < n && dv.getUint32(p, true) === 0x02014b50; i++) {
    const method = dv.getUint16(p + 10, true), size = dv.getUint32(p + 20, true);
    const nlen = dv.getUint16(p + 28, true), xlen = dv.getUint16(p + 30, true), clen = dv.getUint16(p + 32, true), loff = dv.getUint32(p + 42, true);
    const name = dec.decode(new Uint8Array(buf, p + 46, nlen));
    p += 46 + nlen + xlen + clen;
    if (name.endsWith('/') || name.startsWith('__MACOSX')) continue;
    if (method !== 0) throw new Error('compressed');
    const start = loff + 30 + dv.getUint16(loff + 26, true) + dv.getUint16(loff + 28, true);
    out.push({ name, data: new Uint8Array(buf, start, size) });
  }
  return out;
}
async function exportProject(pid) {
  const p = S.projects.find(x => x.id === pid); if (!p) return;
  const byRel = new Map(S.files.map(f => [f.rel, f]));
  const files = p.items.map(r => byRel.get(r)).filter(Boolean);
  if (!files.length) { toast('This project has no sounds loaded right now'); return; }
  return exportPack(p.name, files);
}
// What the list-header Export button packs: the ticked sounds if any, otherwise everything in view
function exportTarget() {
  const picked = S.compare.map(id => S.byId.get(id)).filter(f => f && !f.fs);
  if (picked.length) return { files: picked, label: `Export ${picked.length} ticked`, name: picked.length === 1 ? picked[0].base : `${picked.length} sounds` };
  const proj = S.project && S.projects.find(x => x.id === S.project);
  const name = S.favOnly ? 'Favourites' : proj ? proj.name : S.folder ? S.folder.split('/').pop() : 'All sounds';
  return { files: S.view.filter(f => !f.fs), label: S.q ? 'Export results' : 'Export', name: S.q ? `${name} – ${S.q}` : name };
}
function updateExportBtn() {
  const b = $('#exportBtn'); if (!b) return;
  const t = exportTarget();
  b.querySelector('span').textContent = t.label;
  b.disabled = !t.files.length;
  b.title = `Pack ${t.files.length.toLocaleString()} sound${t.files.length === 1 ? '' : 's'} into one .ohun file anyone with Ohùn can open` +
    (S.compare.length ? '' : ' — tick sounds to export just those');
}
async function exportPack(packName, files) {
  if (!files.length) { toast('Nothing to export here'); return; }
  if (files.length > 300) {
    const mb = files.reduce((n, f) => n + (f.size || 0), 0) / 1048576;
    if (!confirm(`Export ${files.length.toLocaleString()} sounds${mb ? ` (about ${mb >= 1024 ? (mb / 1024).toFixed(1) + ' GB' : Math.round(mb) + ' MB'})` : ''} into one file?\n\nTip: tick the sounds you want first to export just those.`)) return;
  }
  const p = { name: packName };
  const used = new Set();
  const sounds = files.map(f => {
    let n = f.name, k = 1;
    while (used.has(n.toLowerCase())) n = `${f.base} (${++k}).${f.ext}`;
    used.add(n.toLowerCase());
    return { f, as: 'sounds/' + n };
  });
  const manifest = JSON.stringify({ format: 'ohun-project', version: 1, app: 'Ohùn', name: p.name, created: new Date().toISOString(),
    sounds: sounds.map(s => ({ file: s.as, name: s.f.name, from: s.f.rel })) }, null, 2);
  const fname = p.name.replace(/[\\/:*?"<>|]+/g, '_') + '.ohun';
  if (NATIVE) { post({ type: 'exportProject', name: fname, manifest, sounds: sounds.map(s => ({ path: s.f.src.path, as: s.as })) }); return; }
  loading(true, `Packing “${p.name}”…`);
  try {
    const entries = [{ name: 'project.json', data: new TextEncoder().encode(manifest) }];
    for (const s of sounds) entries.push({ name: s.as, data: new Uint8Array(await (await fileOf(s.f)).arrayBuffer()) });
    const a = document.createElement('a'); a.href = URL.createObjectURL(zipStore(entries)); a.download = fname; a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 60000);
    toast(`Saved ${fname} — send it to anyone with Ohùn`, 3500);
  } catch (err) { console.error(err); toast('Couldn’t pack this project'); }
  loading(false);
}
async function importOhunFile(file) {
  loading(true, 'Opening shared project…');
  try {
    const entries = await unzipStored(file);
    const mf = entries.find(e => e.name === 'project.json');
    if (!mf) throw new Error('no project.json');
    const m = JSON.parse(new TextDecoder().decode(mf.data));
    const root = `${m.name || file.name.replace(/\.ohun$/i, '')} (shared)`;
    const list = entries.filter(e => e.name.startsWith('sounds/'))
      .map(e => ({ rel: `${root}/${e.name.slice(7)}`, size: e.data.length, src: { kind: 'file', file: new File([e.data], e.name.slice(7)) } }));
    addRoot({ name: root, kind: 'files' }, list);
    finishImport(m.name || root, list.map(x => x.rel));
  } catch (err) { console.error(err); toast('That file couldn’t be opened as an Ohùn project'); }
  loading(false);
}
function finishImport(name, rels) {
  let n = name, k = 1;
  while (S.projects.some(x => x.name === n)) n = `${name} (${++k})`;
  const p = { id: 'p' + Date.now().toString(36), name: n, items: rels, shared: true };
  S.projects.push(p); saveProjects();
  leaveFs(); closeCompare();
  S.project = p.id; S.folder = null;
  renderTree(); renderProjects(); applyFilter();
  toast(`Opened “${n}” — ${rels.length} sound${rels.length === 1 ? '' : 's'}`);
}
$('#openProj').onclick = () => { if (NATIVE) post({ type: 'openProject' }); else $('#ohunInput').click(); };
$('#ohunInput').addEventListener('change', e => { [...e.target.files].forEach(importOhunFile); e.target.value = ''; });

/* ======================================================================
 * Getting sounds in
 * ====================================================================== */

/* --- browser: remember folders between visits (Chrome/Edge) --- */
const idb = {
  _db: null,
  db() {
    if (this._db) return this._db;
    return (this._db = new Promise((res, rej) => {
      const r = indexedDB.open('ohun', 1);
      r.onupgradeneeded = () => r.result.createObjectStore('roots');
      r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error);
    }));
  },
  async tx(mode, fn) {
    const db = await this.db();
    return new Promise((res, rej) => { const t = db.transaction('roots', mode); const v = fn(t.objectStore('roots')); t.oncomplete = () => res(v && v.result); t.onerror = () => rej(t.error); });
  },
  put(name, h) { return this.tx('readwrite', s => s.put(h, name)).catch(() => {}); },
  del(name) { return this.tx('readwrite', s => s.delete(name)).catch(() => {}); },
  async all() {
    try {
      const db = await this.db();
      return await new Promise((res) => {
        const out = [], t = db.transaction('roots', 'readonly'), c = t.objectStore('roots').openCursor();
        c.onsuccess = () => { const cur = c.result; if (cur) { out.push(cur.value); cur.continue(); } else res(out); };
        c.onerror = () => res([]);
      });
    } catch { return []; }
  }
};

async function scanHandle(dir, prefix, out) {
  for await (const [name, h] of dir.entries()) {
    if (name.startsWith('.')) continue;
    if (h.kind === 'directory') await scanHandle(h, prefix + '/' + name, out);
    else if (isAudio(name)) {
      out.push({ rel: prefix + '/' + name, src: { kind: 'handle', handle: h } });
      if (out.length % 250 === 0) loading(true, `Reading your sounds… ${out.length.toLocaleString()} found`);
    }
  }
}
async function addHandleRoot(h, remember) {
  loading(true, `Reading “${h.name}”…`);
  try {
    const out = []; await scanHandle(h, h.name, out);
    addRoot({ name: h.name, kind: 'handle', handle: h }, out);
    if (remember) idb.put(h.name, h);
    toast(`${out.length.toLocaleString()} sounds from “${h.name}”`);
  } catch (err) { toast('Could not read that folder'); console.error(err); }
  loading(false);
}
function readAllEntries(reader) {
  return new Promise((res, rej) => {
    const all = [];
    const next = () => reader.readEntries(b => { if (!b.length) res(all); else { all.push(...b); next(); } }, rej);
    next();
  });
}
async function scanEntry(dirEntry, prefix, out) {
  for (const k of await readAllEntries(dirEntry.createReader())) {
    if (k.name.startsWith('.')) continue;
    if (k.isDirectory) await scanEntry(k, prefix + '/' + k.name, out);
    else if (isAudio(k.name)) {
      out.push({ rel: prefix + '/' + k.name, src: { kind: 'entry', entry: k } });
      if (out.length % 250 === 0) loading(true, `Reading your sounds… ${out.length.toLocaleString()} found`);
    }
  }
}
function addLooseFiles(files) {
  const audio = files.filter(f => isAudio(f.name));
  if (!audio.length) { toast('No audio files in that drop'); return; }
  const prev = S.files.filter(f => f.src.kind === 'file' && f.rel.startsWith('Loose sounds/')).map(f => ({ rel: f.rel, src: f.src, size: f.size }));
  addRoot({ name: 'Loose sounds', kind: 'files' }, prev.concat(audio.map(file => ({ rel: 'Loose sounds/' + file.name, size: file.size, src: { kind: 'file', file } }))));
}
// <input webkitdirectory> fallback (Safari, Firefox)
$('#dirInput').addEventListener('change', e => {
  const files = [...e.target.files];
  if (!files.length) return;
  const groups = new Map();
  for (const file of files) {
    const rel = file.webkitRelativePath || file.name;
    const root = rel.split('/')[0];
    if (!groups.has(root)) groups.set(root, []);
    groups.get(root).push({ rel, size: file.size, src: { kind: 'file', file } });
  }
  for (const [name, list] of groups) addRoot({ name, kind: 'files' }, list);
  e.target.value = '';
});

async function pickFolder() {
  if (NATIVE) { post({ type: 'pick' }); return; }
  if (window.showDirectoryPicker) {
    try { const h = await window.showDirectoryPicker({ id: 'ohun', mode: 'read' }); await addHandleRoot(h, true); }
    catch (err) { if (err.name !== 'AbortError') toast('Could not open that folder'); }
  } else $('#dirInput').click();
}
$('#pick').onclick = pickFolder;
$('#addLib').onclick = pickFolder;

/* --- drag & drop a folder onto the page --- */
let dragDepth = 0;
const hasFiles = e => e.dataTransfer && [...e.dataTransfer.types].includes('Files');
window.addEventListener('dragenter', e => { if (!hasFiles(e) || SHELL_DROPS) return; dragDepth++; $('#dropOverlay').classList.remove('hidden'); $('#drop').classList.add('over'); });
window.addEventListener('dragleave', e => { if (!hasFiles(e) || SHELL_DROPS) return; if (--dragDepth <= 0) { dragDepth = 0; $('#dropOverlay').classList.add('hidden'); $('#drop').classList.remove('over'); } });
window.addEventListener('dragover', e => { if (hasFiles(e)) e.preventDefault(); });
window.addEventListener('drop', async e => {
  if (!hasFiles(e)) return;
  e.preventDefault();
  dragDepth = 0; $('#dropOverlay').classList.add('hidden'); $('#drop').classList.remove('over');
  if (WIN) { post({ type: 'dropped', paths: [...e.dataTransfer.files].map(f => window.__ohunPathOf(f)).filter(Boolean) }); return; }
  if (NATIVE) return;  // the Mac app handles drops itself
  const items = [...e.dataTransfer.items].filter(i => i.kind === 'file');
  // everything must be grabbed synchronously, before the first await
  const handleP = items.map(i => (i.getAsFileSystemHandle ? i.getAsFileSystemHandle() : null));
  const entries = items.map(i => (i.webkitGetAsEntry ? i.webkitGetAsEntry() : null));
  const plainFiles = [...e.dataTransfer.files];
  const loose = [];
  try {
    if (handleP.some(Boolean)) {
      const hs = await Promise.all(handleP.map(p => p && p.catch(() => null)));
      for (let k = 0; k < hs.length; k++) {
        const h = hs[k];
        if (h && h.kind === 'directory') await addHandleRoot(h, true);
        else if (h && h.kind === 'file') loose.push(await h.getFile());
        else if (entries[k] && entries[k].isDirectory) await addEntryRoot(entries[k]);
      }
    } else if (entries.some(Boolean)) {
      for (let k = 0; k < entries.length; k++) {
        const en = entries[k];
        if (en && en.isDirectory) await addEntryRoot(en);
        else if (plainFiles[k]) loose.push(plainFiles[k]);
      }
    } else loose.push(...plainFiles);
    const shared = loose.filter(f => /\.ohun$/i.test(f.name));
    shared.forEach(importOhunFile);
    const audio = loose.filter(f => !/\.ohun$/i.test(f.name));
    if (audio.length) addLooseFiles(audio);
  } catch (err) { console.error(err); toast('Could not read that drop'); loading(false); }
});
async function addEntryRoot(en) {
  loading(true, `Reading “${en.name}”…`);
  const out = []; await scanEntry(en, en.name, out);
  addRoot({ name: en.name, kind: 'entry' }, out);
  loading(false);
  toast(`${out.length.toLocaleString()} sounds from “${en.name}”`);
}

/* --- browser startup: offer to reopen remembered folders --- */
async function startBrowser() {
  const handles = await idb.all();
  if (!handles.length) return;
  const need = [];
  for (const h of handles) {
    let p = 'prompt';
    try { p = await h.queryPermission({ mode: 'read' }); } catch {}
    if (p === 'granted') await addHandleRoot(h, false); else need.push(h);
  }
  if (!need.length) return;
  const box = $('#reopen');
  box.innerHTML = `<button class="btn primary" id="reopenBtn">Reopen my library</button><small>${need.map(h => esc(h.name)).join(', ')}</small>`;
  box.classList.remove('hidden');
  $('#reopenBtn').onclick = async () => {
    for (const h of need) {
      try { if ((await h.requestPermission({ mode: 'read' })) === 'granted') await addHandleRoot(h, false); } catch {}
    }
    box.classList.add('hidden');
  };
  if (S.files.length) {   // some opened already: put a small reminder in the sidebar instead of the welcome screen
    toast(`Click “Reopen my library” to bring back ${need.length} folder(s)`);
  }
}

/* ======================================================================
 * Mac app bridge — the native side calls these
 * ====================================================================== */
window.Ohun = {
  nativeLibrary(roots) {
    // roots: [{name, path, files: [[relativePath, size], ...]}]
    const keep = new Set(roots.map(r => r.path));
    S.roots.filter(r => r.kind === 'native' && !keep.has(r.path)).forEach(r => dropRootData(r.id));
    for (const r of roots) {
      addRoot({ name: r.name, kind: 'native', path: r.path },
        r.files.map(([rel, size]) => ({ rel: r.name + '/' + rel, size, src: { kind: 'native', path: r.path + '/' + rel } })));
    }
    if (!roots.length) rebuild();
    loading(false);
  },
  nativeDurations(map) {
    for (const f of S.files) if (f.src.kind === 'native' && map[f.src.path] != null) f.dur = map[f.src.path];
    renderList();
    pumpDurations();
  },
  nativeLoading(on, text) { loading(on, text); },
  importedProject(name, rels) { finishImport(name, rels); },
  netDone(id, status, b64) {
    const w = netWait.get(id); if (!w) return;
    netWait.delete(id);
    const buf = b64ToBuf(b64);
    w.res({ status, ok: status >= 200 && status < 300, data: w.binary ? buf : new TextDecoder().decode(buf) });
  },
  fsDownloaded(fsid, ok, msg) {
    if (ok) { fsMarkAdded(fsid); toast(msg || 'Added to your library (folder “Freesound”)'); }
    else { toast(msg || 'Download failed'); if (/log in/i.test(msg || '')) { FS.cfg.access = null; fsSave(); } }
  },
  nativeDragHover(on) { $('#dropOverlay').classList.toggle('hidden', !on); $('#drop').classList.toggle('over', on); },
  // for testing: Ohun.addFiles([File, ...], 'Folder name')
  addFiles(files, name = 'Test sounds') {
    addRoot({ name, kind: 'files' }, files.map(file => ({ rel: name + '/' + (file.relPath || file.name), size: file.size, src: { kind: 'file', file } })));
  },
  state: S,
};

if (NATIVE) { loading(true, 'Opening your library…'); post({ type: 'ready' }); }
else startBrowser();

// Mac app: links that would open a new tab open in the default browser instead
document.addEventListener('click', e => {
  const a = e.target.closest('a[target="_blank"]');
  if (a && NATIVE && !e.defaultPrevented) { e.preventDefault(); post({ type: 'openURL', url: a.href }); }
});

// Mac app: note any moment the page stalls (helps track down freezes; shows in the app's log only)
if (NATIVE) {
  let last = performance.now(), lastAct = '';
  addEventListener('pointerdown', e => { lastAct = (e.target.className || e.target.tagName || '') + ''; }, true);
  setInterval(() => {
    const now = performance.now(), gap = now - last; last = now;
    if (gap > 300) post({ type: 'log', msg: `stall ${Math.round(gap)}ms after click on "${lastAct.slice(0, 40)}" decks=${Deck.all.size} cache=${cache.size}` });
  }, 100);
  addEventListener('error', e => post({ type: 'log', msg: 'JS error: ' + e.message + ' @' + (e.lineno || '') }));
  addEventListener('unhandledrejection', e => post({ type: 'log', msg: 'JS reject: ' + (e.reason && (e.reason.stack || e.reason.message) || e.reason) }));
}
