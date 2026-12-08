// Gives the page the same bridge the Mac app gives it (window.webkit.messageHandlers.ohun), so app.js runs unchanged.
const { ipcRenderer, webUtils } = require('electron');

window.webkit = { messageHandlers: { ohun: { postMessage: m => ipcRenderer.send('ohun', m) } } };
window.__OHUN_STORE__ = ipcRenderer.sendSync('ohun-store-get') || {};
window.__OHUN_WIN__ = true;
window.__ohunPathOf = f => { try { return webUtils.getPathForFile(f); } catch { return ''; } };
window.prompt = (msg, def) => ipcRenderer.sendSync('ohun-prompt', String(msg ?? ''), def ?? '');

// Native file drags: the page "arms" a file on mouse-down (Deck.arm / list rows); once the mouse moves
// a few pixels with the button held, the app starts a real Windows drag of that file.
let down = null, sent = false;
addEventListener('mousedown', e => { if (e.button === 0) { down = [e.screenX, e.screenY]; sent = false; ipcRenderer.send('ohun-pointer', 'down'); } }, true);
addEventListener('mousemove', e => {
  if (!down || sent || !(e.buttons & 1)) return;
  if (Math.hypot(e.screenX - down[0], e.screenY - down[1]) > 4) { sent = true; ipcRenderer.send('ohun-pointer', 'drag'); }
}, true);
addEventListener('mouseup', () => { down = null; ipcRenderer.send('ohun-pointer', 'up'); }, true);
