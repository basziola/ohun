// Ohùn — Windows app shell (Electron).
// Shows the same page as the website and the Mac app (bundled in ./web) and adds what a browser can't do:
// remember folders, read any file on disk, drag real audio files (or a selected part) into Premiere,
// After Effects, Resolve, File Explorer…, and open/save shared .ohun projects.
// It answers exactly the same messages as the Mac app (mac/main.swift), so the page doesn't care which it runs in.

const { app, BrowserWindow, protocol, net, ipcMain, dialog, shell, clipboard, Menu, nativeImage } = require('electron');
const path = require('path');
const fs = require('fs');
const fsp = fs.promises;
const zlib = require('zlib');
const { pathToFileURL } = require('url');

app.setName('Ohun');
app.setAppUserModelId('com.ilemotion.ohun');
app.commandLine.appendSwitch('autoplay-policy', 'no-user-gesture-required');
protocol.registerSchemesAsPrivileged([{ scheme: 'ohun', privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true, corsEnabled: true } }]);

if (!app.requestSingleInstanceLock()) { app.quit(); }

const WEB = path.join(__dirname, 'web');
const ICON = path.join(__dirname, 'ohun.ico');
const DRAG_ICON = path.join(__dirname, 'drag.png');
const MUSIC = () => app.getPath('music');
const CLIPS = () => ensure(path.join(MUSIC(), 'Ohun Clips'));
const PREP = () => ensure(path.join(app.getPath('userData'), 'Prepared'));
const AUDIO = new Set(['wav', 'wave', 'bwf', 'mp3', 'aif', 'aiff', 'aifc', 'flac', 'ogg', 'oga', 'opus', 'm4a', 'aac', 'caf', 'webm']);
const UA = `Ohun/${app.getVersion()} (Windows)`;

function ensure(d) { try { fs.mkdirSync(d, { recursive: true }); } catch {} return d; }
function readJSON(f, d) { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return d; } }
function writeJSON(f, v) { try { ensure(path.dirname(f)); fs.writeFileSync(f, JSON.stringify(v)); } catch (e) { console.error(e); } }
const safeName = n => path.basename(String(n || 'clip.wav')).replace(/[:<>"|?*\\/]+/g, '_');

/* ---------------- settings the page keeps (projects, theme, favourites…) ---------------- */
const STORE_FILE = () => path.join(app.getPath('userData'), 'store.json');
let store = null;
const getStore = () => (store = store || readJSON(STORE_FILE(), {}));

/* ---------------- library: the folders the user added ---------------- */
const ROOTS_FILE = () => path.join(app.getPath('userData'), 'roots.json');
const lib = {
  get roots() { return readJSON(ROOTS_FILE(), []); },
  set roots(v) { writeJSON(ROOTS_FILE(), v); },
  add(p) { const r = this.roots; if (!r.some(x => same(x, p))) { r.push(p); this.roots = r; } },
  remove(p) { this.roots = this.roots.filter(x => !same(x, p)); },
  contains(file) {
    const f = norm(file);
    return [...this.roots, CLIPS()].some(r => f.startsWith(norm(r) + path.sep));
  },
};
function norm(p) { return path.resolve(String(p || '')).toLowerCase(); }
function same(a, b) { return norm(a) === norm(b); }

async function scanRoot(root) {
  const files = [];
  async function walk(dir, rel) {
    let ents; try { ents = await fsp.readdir(dir, { withFileTypes: true }); } catch { return; }
    for (const e of ents) {
      if (e.name.startsWith('.') || e.name === 'desktop.ini') continue;
      const full = path.join(dir, e.name), r = rel ? rel + '/' + e.name : e.name;
      if (e.isDirectory()) await walk(full, r);
      else if (e.isFile() && AUDIO.has(path.extname(e.name).slice(1).toLowerCase())) {
        let size = 0; try { size = (await fsp.stat(full)).size; } catch {}
        files.push([r, size]);
      }
    }
  }
  await walk(root, '');
  return { name: path.basename(root), path: root, files };
}

/* ---------------- window ---------------- */
let win = null, pageReady = false, pendingOpen = [];
const js = code => { if (win && !win.isDestroyed()) win.webContents.executeJavaScript(code).catch(() => {}); };
const toast = msg => js(`toast(${JSON.stringify(msg)}, 3500)`);

async function sendLibrary(extra) {
  js(`Ohun.nativeLoading(true, 'Reading your sounds…')`);
  const roots = [];
  for (const r of lib.roots) {
    try { if ((await fsp.stat(r)).isDirectory()) roots.push(await scanRoot(r)); } catch {}
  }
  js(`Ohun.nativeLibrary(${JSON.stringify(roots)})` + (extra ? ';' + extra : ''));
}

function createWindow() {
  win = new BrowserWindow({
    width: 1280, height: 820, minWidth: 860, minHeight: 560, title: 'Ohùn',
    backgroundColor: '#0d0e11', icon: ICON, autoHideMenuBar: true, show: false,
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: false, nodeIntegration: false, sandbox: false, spellcheck: false },
  });
  win.once('ready-to-show', () => win.show());
  win.webContents.setWindowOpenHandler(({ url }) => { openExternal(url); return { action: 'deny' }; });
  win.webContents.on('will-navigate', (e, url) => { if (!url.startsWith('ohun://')) { e.preventDefault(); openExternal(url); } });
  win.on('page-title-updated', e => e.preventDefault());
  win.loadURL('ohun://app/index.html');
}
function openExternal(url) { if (/^https?:\/\//i.test(url)) shell.openExternal(url); }

function buildMenu() {
  Menu.setApplicationMenu(Menu.buildFromTemplate([
    { label: 'File', submenu: [
      { label: 'Add Folder…', accelerator: 'CmdOrCtrl+O', click: () => js(`document.querySelector('#addLib').click()`) },
      { label: 'Open Shared Project…', accelerator: 'CmdOrCtrl+Shift+O', click: () => js(`document.querySelector('#openProj').click()`) },
      { label: 'Open Clips Folder', click: () => shell.openPath(CLIPS()) },
      { type: 'separator' }, { role: 'quit', label: 'Exit' },
    ] },
    { label: 'Edit', submenu: [{ role: 'undo' }, { role: 'redo' }, { type: 'separator' }, { role: 'cut' }, { role: 'copy' }, { role: 'paste' }, { role: 'selectAll' },
      { type: 'separator' }, { label: 'Find', accelerator: 'CmdOrCtrl+F', click: () => js(`document.querySelector('#q').focus()`) }] },
    { label: 'View', submenu: [{ role: 'reload' }, { role: 'toggleDevTools', accelerator: 'F12' }, { type: 'separator' }, { role: 'resetZoom' }, { role: 'zoomIn' }, { role: 'zoomOut' }, { role: 'togglefullscreen' }] },
  ]));
}

/* ---------------- serve the page and the audio files (ohun://app/…) ---------------- */
function serve() {
  protocol.handle('ohun', async req => {
    const u = new URL(req.url);
    if (u.pathname === '/__file') {
      const p = u.searchParams.get('p') || '';
      if (!lib.contains(p)) return new Response('', { status: 404 });
      try { return await net.fetch(pathToFileURL(path.resolve(p)).toString()); } catch { return new Response('', { status: 404 }); }
    }
    let rel = decodeURIComponent(u.pathname); if (rel === '/' || !rel) rel = '/index.html';
    const file = path.resolve(WEB, '.' + rel);
    if (!file.startsWith(WEB + path.sep)) return new Response('', { status: 404 });
    try {
      const r = await net.fetch(pathToFileURL(file).toString());
      const type = { '.html': 'text/html', '.css': 'text/css', '.js': 'text/javascript', '.svg': 'image/svg+xml', '.png': 'image/png', '.ttf': 'font/ttf' }[path.extname(file)];
      return new Response(r.body, { status: r.status, headers: { 'Content-Type': type || 'application/octet-stream', 'Cache-Control': 'no-store' } });
    } catch { return new Response('', { status: 404 }); }
  });
}

/* ---------------- durations without decoding (WAV/AIFF headers) ---------------- */
function durationOf(p) {
  let fd;
  try {
    fd = fs.openSync(p, 'r');
    const size = fs.fstatSync(fd).size, b = Buffer.alloc(12);
    fs.readSync(fd, b, 0, 12, 0);
    const id = b.toString('ascii', 0, 4), form = b.toString('ascii', 8, 12);
    const big = id === 'FORM';
    if (!((id === 'RIFF' || id === 'RF64') && form === 'WAVE') && !(big && (form === 'AIFF' || form === 'AIFC'))) return -1;
    let off = 12, byteRate = 0, dataLen = 0, rate = 0, frames = 0;
    const h = Buffer.alloc(8), c = Buffer.alloc(26);
    for (let n = 0; off + 8 <= size && n < 64; n++) {
      fs.readSync(fd, h, 0, 8, off);
      const cid = h.toString('ascii', 0, 4), len = big ? h.readUInt32BE(4) : h.readUInt32LE(4);
      if (!big && cid === 'fmt ') { fs.readSync(fd, c, 0, 16, off + 8); byteRate = c.readUInt32LE(8); }
      else if (!big && cid === 'data') { dataLen = len === 0xFFFFFFFF ? size - off - 8 : Math.min(len, size - off - 8); if (byteRate) break; }
      else if (big && cid === 'COMM') {
        fs.readSync(fd, c, 0, 18, off + 8); frames = c.readUInt32BE(2);
        const e = c.readUInt16BE(8) & 0x7fff, m = c.readUInt32BE(10); rate = m * Math.pow(2, e - 16383 - 31);
        break;
      }
      off += 8 + len + (len & 1);
    }
    if (big) return rate > 0 ? frames / rate : -1;
    return byteRate > 0 && dataLen > 0 ? dataLen / byteRate : -1;
  } catch { return -1; } finally { if (fd !== undefined) try { fs.closeSync(fd); } catch {} }
}

/* ---------------- .ohun files (a zip of project.json + sounds/) ---------------- */
const CRC = (() => { const t = new Uint32Array(256); for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; } return t; })();
function crc32(buf) { let c = 0xFFFFFFFF; for (let i = 0; i < buf.length; i++) c = CRC[(c ^ buf[i]) & 0xFF] ^ (c >>> 8); return (c ^ 0xFFFFFFFF) >>> 0; }

// stored (uncompressed) zip, written as it goes so big projects don't need lots of memory
async function writeZip(dest, entries /* [{name, file?|data?}] */) {
  const fd = await fsp.open(dest, 'w');
  const central = []; let off = 0;
  try {
    for (const e of entries) {
      const data = e.data || await fsp.readFile(e.file);
      const name = Buffer.from(e.name, 'utf8'), crc = crc32(data);
      const lh = Buffer.alloc(30);
      lh.writeUInt32LE(0x04034b50, 0); lh.writeUInt16LE(20, 4); lh.writeUInt16LE(0x0800, 6); lh.writeUInt16LE(0, 8);
      lh.writeUInt32LE(0, 10); lh.writeUInt32LE(crc, 14); lh.writeUInt32LE(data.length, 18); lh.writeUInt32LE(data.length, 22);
      lh.writeUInt16LE(name.length, 26); lh.writeUInt16LE(0, 28);
      await fd.write(lh); await fd.write(name); await fd.write(data);
      central.push({ name, crc, size: data.length, off });
      off += 30 + name.length + data.length;
    }
    const cdStart = off;
    for (const c of central) {
      const ch = Buffer.alloc(46);
      ch.writeUInt32LE(0x02014b50, 0); ch.writeUInt16LE(20, 4); ch.writeUInt16LE(20, 6); ch.writeUInt16LE(0x0800, 8); ch.writeUInt16LE(0, 10);
      ch.writeUInt32LE(0, 12); ch.writeUInt32LE(c.crc, 16); ch.writeUInt32LE(c.size, 20); ch.writeUInt32LE(c.size, 24);
      ch.writeUInt16LE(c.name.length, 28); ch.writeUInt32LE(c.off, 42);
      await fd.write(ch); await fd.write(c.name); off += 46 + c.name.length;
    }
    const end = Buffer.alloc(22);
    end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(central.length, 8); end.writeUInt16LE(central.length, 10);
    end.writeUInt32LE(off - cdStart, 12); end.writeUInt32LE(cdStart, 16);
    await fd.write(end);
  } finally { await fd.close(); }
}
// reads stored or deflated zips (the Mac app, the web version and this app all write stored ones)
function readZip(buf) {
  let e = buf.length - 22;
  while (e >= 0 && buf.readUInt32LE(e) !== 0x06054b50) e--;
  if (e < 0) throw new Error('not a zip');
  const count = buf.readUInt16LE(e + 10); let p = buf.readUInt32LE(e + 16);
  const out = [];
  for (let i = 0; i < count; i++) {
    if (buf.readUInt32LE(p) !== 0x02014b50) break;
    const method = buf.readUInt16LE(p + 10), csize = buf.readUInt32LE(p + 20);
    const nlen = buf.readUInt16LE(p + 28), xlen = buf.readUInt16LE(p + 30), clen = buf.readUInt16LE(p + 32), lho = buf.readUInt32LE(p + 42);
    const name = buf.toString('utf8', p + 46, p + 46 + nlen);
    const ds = lho + 30 + buf.readUInt16LE(lho + 26) + buf.readUInt16LE(lho + 28);
    const raw = buf.subarray(ds, ds + csize);
    if (!name.endsWith('/')) out.push({ name, data: method === 8 ? zlib.inflateRawSync(raw) : raw });
    p += 46 + nlen + xlen + clen;
  }
  return out;
}

async function exportProject(m) {
  const r = await dialog.showSaveDialog(win, { defaultPath: path.join(app.getPath('documents'), safeName(m.name || 'Project.ohun')),
    filters: [{ name: 'Ohùn project', extensions: ['ohun'] }], title: 'Save this project as one file you can send to anyone with Ohùn' });
  if (r.canceled || !r.filePath) return;
  js(`Ohun.nativeLoading(true, 'Packing your project…')`);
  try {
    const entries = [{ name: 'project.json', data: Buffer.from(String(m.manifest || '{}'), 'utf8') }];
    for (const s of m.sounds || []) if (lib.contains(s.path) && /^sounds\/[^/\\]+$/.test(s.as)) entries.push({ name: s.as, file: path.resolve(s.path) });
    await writeZip(r.filePath, entries);
    toast(`Saved ${path.basename(r.filePath)} — send it to anyone with Ohùn`);
    shell.showItemInFolder(r.filePath);
  } catch (e) { console.error(e); toast('Couldn’t pack the project'); }
  js(`Ohun.nativeLoading(false)`);
}

// Unpacks into Music\Ohun Library\Shared\<name>, adds it to the library and opens it as a project.
async function importOhun(file) {
  js(`Ohun.nativeLoading(true, 'Opening shared project…')`);
  try {
    const entries = readZip(await fsp.readFile(file));
    const mf = entries.find(e => e.name === 'project.json'); if (!mf) throw new Error('no project.json');
    const j = JSON.parse(mf.data.toString('utf8'));
    const base = ensure(path.join(MUSIC(), 'Ohun Library', 'Shared'));
    const stem = path.basename(file).replace(/\.ohun$/i, '').replace(/[:<>"|?*]+/g, '_');
    let dest = path.join(base, stem), n = 1;
    while (fs.existsSync(dest)) dest = path.join(base, `${stem} ${++n}`);
    ensure(dest);
    for (const e of entries) {
      if (!e.name.startsWith('sounds/')) { if (e.name === 'project.json') await fsp.writeFile(path.join(dest, 'project.json'), e.data); continue; }
      const out = path.resolve(dest, safeName(e.name.slice(7)));   // sounds sit straight under the project's folder
      if (out.startsWith(dest + path.sep)) await fsp.writeFile(out, e.data);
    }
    const folder = path.basename(dest);
    const rels = (j.sounds || []).map(s => String(s.file || '')).map(f => `${folder}/${f.startsWith('sounds/') ? safeName(f.slice(7)) : f}`);
    lib.add(dest);
    await sendLibrary(`Ohun.importedProject(${JSON.stringify(String(j.name || stem))}, ${JSON.stringify(rels)})`);
  } catch (e) { console.error(e); js(`Ohun.nativeLoading(false)`); toast('That file couldn’t be opened as an Ohùn project'); }
}
function openFiles(list) {
  const files = list.filter(a => /\.ohun$/i.test(a) && fs.existsSync(a));
  if (pageReady) files.forEach(importOhun); else pendingOpen.push(...files);
}

/* ---------------- Freesound: network on the page's behalf (only freesound.org) ---------------- */
function allowedHost(s) { try { const u = new URL(s); return u.protocol === 'https:' && (u.hostname === 'freesound.org' || u.hostname.endsWith('.freesound.org')); } catch { return false; } }
async function doNet(m) {
  if (!allowedHost(m.url)) { js(`Ohun.netDone(${+m.id}, 0, '')`); return; }
  try {
    const r = await fetch(m.url, { method: m.method || 'GET', headers: { ...(m.headers || {}), 'User-Agent': UA }, body: m.body || undefined, signal: AbortSignal.timeout(30000) });
    const b = Buffer.from(await r.arrayBuffer()).toString('base64');
    js(`Ohun.netDone(${+m.id}, ${r.status}, '${b}')`);
  } catch { js(`Ohun.netDone(${+m.id}, 0, '')`); }
}
async function fsDownload(m) {
  const fsid = +m.fsid || 0;
  const done = (ok, msg) => js(`Ohun.fsDownloaded(${fsid}, ${ok}, ${JSON.stringify(msg)})`);
  if (!allowedHost(m.url) || !m.token) { done(false, 'Download failed'); return; }
  const dir = ensure(path.join(MUSIC(), 'Ohun Library', 'Freesound'));
  try {
    const r = await fetch(m.url, { headers: { Authorization: `Bearer ${m.token}`, 'User-Agent': UA }, signal: AbortSignal.timeout(120000) });
    if (r.status !== 200) {
      done(false, r.status === 401 ? 'Freesound login expired — log in again in Freesound settings' : r.status === 429 ? 'Your Freesound allowance for today is used up' : `Download failed (${r.status})`);
      return;
    }
    await fsp.writeFile(path.join(dir, safeName(m.name)), Buffer.from(await r.arrayBuffer()));
    if (m.credit) {
      const cf = path.join(dir, 'Freesound credits.txt'); let old = ''; try { old = await fsp.readFile(cf, 'utf8'); } catch {}
      if (!old.includes(m.credit)) await fsp.writeFile(cf, old + m.credit + '\r\n');
    }
    lib.add(dir); await sendLibrary();
    done(true, 'Added to your library (folder “Freesound”)');
  } catch (e) { done(false, `Download failed (${e.name === 'TimeoutError' ? 'timed out' : 'offline'})`); }
}

/* ---------------- dragging files out ---------------- */
let armed = null;   // {file} or {clip}
function resolveArmed(a) {
  if (!a) return null;
  if (a.file) return lib.contains(a.file) && fs.existsSync(a.file) ? path.resolve(a.file) : null;
  const src = path.join(PREP(), safeName(a.clip)), dst = path.join(CLIPS(), safeName(a.clip));
  if (!fs.existsSync(src)) return null;
  try { fs.copyFileSync(src, dst); return dst; } catch { return null; }   // cut parts live in Music\Ohun Clips so editing apps never lose them
}

async function saveAs(name, write) {
  const r = await dialog.showSaveDialog(win, { defaultPath: path.join(app.getPath('downloads'), safeName(name)) });
  if (r.canceled || !r.filePath) return;
  try { await write(r.filePath); } catch { toast('Couldn’t save the file'); }
}

/* ---------------- messages from the page (same as the Mac app) ---------------- */
ipcMain.on('ohun', async (e, m) => {
  if (!m || typeof m !== 'object') return;
  switch (m.type) {
    case 'ready': pageReady = true; await sendLibrary(); { const q = pendingOpen; pendingOpen = []; q.forEach(importOhun); } break;
    case 'exportProject': exportProject(m); break;
    case 'openProject': {
      const r = await dialog.showOpenDialog(win, { title: 'Open a shared Ohùn project', properties: ['openFile', 'multiSelections'], filters: [{ name: 'Ohùn project', extensions: ['ohun'] }] });
      if (!r.canceled) r.filePaths.forEach(importOhun);
      break;
    }
    case 'pick': {
      const r = await dialog.showOpenDialog(win, { title: 'Choose one or more sound folders', buttonLabel: 'Add to Ohùn', properties: ['openDirectory', 'multiSelections'] });
      if (!r.canceled && r.filePaths.length) { r.filePaths.forEach(p => lib.add(p)); sendLibrary(); }
      break;
    }
    case 'dropped': {   // folders / .ohun files dropped on the window
      const paths = (m.paths || []).filter(Boolean);
      let added = false;
      for (const p of paths) {
        try {
          if (fs.statSync(p).isDirectory()) { lib.add(p); added = true; }
          else if (/\.ohun$/i.test(p)) importOhun(p);
        } catch {}
      }
      if (added) sendLibrary();
      else if (!paths.some(p => /\.ohun$/i.test(p))) toast('Drop a folder of sounds (or a .ohun file)');
      break;
    }
    case 'removeRoot': if (m.path) lib.remove(m.path); break;
    case 'store': if (typeof m.key === 'string') { getStore()[m.key] = m.value; writeJSON(STORE_FILE(), getStore()); } break;
    case 'durations': {
      const out = {};
      for (const p of m.paths || []) if (lib.contains(p)) out[p] = durationOf(path.resolve(p));
      js(`Ohun.nativeDurations(${JSON.stringify(out)})`);
      break;
    }
    case 'arm': armed = m.path && lib.contains(m.path) ? { file: m.path } : m.clip ? { clip: m.clip } : null; break;
    case 'prepare': if (m.data) fsp.writeFile(path.join(PREP(), safeName(m.name)), Buffer.from(m.data, 'base64')).catch(() => {}); break;
    case 'save': if (m.path && lib.contains(m.path)) saveAs(m.name || path.basename(m.path), d => fsp.copyFile(path.resolve(m.path), d)); break;
    case 'saveData': if (m.data) saveAs(m.name || 'clip.wav', d => fsp.writeFile(d, Buffer.from(m.data, 'base64'))); break;
    case 'net': doNet(m); break;
    case 'fsDownload': fsDownload(m); break;
    case 'copy': if (typeof m.text === 'string') clipboard.writeText(m.text); break;
    case 'log': console.log('[page]', m.msg); break;
    case 'reveal': if (m.path) shell.showItemInFolder(path.resolve(m.path)); break;
    case 'openURL': openExternal(String(m.url || '')); break;
  }
});
// pointer events from the preload: start a real Windows file drag once the mouse moves with something armed
ipcMain.on('ohun-pointer', (e, kind) => {
  if (kind === 'down' || kind === 'up') { if (kind === 'up') armed = null; return; }
  if (kind !== 'drag' || !armed) return;
  const file = resolveArmed(armed); armed = null;
  if (!file) return;
  try { e.sender.startDrag({ file, icon: nativeImage.createFromPath(DRAG_ICON) }); } catch (err) { console.error(err); }
  js(`window.dispatchEvent(new Event('ohun-dragended'))`);
});
ipcMain.on('ohun-store-get', e => { e.returnValue = getStore(); });
ipcMain.on('ohun-platform', e => { e.returnValue = process.platform; });

// window.prompt() isn't built into Electron: a small dialog window answers it
ipcMain.on('ohun-prompt', (e, msg, def) => {
  const p = new BrowserWindow({ parent: win, modal: true, width: 420, height: 170, resizable: false, minimizable: false, maximizable: false,
    title: 'Ohùn', icon: ICON, backgroundColor: '#14161a', autoHideMenuBar: true, show: false,
    webPreferences: { nodeIntegration: true, contextIsolation: false } });
  let answered = false;
  const answer = v => { if (answered) return; answered = true; e.returnValue = v; if (!p.isDestroyed()) p.close(); };
  const id = Math.random().toString(36).slice(2);
  ipcMain.once('ohun-prompt-' + id, (_, v) => answer(v));
  p.on('closed', () => answer(null));
  const html = `<!doctype html><meta charset="utf-8"><body style="margin:0;padding:18px;background:#14161a;color:#eceef1;font:14px 'Segoe UI',sans-serif">
    <div style="margin-bottom:10px">${String(msg || '').replace(/[<&]/g, c => c === '<' ? '&lt;' : '&amp;')}</div>
    <input id=v style="width:100%;box-sizing:border-box;padding:8px 10px;border-radius:8px;border:1px solid #262a31;background:#0d0e11;color:#eceef1;font:inherit;outline-color:#5ee6a3">
    <div style="text-align:right;margin-top:14px"><button id=c style="padding:6px 14px;border-radius:999px;border:1px solid #262a31;background:none;color:#eceef1">Cancel</button>
    <button id=o style="padding:6px 14px;border-radius:999px;border:0;background:#5ee6a3;color:#06301c;font-weight:600;margin-left:6px">OK</button></div>
    <script>const {ipcRenderer}=require('electron');const v=document.getElementById('v');v.value=${JSON.stringify(String(def ?? ''))};v.select();
    const ok=()=>ipcRenderer.send('ohun-prompt-${id}',v.value), no=()=>ipcRenderer.send('ohun-prompt-${id}',null);
    document.getElementById('o').onclick=ok;document.getElementById('c').onclick=no;
    addEventListener('keydown',e=>{if(e.key==='Enter')ok();if(e.key==='Escape')no();});</script>`;
  p.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(html));
  p.once('ready-to-show', () => p.show());
});

/* ---------------- start ---------------- */
app.on('second-instance', (e, argv) => {
  if (win) { if (win.isMinimized()) win.restore(); win.focus(); }
  openFiles(argv.slice(1));
});
app.whenReady().then(() => {
  serve(); buildMenu(); createWindow();
  openFiles(process.argv.slice(1));
});
app.on('window-all-closed', () => app.quit());
