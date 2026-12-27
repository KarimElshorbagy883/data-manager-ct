(function () {
  'use strict';
  var C = window.M290Chart, E = window.M290Edit;
  var $ = function (id) { return document.getElementById(id); };
  var APP = 'M290 TDMS Editor & Simulation Workbench', VERSION = '2.6';
  var STORE_KEY = 'm290wb.chartdefaults.v1';

  var DASHES = { solid: null, dash: [7, 4], dot: [2, 3], dashdot: [7, 3, 2, 3] };
  var AXES = [{ key: 'bc', name: 'Scale A' }, { key: 'temp', name: 'Scale B' }, { key: 'press', name: 'Scale C' }, { key: 'aux', name: 'Scale D' }];
  var AXKEYS = AXES.map(function (a) { return a.key; });
  // the one small mark on every chart and export of an edited or simulated copy (no setting turns it off)
  var WM = { corrected: 'Edited', simulated: 'Simulated', overlay: 'Edited / Simulated' };
  var HAND_FIELDS = ['Operator Name', 'Cement Type', 'Slurry Classification', 'Weight Designation', 'Slurry Density'];
  var TOOLS = {
    spike: { name: 'Remove spikes', modes: ['corrected', 'simulated'] },
    median: { name: 'Median filter', modes: ['corrected', 'simulated'] },
    ma: { name: 'Moving average', modes: ['corrected', 'simulated'] },
    sg: { name: 'Savitzky-Golay filter', modes: ['corrected', 'simulated'] },
    lowpass: { name: 'Low-pass filter', modes: ['corrected', 'simulated'] },
    interp: { name: 'Interpolate across the section', modes: ['corrected', 'simulated'] },
    setpoint: { name: 'Set one point to a value', modes: ['corrected', 'simulated'] },
    setvalue: { name: 'Set the section to one value', modes: ['corrected', 'simulated'] },
    noise: { name: 'Add fluctuations', modes: ['simulated'] },
    offset: { name: 'Reshape section (offset / scale)', modes: ['simulated'] },
    timescale: { name: 'Stretch or compress time', modes: ['corrected', 'simulated'] },
    settime: { name: 'Change one sample time', modes: ['simulated'], hidden: true }
  };

  var S = {
    file: null, tdms: null, channels: [], cfg: null,
    origTime: null, monotonic: true, timeInfo: '',
    events: [], pointReadings: [], selection: null, point: -1, history: [], mouse: 'select',
    view: 'original', overlaySource: 'corrected', overlaySources: ['corrected'], overlayOrig: true, cursor: -1,
    corrected: null, scenarios: [], activeSc: null,
    flags: [], review: { flagged: false, reason: '' },
    refs: [], audit: [], exports: [], project: null, origHash: null,
    preview: null, layout: null, model: null, dataPage: 0, highlight: -1, cache: {}
  };

  // ======================= small utils =======================
  function toast(msg, err) {
    var t = $('toast'); t.textContent = msg; t.className = 'toast' + (err ? ' err' : '');
    clearTimeout(toast._t); toast._t = setTimeout(function () { t.className = 'toast hidden'; }, err ? 7000 : 3500);
  }
  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }
  function exact(v) { if (typeof v === 'number') return isNaN(v) ? 'NaN' : String(v); if (v && v.tdmsTimestamp) return v.iso; if (Array.isArray(v)) return v.join(' '); return String(v == null ? '' : v); }
  function fmtVal(v, dec) {
    if (typeof v !== 'number') return exact(v);
    if (isNaN(v)) return 'NaN (no value)'; if (!isFinite(v)) return String(v);
    return $('exact').checked ? String(v) : v.toFixed(dec == null ? 2 : dec);
  }
  function parseHms(s) {
    s = String(s).trim().toLowerCase(); if (!s) return NaN; var neg = s[0] === '-'; if (neg) s = s.slice(1);
    // also accepts "7" or "6.5" (hours), "6h", "06h:49m", "6h 49m 10s" as written in Data Manager
    if (/^\d+(\.\d+)?$/.test(s)) return (neg ? -1 : 1) * (+s) * 3600;
    var m = /^(\d+(?:\.\d+)?)\s*h\s*:?\s*(?:(\d+(?:\.\d+)?)\s*m)?\s*:?\s*(?:(\d+(?:\.\d+)?)\s*s)?$/.exec(s);
    if (m) return (neg ? -1 : 1) * ((+m[1]) * 3600 + (+(m[2] || 0)) * 60 + (+(m[3] || 0)));
    var p = s.split(':'); if (p.length < 2 || p.length > 3 || p.some(function (x) { return x === '' || isNaN(+x); })) return NaN;
    var v = (+p[0]) * 3600 + (+p[1]) * 60 + (p.length === 3 ? +p[2] : 0); return neg ? -v : v;
  }
  function hms(t, d) { return C.fmtElapsed(t, true, d == null ? 0 : d); }
  function nowIso() { return new Date().toISOString(); }
  function uid() { return Math.random().toString(36).slice(2, 10) + Date.now().toString(36).slice(-4); }
  // Downloads: inside a hosted page the browser refuses <a download>, so files go through the
  // page host's downloads capability (the viewer confirms each save). Opened as a local file,
  // the same HTML falls back to an ordinary browser download.
  var HOSTED = !!(window.claude && typeof window.claude.use === 'function'), DL = null, DLready = null;
  if (HOSTED) { try { DLready = Promise.resolve(window.claude.use('downloads')).then(function (d) { DL = d || null; return DL; }, function () { DL = null; return null; }); } catch (e) { DLready = Promise.resolve(null); } }
  var TOUCH = /Android|iPhone|iPad|iPod|Mobile/i.test(navigator.userAgent || '') || (navigator.maxTouchPoints > 1 && !window.matchMedia('(pointer:fine)').matches);
  function projExt() { return HOSTED ? '.m290proj.json' : '.m290proj'; }
  function anchorDownload(name, blob) {
    var a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = name;
    document.body.appendChild(a); a.click(); setTimeout(function () { URL.revokeObjectURL(a.href); a.remove(); }, 1500);
  }
  /* ---------- zip (no compression): the claude.ai page refuses to save a .tdms file but takes a .zip ---------- */
  var CRC = (function () { var t = new Uint32Array(256); for (var n = 0; n < 256; n++) { var c = n; for (var k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; } return t; })();
  function zipCrc(u) { var c = 0xFFFFFFFF; for (var i = 0; i < u.length; i++) c = CRC[(c ^ u[i]) & 255] ^ (c >>> 8); return (c ^ 0xFFFFFFFF) >>> 0; }
  function zipOne(name, data) {
    var nm = new TextEncoder().encode(name), crc = zipCrc(data), d = new Date();
    var dt = ((d.getFullYear() - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate(), tm = (d.getHours() << 11) | (d.getMinutes() << 5) | (d.getSeconds() >> 1);
    var out = new Uint8Array(30 + nm.length + data.length + 46 + nm.length + 22), v = new DataView(out.buffer), p = 0;
    function hdr(sig, central) {
      v.setUint32(p, sig, true); p += 4; if (central) { v.setUint16(p, 20, true); p += 2; }
      v.setUint16(p, 20, true); v.setUint16(p + 2, 0x0800, true); v.setUint16(p + 4, 0, true); v.setUint16(p + 6, tm, true); v.setUint16(p + 8, dt, true);
      v.setUint32(p + 10, crc, true); v.setUint32(p + 14, data.length, true); v.setUint32(p + 18, data.length, true); v.setUint16(p + 22, nm.length, true); v.setUint16(p + 24, 0, true); p += 26;
    }
    hdr(0x04034b50, false); out.set(nm, p); p += nm.length; out.set(data, p); p += data.length;
    var cd = p; hdr(0x02014b50, true); v.setUint16(p, 0, true); v.setUint16(p + 2, 0, true); v.setUint16(p + 4, 0, true); v.setUint32(p + 6, 0, true); v.setUint32(p + 10, 0, true); p += 14; out.set(nm, p); p += nm.length;
    var cdLen = p - cd; v.setUint32(p, 0x06054b50, true); v.setUint16(p + 4, 0, true); v.setUint16(p + 6, 0, true); v.setUint16(p + 8, 1, true); v.setUint16(p + 10, 1, true); v.setUint32(p + 12, cdLen, true); v.setUint32(p + 16, cd, true); v.setUint16(p + 20, 0, true);
    return out;
  }
  // the .tdms files inside a .zip (stored, or compressed where the browser can unpack it)
  function unzipTdms(u8) {
    var v = new DataView(u8.buffer, u8.byteOffset, u8.byteLength), eo = -1;
    for (var i = u8.length - 22; i >= Math.max(0, u8.length - 65557); i--) if (v.getUint32(i, true) === 0x06054b50) { eo = i; break; }
    if (eo < 0) return Promise.reject(new Error('This .zip file could not be read.'));
    var n = v.getUint16(eo + 10, true), p = v.getUint32(eo + 16, true), jobs = [];
    for (var k = 0; k < n; k++) {
      if (v.getUint32(p, true) !== 0x02014b50) break;
      var meth = v.getUint16(p + 10, true), csize = v.getUint32(p + 20, true), nl = v.getUint16(p + 28, true), el = v.getUint16(p + 30, true), cl = v.getUint16(p + 32, true), lo = v.getUint32(p + 42, true);
      var name = new TextDecoder().decode(u8.subarray(p + 46, p + 46 + nl)); p += 46 + nl + el + cl;
      if (!/\.tdms$/i.test(name)) continue;
      var ds = lo + 30 + v.getUint16(lo + 26, true) + v.getUint16(lo + 28, true), raw = u8.slice(ds, ds + csize), short = name.split('/').pop();
      if (meth === 0) jobs.push(Promise.resolve({ name: short, bytes: raw }));
      else if (meth === 8 && typeof DecompressionStream === 'function') jobs.push(new Response(new Blob([raw]).stream().pipeThrough(new DecompressionStream('deflate-raw'))).arrayBuffer().then(function (nm) { return function (ab) { return { name: nm, bytes: new Uint8Array(ab) }; }; }(short)));
      else jobs.push(Promise.reject(new Error('The .tdms file inside this .zip is packed in a way this browser cannot unpack. Unzip it first.')));
    }
    if (!jobs.length) return Promise.reject(new Error('There is no .tdms file inside this .zip.'));
    return Promise.all(jobs);
  }
  // a picked or dropped file as { name, bytes }: a .zip gives the .tdms inside it
  function tdmsFromFile(file) {
    return file.arrayBuffer().then(function (ab) {
      var u8 = new Uint8Array(ab);
      if (/\.zip$/i.test(file.name) || (u8[0] === 0x50 && u8[1] === 0x4b)) return unzipTdms(u8).then(function (list) { return list[0]; });
      return { name: file.name, bytes: u8 };
    });
  }
  function download(name, blob) {
    if (!HOSTED) { anchorDownload(name, blob); return Promise.resolve(true); }
    if (/\.tdms$/i.test(name)) {
      // the claude.ai page does not save .tdms files; the same file goes out inside a .zip instead
      var zname = name.replace(/\.tdms$/i, '.zip');
      return blob.arrayBuffer().then(function (ab) {
        return download(zname, new Blob([zipOne(name, new Uint8Array(ab))], { type: 'application/zip' })).then(function (ok) {
          if (ok) toast('Saved ' + zname + '. This web page can\'t save .tdms files, so ' + name + ' is inside the .zip, unchanged. Unzip it to open it in Data Manager.');
          return ok;
        });
      });
    }
    return (DLready || Promise.resolve(null)).then(function (d) {
      if (!d || typeof d.save !== 'function') { saveFallback(name, blob); return false; }
      return Promise.resolve(d.save({ filename: name, data: blob })).then(function () { return true; }, function (e) {
        var c = (e && (e.code || e.name)) || '', m = (e && e.message) || String(e);
        if (/declin|cancel/i.test(c + m)) toast('Save cancelled: ' + name, true);
        else if (/rate/i.test(c + m)) toast('Too many saves in a short time. Wait a moment and try again.', true);
        else toast('Could not save ' + name + ': ' + m, true);
        return false;
      });
    });
  }
  /* The web page only lets people signed in to Claude save through it. Otherwise: try an ordinary browser
     download, and show the file in a box with a link to press and, for a picture, the picture itself to right-click. */
  function saveFallback(name, blob) {
    try { anchorDownload(name, blob); } catch (e) { /* refused by the page */ }
    var url = URL.createObjectURL(blob), isImg = /\.png$/i.test(name);
    var bg = document.createElement('div'); bg.className = 'askbg';
    var box = document.createElement('div'); box.className = 'askbox'; box.style.maxWidth = '760px';
    var p = document.createElement('div'); p.className = 'askmsg';
    var phone = TOUCH;
    p.textContent = 'If the file did not download by itself, press "Download ' + name + '" below.' + (isImg ? (phone ? ' You can also press and hold the picture and choose "Download image".' : ' You can also right-click the picture and choose "Save image as".') : '') +
      '\n\nIf nothing downloads, this web page is not allowed to save files on this ' + (phone ? 'phone' : 'computer') + '. Saving works when you are signed in to Claude in this browser, or when you open the workbench HTML file saved on your ' + (phone ? 'phone' : 'computer') + '.';
    box.appendChild(p);
    // phones: hand the file to the phone's own share sheet (Files, Drive, WhatsApp...) where the page may use it
    try {
      var file = new File([blob], name, { type: blob.type || 'application/octet-stream' });
      if (navigator.canShare && navigator.share && navigator.canShare({ files: [file] })) {
        var sb = document.createElement('button'); sb.type = 'button'; sb.className = 'btn'; sb.style.marginLeft = '8px'; sb.textContent = 'Share or save to phone';
        sb.onclick = function () { navigator.share({ files: [file], title: name }).catch(function (e) { if (!/abort/i.test(String(e && e.name))) toast('This page is not allowed to share files: ' + (e && e.message || e), true); }); };
        setTimeout(function () { a.parentNode && a.parentNode.insertBefore(sb, a.nextSibling); }, 0);
      }
    } catch (e) { /* no share sheet here */ }
    var a = document.createElement('a'); a.href = url; a.download = name; a.target = '_blank'; a.rel = 'noopener'; a.className = 'btn primary'; a.textContent = 'Download ' + name; box.appendChild(a);
    if (isImg) { var im = document.createElement('img'); im.src = url; im.alt = name; im.style.cssText = 'display:block;max-width:100%;margin-top:10px;border:1px solid #ccc'; box.appendChild(im); }
    var row = document.createElement('div'); row.className = 'askrow';
    var bc = document.createElement('button'); bc.type = 'button'; bc.textContent = 'Close'; bc.className = 'askcancel';
    bc.onclick = function () { bg.remove(); setTimeout(function () { URL.revokeObjectURL(url); }, 60000); };
    row.appendChild(bc); box.appendChild(row); bg.appendChild(box); document.body.appendChild(bg);
  }
  // In-page dialog (hosted pages refuse confirm() and prompt()).
  function ask(msg, o) {
    o = o || {};
    return new Promise(function (res) {
      var bg = document.createElement('div'); bg.className = 'askbg';
      var box = document.createElement('div'); box.className = 'askbox'; box.setAttribute('role', 'dialog'); box.setAttribute('aria-modal', 'true');
      var p = document.createElement('div'); p.className = 'askmsg'; p.textContent = msg; box.appendChild(p);
      var inp = null; if (o.input) { inp = document.createElement('input'); inp.type = 'text'; inp.value = o.def || ''; inp.className = 'askin'; box.appendChild(inp); }
      var row = document.createElement('div'); row.className = 'askrow';
      var bc = document.createElement('button'); bc.type = 'button'; bc.textContent = o.cancel || 'Cancel'; bc.className = 'askcancel';
      var bo = document.createElement('button'); bo.type = 'button'; bo.textContent = o.ok || 'OK'; bo.className = 'primary askok';
      row.appendChild(bc); row.appendChild(bo); box.appendChild(row); bg.appendChild(box); document.body.appendChild(bg);
      function done(v) { document.removeEventListener('keydown', key, true); bg.remove(); res(v); }
      function key(e) { if (e.key === 'Escape') { e.preventDefault(); done(o.input ? null : false); } else if (e.key === 'Enter') { e.preventDefault(); done(o.input ? inp.value : true); } }
      bc.onclick = function () { done(o.input ? null : false); };
      bo.onclick = function () { done(o.input ? inp.value : true); };
      document.addEventListener('keydown', key, true);
      setTimeout(function () { (inp || bo).focus(); if (inp) inp.select(); }, 0);
    });
  }
  function safe(s) { return String(s || '').replace(/[\\/:*?"<>|]+/g, '_').replace(/\s+/g, ' ').trim(); }
  function baseName() { return safe(S.file ? S.file.name.replace(/\.tdms$/i, '').replace(/_(ORIGINAL|(EDITED|SIMULATED|COMPARISON)-TRAINING.*)$/, '') : 'm290'); }
  function prettyUnit(u) { return String(u || '').replace(/^deg\s*F$/i, '°F').replace(/^deg\s*C$/i, '°C').replace(/^PSI$/, 'psi'); }
  function testInfo() { return S.tdms ? infoOf(S.tdms) : {}; }
  /* Test information in the order the instrument software lists it. Older files keep it in a "Test Info" group;
     newer ones keep it in the file properties, with display names in the "Captions" group. */
  function splitCamel(k) { return String(k).replace(/([a-z0-9])([A-Z])/g, '$1 $2').replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2'); }
  function infoOf(td) {
    var g = td.groups.filter(function (g) { return /test\s*info/i.test(g.name); })[0];
    if (g) {
      var o = {}, rp = td.properties || {};
      Object.keys(rp).forEach(function (k) { if (k === 'name' || k === 'DataStatus') return; var v = rp[k]; o[splitCamel(k)] = v && v.tdmsTimestamp ? localStamp(v) : v; });
      if (rp.DataStatus) o = Object.assign({ 'Data Status': rp.DataStatus }, o);
      Object.keys(g.properties).forEach(function (k) { if (!o.hasOwnProperty(k)) o[k] = g.properties[k]; });
      return o;
    }
    var fp = td.properties || {}, cap = {}, cg = td.groups.filter(function (g) { return /^captions?$/i.test(g.name); })[0];
    if (cg) Object.keys(cg.properties).forEach(function (k) { if (fp.hasOwnProperty(k) && typeof cg.properties[k] === 'string') cap[k] = cg.properties[k]; });
    var out = {}, keys = Object.keys(fp).filter(function (k) { return k !== 'name'; });
    if (fp.hasOwnProperty('ProjectName')) keys = ['ProjectName'].concat(keys.filter(function (k) { return k !== 'ProjectName'; }));
    keys.forEach(function (k) { var v = fp[k]; out[cap[k] || splitCamel(k)] = v && v.tdmsTimestamp ? localStamp(v) : v; });
    return out;
  }
  /* local date and time like the instrument software shows it: M/D/YYYY HH:MM:SS.mmm */
  function localStamp(v) {
    var d = new Date(Math.floor(v.ms)), ms = Math.floor(v.fraction * 1000);
    return (d.getMonth() + 1) + '/' + d.getDate() + '/' + d.getFullYear() + ' ' + pad2(d.getHours()) + ':' + pad2(d.getMinutes()) + ':' + pad2(d.getSeconds()) + '.' + String(ms).padStart(3, '0');
  }
  function pad2(n) { return (n < 10 ? '0' : '') + n; }
  function chById(id) { for (var i = 0; i < S.channels.length; i++) if (S.channels[i].id === id) return S.channels[i]; return null; }
  function b64(u8) { var s = '', CH = 0x8000; for (var i = 0; i < u8.length; i += CH) s += String.fromCharCode.apply(null, u8.subarray(i, i + CH)); return btoa(s); }
  function unb64(s) { var b = atob(s), u = new Uint8Array(b.length); for (var i = 0; i < b.length; i++) u[i] = b.charCodeAt(i); return u; }
  function log(action, detail) { S.audit.push({ at: nowIso(), action: action, detail: detail || '' }); if (!$('tab-log').classList.contains('hidden')) renderLog(); markDirty(); }
  var dirty = false;
  function markDirty() { dirty = true; }
  window.addEventListener('beforeunload', function (e) { if (dirty && S.tdms) { e.preventDefault(); e.returnValue = ''; } });

  // ======================= defaults =======================
  function defaultCfg() {
    return {
      timeId: null, series: [],
      axes: {
        x: { min: 0, max: 3600, step: '', format: 'hhmm', label: 'Elapsed Time (hh:mm)', grid: true },
        bc: { min: 0, max: 100, step: '', decimals: '', label: 'Consistency (Bc)', grid: true, color: '', side: 'left', order: 0 },
        temp: { min: 0, max: 300, step: '', decimals: '', label: 'Temperature (°F)', grid: false, color: '', side: 'right', order: 0 },
        press: { min: 0, max: 10000, step: '', decimals: '', label: 'Pressure (psi)', grid: false, color: '', side: 'right', order: 1 },
        aux: { min: 0, max: 100, step: '', decimals: '', label: 'Extra scale', grid: false, color: '', side: 'right', order: 2 }
      },
      style: {
        showTitle: true, title: '', subtitle: '', titleSize: 16, subtitleSize: 12, tickSize: 12, labelSize: 13, legendSize: 12, bannerSize: 14,
        legend: 'top-left', readouts: false, xMinor: 1, minorGridColor: '#eef1f5', gridColor: '#dde3ea', plotBackground: '#ffffff', background: '#ffffff', axisColor: '#37474f', boldLabels: false,
        eventColor: '#6a1b9a', eventLabels: true, eventBox: true, origFoot: false, boldTicks: false, dmHeader: false, headerRows: 4, eventLines: true
      },
      eventsShown: {}, customBc: [],
      exp: { pngW: 1600, pngH: 900, pngScale: '3', pdfLayout: 'report', pdfSize: 'A4', pdfOrient: 'landscape', pdfHeader: true, pdfEvents: true, pdfSchedule: true, pdfFooter: true, csvScope: 'all', csvCols: 'all' },
      tplRanges: false
    };
  }
  var SERIES_DEFAULTS = {
    bc: { axis: 'bc', color: '#1565c0', width: 2, dash: 'solid', label: 'Consistency (Bc)', short: 'Consi', visible: true },
    slurry: { axis: 'temp', color: '#d32f2f', width: 2, dash: 'solid', label: 'Slurry Temperature (°F)', short: 'Slurr', visible: true },
    oil: { axis: 'temp', color: '#ef6c00', width: 1.5, dash: 'solid', label: 'Oil Temperature (°F)', short: 'OilTe', visible: false },
    sp: { axis: 'temp', color: '#757575', width: 1.2, dash: 'dash', label: 'Temperature Set Point (°F)', short: 'TmpSP', visible: false },
    press: { axis: 'press', color: '#2e7d32', width: 1.5, dash: 'solid', label: 'Pressure (psi)', short: 'Press', visible: false }
  };
  /* Layout read from a phone photo of the M290 software's chart screen (first match; tune with a real screenshot).
     Temperatures on the left scale, Bc on the right scale (0-150 in steps of 5), pressure drawn without a visible
     scale, readout boxes for the values at a dotted cursor, hh:mm ticks every 20 min with a 10 min minor grid. */
  var M290_SCREEN = {
    series: { oil: { axis: 'bc', color: '#e53935', width: 1.4, dash: 'solid', visible: true }, slurry: { axis: 'bc', color: '#1b8a2e', width: 1.4, dash: 'solid', visible: true },
      bc: { axis: 'temp', color: '#1f3cc4', width: 1.4, dash: 'solid', visible: true }, press: { axis: 'press', color: '#a01aa0', width: 1.2, dash: 'solid', visible: true },
      sp: { visible: false } },
    style: { showTitle: false, legend: 'none', readouts: true, xMinor: 2, gridColor: '#c9ccd1', minorGridColor: '#c9ccd1', plotBackground: '#ffffff', background: '#ffffff',
      axisColor: '#555555', tickSize: 11, labelSize: 12, legendSize: 11, boldLabels: false, eventLabels: true, eventBox: false },
    x: { step: 20, format: 'hhmm', label: '(hh:mm)', grid: true },
    left: { color: '#c62828', grid: true }, right: { step: 5, color: '#1f3cc4', grid: false, label: 'Consistency (Bc)' }, press: { hidden: true }
  };
  var PALETTE = ['#00838f', '#5d4037', '#ad1457', '#558b2f', '#283593', '#f9a825'];
  var REF_COLORS = ['#7b1fa2', '#00897b', '#6d4c41', '#3949ab', '#c0ca33', '#d81b60'];
  function newWs(kind, name) { return { id: uid(), kind: kind, name: name || '', ops: [], meta: {}, events: {}, undo: [], redo: [], created: nowIso() }; }

  // ======================= loading =======================
  function readTdms(bytes) {
    var buf = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
    return TDMS.parse(buf);
  }
  function numericChannels(tdms) {
    var out = [];
    tdms.groups.forEach(function (g) { g.channels.forEach(function (c) {
      if (c.numeric && c.length > 0) out.push({ id: c.path, group: g.name, name: c.name, data: c.data, length: c.length, props: c.properties, type: c.dataType, daqmx: c.daqmxUnscaled });
      else if (c.dataType === 'Timestamp' && c.length > 1 && c.data[0] && c.data[0].tdmsTimestamp) {
        // a clock-time channel is read as seconds from its first value, so it can be the x axis; the file keeps its own values
        var t0 = c.data[0].ms, d = new Float64Array(c.length);
        for (var i = 0; i < c.length; i++) d[i] = c.data[i] && c.data[i].tdmsTimestamp ? (c.data[i].ms - t0) / 1000 : NaN;
        out.push({ id: '__ts:' + c.path, group: g.name, name: c.name, data: d, length: c.length, props: Object.assign({ unit_string: 's' }, c.properties), type: 'Timestamp (seconds from first value)', derived: true });
      }
    }); });
    return out;
  }
  function originalHash() {
    // fingerprint of every recorded numeric value, to prove the original arrays were never changed
    var total = 0; S.channels.forEach(function (c) { total += c.data.length * 8; });
    var u = new Uint8Array(total), at = 0;
    S.channels.forEach(function (c) { u.set(new Uint8Array(c.data.buffer, c.data.byteOffset, c.data.length * 8), at); at += c.data.length * 8; });
    return window.sha256(u);
  }
  function verifyOriginal() {
    var h = originalHash(), ok = h === S.origHash;
    $('integrity').innerHTML = ok ? '<span class="ok">Original data unchanged.</span> Fingerprint of the recorded values: <span class="mono">' + h.slice(0, 16) + '…</span>, checked ' + new Date().toLocaleTimeString() + '. Source file SHA-256 <span class="mono">' + S.file.sha256.slice(0, 16) + '…</span>'
      : '<span class="bad">The recorded values no longer match the file. Reload the project.</span>';
    return ok;
  }

  function startProject(fileName, bytes, meta) {
    var tdms = readTdms(bytes), chans = numericChannels(tdms);
    // check before anything of the open project is replaced, so a file that can't be shown leaves the current one as it was
    if (!chans.length) throw new Error('The file has no measurements to plot (no channel holds numbers).');
    S.file = { name: fileName, size: bytes.length, sha256: window.sha256(bytes), bytes: bytes };
    S.tdms = tdms; S.channels = chans;
    // a file saved from an edited copy or simulation by this workbench carries its status; keep marking it
    S.fileStatus = (tdms.properties && typeof tdms.properties.DataStatus === 'string' && tdms.properties.DataStatus) || '';
    S.channels.forEach(function (c) { c.unit = unitFor(c); });
    S.origHash = originalHash();
    S.selection = null; S.point = -1; S.cursor = -1; S.history = []; S.preview = null; S.dataPage = 0; S.highlight = -1; S.cache = {};
    var info = testInfo();
    S.project = { id: uid(), client: (meta && meta.client) || info['Customer'] || '', projectId: (meta && meta.projectId) || info['Test ID'] || '', notes: (meta && meta.notes) || '', created: (meta && meta.created) || nowIso(), modified: nowIso() };
    S.corrected = newWs('corrected', 'Edited copy');
    S.scenarios = [newWs('simulated', 'Simulation 1')]; S.activeSc = S.scenarios[0].id;
    S.flags = []; S.review = { flagged: false, reason: '' }; S.refs = []; S.audit = []; S.exports = [];
    var cfg = defaultCfg(), saved = loadDefault();
    if (saved) cfg = mergeTemplate(cfg, saved);
    S.cfg = cfg;
    detectChannels(saved);
    buildEvents(); applyTime();
    if (!(saved && saved.tplRanges)) autoAll(true); else fitMissingRanges();
    fillTitle();
    // every new chart opens in the Data Manager layout unless the user saved a layout of their own as the default
    applyDataManagerLayout(true);
    S.view = 'original';
  }

  function openTdmsFile(file) {
    tdmsFromFile(file).then(function (got) {
      try {
        file = { name: got.name };
        startProject(got.name, got.bytes, { client: $('npClient').value.trim(), projectId: $('npId').value.trim() });
        log('Project created', 'Client "' + S.project.client + '", project ID "' + S.project.projectId + '"');
        log('Original file imported', file.name + ' · ' + S.file.size + ' bytes · SHA-256 ' + S.file.sha256 + ' · ' + S.origTime.length + ' samples');
        showApp();
        toast(S.fileStatus ? file.name + ' was saved from an edited copy or simulation (' + S.fileStatus + '). Its charts and exports keep that mark.' : 'Project started from ' + file.name + '. The file was only read; nothing in it was changed.', !!S.fileStatus);
      } catch (e) { console.error(e); toast('Could not read "' + file.name + '": ' + e.message, true); }
    }, function (e) { toast('Could not read "' + file.name + '": ' + e.message, true); });
  }

  function showApp() {
    $('welcome').classList.add('hidden'); $('app').classList.remove('hidden');
    ['btnPng', 'btnPdf', 'btnCsv', 'btnSaveProj', 'btnTdms'].forEach(function (id) { $(id).disabled = false; });
    updateProjInfo();
    buildUI(); renderTabs(); resize(); verifyOriginal();
    if (S.tdms.warnings.length) toast(S.tdms.warnings[0], true);
  }
  function updateProjInfo() {
    $('projInfo').textContent = [S.project.client, S.project.projectId].filter(Boolean).join(' · ') + '  |  ' + S.file.name + ' · ' + S.origTime.length + ' samples';
    $('projInfo').title = 'Source SHA-256 ' + S.file.sha256;
  }

  // ======================= channel detection =======================
  function unitFor(ch) {
    var p = ch.props || {}, u = '';
    Object.keys(p).some(function (k) { if (/^(unit_string|ni_unitdescription|unit|units)$/i.test(k) && p[k]) { u = p[k]; return true; } return false; });
    if (u) return String(u);
    var info = testInfo();
    if (/temp/i.test(ch.name)) return info['Temp. Units'] || '';
    if (/press/i.test(ch.name)) return info['Pressure Units'] || '';
    if (/^bc$/i.test(ch.name)) return 'Bc';
    return '';
  }
  function pickFrom(list, re, opts) {
    opts = opts || {};
    var c = list.filter(function (c) { return !/cal|event|profile|setting/i.test(c.group) && !(opts.exclude && opts.exclude.test(c.name)) && re.test(c.name); });
    if (opts.len) { var same = c.filter(function (x) { return x.length === opts.len; }); if (same.length) c = same; }
    c.sort(function (a, b) { return (/^data$/i.test(b.group) ? 1 : 0) - (/^data$/i.test(a.group) ? 1 : 0); });
    return c[0] || null;
  }
  function detectIn(list) {
    var t = pickFrom(list, /elapsed/i) || list.filter(function (c) { return /^time$/i.test(c.group); })[0] || pickFrom(list, /time|وقت|زمن/i, { exclude: /sp$|set|recipe/i });
    var len = t ? t.length : null;
    return {
      time: t,
      bc: pickFrom(list, /^bc$|bearden|consisten/i, { len: len }),
      slurry: pickFrom(list, /slurry\s*temp/i, { len: len }) || pickFrom(list, /temp/i, { len: len, exclude: /oil|sp$|set/i }),
      oil: pickFrom(list, /oil\s*temp/i, { len: len }),
      sp: pickFrom(list, /temp\s*sp|set\s*point|setpoint/i, { len: len }),
      press: pickFrom(list, /^press/i, { len: len })
    };
  }
  function detectChannels(saved) {
    var cfg = S.cfg, found = detectIn(S.channels);
    var st = saved && saved.timeRef ? findRef(saved.timeRef) : null;
    var wf = null;
    if (!found.time) S.channels.forEach(function (c) { if (c.props && +c.props.wf_increment > 0 && (!wf || c.length > wf.length)) wf = c; });
    cfg.timeId = st ? st.id : (found.time ? found.time.id : wf ? '__wf:' + wf.id : '__index');
    cfg.series = [];
    if (saved && saved.series && saved.series.length) {
      cfg.series = saved.series.map(function (s) {
        var c = findRef(s.ref); if (!c && s.role && found[s.role]) c = found[s.role];
        var o = Object.assign({}, s, { chId: c ? c.id : null }); delete o.ref; return o;
      }).filter(function (s) { return s.chId; });
    }
    if (!cfg.series.length) {
      ['bc', 'slurry', 'oil', 'sp', 'press'].forEach(function (role) {
        if (!found[role]) return;
        var d = SERIES_DEFAULTS[role], u = prettyUnit(found[role].unit), label = d.label;
        if (role !== 'bc' && u) label = label.replace(/\(.*\)/, '(' + u + ')');
        cfg.series.push(Object.assign({ role: role, chId: found[role].id }, d, { label: label }));
      });
      if (!cfg.series.length) {
        var tl = found.time ? found.time.length : 0, PAL = ['#d81b1b', '#1f3cc4', '#b5179e', '#6e6a4a'];
        var rest = S.channels.filter(function (c) { return (!found.time || c.id !== found.time.id) && !/cal|event|profile|setting|recipe/i.test(c.group); });
        if (tl) { var same = rest.filter(function (c) { return c.length === tl; }); if (same.length) rest = same; }
        rest.sort(function (a, b) { return b.length - a.length; });
        rest.slice(0, 4).forEach(function (c, i) {
          var u = prettyUnit(c.unit);
          cfg.series.push({ role: 'other', chId: c.id, axis: ['temp', 'bc', 'press', 'aux'][i], color: PAL[i], width: 1.5, dash: 'solid', label: c.name + (u ? ' (' + u + ')' : ''), short: c.name.slice(0, 8), visible: true });
        });
      }
    }
    if (!(saved && saved.axes)) {
      var tu = found.slurry ? prettyUnit(found.slurry.unit) : ''; if (tu) cfg.axes.temp.label = 'Temperature (' + tu + ')';
      var pu = found.press ? prettyUnit(found.press.unit) : ''; if (pu) cfg.axes.press.label = 'Pressure (' + pu + ')';
    }
  }
  function refOf(id) { var c = chById(id); return c ? { group: c.group, name: c.name } : null; }
  function findRef(ref) { if (!ref) return null; for (var i = 0; i < S.channels.length; i++) if (S.channels[i].group === ref.group && S.channels[i].name === ref.name) return S.channels[i]; return null; }

  function applyTime() {
    var id = S.cfg.timeId, maxLen = 0;
    S.channels.forEach(function (c) { maxLen = Math.max(maxLen, c.length); });
    if (id === '__index') {
      var t = new Float64Array(maxLen); for (var i = 0; i < maxLen; i++) t[i] = i;
      S.origTime = t; S.timeInfo = 'X axis is the sample number (no time channel).';
    } else if (id && id.indexOf('__wf:') === 0) {
      var c = chById(id.slice(5)), p = c.props, inc = +p.wf_increment, off = +(p.wf_start_offset || 0);
      var tw = new Float64Array(c.length); for (var k = 0; k < c.length; k++) tw[k] = off + k * inc;
      S.origTime = tw; S.timeInfo = 'X axis built from the waveform timing of ' + c.name + ' (start ' + off + ' s, step ' + inc + ' s). Use only if those properties hold the real timing.';
    } else {
      var tc = chById(id); S.origTime = tc.data;
      S.timeInfo = 'X axis is the recorded channel "' + tc.group + ' / ' + tc.name + '" (' + tc.length + ' values, seconds).';
    }
    var t2 = S.origTime, mono = true;
    for (var j = 1; j < t2.length; j++) if (!(t2[j] >= t2[j - 1])) { mono = false; break; }
    S.monotonic = mono;
    if (!mono) S.timeInfo += ' Warning: the time values do not always increase.';
    var mism = S.cfg.series.filter(function (s) { var c = chById(s.chId); return c && c.length !== t2.length; });
    if (mism.length) S.timeInfo += ' Note: ' + mism.map(function (s) { return chById(s.chId).name; }).join(', ') + ' has a different number of samples from the time channel; only overlapping samples are plotted.';
    S.cache = {};
  }

  // ======================= workspaces (edited copies) =======================
  function activeWs() {
    if (S.view === 'corrected') return S.corrected;
    if (S.view === 'simulated') return scenarioById(S.activeSc);
    return null;
  }
  function scenarioById(id) { return S.scenarios.filter(function (s) { return s.id === id; })[0] || S.scenarios[0]; }
  function originalSet() {
    var ch = {}; S.channels.forEach(function (c) { ch[c.id] = c.data; });
    return { time: S.origTime, channels: ch };
  }
  function computeWs(ws, extraOp) {
    var ops = ws ? ws.ops : [];
    if (extraOp) ops = ops.concat([extraOp]);
    var key = (ws ? ws.id : 'none') + '|' + S.cfg.timeId + '|' + JSON.stringify(ops);
    if (!extraOp && S.cache[key]) return S.cache[key];
    var r = E.applyOps(originalSet(), ops);
    var out = { time: r.time, channels: r.channels, results: r.results, edited: {} };
    Object.keys(r.channels).forEach(function (id) { out.edited[id] = true; });
    out.timeEdited = r.time !== S.origTime;
    if (!extraOp) { if (Object.keys(S.cache).length > 8) S.cache = {}; S.cache[key] = out; }
    return out;
  }
  function wsData(ws, id) { var r = computeWs(ws); return r.channels[id] || chById(id).data; }
  function shownSet() {
    // data used for the current view: original, corrected or the active scenario
    if (S.view === 'original') return { time: S.origTime, get: function (id) { return chById(id).data; }, edited: {}, timeEdited: false };
    var ws = S.view === 'overlay' ? overlayWs() : activeWs(), r = computeWs(ws);
    return { time: r.time, get: function (id) { return r.channels[id] || chById(id).data; }, edited: r.edited, timeEdited: r.timeEdited, ws: ws };
  }
  function copyWsContent(src, ws) { ws.ops = JSON.parse(JSON.stringify(src.ops)); ws.meta = JSON.parse(JSON.stringify(src.meta || {})); ws.events = JSON.parse(JSON.stringify(src.events || {})); }
  function wsById(id) { return id === 'corrected' ? S.corrected : S.scenarios.filter(function (s) { return s.id === id; })[0] || null; }
  function overlayList() { var l = (S.overlaySources || []).map(wsById).filter(Boolean); return l.length ? l : [S.corrected]; }
  function overlayWs() { return overlayList()[0]; }
  /* test information as shown for a copy: the file's fields, with this copy's typed changes and hand-entered fields */
  function infoFor(ws) {
    var base = Object.assign({}, testInfo()); if (!ws || !ws.meta) return base;
    Object.keys(ws.meta).forEach(function (k) { if (ws.meta[k] !== '' && ws.meta[k] != null) base[k] = ws.meta[k]; });
    return base;
  }
  function viewWs() { return S.view === 'overlay' ? overlayWs() : activeWs(); }
  function wsSnapshot(ws) { return JSON.stringify({ ops: ws.ops, meta: ws.meta || {}, events: ws.events || {} }); }
  function wsRestore(ws, snap) { var o = JSON.parse(snap); if (Array.isArray(o)) { ws.ops = o; return; } ws.ops = o.ops || []; ws.meta = o.meta || {}; ws.events = o.events || {}; }
  function wsChange(ws, mutate, action, detail) {
    ws.undo.push(wsSnapshot(ws)); if (ws.undo.length > 200) ws.undo.shift(); ws.redo = [];
    mutate(); S.cache = {};
    log(action, wsName(ws) + ': ' + detail);
    afterEdit();
  }
  function afterEdit() { renderOps(); renderEditTools(); redraw(); renderEvents(); renderInfo(); renderMotor(); if (!$('tab-data').classList.contains('hidden')) renderData(); }
  function undoWs() {
    var ws = activeWs(); if (!ws || !ws.undo.length) { toast('Nothing to undo.'); return; }
    ws.redo.push(wsSnapshot(ws)); wsRestore(ws, ws.undo.pop()); S.cache = {};
    log('Undo', wsName(ws)); afterEdit();
  }
  function redoWs() {
    var ws = activeWs(); if (!ws || !ws.redo.length) { toast('Nothing to redo.'); return; }
    ws.undo.push(wsSnapshot(ws)); wsRestore(ws, ws.redo.pop()); S.cache = {};
    log('Redo', wsName(ws)); afterEdit();
  }
  function wsName(ws) { return ws.kind === 'corrected' ? 'Edited copy' : '"' + ws.name + '"'; }

  // ======================= events =======================
  function buildEvents() {
    S.events = []; S.pointReadings = [];
    var ev = eventsOf(S.tdms);
    ev.bc.forEach(function (e) { S.events.push({ id: 'f' + e.value, value: e.value, valueText: trimBc(e.value) + ' Bc', time: e.time, fromFile: true, source: e.source, stored: isFinite(e.time) }); });
    ev.timed.forEach(function (r) { S.pointReadings.push(r); });
    S.tdms.groups.forEach(function (g) {
      if (!/event/i.test(g.name)) return;
      g.channels.forEach(function (c) {
        Object.keys(c.properties).forEach(function (k) {
          var v = c.properties[k], m;
          if ((m = /^\s*([\d.]+)\s*Bc\s*$/i.exec(k)) && typeof v === 'number') S.events.push({ id: 'f' + m[1], value: parseFloat(m[1]), valueText: k.trim(), time: v, fromFile: true, source: g.name + ' / ' + c.name });
          else if ((m = /^\s*(\d+)\s*h\s*:\s*(\d+)\s*m\s*$/i.exec(k)) && typeof v === 'number') S.pointReadings.push({ key: k.trim(), seconds: (+m[1]) * 3600 + (+m[2]) * 60, bc: v, source: g.name + ' / ' + c.name });
        });
      });
    });
    S.events.sort(function (a, b) { return a.value - b.value; });
    S.pointReadings.sort(function (a, b) { return a.seconds - b.seconds; });
    S.cfg.customBc.forEach(function (v) { addCustomEvent(v, true); });
    S.events.forEach(function (e) { if (e.fromFile) e.show = S.cfg.eventsShown.hasOwnProperty(e.id) ? S.cfg.eventsShown[e.id] : true; });
  }
  /* newer files: Event group data channels. "Consistency SP" holds the Bc targets and "Time" the elapsed
     seconds stored for them (same order); "Time SP" holds time targets and "Consistency" the Bc stored for them. */
  function eventsOf(td) {
    var g = td.groups.filter(function (g) { return /^events?$/i.test(g.name); })[0], out = { bc: [], timed: [] };
    if (!g) return out;
    function ch(re) { return g.channels.filter(function (c) { return re.test(c.name); })[0]; }
    var bsp = ch(/^consistency\s*sp$/i), tm = ch(/^time$/i), tsp = ch(/^time\s*sp$/i), cons = ch(/^consistency$/i);
    if (bsp && bsp.data) for (var i = 0; i < bsp.data.length; i++) {
      var v = +bsp.data[i], t = tm && tm.data && i < tm.data.length ? +tm.data[i] : NaN;
      if (isFinite(v)) out.bc.push({ value: v, time: t, source: g.name + ' / ' + bsp.name + (tm ? ' + ' + tm.name : '') });
    }
    if (tsp && tsp.data) for (var j = 0; j < tsp.data.length; j++) {
      var sec = +tsp.data[j], b = cons && cons.data && j < cons.data.length ? +cons.data[j] : NaN;
      if (isFinite(sec)) out.timed.push({ key: dmTime(sec), seconds: sec, bc: b, source: g.name + ' / ' + tsp.name + (cons ? ' + ' + cons.name : '') });
    }
    return out;
  }
  /* "06h:49m" like the instrument software's Events table */
  function dmTime(sec) { if (!isFinite(sec)) return '--h:--m'; var h = Math.floor(sec / 3600), m = Math.floor((sec - h * 3600) / 60); return pad2(h) + 'h:' + pad2(m) + 'm'; }
  function bcSeries() {
    var l = S.cfg.series.filter(function (s) { return s.chId; });
    return l.filter(function (s) { return s.role === 'bc'; })[0] || l.filter(function (s) { var c = chById(s.chId); return c && /^bc$|consisten/i.test(c.name); })[0] || l.filter(function (s) { return s.axis === 'bc'; })[0] || null;
  }
  function tempSeries() {
    var l = S.cfg.series.filter(function (s) { return s.chId; });
    return l.filter(function (s) { return s.role === 'slurry'; })[0] || l.filter(function (s) { var c = chById(s.chId); return c && /slurry/i.test(c.name); })[0] || l.filter(function (s) { var c = chById(s.chId); return c && /temp/i.test(c.name); })[0] || null;
  }
  function axisHoldsBc(key) { var b = bcSeries(); return !!(b && b.axis === key && b.visible); }
  function trimBc(v) { return String(+v.toFixed(2)); }
  function firstAtOrAbove(d, t, v) { var n = Math.min(d.length, t.length); for (var i = 0; i < n; i++) if (d[i] >= v) return i; return -1; }
  function verifyEvents() {
    var bs = bcSeries(), d = bs ? chById(bs.chId).data : null, t = S.origTime;
    S.events.forEach(function (e) {
      e.sampleIdx = d ? firstAtOrAbove(d, t, e.value) : -1; e.pointValue = null;
      if (!e.fromFile) e.time = e.sampleIdx >= 0 ? t[e.sampleIdx] : NaN;
      if (e.fromFile && d) { var k = C.nearestIndex(t, e.time, S.monotonic); e.pointValue = k >= 0 && Math.abs(t[k] - e.time) < 1e-3 ? d[k] : null; }
      else if (e.sampleIdx >= 0 && d) e.pointValue = d[e.sampleIdx];
      e.short = trimBc(e.value) + ' Bc ' + C.fmtElapsed(e.time, false);
      e.summary = isFinite(e.time) ? trimBc(e.value) + ' Bc at ' + hms(e.time) + (e.fromFile ? '' : ' (from data)') : trimBc(e.value) + ' Bc: ' + (e.fromFile ? 'no time stored in the file' : 'not reached');
    });
  }
  function addCustomEvent(v, silent) {
    if (!isFinite(v) || S.events.some(function (e) { return !e.fromFile && e.value === v; })) return;
    S.events.push({ id: 'c' + v, value: v, valueText: v + ' Bc', time: NaN, fromFile: false, show: true, source: 'computed from recorded Bc samples' });
    S.events.sort(function (a, b) { return a.value - b.value || (a.fromFile ? -1 : 1); });
    if (!silent && S.cfg.customBc.indexOf(v) < 0) S.cfg.customBc.push(v);
  }
  /* events for an edited view: times read from the edited curve, labelled; recorded times listed as recorded */
  /* Bc threshold times for an edited copy: a time typed for this copy, otherwise read from its Bc curve.
     The chart stays plain; the copy's status is in the watermark, the info panel, the exports and the log. */
  function wsEventTime(ws, set, e) {
    if (ws && ws.events && ws.events[e.id] != null && ws.events[e.id] !== '') return { time: +ws.events[e.id], typed: true, idx: -1 };
    var bs = bcSeries(); if (!bs) return { time: NaN, typed: false, idx: -1 };
    var d = set.get(bs.chId), i = firstAtOrAbove(d, set.time, e.value);
    return { time: i >= 0 ? set.time[i] : NaN, typed: false, idx: i, v: i >= 0 ? d[i] : null };
  }
  function editedEvents(set, ws) {
    var out = [];
    S.events.forEach(function (e) {
      if (!e.show) return;
      var r = wsEventTime(ws, set, e);
      out.push({ id: e.id, value: e.value, time: r.time, typed: r.typed, show: true, pointValue: r.v != null ? r.v : null, short: trimBc(e.value) + ' Bc ' + C.fmtElapsed(r.time, false),
        summary: trimBc(e.value) + ' Bc at ' + (isFinite(r.time) ? hms(r.time) : 'not reached') });
    });
    return out;
  }

  // ======================= ranges =======================
  function dataRange(axisKey) {
    var lo = Infinity, hi = -Infinity, set = S.tdms ? shownSet() : null;
    S.cfg.series.forEach(function (s) {
      if (s.axis !== axisKey || !s.visible) return;
      var arrs = [chById(s.chId).data]; if (set && S.view !== 'original') arrs.push(set.get(s.chId));
      arrs.forEach(function (d) { for (var i = 0; i < d.length; i++) { var v = d[i]; if (isFinite(v)) { if (v < lo) lo = v; if (v > hi) hi = v; } } });
    });
    return isFinite(lo) ? [lo, hi] : null;
  }
  function autoAxis(key) {
    var ax = S.cfg.axes[key], r = dataRange(key);
    if (!r) { if (axisHoldsBc(key)) { ax.min = 0; ax.max = 100; } return; }
    var lo = r[0], hi = r[1];
    if (axisHoldsBc(key)) { lo = Math.min(0, lo); if (hi <= 100) hi = 100; }
    if (key === 'press') lo = Math.min(0, lo);
    if (hi === lo) { hi = lo + 1; lo -= 1; }
    var st = +ax.step > 0 && (hi - lo) / +ax.step <= 60 ? +ax.step : C.niceStep(hi - lo, 6);
    ax.min = Math.floor(lo / st + 1e-9) * st; ax.max = Math.ceil(hi / st - 1e-9) * st; if (ax.max === ax.min) ax.max += st;
  }
  function autoX() {
    var lo = Infinity, hi = -Infinity, ts = [S.origTime];
    if (S.tdms && S.view !== 'original') ts.push(shownSet().time);
    ts.forEach(function (t) { for (var i = 0; i < t.length; i++) if (isFinite(t[i])) { if (t[i] < lo) lo = t[i]; if (t[i] > hi) hi = t[i]; } });
    if (!isFinite(lo)) { lo = 0; hi = 1; }
    var x = S.cfg.axes.x; x.min = Math.min(0, lo); x.max = hi > x.min ? hi : x.min + 1;
  }
  function autoAll(noPush) { if (!noPush) pushHistory(); autoX(); AXKEYS.forEach(autoAxis); }
  function fitMissingRanges() { autoX(); AXKEYS.forEach(function (k) { var a = S.cfg.axes[k]; if (!(isFinite(a.min) && isFinite(a.max) && a.max > a.min)) autoAxis(k); }); }
  function fillTitle() {
    var info = testInfo(), st = S.cfg.style;
    st.title = info['Project Name'] || baseName();
    var parts = [];
    if (info['Test ID']) parts.push('Test ID ' + info['Test ID']);
    if (info['Customer']) parts.push(info['Customer']);
    if (info['Rig']) parts.push('Rig ' + info['Rig']);
    if (info['Job Type']) parts.push(info['Job Type']);
    if (info['Test Date']) parts.push('Tested ' + info['Test Date'] + (info['Test Time'] ? ' ' + info['Test Time'] : ''));
    st.subtitle = parts.join(' · ');
  }

  function seriesByRole(role) { return S.cfg.series.filter(function (s) { return s.role === role; })[0]; }
  function applyM290Screen() {
    var P = M290_SCREEN, a = S.cfg.axes;
    pushHistory();
    Object.keys(P.series).forEach(function (role) { var s = seriesByRole(role); if (s) Object.assign(s, P.series[role]); });
    Object.assign(S.cfg.style, P.style, { dmHeader: false, boldTicks: false, eventLines: true });
    Object.assign(a.x, P.x);
    var tu = (tempSeries() && prettyUnit(chById(tempSeries().chId).unit)) || '°F';
    Object.assign(a.bc, P.left, { label: 'Temperature (' + tu + ')', step: '', side: 'left', order: 0 });
    Object.assign(a.temp, P.right, { hidden: false, side: 'right', order: 0 });
    Object.assign(a.press, P.press);
    var order = ['oil', 'slurry', 'bc', 'press', 'sp'];
    S.cfg.series.sort(function (x, y) { var i = order.indexOf(x.role), j = order.indexOf(y.role); return (i < 0 ? 99 : i) - (j < 0 ? 99 : j); });
    autoAxis('bc'); autoAxis('press'); a.bc.min = Math.min(0, a.bc.min);
    var bs = bcSeries(), hi = 150;
    if (bs) { var r = dataRange('temp'); if (r && r[1] > 150) hi = Math.ceil(r[1] / 10) * 10; }
    a.temp.min = 0; a.temp.max = hi; a.temp.step = hi <= 150 ? 5 : 10;
    S.cfg.exp.pdfLayout = 'm290';
    log('Chart layout', 'M290 screen layout applied (from the photo of the M290 screen)');
    buildUI(); redraw();
    toast('M290 screen layout applied. Click the chart to place the cursor for the readout boxes.');
  }
  /* Layout matched to a screenshot of the instrument's Data Manager chart:
     slurry temperature (green) outer left, pressure (red) inner left with the horizontal grid, Bc (blue) inner right,
     oil temperature (magenta) outer right; bold tick labels in each scale's colour; 15-minute time ticks; no legend,
     title, readouts or event lines; Test Information and Events/Results tables above the chart.
     The scale ranges follow a rule worked out from that one screenshot and still need checking against more files. */
  var DM = { slurry: '#108a10', press: '#ff0000', bc: '#1f3fa6', oil: '#a81fb0' };
  function dmRange(key, kind) {
    var r = dataRange(key); if (!r) return null;
    var lo, hi;
    if (kind === 'oil') { lo = Math.floor(r[0] / 10) * 10 - 10; hi = Math.ceil(r[1] / 10) * 10; }
    else if (kind === 'press') { hi = Math.ceil(r[1] / 500) * 500; lo = r[0] >= -0.05 * hi ? 0 : Math.floor(r[0] / 500) * 500; }
    else { hi = Math.ceil(r[1] / 10) * 10; lo = r[0] >= -0.05 * hi ? 0 : Math.floor(r[0] / 10) * 10; }
    if (hi <= lo) hi = lo + 10;
    return { min: lo, max: hi, step: C.niceStep(hi - lo, 22) };
  }
  /* Older files (test details in a "Test Info" group) open in Data Manager's older chart: both temperatures on the left
     on one scale (the machine's calibrated range), Bc and pressure on the right, a readout row above the plot.
     Matched to a phone video of Data Manager showing such a file. */
  var DMO = { slurry: '#d81b1b', oil: '#6e6a4a', bc: '#1f3cc4', press: '#b5179e' };
  function calTempMax() {
    var hi = -Infinity;
    S.tdms.groups.forEach(function (g) { if (!/cal/i.test(g.name) || !/oil|slurry/i.test(g.name)) return; g.channels.forEach(function (c) { if (/^set/i.test(c.name) && c.numeric) for (var i = 0; i < c.data.length; i++) if (c.data[i] > hi) hi = c.data[i]; }); });
    return isFinite(hi) && hi > 0 ? hi : null;
  }
  function applyOldDataManagerLayout(quiet) {
    var a = S.cfg.axes, plan = { slurry: ['temp', DMO.slurry, 'Slurry'], oil: ['aux', DMO.oil, 'Oil'], bc: ['bc', DMO.bc, 'Bc'], press: ['press', DMO.press, 'Press'] };
    S.cfg.series.forEach(function (s) {
      var p = plan[s.role];
      if (p) { s.axis = p[0]; s.color = p[1]; s.short = p[2]; s.width = 1.3; s.dash = 'solid'; s.visible = true; s.markers = false; }
      else if (s.role !== 'other') s.visible = false;
    });
    var tu = function (role, def) { var s = seriesByRole(role); return (s && prettyUnit(chById(s.chId).unit)) || def; };
    Object.assign(a.temp, { side: 'left', order: 0, label: 'Slurry Temp (' + tu('slurry', '°F') + ')', color: DMO.slurry, hidden: false, decimals: '' });
    Object.assign(a.aux, { side: 'left', order: 1, label: 'Oil Temp (' + tu('oil', '°F') + ')', color: DMO.oil, hidden: false, decimals: '' });
    Object.assign(a.bc, { side: 'right', order: 0, label: 'Bc (Bc)', color: DMO.bc, hidden: false, decimals: '' });
    Object.assign(a.press, { side: 'right', order: 1, label: 'Pressure (' + tu('press', 'PSI').toUpperCase() + ')', color: DMO.press, hidden: false, decimals: '' });
    // both temperatures on the machine's calibrated range (0-400 °F in the video), Bc and pressure from the data
    // the machine's temperature range (0-400 °F in the video), widened if a curve goes higher
    var tr = [dataRange('temp'), dataRange('aux')].filter(Boolean), dhi = Math.max.apply(null, tr.map(function (r) { return r[1]; }).concat([0]));
    var base = /C/.test(tu('slurry', '°F')) ? 200 : 400, tmax = Math.max(calTempMax() || 0, base, Math.ceil(dhi / 20) * 20);
    ['temp', 'aux'].forEach(function (k) { a[k].min = 0; a[k].max = tmax; a[k].step = C.niceStep(tmax, 22); });
    var br = dataRange('bc'); if (br) { a.bc.min = 0; a.bc.max = Math.max(10, Math.ceil(br[1] / 10) * 10); a.bc.step = a.bc.max / 10 <= 30 ? 10 : C.niceStep(a.bc.max, 22); }
    var pr = dataRange('press'); if (pr) { a.press.min = 0; a.press.max = Math.max(250, Math.ceil(pr[1] / 250) * 250); a.press.step = a.press.max / 250 <= 40 ? 250 : C.niceStep(a.press.max, 30); }
    var used = function (k) { return S.cfg.series.some(function (s) { return s.visible && s.axis === k; }); };
    // a file without the usual M290 channels: each of its own channels gets a scale in the same places, named after it
    var others = S.cfg.series.filter(function (s) { return s.role === 'other' && s.visible; });
    if (others.length && !S.cfg.series.some(function (s) { return s.role !== 'other' && s.visible; })) {
      AXKEYS.forEach(function (k) { if (k !== 'x') a[k].hidden = !used(k); });
      others.forEach(function (s) {
        var ax = a[s.axis], r = dataRange(s.axis); ax.label = s.label; ax.color = s.color;
        if (r) { var span = (r[1] - r[0]) || Math.abs(r[1]) || 1, st = C.niceStep(span, 10); ax.min = r[0] >= 0 && r[0] < span ? 0 : Math.floor(r[0] / st) * st; ax.max = Math.ceil(r[1] / st) * st; if (ax.max <= ax.min) ax.max = ax.min + st; ax.step = C.niceStep(ax.max - ax.min, 20); }
      });
    }
    var gk = ['temp', 'aux', 'bc', 'press'].filter(used)[0] || 'bc';
    AXKEYS.forEach(function (k) { a[k].grid = k === gk; });
    var t = S.origTime, end = t[t.length - 1];
    Object.assign(a.x, { min: 0, max: Math.ceil(end / 1800) * 1800 + 1800, step: 30, format: 'hhmm', label: 'Elapsed Time (hh:mm)', grid: true });
    Object.assign(S.cfg.style, { showTitle: false, legend: 'none', readouts: true, xMinor: 1, gridColor: '#d4d4d4', minorGridColor: '#e6e6e6', gridWidth: 1, plotBackground: '#ffffff', background: '#ffffff',
      axisColor: '#333333', tickSize: 11, labelSize: 12, legendSize: 11, boldLabels: false, boldTicks: false, eventLines: false, eventLabels: false, eventBox: false, origFoot: false, dmHeader: true, headerRows: 4 });
    var order = ['slurry', 'oil', 'bc', 'press'];
    S.cfg.series.sort(function (x, y) { var i = order.indexOf(x.role), j = order.indexOf(y.role); return (i < 0 ? 99 : i) - (j < 0 ? 99 : j); });
    S.cfg.exp.pdfLayout = 'm290';
    if (quiet) return;
    log('Chart layout', 'Data Manager layout applied (matched to the video of Data Manager)');
    buildUI(); redraw();
    toast('Data Manager layout applied.');
  }
  function applyDataManagerLayout(quiet) {
    if (!quiet) pushHistory();
    applyOldDataManagerLayout(quiet);
  }
  function applyReportLayout() {
    pushHistory();
    var keep = { title: S.cfg.style.title, subtitle: S.cfg.style.subtitle }, d = defaultCfg();
    S.cfg.series.forEach(function (s) { var def = SERIES_DEFAULTS[s.role]; if (def) { s.axis = def.axis; s.color = def.color; s.width = def.width; s.dash = def.dash; s.visible = def.visible; } });
    S.cfg.style = Object.assign(d.style, keep);
    ['x'].concat(AXKEYS).forEach(function (k) { var mn = S.cfg.axes[k].min, mx = S.cfg.axes[k].max; S.cfg.axes[k] = d.axes[k]; S.cfg.axes[k].min = mn; S.cfg.axes[k].max = mx; });
    var tu = tempSeries() ? prettyUnit(chById(tempSeries().chId).unit) : ''; if (tu) S.cfg.axes.temp.label = 'Temperature (' + tu + ')';
    S.cfg.exp.pdfLayout = 'report';
    autoAll(true); log('Chart layout', 'Report layout applied'); buildUI(); redraw();
  }

  // ======================= view history (zoom) =======================
  function snapshot() { var a = S.cfg.axes, o = {}; ['x'].concat(AXKEYS).forEach(function (k) { o[k] = [a[k].min, a[k].max]; }); return JSON.stringify(o); }
  function pushHistory() { var s = snapshot(); if (S.history[S.history.length - 1] !== s) S.history.push(s); if (S.history.length > 100) S.history.shift(); }
  function back() {
    var s = S.history.pop(); if (!s) { toast('Nothing to go back to.'); return; }
    var o = JSON.parse(s), a = S.cfg.axes; ['x'].concat(AXKEYS).forEach(function (k) { if (o[k]) { a[k].min = o[k][0]; a[k].max = o[k][1]; } });
    syncAxisInputs(); redraw();
  }

  // ======================= chart model =======================
  function baseStyle(override) {
    var st = Object.assign({ pad: 12, textColor: '#1d2430', mutedColor: '#4a5568', frameWidth: 1, gridWidth: 0.8, eventWidth: 1.2 }, S.cfg.style);
    if (override) Object.assign(st, override);
    st.xGrid = S.cfg.axes.x.grid;
    return st;
  }
  function yAx(a) { return { min: +a.min, max: +a.max, step: +a.step > 0 ? +a.step : 0, decimals: a.decimals === '' ? null : a.decimals, label: a.label, grid: a.grid, color: a.color || '', hidden: !!a.hidden, side: a.side, order: a.order }; }
  function modelAxes(a) {
    var o = { x: { min: a.x.min, max: a.x.max, step: a.x.step > 0 ? a.x.step * 60 : 0, format: a.x.format, label: a.x.label } };
    AXKEYS.forEach(function (k) { o[k] = yAx(a[k]); }); return o;
  }
  function lighten(hex, f) {
    var m = /^#([0-9a-f]{6})$/i.exec(hex); if (!m) return hex;
    var n = parseInt(m[1], 16), r = n >> 16, g = (n >> 8) & 255, b = n & 255;
    r = Math.round(r + (255 - r) * f); g = Math.round(g + (255 - g) * f); b = Math.round(b + (255 - b) * f);
    return '#' + ((1 << 24) + (r << 16) + (g << 8) + b).toString(16).slice(1);
  }
  function seriesModel(s, data, time, extra) {
    return Object.assign({ label: s.label, color: s.color, width: +s.width, dash: DASHES[s.dash] || null, axis: s.axis, data: data, time: time, markers: !!s.markers, visible: !!s.visible }, extra || {});
  }
  function buildModel(styleOverride) {
    var cfg = S.cfg, view = S.view, series = [], events, watermark = null, footnote = null;
    verifyEvents();
    var set = shownSet(), ws = viewWs();
    if (view === 'original') {
      cfg.series.forEach(function (s) { series.push(seriesModel(s, chById(s.chId).data, S.origTime)); });
      events = S.events.filter(function (e) { return e.show !== false && isFinite(e.time); });
      if (S.fileStatus) watermark = S.fileStatus;
      else if (cfg.style.origFoot) footnote = 'Original experimental data: recorded samples from ' + S.file.name + ', unedited.';
    } else if (view === 'overlay') {
      var list = overlayList(), DSH = [[6, 4], [2, 3], [8, 3, 2, 3], [10, 5]];
      if (S.overlayOrig !== false) cfg.series.forEach(function (s) { series.push(seriesModel(s, chById(s.chId).data, S.origTime, { label: s.label + ' [original]' })); });
      list.forEach(function (w, k) {
        var r = computeWs(w), g = function (id) { return r.channels[id] || chById(id).data; };
        cfg.series.forEach(function (s) { series.push(seriesModel(s, g(s.chId), r.time, { label: s.label + ' [' + w.name + ']', color: lighten(s.color, 0.12 + 0.18 * k), dash: DSH[k % DSH.length] })); });
      });
      events = editedEvents(set, ws);
      watermark = list.some(function (w) { return w.kind === 'simulated'; }) ? WM.overlay : WM.corrected;
    } else {
      cfg.series.forEach(function (s) { series.push(seriesModel(s, set.get(s.chId), set.time)); });
      events = editedEvents(set, ws);
      watermark = view === 'simulated' ? WM.simulated : WM.corrected;
    }
    // preview of an edit that has not been accepted yet
    if (S.preview && S.preview.result && (view === 'corrected' || view === 'simulated')) {
      var pv = S.preview, ps = cfg.series.filter(function (s) { return s.chId === pv.op.target; })[0];
      if (pv.op.tool === 'timescale') {
        cfg.series.forEach(function (s) { series.push(seriesModel(s, pv.result.channels[s.chId] || set.get(s.chId), pv.result.time, { label: 'Preview: ' + s.label, color: '#111111', width: 1.2, dash: [4, 3] })); });
      } else {
        if (ps) series.push({ label: 'Preview (not applied yet)', color: '#111111', width: 1.4, dash: [4, 3], axis: ps.axis, data: pv.result.channels[pv.op.target], time: pv.result.time, visible: true, noLegend: true });
      }
    }
    // references
    S.refs.forEach(function (r) {
      if (!r.show) return;
      var t = r.time.map ? Float64Array.from(r.time, function (v) { return v + (+r.offset || 0); }) : r.time;
      var bsx = bcSeries(), tsx = tempSeries();
      if (r.bc && r.showBc) series.push({ label: 'Reference ' + r.short + ': Bc', color: r.color, width: 1.1, dash: [3, 3], axis: bsx ? bsx.axis : 'bc', data: r.bc, time: t, visible: true });
      if (r.temp && r.showTemp) series.push({ label: 'Reference ' + r.short + ': temperature', color: lighten(r.color, 0.3), width: 1.1, dash: [3, 3], axis: tsx ? tsx.axis : 'temp', data: r.temp, time: t, visible: true });
    });
    var style = baseStyle(styleOverride);
    var flags = S.flags.map(function (f) { return { t0: set.time[f.i0], t1: set.time[f.i1], label: 'FLAG: ' + f.category.replace('Suspected machine issue: ', 'machine? ') }; });
    var bsm = bcSeries(), cursorT = null, readout = null;
    if (S.cursor >= 0 && S.cursor < set.time.length) cursorT = set.time[S.cursor];
    if (cfg.style.readouts) {
      readout = [{ label: 'Time', value: cursorT != null ? C.fmtElapsed(cursorT, false) : '--:--', color: '#111111' }];
      cfg.series.forEach(function (s) {
        if (!s.visible) return; var d = set.get(s.chId), v = S.cursor >= 0 && S.cursor < d.length ? d[S.cursor] : NaN;
        readout.push({ label: s.short || chById(s.chId).name.slice(0, 5), value: isFinite(v) ? v.toFixed(1) : '--', color: s.color });
      });
    }
    return {
      bcAxis: bsm ? bsm.axis : 'bc', cursor: cursorT, readout: readout,
      time: set.time, monotonic: S.monotonic, series: series,
      axes: modelAxes(cfg.axes),
      events: events.filter(function (e) { return isFinite(e.time); }), style: style, selection: S.selection,
      watermark: watermark, flags: flags, footnote: footnote, header: cfg.style.dmHeader && styleOverride ? dmHeader(ws, set) : null,
      review: S.review.flagged ? 'FLAGGED FOR TECHNICAL REVIEW' + (S.review.reason ? ': ' + S.review.reason : '') : null
    };
  }
  /* the two tables above the chart in the instrument software's layout */
  function dmRows(ws, set) {
    var rows = [];
    S.pointReadings.forEach(function (r) { rows.push([r.key, isFinite(r.bc) ? (+r.bc).toFixed(2) + ' Bc' : '']); });
    S.events.filter(function (e) { return e.fromFile || e.show; }).forEach(function (e) {
      var t = e.time;
      if (ws) t = wsEventTime(ws, set, e).time;
      rows.push([(+e.value).toFixed(2) + ' Bc', isFinite(t) ? dmTime(t) : (e.fromFile && !ws ? 'not stored' : 'not reached')]);
    });
    return rows;
  }
  function dmHeader(ws, set) {
    var info = infoFor(ws), rows = Object.keys(info).map(function (k) { return [k, exact(info[k])]; });
    return { rows: Math.max(1, +S.cfg.style.headerRows || 4), tables: [
      { cols: ['Test Information Fields', 'Test Information Values'], rows: rows },
      { cols: ['Events', 'Results'], rows: dmRows(ws, set) }] };
  }

  /* the same two tables on screen, above the chart: every field in the file, scrollable, click a value to change it */
  function dmHeadRows() {
    var ws = viewWs(), set = ws ? shownSet() : null, file = testInfo(), info = infoFor(ws), meta = (ws && ws.meta) || {};
    var info_rows = Object.keys(info).map(function (k) { return { k: k, v: exact(info[k]), changed: meta[k] != null && meta[k] !== '', file: file.hasOwnProperty(k) ? exact(file[k]) : null }; });
    var ev = [];
    S.events.forEach(function (e) {
      var t = e.time, note = '';
      if (ws) { var r = wsEventTime(ws, set, e); t = r.time; }
      else if (!isFinite(t)) { var bs = bcSeries(), i = bs ? firstAtOrAbove(chById(bs.chId).data, S.origTime, e.value) : -1; if (i >= 0) { t = S.origTime[i]; note = 'not stored in the file; read from the recorded Bc curve'; } }
      ev.push({ id: e.id, k: (+e.value).toFixed(2) + ' Bc', v: isFinite(t) ? dmTime(t) : 'not reached', note: note, typed: !!(ws && ws.events && ws.events[e.id] != null) });
    });
    S.pointReadings.forEach(function (r) { ev.push({ id: null, k: r.key, v: isFinite(r.bc) ? (+r.bc).toFixed(2) + ' Bc' : '' }); });
    return { info: info_rows, ev: ev, edit: S.view !== 'overlay' };
  }
  function renderDmHead() {
    var box = $('dmHead'); if (!box) return;
    var on = !!(S.tdms && S.cfg.style.dmHeader); box.classList.toggle('hidden', !on); if (!on) return;
    if (box.contains(document.activeElement) && document.activeElement.tagName === 'INPUT') return;
    var d = dmHeadRows(), rows = Math.max(1, +S.cfg.style.headerRows || 4), sig = JSON.stringify([d, rows, S.view]);
    if (box.getAttribute('data-sig') === sig) return;
    box.setAttribute('data-sig', sig);
    var mh = 'max-height:' + Math.round((rows + 1) * 19 + 3) + 'px';
    var h = '<div class="dmt" style="width:380px;' + mh + '"><table><tr><th>Test Information Fields</th><th>Test Information Values</th></tr>' +
      d.info.map(function (r) { return '<tr><td>' + esc(r.k) + '</td><td' + (d.edit ? ' class="ed" data-hk="' + esc(r.k) + '"' : '') + ' title="' + esc(r.changed ? 'In the file: ' + (r.file == null ? '(not in the file)' : r.file) : r.v) + '">' + esc(r.v) + '</td></tr>'; }).join('') + '</table></div>' +
      '<div class="dmt" style="width:250px;' + mh + '"><table><tr><th>Events</th><th>Results</th></tr>' +
      d.ev.map(function (r) { return '<tr><td>' + esc(r.k) + '</td><td' + (d.edit && r.id ? ' class="ed" data-he="' + esc(r.id) + '"' : '') + (r.note ? ' title="' + esc(r.note) + '"' : '') + '>' + esc(r.v) + (r.note ? '<span class="dmnote">*</span>' : '') + '</td></tr>'; }).join('') + '</table></div>';
    box.innerHTML = h;
    if (!d.edit) return;
    box.querySelectorAll('td.ed').forEach(function (td) {
      td.onclick = function () {
        if (td.querySelector('input')) return;
        var hk = td.getAttribute('data-hk'), he = td.getAttribute('data-he'), cur = td.textContent.replace(/\*$/, '');
        var inp = document.createElement('input'); inp.type = 'text'; inp.value = cur; td.textContent = ''; td.appendChild(inp); inp.focus(); inp.select();
        var done = false;
        function finish(save) {
          if (done) return; done = true; var v = inp.value; td.removeChild(inp); td.textContent = cur; box.removeAttribute('data-sig');
          if (save && v.trim() !== cur.trim()) { if (hk != null) setInfoValue(hk, v); else setTypedEvent(he, v, null); }
          renderDmHead();
        }
        inp.onkeydown = function (e) { if (e.key === 'Enter') finish(true); else if (e.key === 'Escape') finish(false); };
        inp.onblur = function () { finish(true); };
      };
    });
  }

  // ======================= drawing =======================
  var cv, ov, ctx, octx, dcv, dctx, dpr = 1;
  function resize() {
    if (!S.tdms) return;
    dpr = window.devicePixelRatio || 1;
    var w = $('chartWrap').clientWidth, h = $('chartWrap').clientHeight;
    [cv, ov].forEach(function (c) { c.width = Math.round(w * dpr); c.height = Math.round(h * dpr); });
    var dw = $('diffWrap'); dcv.width = Math.round(dw.clientWidth * dpr); dcv.height = Math.round(dw.clientHeight * dpr);
    redraw();
  }
  function redraw() {
    if (!S.tdms) return;
    var w = cv.width / dpr, h = cv.height / dpr;
    ctx.setTransform(1, 0, 0, 1, 0, 0); ctx.clearRect(0, 0, cv.width, cv.height); ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    S.model = buildModel();
    var cr = new C.CanvasRenderer(ctx); cr.dpr = dpr; S.layout = C.draw(cr, w, h, S.model);
    clearOverlay(); drawPoint(); renderSelPanel(); renderModeTag(); renderDmHead();
    if (S.diff && !$('diffWrap').classList.contains('hidden')) drawDiff();
  }
  function clearOverlay() { octx.setTransform(1, 0, 0, 1, 0, 0); octx.clearRect(0, 0, ov.width, ov.height); octx.setTransform(dpr, 0, 0, dpr, 0, 0); }
  function drawPoint() {
    if (S.point < 0 || !S.layout) return;
    var set = shownSet(), s = editTargetSeries(); if (!s) return;
    var d = set.get(s.chId), v = d[S.point], t = set.time[S.point];
    if (!isFinite(v) || !isFinite(t)) return;
    if (!s.axis) return;
    var x = tToX(t), y = vToY(s.axis, v);
    octx.beginPath(); octx.arc(x, y, 6, 0, Math.PI * 2); octx.strokeStyle = '#111'; octx.lineWidth = 2; octx.stroke();
  }
  function renderModeTag() {
    var t = $('modeTag'), v = S.view;
    t.textContent = v === 'original' ? 'Original file' : v === 'corrected' ? 'Edited' : v === 'simulated' ? 'Simulated' : 'Compare';
    t.style.color = v === 'original' ? '#2e7d32' : v === 'corrected' ? '#e65100' : '#c62828';
  }

  // ======================= interaction =======================
  function plotRect() { return S.layout.plot; }
  function xToT(x) { var P = plotRect(), a = S.cfg.axes.x; return a.min + (x - P.x) / P.w * (a.max - a.min); }
  function tToX(t) { var P = plotRect(), a = S.cfg.axes.x; return P.x + (t - a.min) / (a.max - a.min) * P.w; }
  function yToV(k, y) { var P = plotRect(), a = S.cfg.axes[k]; return a.min + (P.y + P.h - y) / P.h * (a.max - a.min); }
  function vToY(k, v) { var P = plotRect(), a = S.cfg.axes[k]; return P.y + P.h - (v - a.min) / (a.max - a.min) * P.h; }
  function axisAt(x, y) {
    var P = plotRect(); if (!P || y < P.y || y > P.y + P.h) return null;
    if (x >= P.x && x <= P.x + P.w) return null;
    // the scale block under the pointer: left scales sit at [pos - width, pos], right scales at [pos, pos + width]
    var best = null, bd = Infinity;
    Object.keys(S.layout.axisInfo).forEach(function (k) {
      var A = S.layout.axisInfo[k]; if ((A.side === 'left') !== (x < P.x)) return;
      var d = A.side === 'left' ? A.pos - x : x - A.pos; if (d >= -2 && d < bd) { bd = d; best = k; }
    });
    return best;
  }
  function inPlot(x, y) { var P = plotRect(); return P && x >= P.x && x <= P.x + P.w && y >= P.y && y <= P.y + P.h; }
  function evPos(e) { var r = ov.getBoundingClientRect(); return { x: e.clientX - r.left, y: e.clientY - r.top }; }
  function shownTimeMono() { var t = shownSet().time; for (var i = 1; i < t.length; i++) if (!(t[i] >= t[i - 1])) return false; return true; }

  var drag = null;
  function onDown(e) {
    if (!S.layout || e.button !== 0) return;
    var p = evPos(e), ak = axisAt(p.x, p.y);
    if (ak) { pushHistory(); drag = { kind: 'axis', key: ak, y0: p.y, min: S.cfg.axes[ak].min, max: S.cfg.axes[ak].max }; return; }
    if (!inPlot(p.x, p.y)) return;
    if (S.mouse === 'drag' && !(e.ctrlKey || e.metaKey)) { startPointDrag(p); e.preventDefault(); return; }
    drag = { kind: (e.ctrlKey || e.metaKey) ? 'zoom' : S.mouse, x0: p.x, y0: p.y, x: p.x, y: p.y, xmin: S.cfg.axes.x.min, xmax: S.cfg.axes.x.max, moved: false };
    if (S.mouse === 'pan') pushHistory();
    e.preventDefault();
  }
  function onMove(e) {
    if (!S.layout) return;
    var p = evPos(e);
    if (drag) {
      drag.x = p.x; drag.y = p.y; if (Math.abs(p.x - drag.x0) > 3 || Math.abs(p.y - drag.y0) > 3) drag.moved = true;
      if (drag.kind === 'axis') { var P = plotRect(), a = S.cfg.axes[drag.key], dv = (p.y - drag.y0) / P.h * (drag.max - drag.min); a.min = drag.min + dv; a.max = drag.max + dv; syncAxisInputs(); redraw(); return; }
      if (drag.kind === 'pan') { var P2 = plotRect(), dt = -(p.x - drag.x0) / P2.w * (drag.xmax - drag.xmin); S.cfg.axes.x.min = drag.xmin + dt; S.cfg.axes.x.max = drag.xmax + dt; syncAxisInputs(); redraw(); return; }
      if (drag.kind === 'point') return;
      if (drag.kind === 'dragpt') { drawPointDrag(drag); return; }
      clearOverlay(); drawPoint();
      var P3 = plotRect(), x0 = Math.max(P3.x, Math.min(drag.x0, p.x)), x1 = Math.min(P3.x + P3.w, Math.max(drag.x0, p.x)), y0 = P3.y, h = P3.h;
      if (drag.kind === 'zoom' && e.shiftKey) { y0 = Math.max(P3.y, Math.min(drag.y0, p.y)); h = Math.min(P3.y + P3.h, Math.max(drag.y0, p.y)) - y0; }
      octx.fillStyle = drag.kind === 'select' ? 'rgba(255,193,7,0.25)' : 'rgba(21,101,192,0.15)'; octx.strokeStyle = drag.kind === 'select' ? '#f9a825' : '#1565c0';
      octx.fillRect(x0, y0, x1 - x0, h); octx.lineWidth = 1; octx.strokeRect(x0, y0, x1 - x0, h);
      return;
    }
    ov.style.cursor = axisAt(p.x, p.y) ? 'pointer' : '';
    ov.title = axisAt(p.x, p.y) ? 'Click to type this scale\'s top and bottom values. Drag to move it.' : '';
    hover(p);
  }
  function onUp(e) {
    if (!drag) return;
    var d = drag; drag = null;
    if (d.kind === 'axis' && !d.moved) { S.history.pop(); openAxisEditor(d.key, d.y0); return; }
    if (d.kind === 'axis' || d.kind === 'pan') { if (!d.moved) S.history.pop(); return; }
    if (d.kind === 'dragpt') { finishPointDrag(d); return; }
    var P = plotRect();
    if (d.kind === 'point' || (!d.moved && d.kind === 'select')) {
      var i = C.nearestIndex(shownSet().time, xToT(d.x0), shownTimeMono());
      if (d.kind === 'point') { S.point = i; renderEditTools(); }
      else { S.selection = null; S.cursor = i; }
      if (i >= 0) { S.highlight = i; S.dataPage = Math.floor(i / 100); if (!$('tab-data').classList.contains('hidden')) renderData(); }
      redraw(); return;
    }
    if (!d.moved) return;
    var xa = Math.max(P.x, Math.min(d.x0, d.x)), xb = Math.min(P.x + P.w, Math.max(d.x0, d.x)), ta = xToT(xa), tb = xToT(xb);
    if (d.kind === 'select') { S.selection = [ta, tb]; redraw(); useSelectionForEdit(true); }
    else if (d.kind === 'zoom') {
      if (xb - xa < 4) return;
      pushHistory(); S.cfg.axes.x.min = ta; S.cfg.axes.x.max = tb;
      if (e.shiftKey) { var ya = Math.max(P.y, Math.min(d.y0, d.y)), yb = Math.min(P.y + P.h, Math.max(d.y0, d.y)); if (yb - ya > 4) AXKEYS.forEach(function (k) { var lo = yToV(k, yb), hi = yToV(k, ya); S.cfg.axes[k].min = lo; S.cfg.axes[k].max = hi; }); }
      syncAxisInputs(); redraw();
    }
  }
  /* "Drag point": press on a sample of a plotted curve in an edited copy and move it up or down */
  function startPointDrag(p) {
    var ws = activeWs();
    if (!ws) ws = ensureEditable();
    var set = shownSet(), i = C.nearestIndex(set.time, xToT(p.x), shownTimeMono()); if (i < 0) return;
    var best = null, bd = 14;
    S.cfg.series.forEach(function (s) {
      if (!s.visible || !s.axis) return; var v = set.get(s.chId)[i]; if (!isFinite(v)) return;
      var dy = Math.abs(vToY(s.axis, v) - p.y); if (dy < bd) { bd = dy; best = s; }
    });
    if (!best) { toast('Press on a point of a curve, then drag it up or down.'); return; }
    drag = { kind: 'dragpt', ws: ws, s: best, i: i, v0: set.get(best.chId)[i], x0: p.x, y0: p.y, x: p.x, y: p.y, moved: false };
    S.point = i; S.highlight = i;
    drawPointDrag(drag);
  }
  function dragValue(d) {
    var a = S.cfg.axes[d.s.axis], v = yToV(d.s.axis, d.y), step = Math.abs(a.max - a.min) / 2000, dec = Math.max(0, Math.min(6, Math.ceil(-Math.log10(step || 1))));
    return +v.toFixed(dec);
  }
  function drawPointDrag(d) {
    clearOverlay();
    var set = shownSet(), x = tToX(set.time[d.i]), y0 = vToY(d.s.axis, d.v0), v = d.moved ? dragValue(d) : d.v0, y = vToY(d.s.axis, v);
    octx.setLineDash([3, 3]); octx.strokeStyle = '#555'; octx.lineWidth = 1; octx.beginPath(); octx.moveTo(x, y0); octx.lineTo(x, y); octx.stroke(); octx.setLineDash([]);
    octx.beginPath(); octx.arc(x, y0, 4, 0, Math.PI * 2); octx.strokeStyle = '#999'; octx.stroke();
    octx.beginPath(); octx.arc(x, y, 6, 0, Math.PI * 2); octx.fillStyle = d.s.color; octx.fill(); octx.strokeStyle = '#111'; octx.lineWidth = 2; octx.stroke();
    var tip = $('tip'); tip.innerHTML = '<div class="h">Sample #' + (d.i + 1) + ' · ' + hms(set.time[d.i], 2) + '</div><div>' + esc(d.s.label) + ': ' + esc(fmtVal(d.v0)) + ' → <b>' + esc(fmtVal(v)) + '</b></div>';
    tip.classList.remove('hidden'); tip.style.left = Math.min(x + 14, $('chartWrap').clientWidth - tip.offsetWidth - 4) + 'px'; tip.style.top = Math.max(4, y - 20) + 'px';
  }
  function finishPointDrag(d) {
    $('tip').classList.add('hidden');
    if (!d.moved) { redraw(); renderEditTools(); return; }
    var v = dragValue(d), ws = d.ws; if (!isFinite(v) || v === d.v0) { redraw(); return; }
    var set = computeWs(ws), op = { id: uid(), tool: 'setpoint', target: d.s.chId, targetRef: refOf(d.s.chId), targetLabel: d.s.label, i0: d.i, i1: d.i, t0: set.time[d.i], t1: set.time[d.i], params: { value: v }, enabled: true, created: nowIso(), source: 'dragged on the chart' };
    wsChange(ws, function () { ws.ops.push(op); }, 'Point dragged on the chart', describeOp(op));
  }
  /* Click a scale on the chart to type its top and bottom values; the chart follows as you type, and only that scale changes */
  function axisStepFor(a, lo, hi) {
    var span = hi - lo, st = +a.step;
    if (!(st > 0) || span / st > 40 || span / st < 4) st = C.niceStep(span, 20);
    return st;
  }
  function openAxisEditor(k, y) {
    closeAxisEditor(true);
    var a = S.cfg.axes[k], A = S.layout.axisInfo[k], P = plotRect(); if (!a || !A) return;
    var w = 150, left = A.side === 'left' ? Math.max(2, A.pos - w) : Math.min($('chartWrap').clientWidth - w - 2, A.pos);
    var box = document.createElement('div'); box.id = 'axEd'; box.className = 'axed';
    box.style.left = left + 'px'; box.style.top = Math.max(2, Math.min(P.y + P.h - 96, y - 40)) + 'px';
    box.innerHTML = '<div class="h" style="color:' + esc(a.color || '#333') + '">' + esc(a.label || k) + '</div>' +
      '<label>Top <input type="number" step="any" data-f="max" value="' + esc(String(+(+a.max).toFixed(6))) + '"></label>' +
      '<label>Bottom <input type="number" step="any" data-f="min" value="' + esc(String(+(+a.min).toFixed(6))) + '"></label>' +
      '<div class="n">Enter to keep, Esc to undo</div>';
    $('chartWrap').appendChild(box);
    pushHistory();
    var start = { min: a.min, max: a.max, step: a.step }, ins = box.querySelectorAll('input');
    var apply = function () {
      var hi = parseFloat(ins[0].value), lo = parseFloat(ins[1].value);
      if (!isFinite(hi) || !isFinite(lo) || hi <= lo) { box.classList.add('bad'); return; }
      box.classList.remove('bad'); a.max = hi; a.min = lo; a.step = axisStepFor(start, lo, hi); syncAxisInputs(); redraw();
    };
    S.axEd = { k: k, start: start, box: box, done: function (keep) {
      if (!keep) { a.min = start.min; a.max = start.max; a.step = start.step; S.history.pop(); syncAxisInputs(); redraw(); }
      else if (a.min === start.min && a.max === start.max) S.history.pop();
      else log('Chart layout', 'Scale "' + (a.label || k) + '" set to ' + a.min + ' – ' + a.max + ' (display only; the data are not changed)');
    } };
    [].forEach.call(ins, function (inp) {
      inp.addEventListener('input', apply);
      inp.addEventListener('keydown', function (e) { if (e.key === 'Enter') { e.preventDefault(); apply(); closeAxisEditor(true); } else if (e.key === 'Escape') { e.preventDefault(); closeAxisEditor(false); } });
    });
    var near = y - P.y > P.h * 0.6 ? ins[1] : ins[0];
    setTimeout(function () { near.focus(); near.select(); }, 0);
    setTimeout(function () { document.addEventListener('mousedown', outsideAxEd, true); }, 0);
  }
  function outsideAxEd(e) { if (S.axEd && !S.axEd.box.contains(e.target)) closeAxisEditor(true); }
  function closeAxisEditor(keep) {
    document.removeEventListener('mousedown', outsideAxEd, true);
    var ed = S.axEd; if (!ed) return; S.axEd = null;
    if (ed.box.parentNode) ed.box.parentNode.removeChild(ed.box);
    ed.done(keep);
  }

  var lastWheel = 0;
  function onWheel(e) {
    if (!S.layout) return;
    if (!(e.ctrlKey || e.metaKey)) return; // the wheel scrolls the page; Ctrl + wheel zooms the chart
    var p = evPos(e), f = e.deltaY > 0 ? 1.2 : 1 / 1.2, ak = axisAt(p.x, p.y);
    if (ak) { e.preventDefault(); if (Date.now() - lastWheel > 600) pushHistory(); lastWheel = Date.now(); var a = S.cfg.axes[ak], v = yToV(ak, p.y); a.min = v - (v - a.min) * f; a.max = v + (a.max - v) * f; }
    else if (inPlot(p.x, p.y)) { e.preventDefault(); if (Date.now() - lastWheel > 600) pushHistory(); lastWheel = Date.now(); var t = xToT(p.x), x = S.cfg.axes.x; x.min = t - (t - x.min) * f; x.max = t + (x.max - t) * f; }
    else return;
    syncAxisInputs(); redraw(); hover(p);
  }
  function zoomBy(f) { pushHistory(); var x = S.cfg.axes.x, c = (x.min + x.max) / 2; x.min = c - (c - x.min) * f; x.max = c + (x.max - c) * f; syncAxisInputs(); redraw(); }

  function hover(p) {
    clearOverlay(); drawPoint();
    var tip = $('tip');
    if (!inPlot(p.x, p.y)) { tip.classList.add('hidden'); return; }
    var set = shownSet(), t = set.time, i = C.nearestIndex(t, xToT(p.x), shownTimeMono());
    if (i < 0) { tip.classList.add('hidden'); return; }
    var x = tToX(t[i]), P = plotRect();
    octx.strokeStyle = 'rgba(20,33,61,0.55)'; octx.lineWidth = 1; octx.setLineDash([4, 3]); octx.beginPath(); octx.moveTo(x, P.y); octx.lineTo(x, P.y + P.h); octx.stroke(); octx.setLineDash([]);
    var editedView = S.view !== 'original';
    var html = '<div class="h">Sample #' + (i + 1) + ' · ' + hms(t[i], 2) + ' (' + fmtVal(t[i], 2) + ' s)' + (set.timeEdited && t[i] !== S.origTime[i] ? ' · recorded time ' + hms(S.origTime[i], 2) : '') + '</div>';
    S.cfg.series.forEach(function (s) {
      if (!s.visible) return;
      var c = chById(s.chId), d = set.get(s.chId); if (i >= d.length) return;
      var v = d[i], o = c.data[i];
      if (isFinite(v)) { var y = vToY(s.axis, v); if (y >= P.y - 1 && y <= P.y + P.h + 1) { octx.beginPath(); octx.arc(x, y, 4, 0, Math.PI * 2); octx.fillStyle = s.color; octx.fill(); octx.strokeStyle = '#fff'; octx.lineWidth = 1.5; octx.stroke(); } }
      html += '<div><span class="sw" style="background:' + esc(s.color) + '"></span>' + esc(s.label) + ': <b>' + esc(fmtVal(v)) + '</b> ' + esc(prettyUnit(c.unit));
      if (editedView && (set.edited[s.chId])) html += (v === o || (isNaN(v) && isNaN(o))) ? ' <span style="color:#9fb0c8">(same as recorded)</span>' : ' <span style="color:#ffcc80">(edited; recorded ' + esc(fmtVal(o)) + ')</span>';
      html += '</div>';
    });
    if (S.view === 'original' || S.view === 'overlay') html += '';
    tip.innerHTML = html; tip.classList.remove('hidden');
    var W = $('chartWrap').clientWidth, tw = tip.offsetWidth, th = tip.offsetHeight;
    var lx = p.x + 16; if (lx + tw > W - 4) lx = p.x - tw - 16;
    tip.style.left = lx + 'px'; tip.style.top = Math.max(4, Math.min(p.y - th / 2, $('chartWrap').clientHeight - th - 4)) + 'px';
  }

  // ======================= selection =======================
  function selIndices() {
    if (!S.selection) return null;
    var a = Math.min(S.selection[0], S.selection[1]), b = Math.max(S.selection[0], S.selection[1]), t = shownSet().time, i0 = -1, i1 = -1;
    for (var i = 0; i < t.length; i++) if (t[i] >= a && t[i] <= b) { if (i0 < 0) i0 = i; i1 = i; }
    return i0 < 0 ? null : [i0, i1];
  }
  function renderSelPanel() {
    var el = $('selPanel'), ix = selIndices();
    if (!S.selection) { el.classList.add('hidden'); return; }
    el.classList.remove('hidden');
    if (!ix) { el.innerHTML = 'No samples inside the selected interval. <button class="btn small" id="selClear">Clear</button>'; $('selClear').onclick = clearSel; return; }
    var set = shownSet(), t = set.time, i0 = ix[0], i1 = ix[1];
    var h = '<b>Selected interval:</b> samples #' + (i0 + 1) + ' to #' + (i1 + 1) + ' (' + (i1 - i0 + 1) + ' samples), ' + hms(t[i0], 2) + ' to ' + hms(t[i1], 2) + ', duration ' + hms(t[i1] - t[i0], 2) +
      (S.view !== 'original' ? ' <span class="bad">(values from the ' + (S.view === 'corrected' ? 'corrected' : S.view === 'simulated' ? 'simulated' : 'edited') + ' data)</span>' : '') +
      ' &nbsp; <button class="btn small" id="selZoom">Zoom to selection</button> <button class="btn small" id="selCsv">CSV of selection</button> <button class="btn small" id="selClear">Clear</button>';
    h += '<table><tr><th>Series</th><th>At start</th><th>At end</th><th>Minimum (time)</th><th>Maximum (time)</th></tr>';
    S.cfg.series.forEach(function (s) {
      if (!s.visible) return; var d = set.get(s.chId);
      var mn = Infinity, mx = -Infinity, imn = -1, imx = -1;
      for (var i = i0; i <= Math.min(i1, d.length - 1); i++) { var v = d[i]; if (!isFinite(v)) continue; if (v < mn) { mn = v; imn = i; } if (v > mx) { mx = v; imx = i; } }
      h += '<tr><td>' + esc(s.label) + '</td><td>' + esc(fmtVal(d[i0])) + '</td><td>' + esc(fmtVal(d[i1])) + '</td><td>' + (imn >= 0 ? esc(fmtVal(mn)) + ' (' + hms(t[imn]) + ')' : '—') + '</td><td>' + (imx >= 0 ? esc(fmtVal(mx)) + ' (' + hms(t[imx]) + ')' : '—') + '</td></tr>';
    });
    el.innerHTML = h + '</table>';
    $('selClear').onclick = clearSel;
    $('selZoom').onclick = function () { pushHistory(); var a = S.cfg.axes.x; a.min = t[i0]; a.max = t[i1] > t[i0] ? t[i1] : t[i0] + 1; syncAxisInputs(); redraw(); };
    $('selCsv').onclick = function () { exportCsv('sel'); };
  }
  function clearSel() { S.selection = null; redraw(); }

  // ======================= edit toolbox =======================
  var ED = { i0: null, i1: null, tool: 'spike', params: {} };
  var PARAMS = {
    spike: [{ k: 'half', label: 'Window (samples each side)', min: 1, max: 50, step: 1, def: 5 }, { k: 'nsig', label: 'Threshold (× robust spread)', min: 1, max: 10, step: 0.1, def: 3 }, { k: 'maxRun', label: 'Longest spike (samples)', min: 1, max: 20, step: 1, def: 3 }],
    median: [{ k: 'win', label: 'Window (samples, odd)', min: 3, max: 101, step: 2, def: 5 }],
    ma: [{ k: 'win', label: 'Window (samples, odd)', min: 3, max: 101, step: 2, def: 5 }],
    sg: [{ k: 'win', label: 'Window (samples, odd)', min: 5, max: 151, step: 2, def: 11 }, { k: 'order', label: 'Polynomial order', min: 1, max: 6, step: 1, def: 3 }],
    lowpass: [{ k: 'periodMin', label: 'Keep changes slower than (min)', min: 0.5, max: 60, step: 0.5, def: 3 }],
    interp: [],
    setpoint: [{ k: 'value', label: 'New value', min: -1e9, max: 1e9, step: 'any', def: null, noslider: true }],
    setvalue: [{ k: 'value', label: 'Value for the whole section', min: -1e9, max: 1e9, step: 'any', def: null, noslider: true }],
    noise: [{ k: 'amp', label: 'Size of the swings (± units of the curve)', min: 0, max: 50, step: 0.1, def: 1 }, { k: 'period', label: 'Typical swing length (seconds)', min: 10, max: 3600, step: 10, def: 300 },
      { k: 'kind', label: 'Shape', options: [[0, 'Random wandering'], [1, 'Regular wave']], def: 0 }, { k: 'seed', label: 'Pattern number (same number gives the same pattern)', min: 1, max: 9999, step: 1, def: 1, noslider: true },
      { k: 'taper', label: 'Fade in and out (samples)', min: 0, max: 200, step: 1, def: 10 }],
    settime: [{ k: 'value', label: 'New time (s)', min: 0, max: 1e9, step: 'any', def: null, noslider: true }],
    offset: [{ k: 'add', label: 'Add', min: -200, max: 200, step: 0.1, def: 0 }, { k: 'mult', label: 'Multiply by', min: 0.1, max: 3, step: 0.01, def: 1 }, { k: 'taper', label: 'Blend at the ends (samples)', min: 0, max: 200, step: 1, def: 0 }],
    timescale: [{ k: 'factor', label: 'Time factor (1 = unchanged)', min: 0.25, max: 4, step: 0.01, def: 1 }]
  };
  function editTargetSeries() {
    var id = $('edTarget').value, s = S.cfg.series.filter(function (s) { return s.chId === id; })[0];
    if (s) return s; var c = chById(id); return c ? { chId: c.id, label: c.name + (c.unit ? ' (' + prettyUnit(c.unit) + ')' : ''), axis: null, color: '#111111' } : null;
  }
  function medianDt() {
    var t = S.origTime, d = []; for (var i = 1; i < t.length; i++) { var x = t[i] - t[i - 1]; if (isFinite(x) && x > 0) d.push(x); }
    d.sort(function (a, b) { return a - b; }); return d.length ? d[Math.floor(d.length / 2)] : 1;
  }
  function renderEditTools() {
    var v = S.view, ws = activeWs(), n = $('edNotice');
    $('scenarioBox').classList.toggle('hidden', v !== 'simulated');
    if (v === 'original' || v === 'overlay') {
      n.className = 'notice orig';
      n.innerHTML = v === 'original' ? '<div class="row wrap"><button class="btn primary small" id="goEdit">Edit the data</button><button class="btn small" id="goSim">Simulate</button></div><div class="hint">You can also type straight into the tables above the chart, the Data table or Test info, or use Drag point on the chart.</div>'
        : '<b>Compare.</b> Tick the copies to show next to the mode buttons.';
      $('editTools').classList.add('hidden');
      if ($('goEdit')) { $('goEdit').onclick = function () { setView('corrected'); }; $('goSim').onclick = function () { setView('simulated'); }; }
    } else {
      n.className = 'notice ' + (v === 'corrected' ? 'corr' : 'sim');
      n.innerHTML = v === 'corrected' ? '<b>Edited.</b> The original file stays as it was.'
        : '<b>' + esc(ws.name) + '.</b> The original file stays as it was.';
      $('editTools').classList.remove('hidden');
    }
    // targets
    var tsel = $('edTarget'), cur = tsel.value;
    var plotted = {}; S.cfg.series.forEach(function (s) { plotted[s.chId] = 1; });
    var others = dataColumns('all').filter(function (c) { return !plotted[c.id]; });
    tsel.innerHTML = '<optgroup label="On the chart">' + S.cfg.series.map(function (s) { return '<option value="' + esc(s.chId) + '">' + esc(s.label) + '</option>'; }).join('') + '</optgroup>' +
      (others.length ? '<optgroup label="Other recorded channels">' + others.map(function (c) { return '<option value="' + esc(c.id) + '">' + esc(c.name) + (c.unit ? ' (' + esc(prettyUnit(c.unit)) + ')' : '') + '</option>'; }).join('') + '</optgroup>' : '');
    if (cur && chById(cur)) tsel.value = cur;
    // tools
    var tool = $('edTool'), curT = tool.value || ED.tool;
    tool.innerHTML = Object.keys(TOOLS).filter(function (k) { return TOOLS[k].modes.indexOf(v) >= 0 && !TOOLS[k].hidden; }).map(function (k) { return '<option value="' + k + '">' + TOOLS[k].name + '</option>'; }).join('');
    if (TOOLS[curT] && TOOLS[curT].modes.indexOf(v) >= 0) tool.value = curT;
    ED.tool = tool.value;
    renderParams(); renderSection(); renderScenarios();
    $('histCount').textContent = ws ? '(' + ws.ops.length + ' step' + (ws.ops.length === 1 ? '' : 's') + ')' : '';
    $('undo').disabled = !ws || !ws.undo.length; $('redo').disabled = !ws || !ws.redo.length; $('resetWs').disabled = !ws || !ws.ops.length;
  }
  function renderParams() {
    var el = $('edParams'), defs = PARAMS[ED.tool] || [], h = '';
    if (ED.tool === 'setpoint') {
      var s = editTargetSeries();
      if (S.point < 0 || !s) h += '<div class="hint">Choose <b>Pick point</b> above the chart and click the sample to change.</div>';
      else { var set = shownSet(), d = set.get(s.chId); h += '<div class="hint">Sample #' + (S.point + 1) + ' at ' + hms(set.time[S.point], 2) + ': now ' + esc(exact(d[S.point])) + ', recorded ' + esc(exact(chById(s.chId).data[S.point])) + '</div>'; }
    }
    if (ED.tool === 'interp') h += '<div class="hint">Replaces the samples between the first and last sample of the section with a straight line between them. Use it to bridge a gap or a short glitch.</div>';
    if (ED.tool === 'lowpass') h += '<div class="hint">Zero-phase 2nd-order Butterworth. The samples are about ' + medianDt().toFixed(1) + ' s apart (median), which sets the cut-off.</div>';
    if (ED.tool === 'sg' || ED.tool === 'ma' || ED.tool === 'median') h += '<div class="hint">Window counts samples (about ' + medianDt().toFixed(1) + ' s each). Values next to the section are used as context but are not changed.</div>';
    if (ED.tool === 'spike') h += '<div class="hint">Finds samples that sit far from the local median (Hampel test) and replaces only those with a straight line between their neighbours. Longer runs are treated as a real change (such as the rise at thickening) and left as recorded.</div>';
    if (ED.tool === 'setvalue') h += '<div class="hint">Sets every sample in the section to one value, for example the motor speed while it was switched off.</div>';
    if (ED.tool === 'noise') h += '<div class="hint">Adds made-up swings on top of the curve in the section, for training. Use Remove spikes or a smoothing tool to take fluctuations out.</div>';
    if (ED.tool === 'timescale') h += '<div class="hint">Stretches (factor above 1) or compresses the section in time. Everything after it moves by the same amount, and Bc, temperature and pressure stay in step.</div><label class="full">Or set the new section duration <input id="tsDur" type="text" placeholder="hh:mm:ss"></label>';
    defs.forEach(function (p) {
      var val = ED.params[ED.tool + '.' + p.k]; if (val == null) val = p.def;
      if (ED.tool === 'setpoint' && (val == null || val === '') && S.point >= 0 && editTargetSeries()) val = shownSet().get(editTargetSeries().chId)[S.point];
      if (ED.tool === 'setvalue' && (val == null || val === '') && editTargetSeries() && sectionIdx()) { var sd = shownSet().get(editTargetSeries().chId), sr = sectionIdx(); val = +(+sd[sr[0]]).toPrecision(6); }
      if (p.options) { h += '<label>' + esc(p.label) + '</label><div class="param"><select data-p="' + p.k + '">' + p.options.map(function (o) { return '<option value="' + o[0] + '"' + (String(o[0]) === String(val) ? ' selected' : '') + '>' + esc(o[1]) + '</option>'; }).join('') + '</select><span></span></div>'; return; }
      h += '<label>' + esc(p.label) + '</label><div class="param">' + (p.noslider ? '<span></span>' : '<input type="range" min="' + p.min + '" max="' + p.max + '" step="' + p.step + '" value="' + val + '" data-p="' + p.k + '">') +
        '<input type="number" step="' + p.step + '" value="' + (val == null ? '' : val) + '" data-p="' + p.k + '"></div>';
    });
    h += '<div class="row"><button class="btn small" id="edPreviewBtn">Preview</button></div>';
    el.innerHTML = h;
    el.querySelectorAll('[data-p]').forEach(function (inp) {
      inp.addEventListener(inp.tagName === 'SELECT' ? 'change' : 'input', function () {
        var k = inp.getAttribute('data-p'); ED.params[ED.tool + '.' + k] = inp.value;
        el.querySelectorAll('[data-p="' + k + '"]').forEach(function (o) { if (o !== inp) o.value = inp.value; });
        schedulePreview();
      });
    });
    var dur = $('tsDur');
    if (dur) dur.onchange = function () {
      var sec = parseHms(dur.value), r = sectionIdx(); if (!r || !isFinite(sec)) { toast('Choose a section and type the new duration as hh:mm:ss.', true); return; }
      var t = shownSet().time, old = t[r[1]] - t[r[0]]; if (!(old > 0)) return;
      ED.params['timescale.factor'] = String(sec / old); renderParams(); schedulePreview();
    };
    $('edPreviewBtn').onclick = doPreview;
  }
  function sectionIdx() {
    if (ED.tool === 'setpoint') return S.point >= 0 ? [S.point, S.point] : null;
    if (ED.i0 == null || ED.i1 == null) return null;
    return [Math.min(ED.i0, ED.i1), Math.max(ED.i0, ED.i1)];
  }
  function renderSection() {
    var t = shownSet().time, r = sectionIdx();
    if (ED.i0 != null && document.activeElement !== $('edStart')) $('edStart').value = hms(t[ED.i0], 2);
    if (ED.i1 != null && document.activeElement !== $('edEnd')) $('edEnd').value = hms(t[ED.i1], 2);
    $('edSecInfo').textContent = r && ED.tool !== 'setpoint' ? 'samples #' + (r[0] + 1) + '–#' + (r[1] + 1) + ' (' + (r[1] - r[0] + 1) + ')' : '';
  }
  function useSelectionForEdit(quiet) {
    var ix = selIndices(); if (!ix) { if (!quiet) toast('Select an interval on the chart first.', true); return; }
    ED.i0 = ix[0]; ED.i1 = ix[1]; renderSection(); if (S.preview) schedulePreview();
  }
  var pvTimer = null;
  function schedulePreview() { clearTimeout(pvTimer); pvTimer = setTimeout(function () { if (S.view === 'corrected' || S.view === 'simulated') doPreview(true); }, 150); }
  function candidateOp() {
    var ws = activeWs(), r = sectionIdx(), s = editTargetSeries();
    if (!ws) throw new Error('Switch to Edited copy or Simulated mode first.');
    if (!r) throw new Error(ED.tool === 'setpoint' ? 'Pick a point on the chart first.' : 'Choose a section first (select it on the chart, or type start and end).');
    if (!s && ED.tool !== 'timescale') throw new Error('Choose a curve.');
    var params = {};
    (PARAMS[ED.tool] || []).forEach(function (p) { var v = ED.params[ED.tool + '.' + p.k]; if (v == null || v === '') v = p.def; params[p.k] = v == null ? v : +v; });
    if ((ED.tool === 'setpoint' || ED.tool === 'setvalue') && !isFinite(params.value)) throw new Error('Type the new value.');
    if (ED.tool === 'noise' && !(params.amp > 0 && params.period > 0)) throw new Error('Set a swing size and length above 0.');
    if (ED.tool === 'lowpass') params.periodSamples = +(params.periodMin * 60 / medianDt()).toFixed(3);
    if ((ED.tool === 'median' || ED.tool === 'ma' || ED.tool === 'sg') && params.win % 2 === 0) params.win += 1;
    if (ED.tool === 'sg' && params.order >= params.win) throw new Error('The polynomial order must be smaller than the window.');
    if (ED.tool === 'timescale' && !(params.factor > 0)) throw new Error('The time factor must be above 0.');
    var t = shownSet().time;
    return { id: uid(), tool: ED.tool, target: ED.tool === 'timescale' ? null : s.chId, targetRef: ED.tool === 'timescale' ? null : refOf(s.chId), targetLabel: ED.tool === 'timescale' ? 'time axis (all curves)' : s.label,
      i0: r[0], i1: r[1], t0: t[r[0]], t1: t[r[1]], params: params, enabled: true, created: nowIso() };
  }
  function doPreview(quiet) {
    try {
      var op = candidateOp(), ws = activeWs();
      var before = computeWs(ws), res = computeWs(ws, op);
      var st;
      if (op.tool === 'timescale') {
        var t0 = before.time, t1 = res.time, n = t0.length;
        st = { changed: n - op.i0 - 1, shift: (t1[n - 1] - t0[n - 1]) };
      } else st = E.stats(before.channels[op.target] || chById(op.target).data, res.channels[op.target], op.i0, op.i1);
      S.preview = { op: op, result: res, stats: st };
      renderPreviewBox(); redraw();
      $('edAccept').disabled = false; $('edReject').disabled = false;
    } catch (e) { if (!quiet) toast(e.message, true); S.preview = null; renderPreviewBox(); redraw(); }
  }
  function renderPreviewBox() {
    var el = $('edPreview'), p = S.preview;
    if (!p) { el.classList.add('hidden'); $('edAccept').disabled = true; $('edReject').disabled = true; return; }
    el.classList.remove('hidden');
    var h = '<b>Preview:</b> ' + esc(describeOp(p.op)) + '<br>';
    if (p.op.tool === 'timescale') h += 'Samples moved in time: ' + p.stats.changed + '. End of test moves by ' + (p.stats.shift >= 0 ? '+' : '-') + hms(Math.abs(p.stats.shift), 1) + '.';
    else {
      h += 'Points changed: ' + p.stats.changed + ' · largest change: ' + p.stats.maxAbs.toFixed(3) + ' · RMS change: ' + p.stats.rms.toFixed(3);
      var rr = p.result.results[p.result.results.length - 1], ex = rr && rr.extra;
      if (p.op.tool === 'spike' && ex && ex.keptRuns && ex.keptRuns.length) h += '<br>Left as recorded (too long to be a spike): ' + ex.keptRuns.length + ' run' + (ex.keptRuns.length === 1 ? '' : 's') + ', ' + ex.keptRuns.slice(0, 3).map(function (r) { return hms(shownSet().time[r[0]]) + '–' + hms(shownSet().time[r[1]]); }).join(', ') + (ex.keptRuns.length > 3 ? '…' : '') + '.';
      var d = chById(p.op.target).data, lo = Infinity, hi = -Infinity;
      for (var i = p.op.i0; i <= p.op.i1; i++) if (isFinite(d[i])) { lo = Math.min(lo, d[i]); hi = Math.max(hi, d[i]); }
      if (isFinite(lo) && hi > lo && p.stats.maxAbs > 0.1 * (hi - lo) && ['setpoint', 'setvalue', 'offset', 'noise'].indexOf(p.op.tool) < 0)
        h += '<br><span class="w">Large change: over 10% of this section\'s recorded range. Check that it doesn\'t remove a real change in the slurry.</span>';
    }
    el.innerHTML = h;
  }
  function acceptPreview() {
    var p = S.preview, ws = activeWs(); if (!p || !ws) return;
    var op = p.op; op.stats = p.stats;
    S.preview = null;
    wsChange(ws, function () { ws.ops.push(op); }, 'Edit accepted', describeOp(op) + statText(op));
    renderPreviewBox();
  }
  function rejectPreview() { S.preview = null; renderPreviewBox(); redraw(); }
  function statText(op) { var s = op.stats; if (!s) return ''; return op.tool === 'timescale' ? ' · end of test moved ' + hms(Math.abs(s.shift || 0), 1) : ' · ' + s.changed + ' points changed, largest change ' + (s.maxAbs || 0).toFixed(3); }
  function describeOp(op) {
    var p = op.params || {}, name = TOOLS[op.tool] ? TOOLS[op.tool].name : op.tool, par = '';
    switch (op.tool) {
      case 'spike': par = 'window ±' + p.half + ', threshold ' + p.nsig + ', longest spike ' + (p.maxRun == null ? 3 : p.maxRun); break;
      case 'median': case 'ma': par = 'window ' + p.win; break;
      case 'sg': par = 'window ' + p.win + ', order ' + p.order; break;
      case 'lowpass': par = 'slower than ' + p.periodMin + ' min (' + p.periodSamples + ' samples)'; break;
      case 'setpoint': case 'setvalue': par = 'value ' + p.value; break;
      case 'noise': par = (+p.kind === 1 ? 'wave' : 'random') + ' ±' + p.amp + ', about ' + p.period + ' s, pattern ' + p.seed + ', fade ' + p.taper; break;
      case 'settime': par = 'from ' + exact(op.t0) + ' s to ' + p.value + ' s; later samples move with it'; break;
      case 'offset': par = 'add ' + p.add + ', × ' + p.mult + ', blend ' + p.taper; break;
      case 'timescale': par = 'factor ' + p.factor; break;
    }
    var where = op.i0 === op.i1 ? 'sample #' + (op.i0 + 1) + ' (' + hms(op.t0, 2) + ')' : hms(op.t0, 2) + '–' + hms(op.t1, 2) + ' (samples #' + (op.i0 + 1) + '–#' + (op.i1 + 1) + ')';
    return name + (par ? ' [' + par + ']' : '') + ' on ' + (op.targetLabel || 'time axis') + ', ' + where;
  }
  function renderOps() {
    var ws = activeWs(), el = $('opList');
    if (!ws) { el.innerHTML = '<div class="hint">' + (S.view === 'overlay' ? 'Edit history is shown in Edited copy or Simulated mode.' : 'No edits: this is the recorded data.') + '</div>'; renderEditTools(); return; }
    if (!ws.ops.length) { el.innerHTML = '<div class="hint">No edits yet. This copy is identical to the original.</div>'; }
    else el.innerHTML = ws.ops.map(function (op, i) {
      return '<div class="op' + (op.enabled === false ? ' off' : '') + '"><input type="checkbox" data-en="' + i + '"' + (op.enabled !== false ? ' checked' : '') + ' title="Switch this step on or off">' +
        '<div><b>' + (i + 1) + '.</b> ' + esc(describeOp(op)) + '<div class="hint">' + esc(statText(op).replace(/^ · /, '')) + ' · ' + new Date(op.created).toLocaleString() + '</div></div><button class="x" data-rm="' + i + '" title="Remove this step">×</button></div>';
    }).join('');
    el.querySelectorAll('[data-en]').forEach(function (c) { c.onchange = function () { var i = +c.getAttribute('data-en'), op = ws.ops[i], on = c.checked; wsChange(ws, function () { op.enabled = on; }, on ? 'Edit step switched on' : 'Edit step switched off', (i + 1) + '. ' + describeOp(op)); }; });
    el.querySelectorAll('[data-rm]').forEach(function (b) { b.onclick = function () { var i = +b.getAttribute('data-rm'), op = ws.ops[i]; wsChange(ws, function () { ws.ops.splice(i, 1); }, 'Edit step removed', describeOp(op)); }; });
  }
  function renderScenarios() {
    $('scSel').innerHTML = S.scenarios.map(function (s) { return '<option value="' + s.id + '"' + (s.id === S.activeSc ? ' selected' : '') + '>' + esc(s.name) + ' (' + s.ops.length + ' steps)</option>'; }).join('');
    var ovs = $('ovSource');
    S.overlaySources = (S.overlaySources || []).filter(function (id) { return !!wsById(id); }); if (!S.overlaySources.length) S.overlaySources = ['corrected'];
    S.overlaySource = S.overlaySources[0];
    var opts = [['__orig', 'Original']].concat([['corrected', 'Edited copy']]).concat(S.scenarios.map(function (s) { return [s.id, s.name]; }));
    ovs.innerHTML = opts.map(function (o) { var on = o[0] === '__orig' ? S.overlayOrig !== false : S.overlaySources.indexOf(o[0]) >= 0; return '<label class="chk inline"><input type="checkbox" data-ov="' + esc(o[0]) + '"' + (on ? ' checked' : '') + '> ' + esc(o[1]) + '</label>'; }).join('');
    ovs.querySelectorAll('[data-ov]').forEach(function (c) {
      c.onchange = function () {
        var id = c.getAttribute('data-ov');
        if (id === '__orig') S.overlayOrig = c.checked;
        else if (c.checked) { if (S.overlaySources.indexOf(id) < 0) S.overlaySources.push(id); }
        else { S.overlaySources = S.overlaySources.filter(function (x) { return x !== id; }); if (!S.overlaySources.length) { S.overlaySources = [id]; c.checked = true; toast('Compare shows at least one copy.'); } }
        S.overlaySource = S.overlaySources[0]; S.cache = {}; redraw(); renderEvents(); renderInfo();
      };
    });
  }
  function setView(v) {
    S.view = v; S.preview = null; S.cache = {};
    document.querySelectorAll('.vbtn').forEach(function (b) { b.classList.toggle('active', b.getAttribute('data-view') === v); });
    $('ovSource').classList.toggle('hidden', v !== 'overlay');
    renderPreviewBox(); renderOps(); renderEditTools(); redraw(); renderEvents(); renderInfo(); renderMotor();
    if (!$('tab-data').classList.contains('hidden')) renderData();
  }

  // ======================= flags =======================
  function addFlag() {
    var ix = selIndices(); if (!ix) { toast('Select the section on the chart first (Select interval).', true); return; }
    var t = S.origTime, f = { id: uid(), i0: ix[0], i1: ix[1], t0: t[ix[0]], t1: t[ix[1]], category: $('flCat').value, note: $('flNote').value.trim(), created: nowIso() };
    S.flags.push(f); $('flNote').value = '';
    log('Section flagged', f.category + ', recorded time ' + hms(f.t0, 2) + '–' + hms(f.t1, 2) + (f.note ? ': ' + f.note : ''));
    renderFlags(); redraw();
  }
  function renderFlags() {
    $('flagList').innerHTML = S.flags.map(function (f, i) {
      return '<div class="op"><div><b>' + esc(f.category) + '</b><br>' + hms(f.t0, 2) + '–' + hms(f.t1, 2) + (f.note ? ' · ' + esc(f.note) : '') + '</div><button class="x" data-fr="' + i + '" title="Remove flag">×</button></div>';
    }).join('');
    $('flagList').querySelectorAll('[data-fr]').forEach(function (b) { b.onclick = function () { var f = S.flags.splice(+b.getAttribute('data-fr'), 1)[0]; log('Flag removed', f.category + ' ' + hms(f.t0, 2) + '–' + hms(f.t1, 2)); renderFlags(); redraw(); }; });
    $('rvFlag').checked = S.review.flagged; $('rvReason').value = S.review.reason || '';
  }

  // ======================= references =======================
  function loadRef(file) {
    return tdmsFromFile(file).then(function (got) {
      addRef(got.name, got.bytes, {});
      log('Reference loaded', got.name + ' · SHA-256 ' + S.refs[S.refs.length - 1].sha256);
    }).catch(function (e) { toast('Could not read reference "' + file.name + '": ' + e.message, true); });
  }
  function addRef(name, bytes, saved) {
    var td = readTdms(bytes), list = numericChannels(td), f = detectIn(list);
    if (!f.time || !f.bc) throw new Error('could not find time and Bc channels');
    var info = infoOf(td);
    var r = { id: saved.id || uid(), name: name, short: saved.short || (info['Test ID'] || name.replace(/\.tdms$/i, '')).slice(0, 30), sha256: window.sha256(bytes), bytes: bytes, info: info,
      time: f.time.data, bc: f.bc.data, temp: f.slurry ? f.slurry.data : null, tempName: f.slurry ? f.slurry.name : '',
      color: saved.color || REF_COLORS[S.refs.length % REF_COLORS.length], show: saved.show !== false, showBc: saved.showBc !== false, showTemp: saved.showTemp !== false, offset: saved.offset || 0, events: [] };
    td.groups.forEach(function (gg) { if (/event/i.test(gg.name)) gg.channels.forEach(function (c) { Object.keys(c.properties).forEach(function (k) { var m = /^\s*([\d.]+)\s*Bc\s*$/i.exec(k); if (m && typeof c.properties[k] === 'number') r.events.push({ value: +m[1], time: c.properties[k] }); }); }); });
    eventsOf(td).bc.forEach(function (e) { if (isFinite(e.time)) r.events.push({ value: e.value, time: e.time }); });
    S.refs.push(r); renderRefs(); redraw();
  }
  function renderRefs() {
    $('refList').innerHTML = S.refs.length ? S.refs.map(function (r, i) {
      return '<div class="ref" style="border-left-color:' + esc(r.color) + '"><div class="row"><input type="checkbox" data-rs="' + i + '"' + (r.show ? ' checked' : '') + '><b>' + esc(r.short) + '</b><span class="hint">' + esc(r.name) + '</span><button class="x" data-rx="' + i + '" style="margin-left:auto;border:none;background:none;cursor:pointer">×</button></div>' +
        '<div class="grid2"><label class="chk"><input type="checkbox" data-rb="' + i + '"' + (r.showBc ? ' checked' : '') + '> Bc</label><label class="chk"><input type="checkbox" data-rt="' + i + '"' + (r.showTemp ? ' checked' : '') + (r.temp ? '' : ' disabled') + '> Temperature</label>' +
        '<label>Colour <input type="color" data-rc="' + i + '" value="' + esc(r.color) + '"></label><label>Shift in time (s) <input type="number" step="any" data-ro="' + i + '" value="' + r.offset + '"></label></div>' +
        '<div class="hint">' + r.time.length + ' samples · ' + esc([r.info['Customer'], r.info['Test Date'] || r.info['Date Time']].filter(Boolean).join(' · ')) + '</div></div>';
    }).join('') : '<div class="hint">No references loaded.</div>';
    var L = $('refList');
    function on(sel, fn) { L.querySelectorAll(sel).forEach(function (el) { el.addEventListener('change', function () { fn(S.refs[+el.getAttribute(sel.slice(1, -1))], el); redraw(); }); }); }
    on('[data-rs]', function (r, el) { r.show = el.checked; });
    on('[data-rb]', function (r, el) { r.showBc = el.checked; });
    on('[data-rt]', function (r, el) { r.showTemp = el.checked; });
    on('[data-rc]', function (r, el) { r.color = el.value; renderRefs(); });
    on('[data-ro]', function (r, el) { r.offset = +el.value || 0; log('Reference shifted in time (view only)', r.name + ' by ' + r.offset + ' s'); });
    L.querySelectorAll('[data-rx]').forEach(function (b) { b.onclick = function () { var r = S.refs.splice(+b.getAttribute('data-rx'), 1)[0]; log('Reference removed', r.name); renderRefs(); redraw(); }; });
    $('cmpRef').innerHTML = S.refs.map(function (r, i) { return '<option value="' + i + '">' + esc(r.short) + '</option>'; }).join('');
  }
  function interpAt(t, d, x) {
    // linear interpolation of the reference at time x, only for the comparison; NaN outside the reference's time range
    var i = C.lowerBound(t, x); if (i <= 0) return t[0] === x ? d[0] : NaN; if (i >= t.length) return NaN;
    var t0 = t[i - 1], t1 = t[i]; return t1 === t0 ? d[i] : d[i - 1] + (d[i] - d[i - 1]) * (x - t0) / (t1 - t0);
  }
  function runCompare() {
    var r = S.refs[+$('cmpRef').value]; if (!r) { toast('Load a reference first.', true); return; }
    var useShown = $('cmpWhat').value === 'shown', set = useShown ? shownSet() : { time: S.origTime, get: function (id) { return chById(id).data; } };
    var bs = bcSeries(), ts = tempSeries();
    var t = set.time, cb = bs ? set.get(bs.chId) : null, ct = ts ? set.get(ts.chId) : null, off = +r.offset || 0;
    var rt = Float64Array.from(r.time, function (v) { return v + off; });
    var dB = new Float64Array(t.length), dT = new Float64Array(t.length);
    var bcTol = +$('cmpBcTol').value, tTol = +$('cmpTTol').value, stat = { b: { max: 0, at: -1, sum: 0, n: 0 }, t: { max: 0, at: -1, sum: 0, n: 0 } }, devs = [];
    var cur = null;
    for (var i = 0; i < t.length; i++) {
      dB[i] = cb ? cb[i] - interpAt(rt, r.bc, t[i]) : NaN;
      dT[i] = ct && r.temp ? ct[i] - interpAt(rt, r.temp, t[i]) : NaN;
      [['b', dB[i], bcTol, 'Bc'], ['t', dT[i], tTol, 'Temperature']].forEach(function (q) {
        if (!isFinite(q[1])) return; var s = stat[q[0]], a = Math.abs(q[1]);
        s.sum += a; s.n++; if (a > s.max) { s.max = a; s.at = i; }
      });
      var over = (isFinite(dB[i]) && Math.abs(dB[i]) > bcTol) || (isFinite(dT[i]) && Math.abs(dT[i]) > tTol);
      if (over) { if (!cur) { cur = { i0: i, i1: i }; devs.push(cur); } else cur.i1 = i; } else cur = null;
    }
    S.diff = { ref: r, time: t, dB: dB, dT: dT, label: useShown && S.view !== 'original' ? 'shown (' + S.view + ')' : 'original' };
    var h = '<table class="t" style="margin-top:6px"><tr><th></th><th>Largest difference</th><th>At</th><th>Mean |difference|</th></tr>' +
      '<tr><td>Bc</td><td class="n">' + (stat.b.at >= 0 ? dB[stat.b.at].toFixed(2) : '—') + '</td><td>' + (stat.b.at >= 0 ? hms(t[stat.b.at]) : '') + '</td><td class="n">' + (stat.b.n ? (stat.b.sum / stat.b.n).toFixed(2) : '—') + '</td></tr>' +
      '<tr><td>Temperature</td><td class="n">' + (stat.t.at >= 0 ? dT[stat.t.at].toFixed(2) : '—') + '</td><td>' + (stat.t.at >= 0 ? hms(t[stat.t.at]) : '') + '</td><td class="n">' + (stat.t.n ? (stat.t.sum / stat.t.n).toFixed(2) : '—') + '</td></tr></table>';
    h += '<div class="axtitle">Bc thresholds</div><table class="t"><tr><th>Bc</th><th>This test (' + esc(S.diff.label) + ')</th><th>Reference</th><th>Difference</th></tr>';
    var ths = S.events.filter(function (e) { return e.fromFile; }).map(function (e) { return e.value; }); if (!ths.length) ths = [30, 50, 70, 100];
    ths.forEach(function (v) {
      var i1 = cb ? firstAtOrAbove(cb, t, v) : -1, ta = i1 >= 0 ? t[i1] : NaN;
      var re = r.events.filter(function (e) { return e.value === v; })[0], j = firstAtOrAbove(r.bc, r.time, v), tb = re ? re.time + off : (j >= 0 ? rt[j] : NaN);
      h += '<tr><td>' + v + '</td><td>' + (isFinite(ta) ? hms(ta) : 'not reached') + '</td><td>' + (isFinite(tb) ? hms(tb) + (re ? ' (file)' : ' (from data)') : 'not reached') + '</td><td>' + (isFinite(ta) && isFinite(tb) ? (ta >= tb ? '+' : '-') + hms(Math.abs(ta - tb)) : '') + '</td></tr>';
    });
    h += '</table><div class="axtitle">Sections over the limits (' + devs.length + ')</div>';
    h += devs.length ? '<table class="t"><tr><th>From</th><th>To</th><th>Samples</th><th></th></tr>' + devs.slice(0, 40).map(function (d, k) { return '<tr><td>' + hms(t[d.i0]) + '</td><td>' + hms(t[d.i1]) + '</td><td>' + (d.i1 - d.i0 + 1) + '</td><td><button class="btn small" data-dz="' + k + '">Show</button></td></tr>'; }).join('') + '</table>' + (devs.length > 40 ? '<div class="hint">First 40 shown.</div>' : '') : '<div class="hint">None.</div>';
    h += '<div class="hint">Differences use the reference value linearly interpolated at this test\'s sample times, only for this comparison. Neither test\'s data is changed.</div>';
    $('cmpOut').innerHTML = h;
    $('cmpOut').querySelectorAll('[data-dz]').forEach(function (b) { b.onclick = function () { var d = devs[+b.getAttribute('data-dz')]; pushHistory(); var pad = Math.max(300, (t[d.i1] - t[d.i0]) * 0.5); S.cfg.axes.x.min = t[d.i0] - pad; S.cfg.axes.x.max = t[d.i1] + pad; S.selection = [t[d.i0], t[d.i1]]; syncAxisInputs(); redraw(); }; });
    log('Compared with reference', r.name + ' against ' + S.diff.label + ' data');
    $('diffWrap').classList.toggle('hidden', !$('cmpChart').checked); resize();
  }
  function drawDiff() {
    var D = S.diff, w = dcv.width / dpr, h = dcv.height / dpr;
    dctx.setTransform(1, 0, 0, 1, 0, 0); dctx.clearRect(0, 0, dcv.width, dcv.height); dctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    function rng(a) { var m = 0; for (var i = 0; i < a.length; i++) if (isFinite(a[i])) m = Math.max(m, Math.abs(a[i])); var st = C.niceStep(2 * m || 2, 4); var top = Math.ceil((m || 1) / st) * st; return [-top, top]; }
    var rb = rng(D.dB), rt = rng(D.dT), st = baseStyle({ showTitle: true, title: 'Difference: this test (' + D.label + ') minus reference ' + D.ref.short, subtitle: '', titleSize: 12, tickSize: 10, labelSize: 11, legendSize: 10, legend: 'top-right', eventBox: false });
    C.draw(new C.CanvasRenderer(dctx), w, h, {
      time: D.time, monotonic: true, events: [], style: st, selection: null,
      series: [{ label: 'Bc difference', color: '#1565c0', width: 1.5, axis: 'bc', data: D.dB, visible: true }, { label: 'Temperature difference', color: '#d32f2f', width: 1.5, axis: 'temp', data: D.dT, visible: true }],
      axes: { x: { min: S.cfg.axes.x.min, max: S.cfg.axes.x.max, step: S.cfg.axes.x.step > 0 ? S.cfg.axes.x.step * 60 : 0, format: S.cfg.axes.x.format, label: '' },
        bc: { min: rb[0], max: rb[1], label: 'Δ Bc', grid: true }, temp: { min: rt[0], max: rt[1], label: 'Δ Temp', grid: false }, press: { min: 0, max: 1 } }
    });
  }

  // ======================= UI build =======================
  function channelOptions(selected, includeSpecial) {
    var h = includeSpecial ? '<option value="__index"' + (selected === '__index' ? ' selected' : '') + '>Sample number (no time channel)</option>' : '';
    var groups = {}; S.channels.forEach(function (c) { (groups[c.group] = groups[c.group] || []).push(c); });
    Object.keys(groups).forEach(function (g) {
      h += '<optgroup label="' + esc(g) + '">';
      groups[g].forEach(function (c) {
        h += '<option value="' + esc(c.id) + '"' + (c.id === selected ? ' selected' : '') + '>' + esc(c.name) + ' (' + c.length + (c.unit ? ', ' + esc(c.unit) : '') + ')' + (c.daqmx ? ' [raw DAQmx]' : '') + '</option>';
        if (includeSpecial && c.props && c.props.wf_increment != null) { var v = '__wf:' + c.id; h += '<option value="' + esc(v) + '"' + (v === selected ? ' selected' : '') + '>  ↳ waveform timing of ' + esc(c.name) + '</option>'; }
      });
      h += '</optgroup>';
    });
    return h;
  }
  function buildUI() {
    var cfg = S.cfg, st = cfg.style;
    $('timeSel').innerHTML = channelOptions(cfg.timeId, true); $('timeHint').textContent = S.timeInfo;
    renderSeriesList(); renderYAxes(); syncAxisInputs();
    ['title', 'subtitle', 'titleSize', 'subtitleSize', 'tickSize', 'labelSize', 'legendSize', 'legend', 'gridColor', 'plotBackground', 'background', 'axisColor', 'eventColor'].forEach(function (k) { $(k).value = st[k]; });
    ['showTitle', 'boldLabels', 'eventLabels', 'eventBox', 'origFoot', 'readouts', 'dmHeader', 'boldTicks'].forEach(function (k) { $(k).checked = !!st[k]; }); $('eventLines').checked = st.eventLines !== false; $('xMinor').value = String(st.xMinor || 1); $('headerRows').value = st.headerRows || 4;
    $('xFormat').value = cfg.axes.x.format; $('xLabel').value = cfg.axes.x.label; $('xGrid').checked = !!cfg.axes.x.grid; $('xStep').value = cfg.axes.x.step;
    var ex = cfg.exp;
    ['pngW', 'pngH', 'pngScale', 'pdfLayout', 'pdfSize', 'pdfOrient', 'csvScope', 'csvCols'].forEach(function (k) { $(k).value = ex[k]; });
    ['pdfHeader', 'pdfEvents', 'pdfSchedule', 'pdfFooter'].forEach(function (k) { $(k).checked = !!ex[k]; });
    $('tplRanges').checked = !!cfg.tplRanges;
    $('pjClient').value = S.project.client; $('pjId').value = S.project.projectId; $('pjNotes').value = S.project.notes;
    renderEventChecks(); setMouse(S.mouse); renderFlags(); renderRefs(); renderExports();
    document.querySelectorAll('.vbtn').forEach(function (b) { b.classList.toggle('active', b.getAttribute('data-view') === S.view); });
    $('ovSource').classList.toggle('hidden', S.view !== 'overlay');
    renderOps(); renderEditTools();
  }
  function renderSeriesList() {
    var el = $('seriesList'); el.innerHTML = '';
    S.cfg.series.forEach(function (s, idx) {
      var div = document.createElement('div'); div.className = 'series'; div.style.borderLeftColor = s.color;
      div.innerHTML = '<div class="top"><input type="checkbox" data-k="visible"' + (s.visible ? ' checked' : '') + ' title="Show on chart"><select data-k="chId">' + channelOptions(s.chId, false) + '</select><button class="x" title="Remove series" data-del>×</button></div>' +
        '<div class="grid2"><label>Label <input type="text" data-k="label" value="' + esc(s.label) + '"></label><label>Readout name <input type="text" data-k="short" maxlength="8" value="' + esc(s.short || '') + '"></label></div>' +
        '<div class="grid3"><label>Scale <select data-k="axis">' + AXES.map(function (a) { return '<option value="' + a.key + '"' + (a.key === s.axis ? ' selected' : '') + '>' + a.name + ' (' + esc(S.cfg.axes[a.key].label) + ')</option>'; }).join('') + '</select></label>' +
        '<label>Colour <input type="color" data-k="color" value="' + esc(s.color) + '"></label><label>Width <input type="number" data-k="width" min="0" max="10" step="0.5" value="' + s.width + '"></label></div>' +
        '<div class="grid3"><label>Line <select data-k="dash">' + Object.keys(DASHES).map(function (d) { return '<option' + (d === s.dash ? ' selected' : '') + '>' + d + '</option>'; }).join('') + '</select></label>' +
        '<label class="chk" style="margin-top:18px"><input type="checkbox" data-k="markers"' + (s.markers ? ' checked' : '') + '> Sample dots</label></div>';
      div.addEventListener('input', function (e) {
        var k = e.target.getAttribute('data-k'); if (!k) return;
        var v = e.target.type === 'checkbox' ? e.target.checked : e.target.value; if (k === 'width') v = Math.max(0, +v || 0);
        s[k] = v; if (k === 'color') div.style.borderLeftColor = v;
        if (k === 'chId') { var c = chById(v); if (c) { s.label = c.name + (c.unit ? ' (' + prettyUnit(c.unit) + ')' : ''); div.querySelector('[data-k=label]').value = s.label; } applyTime(); $('timeHint').textContent = S.timeInfo; }
        if (k === 'axis' || k === 'chId' || k === 'visible') renderYAxes();
        if (k === 'chId' || k === 'label') { renderEditTools(); renderEvents(); }
        redraw();
      });
      div.querySelector('[data-del]').onclick = function () { S.cfg.series.splice(idx, 1); renderSeriesList(); renderYAxes(); renderEditTools(); redraw(); renderEvents(); };
      el.appendChild(div);
    });
  }
  function addSeries() {
    var used = {}; S.cfg.series.forEach(function (s) { used[s.chId] = 1; });
    var c = S.channels.filter(function (c) { return !used[c.id] && c.length === S.origTime.length; })[0] || S.channels[0];
    var axis = /press/i.test(c.name) ? 'press' : /temp/i.test(c.name) ? 'temp' : /bc|consist/i.test(c.name) ? 'bc' : 'aux';
    S.cfg.series.push({ role: 'extra', chId: c.id, axis: axis, color: PALETTE[S.cfg.series.length % PALETTE.length], width: 1.5, dash: 'solid', label: c.name + (c.unit ? ' (' + prettyUnit(c.unit) + ')' : ''), visible: true });
    renderSeriesList(); renderYAxes(); renderEditTools(); redraw();
  }
  function renderYAxes() {
    var el = $('yAxes'); el.innerHTML = '';
    var used = {}; S.cfg.series.forEach(function (s) { if (s.visible) used[s.axis] = 1; });
    AXES.forEach(function (A) {
      if (!used[A.key] && A.key !== 'bc' && A.key !== 'temp') return;
      var a = S.cfg.axes[A.key], div = document.createElement('div'); div.className = 'axisblock'; div.setAttribute('data-axis', A.key);
      div.innerHTML = '<div class="axtitle">' + A.name + ' <span class="hint">' + esc(a.label) + '</span><button class="btn small" data-auto>Auto</button></div>' +
        '<div class="grid2"><label>Side <select data-k="side"><option value="left">Left</option><option value="right">Right</option></select></label><label>Position <select data-k="order"><option value="0">Next to the plot</option><option value="1">Second out</option><option value="2">Third out</option><option value="3">Fourth out</option></select></label></div>' +
        '<div class="grid2"><label>Minimum <input type="number" step="any" data-k="min"></label><label>Maximum <input type="number" step="any" data-k="max"></label>' +
        '<label>Tick every <input type="number" step="any" min="0" data-k="step" placeholder="auto"></label><label>Decimals <input type="number" min="0" max="6" data-k="decimals" placeholder="auto"></label></div>' +
        '<label class="full">Label <input type="text" data-k="label"></label><div class="grid2"><label class="chk"><input type="checkbox" data-k="grid"> Grid lines</label><label>Axis colour <input type="color" data-k="color"></label>' +
        '<label class="chk"><input type="checkbox" data-k="hidden"> Hide this scale (curves still drawn to it)</label></div>';
      div.addEventListener('change', function (e) {
        var k = e.target.getAttribute('data-k'); if (!k) return;
        var v = e.target.type === 'checkbox' ? e.target.checked : e.target.value;
        if (k === 'min' || k === 'max') {
          var n = parseFloat(v); if (!isFinite(n)) { syncAxisInputs(); return; }
          var lo = k === 'min' ? n : a.min, hi = k === 'max' ? n : a.max;
          if (hi <= lo) { toast('The maximum has to be larger than the minimum.', true); syncAxisInputs(); return; }
          pushHistory(); a[k] = n;
        } else if (k === 'step') a.step = +v > 0 ? +v : '';
        else if (k === 'decimals') a.decimals = v === '' ? '' : Math.max(0, Math.min(6, Math.round(+v)));
        else if (k === 'color') a.color = v === '#000000' ? '' : v;
        else if (k === 'order') a.order = +v;
        else a[k] = v;
        syncAxisInputs(); redraw();
      });
      div.addEventListener('input', function (e) { if (e.target.getAttribute('data-k') === 'label') { a.label = e.target.value; redraw(); } });
      div.querySelector('[data-auto]').onclick = function () { pushHistory(); autoAxis(A.key); syncAxisInputs(); redraw(); };
      el.appendChild(div);
    });
    syncAxisInputs();
  }
  function syncAxisInputs() {
    var a = S.cfg.axes, ae = document.activeElement;
    function setv(el, v) { if (el && el !== ae) el.value = v; }
    setv($('xMin'), hms(a.x.min, 2)); setv($('xMax'), hms(a.x.max, 2));
    document.querySelectorAll('#yAxes .axisblock').forEach(function (div) {
      var ax = a[div.getAttribute('data-axis')];
      setv(div.querySelector('[data-k=min]'), +(+ax.min).toPrecision(10)); setv(div.querySelector('[data-k=max]'), +(+ax.max).toPrecision(10));
      setv(div.querySelector('[data-k=step]'), ax.step); setv(div.querySelector('[data-k=decimals]'), ax.decimals); setv(div.querySelector('[data-k=label]'), ax.label);
      setv(div.querySelector('[data-k=side]'), ax.side || 'right'); setv(div.querySelector('[data-k=order]'), String(ax.order || 0));
      div.querySelector('[data-k=grid]').checked = !!ax.grid; div.querySelector('[data-k=hidden]').checked = !!ax.hidden; setv(div.querySelector('[data-k=color]'), ax.color || '#000000');
    });
  }
  function renderEventChecks() {
    var el = $('eventChecks');
    if (!S.events.length) { el.innerHTML = '<div class="hint">This file has no Bc events recorded.</div>'; return; }
    verifyEvents();
    el.innerHTML = S.events.map(function (e, i) { return '<label class="chk"><input type="checkbox" data-i="' + i + '"' + (e.show ? ' checked' : '') + '> ' + esc(e.summary) + (e.fromFile ? ' (recorded)' : ' <button class="btn small" data-del="' + i + '">Remove</button>') + '</label>'; }).join('');
    el.querySelectorAll('input').forEach(function (inp) { inp.onchange = function () { var e = S.events[+inp.getAttribute('data-i')]; e.show = inp.checked; if (e.fromFile) S.cfg.eventsShown[e.id] = inp.checked; redraw(); renderEvents(); }; });
    el.querySelectorAll('[data-del]').forEach(function (b) { b.onclick = function (ev) { ev.preventDefault(); var e = S.events[+b.getAttribute('data-del')]; S.events.splice(S.events.indexOf(e), 1); S.cfg.customBc = S.cfg.customBc.filter(function (v) { return v !== e.value; }); renderEvents(); redraw(); }; });
  }
  function setMouse(m) {
    S.mouse = m;
    document.querySelectorAll('.segbtn').forEach(function (b) { b.classList.toggle('active', b.getAttribute('data-mode') === m); });
    ov.style.cursor = m === 'pan' ? 'grab' : 'crosshair';
    if (m === 'point' && (S.view === 'corrected' || S.view === 'simulated')) { $('edTool').value = 'setpoint'; ED.tool = 'setpoint'; renderParams(); }
  }

  // ======================= bottom tabs =======================
  function renderTabs() { renderInfo(); renderEvents(); renderSchedule(); renderData(); renderLog(); renderStructure(); }
  function kvTable(obj, types) {
    var keys = Object.keys(obj || {}); if (!keys.length) return '<div class="hint">None.</div>';
    return '<table class="t kv">' + keys.map(function (k) { return '<tr><td>' + esc(k) + '</td><td>' + esc(exact(obj[k])) + (types && types[k] ? ' <span class="hint">' + esc(types[k]) + '</span>' : '') + '</td></tr>'; }).join('') + '</table>';
  }
  /* the copy that receives a change: the one on screen, or the Edited copy when the original is shown */
  function ensureEditable() {
    var ws = activeWs(); if (ws) return ws;
    setView('corrected');
    return S.corrected;
  }
  function renderInfo() {
    if (!S.tdms) return;
    var cur = viewWs(), ws = cur || S.corrected, edit = S.view !== 'overlay', h = '';
    var file = testInfo(), meta = ws.meta || {}, n = ws.ops.filter(function (o) { return o.enabled !== false; }).length, ml = wsMetaLines(ws).length;
    if (cur && (n || ml)) h = '<div class="hint" style="margin:2px 0 8px">' + n + ' edit step' + (n === 1 ? '' : 's') + ' to the curves and ' + ml + ' typed change' + (ml === 1 ? '' : 's') + ' to test details and results. The original file stays as it was.</div>';
    h += '<h3 style="margin:4px 0 8px">Test information</h3>' + (edit ? '<div class="hint">Type a new value and press Enter. Clear a box to go back to the file\'s value. Undo takes it back.</div>' : '');
    h += '<table class="t"><tr><th>Field</th><th>In the file</th><th>' + 'New value' + '</th><th></th></tr>';
    var keys = Object.keys(file).concat(HAND_FIELDS.filter(function (k) { return !file.hasOwnProperty(k); })).concat(Object.keys(meta).filter(function (k) { return !file.hasOwnProperty(k) && HAND_FIELDS.indexOf(k) < 0; }));
    keys.forEach(function (k) {
      var fv = file.hasOwnProperty(k) ? exact(file[k]) : '', mv = meta[k] != null ? meta[k] : '', changed = mv !== '';
      var tagT = !changed ? '' : (file.hasOwnProperty(k) ? '<span class="bad">changed</span>' : '<span class="bad">entered by hand</span>');
      h += '<tr><td>' + esc(k) + '</td><td>' + (file.hasOwnProperty(k) ? esc(fv) : '<span class="hint">not in the file</span>') + '</td><td>' + (edit ? '<input type="text" data-mk="' + esc(k) + '" value="' + esc(changed ? mv : '') + '" placeholder="' + esc(fv || 'type a value') + '" style="width:100%">' : esc(changed ? mv : fv)) + '</td><td>' + tagT + '</td></tr>';
    });
    h += '</table>' + (edit ? '<div class="row"><input type="text" id="mkNew" placeholder="Another field name"><button class="btn small" id="mkAdd">Add field</button></div>' : '');
    // events and results, editable here too
    if (S.events.length) {
      var set = cur ? shownSet() : { time: S.origTime, get: function (id) { return chById(id).data; } };
      h += '<h3 style="margin:14px 0 8px">Events and results</h3><table class="t"><tr><th>Bc</th><th>In the file</th><th>Shown</th><th>' + (edit ? 'Type a time (hh:mm:ss)' : 'Typed') + '</th></tr>';
      S.events.forEach(function (e) {
        var r = cur ? wsEventTime(ws, set, e) : { time: e.time }, typed = ws.events && ws.events[e.id] != null ? hms(+ws.events[e.id]) : '';
        h += '<tr><td>' + trimBc(e.value) + '</td><td>' + (isFinite(e.time) ? hms(e.time) : 'not stored') + '</td><td>' + (isFinite(r.time) ? hms(r.time) : 'not reached') + '</td><td>' + (edit ? '<input type="text" data-rt="' + esc(e.id) + '" value="' + esc(typed) + '" placeholder="hh:mm:ss" style="width:110px">' : esc(typed)) + '</td></tr>';
      });
      h += '</table>';
    }
    h += '<h3 style="margin:14px 0 8px">Original file</h3><table class="t kv"><tr><td>File name</td><td>' + esc(S.file.name) + '</td></tr><tr><td>Size</td><td>' + S.file.size.toLocaleString() + ' bytes</td></tr>' +
      '<tr><td>SHA-256</td><td class="mono">' + esc(S.file.sha256) + '</td></tr><tr><td>Samples on the time axis</td><td>' + S.origTime.length + '</td></tr>' +
      '<tr><td>Time range</td><td>' + hms(S.origTime[0], 2) + ' to ' + hms(S.origTime[S.origTime.length - 1], 2) + '</td></tr></table>' + kvTable(S.tdms.properties, S.tdms.propertyTypes);
    $('tab-info').innerHTML = h;
    if (!edit) return;
    $('tab-info').querySelectorAll('[data-mk]').forEach(function (inp) {
      inp.onchange = function () { setInfoValue(inp.getAttribute('data-mk'), inp.value); };
    });
    $('tab-info').querySelectorAll('[data-rt]').forEach(function (inp) {
      inp.onchange = function () { setTypedEvent(inp.getAttribute('data-rt'), inp.value, inp); };
    });
    $('mkAdd').onclick = function () { var k = $('mkNew').value.trim(); if (!k) return; if ((ws.meta || {}).hasOwnProperty(k) || testInfo().hasOwnProperty(k)) { toast('That field is already in the list.', true); return; } var w = ensureEditable(); wsChange(w, function () { w.meta[k] = '-'; }, 'Test information field added', k); };
  }
  /* a typed test information value for the copy being edited; '' (or the file's own value) goes back to the file */
  function setInfoValue(k, val) {
    var v = String(val).trim(), w = activeWs() || S.corrected, old = (w.meta || {})[k] || '', file = testInfo();
    if (file.hasOwnProperty(k) && v === exact(file[k])) v = '';
    if (v === old) return false;
    w = ensureEditable();
    wsChange(w, function () { if (v === '') delete w.meta[k]; else w.meta[k] = v; }, 'Test information changed', k + ': ' + (old ? '"' + old + '"' : 'file value') + ' → ' + (v ? '"' + v + '"' : 'file value'));
    return true;
  }
  function setTypedEvent(id, val, inp) {
    var e = S.events.filter(function (x) { return x.id === id; })[0], v = String(val).trim(), sec = v === '' ? null : parseHms(v);
    if (!e) return;
    if (v !== '' && !(sec >= 0)) { toast('Type the time like 7:00, 7:00:00 or 6h:49m, or clear the box.', true); if (inp) inp.value = ''; return; }
    var w = ensureEditable();
    if (sec == null) { wsChange(w, function () { delete w.events[id]; }, 'Event result changed', trimBc(e.value) + ' Bc: back to the time read from the curve'); return; }
    // where this copy's Bc curve reaches the value now
    var r = computeWs(w), bs = bcSeries(), T = r.time, i = -1;
    if (bs) i = firstAtOrAbove(r.channels[bs.chId] || chById(bs.chId).data, T, e.value);
    var label = trimBc(e.value) + ' Bc';
    if (i <= 0 || Math.abs(T[i] - sec) < 0.5) {
      wsChange(w, function () { w.events[id] = sec; }, 'Event result changed', label + ': typed as ' + hms(sec)); return;
    }
    var factor = (sec - T[0]) / (T[i] - T[0]);
    if (!(factor > 0.05 && factor < 20)) { wsChange(w, function () { w.events[id] = sec; }, 'Event result changed', label + ': typed as ' + hms(sec)); return; }
    ask(label + ' is now reached at ' + hms(T[i]) + '. Stretch the whole test in time so it is reached at ' + hms(sec) + '?\n\nAll curves (Bc, temperatures, pressure and the rest) are ' + (factor > 1 ? 'stretched' : 'compressed') + ' together from the start up to that point, and everything after it moves with it. Choose "Only change the result" to keep the curves as they are and change only the time shown in the results table.',
      { ok: 'Stretch the test', cancel: 'Only change the result' }).then(function (yes) {
      if (!yes) { wsChange(w, function () { w.events[id] = sec; }, 'Event result changed', label + ': typed as ' + hms(sec) + ' (curves unchanged)'); return; }
      var op = { id: uid(), tool: 'timescale', target: null, targetRef: null, targetLabel: 'time axis (all curves)', i0: 0, i1: i, t0: T[0], t1: T[i], params: { factor: factor }, enabled: true, created: nowIso(), source: 'typed ' + label + ' time' };
      wsChange(w, function () { w.ops.push(op); delete w.events[id]; }, 'Test stretched to a typed result', label + ' moved from ' + hms(T[i]) + ' to ' + hms(sec) + ' (time factor ' + factor.toFixed(4) + ' from the start to that point)');
      var end = computeWs(w).time; end = end[end.length - 1];
      if (end > S.cfg.axes.x.max) { S.cfg.axes.x.max = Math.ceil(end / 1800) * 1800 + 1800; syncAxisInputs(); redraw(); }
      toast(label + ' is now at ' + hms(sec) + '. Undo takes it back.');
    });
  }

  function renderEvents() {
    if (!S.tdms) return;
    verifyEvents();
    var t = S.origTime, bs = bcSeries(), d = bs ? chById(bs.chId).data : null, h = '<h3 style="margin:4px 0 6px">Recorded Bc events</h3>';
    if (!S.events.length) h += '<div class="hint">No Bc events in this file.</div>';
    else {
      h += '<div class="hint">Recorded events come from the file\'s Events record and never change. The check column finds the first recorded Bc sample at or above each threshold and compares its time.</div>';
      h += '<table class="t"><tr><th>Threshold</th><th>Source</th><th>Elapsed (hh:mm:ss)</th><th>Elapsed (s)</th><th>First recorded sample ≥ threshold</th><th>Bc there</th><th>Check</th><th>On chart</th></tr>';
      S.events.forEach(function (e, i) {
        var chk = '—';
        if (e.sampleIdx >= 0 && e.fromFile) { var diff = t[e.sampleIdx] - e.time; chk = Math.abs(diff) < 1e-6 ? '<span class="ok">Same time</span>' : '<span class="bad">Differs by ' + diff.toFixed(3) + ' s</span>'; }
        else if (!e.fromFile) chk = 'From data';
        h += '<tr><td>' + esc(e.valueText) + '</td><td>' + (e.fromFile ? 'File (' + esc(e.source) + ')' : 'Computed from data') + '</td><td class="n">' + hms(e.time, 2) + '</td><td class="n">' + esc(isFinite(e.time) ? exact(e.time) : (e.fromFile ? 'not stored in the file' : 'not reached')) + '</td><td class="n">' + (e.sampleIdx >= 0 ? '#' + (e.sampleIdx + 1) + ' at ' + exact(t[e.sampleIdx]) + ' s' : 'not reached') + '</td><td class="n">' + (e.sampleIdx >= 0 && d ? exact(d[e.sampleIdx]) : '') + '</td><td>' + chk + '</td><td><input type="checkbox" data-ev="' + i + '"' + (e.show ? ' checked' : '') + '></td></tr>';
      });
      h += '</table>';
    }
    if (S.view !== 'original' && bs) {
      var set = shownSet(), ed = set.get(bs.chId), ews = viewWs(), canEdit = S.view !== 'overlay';
      h += '<h3 style="margin:14px 0 6px">Events and results in ' + esc(wsName(ews)) + '</h3><div class="hint">Each result is read from the Bc curve unless you type a time for it.</div><table class="t"><tr><th>Bc</th><th>In the file</th><th>From this copy\'s curve</th><th>Typed for this copy (hh:mm:ss)</th><th>Shown</th><th>Change from the file</th></tr>';
      S.events.forEach(function (e) {
        var i = firstAtOrAbove(ed, set.time, e.value), tc = i >= 0 ? set.time[i] : NaN, r = wsEventTime(ews, set, e), te = r.time, typed = r.typed ? hms(+ews.events[e.id]) : '';
        h += '<tr><td>' + trimBc(e.value) + '</td><td>' + (isFinite(e.time) ? hms(e.time) : (e.fromFile ? 'not stored' : '')) + '</td><td>' + (isFinite(tc) ? hms(tc) : 'not reached') + '</td><td>' + (canEdit ? '<input type="text" data-evt="' + esc(e.id) + '" value="' + esc(typed) + '" placeholder="from the curve" style="width:100px">' : esc(typed)) + '</td><td>' + (isFinite(te) ? hms(te) : 'not reached') + '</td><td>' + (isFinite(te) && isFinite(e.time) ? (te >= e.time ? '+' : '-') + hms(Math.abs(te - e.time)) : '') + '</td></tr>';
      });
      h += '</table>';
    }
    if (S.pointReadings.length) h += '<h3 style="margin:14px 0 6px">Bc at set times (from the file)</h3><table class="t"><tr><th>Time</th><th>Bc (file)</th><th>Source</th></tr>' + S.pointReadings.map(function (r) { return '<tr><td>' + esc(r.key) + '</td><td class="n">' + exact(r.bc) + '</td><td>' + esc(r.source) + '</td></tr>'; }).join('') + '</table>';
    $('tab-events').innerHTML = h;
    $('tab-events').querySelectorAll('[data-evt]').forEach(function (inp) {
      inp.onchange = function () { setTypedEvent(inp.getAttribute('data-evt'), inp.value, inp); };
    });
    $('tab-events').querySelectorAll('[data-ev]').forEach(function (inp) { inp.onchange = function () { var e = S.events[+inp.getAttribute('data-ev')]; e.show = inp.checked; if (e.fromFile) S.cfg.eventsShown[e.id] = inp.checked; renderEventChecks(); redraw(); }; });
    renderEventChecks();
  }
  function scheduleTable() {
    var g = S.tdms.groups.filter(function (g) { return /profile|schedule/i.test(g.name); })[0];
    if (!g || !g.channels.length) { var m = recipes().filter(function (r) { return r.match; })[0]; return m ? { group: m.name + ' (stored schedule that fits the recording)', head: m.head, rows: m.rows } : null; }
    var n = Math.max.apply(null, g.channels.map(function (c) { return c.length; })), rows = [];
    for (var i = 0; i < n; i++) rows.push(g.channels.map(function (c) { return i < c.data.length ? exact(c.data[i]) : ''; }));
    return { group: g.name, head: g.channels.map(function (c) { return c.name; }), rows: rows };
  }
  function renderSchedule() {
    var g = S.tdms.groups.filter(function (g) { return /profile|schedule/i.test(g.name); })[0], s = g && g.channels.length ? scheduleTable() : null, h = '<div id="motorBox"></div>';
    if (s) h += '<h3 style="margin:14px 0 6px">Test schedule (from the file\'s "' + esc(s.group) + '" group)</h3>' + tableHtml(s.head, s.rows);
    var rs = recipes();
    if (rs.length) {
      h += '<h3 style="margin:14px 0 6px">Stored schedules in the file (' + rs.length + ')</h3><div class="hint">The file keeps the instrument\'s saved schedules ("Recipe" groups) but doesn\'t say which one was run. A schedule is marked when its temperature and pressure set points and its motor-off steps fit the recorded set point and motor channels.</div>';
      rs.forEach(function (r) {
        h += '<details' + (r.match ? ' open' : '') + '><summary>' + esc(r.name) + (r.match ? ' <span class="ok">fits the recording</span>' : '') + ' · ' + r.rows.length + ' steps · total ' + hms(r.total) + '</summary>' + tableHtml(r.head, r.rows) + '</details>';
      });
    }
    if (!s && !rs.length) h += '<div class="hint">No test schedule in this file.</div>';
    $('tab-schedule').innerHTML = h; renderMotor();
  }
  function tableHtml(head, rows) { return '<table class="t"><tr>' + head.map(function (x) { return '<th>' + esc(x) + '</th>'; }).join('') + '</tr>' + rows.map(function (r) { return '<tr>' + r.map(function (x) { return '<td>' + esc(x) + '</td>'; }).join('') + '</tr>'; }).join('') + '</table>'; }
  function chByName(re, group) { return S.channels.filter(function (c) { return re.test(c.name) && (!group || group.test(c.group)) && c.length === S.origTime.length; })[0] || null; }
  var _recipes = null;
  /* the "Recipe" groups of newer files: one row per step (duration, temperature and pressure set points, motor) */
  function recipes() {
    if (_recipes && _recipes.tdms === S.tdms) return _recipes.list;
    var list = [], spT = chByName(/^temperature\s*sp$/i, /^data$/i), spP = chByName(/^pressure\s*sp$/i, /^data$/i), mot = motorChannel();
    S.tdms.groups.forEach(function (g) {
      if (!/^recipe\s*\d+$/i.test(g.name)) return;
      function col(n) { return g.channels.filter(function (c) { return c.name.toLowerCase() === n.toLowerCase(); })[0]; }
      var tt = col('TemperatureTime') || col('SaveTime'), tsp = col('TemperatureSP'), psp = col('PressureSP'), mo = col('Motor'), cool = col('Coolant');
      if (!tt || !tt.data || !tt.data.length) return;
      var rows = [], total = 0, offs = [], ok = true;
      for (var i = 0; i < tt.data.length; i++) {
        var dur = +tt.data[i], mtxt = mo && mo.data ? String(mo.data[i]) : '', mm = /^\s*([\d.]+)\s*RPM/i.exec(mtxt), rpm = mm ? +mm[1] : NaN;
        if (rpm === 0) offs.push([total, total + dur]);
        rows.push([String(i + 1), hms(total), hms(dur), tsp ? exact(tsp.data[i]) : '', psp ? exact(psp.data[i]) : '', isFinite(rpm) ? String(rpm) : mtxt, cool ? exact(cool.data[i]) : '']);
        total += dur;
      }
      function lastNum(c) { if (!c || !c.data) return NaN; for (var k = c.data.length - 1; k >= 0; k--) if (isFinite(+c.data[k])) return +c.data[k]; return NaN; }
      function maxOf(c) { var m = -Infinity; for (var k = 0; k < c.data.length; k++) if (isFinite(c.data[k]) && c.data[k] > m) m = c.data[k]; return m; }
      var checks = 0;
      if (spT && tsp) { checks++; if (Math.abs(maxOf(spT) - lastNum(tsp)) > 0.6) ok = false; }
      if (spP && psp) { checks++; if (Math.abs(maxOf(spP) - lastNum(psp)) > 1.5) ok = false; }
      if (mot) {
        checks++; var iv = motorIntervals(S.origTime, mot.data).filter(function (x) { return !x.on && x.t1 < S.origTime[S.origTime.length - 1]; });
        var recOff = offs.filter(function (o) { return o[0] < S.origTime[S.origTime.length - 1]; });
        if (iv.length !== recOff.length || iv.some(function (x, k) { return Math.abs(x.t0 - recOff[k][0]) > 60 || Math.abs(x.t1 - recOff[k][1]) > 60; })) ok = false;
      }
      list.push({ name: g.name, head: ['Step', 'Starts at', 'Duration', 'Temperature SP', 'Pressure SP', 'Motor (RPM)', 'Coolant'], rows: rows, total: total, match: ok && checks >= 2 });
    });
    list.sort(function (a, b) { return (+a.name.replace(/\D/g, '')) - (+b.name.replace(/\D/g, '')); });
    _recipes = { tdms: S.tdms, list: list }; return list;
  }
  function motorChannel() { return chByName(/^motor(\s*rpm)?$/i, /^data$/i) || chByName(/motor|stirr/i); }
  /* on/off intervals of the motor channel; "on" means above 0 RPM */
  function motorIntervals(t, d) {
    var out = [], n = Math.min(t.length, d.length), cur = null;
    for (var i = 0; i < n; i++) {
      if (!isFinite(d[i]) || !isFinite(t[i])) continue;
      var on = d[i] > 0;
      if (!cur || cur.on !== on) { if (cur) { cur.t1 = t[i]; out.push(cur); } cur = { on: on, i0: i, i1: i, t0: t[i], t1: t[i], sum: 0, cnt: 0 }; }
      cur.i1 = i; if (on) { cur.sum += d[i]; cur.cnt++; }
    }
    if (cur) { cur.t1 = t[cur.i1]; out.push(cur); }
    out.forEach(function (x) { x.rpm = x.cnt ? x.sum / x.cnt : 0; x.dur = x.t1 - x.t0; });
    return out;
  }
  function renderMotor() {
    var box = $('motorBox'); if (!box || !S.tdms) return;
    var mc = motorChannel();
    if (!mc) { box.innerHTML = '<h3 style="margin:4px 0 6px">Motor and stirring</h3><div class="hint">No motor channel in this file.</div>'; return; }
    var set = shownSet(), ws = activeWs(), d = set.get(mc.id), iv = motorIntervals(set.time, d), onT = 0, offT = 0;
    iv.forEach(function (x) { if (x.on) onT += x.dur; else offT += x.dur; });
    var edited = S.view !== 'original' && set.edited[mc.id];
    var h = '<h3 style="margin:4px 0 6px">Motor and stirring' + (S.view !== 'original' ? ' <span class="hint">(' + esc(wsName(viewWs())) + ')</span>' : '') + '</h3>' +
      '<div class="hint">Read from the "' + esc(mc.group + ' / ' + mc.name) + '" channel: the motor counts as on above 0 RPM.' + (edited ? ' <b>This copy\'s motor channel has been edited.</b>' : '') + '</div>' +
      '<table class="t kv"><tr><td>Total stirring time (motor on)</td><td><b>' + hms(onT) + '</b></td></tr><tr><td>Motor off</td><td>' + hms(offT) + '</td></tr></table>' +
      '<table class="t"><tr><th>Motor</th><th>From</th><th>To</th><th>Duration</th><th>Average RPM</th>' + (ws ? '<th>Change in this copy</th>' : '') + '</tr>';
    iv.forEach(function (x, k) {
      h += '<tr><td>' + (x.on ? 'On' : '<b>Off</b>') + '</td><td>' + hms(x.t0) + '</td><td>' + hms(x.t1) + '</td><td>' + hms(x.dur) + '</td><td class="n">' + (x.on ? x.rpm.toFixed(1) : '0') + '</td>' +
        (ws ? '<td><button class="btn small" data-msel="' + k + '">Select on chart</button> ' + (x.on ? '<button class="btn small" data-moff="' + k + '">Switch off here</button>' : '<button class="btn small" data-mon="' + k + '">Switch on here</button>') + '</td>' : '') + '</tr>';
    });
    box.innerHTML = h + '</table>' + (ws ? '' : '<div class="hint">Switch to Edited copy or Simulated to change motor on and off times. Changes go into that copy only.</div>');
    function runRpm() { var r = iv.filter(function (x) { return x.on; }); return r.length ? Math.round(r[0].rpm) : 150; }
    function setMotor(x, val, what) {
      var op = { id: uid(), tool: 'setvalue', target: mc.id, targetRef: refOf(mc.id), targetLabel: mc.name, i0: x.i0, i1: x.i1, t0: set.time[x.i0], t1: set.time[x.i1], params: { value: val }, enabled: true, created: nowIso() };
      op.stats = E.stats(d, E.applyOne(op, set.time, function () { return d; }).data, x.i0, x.i1);
      wsChange(ws, function () { ws.ops.push(op); }, 'Motor ' + what, describeOp(op));
    }
    box.querySelectorAll('[data-msel]').forEach(function (b) { b.onclick = function () { var x = iv[+b.getAttribute('data-msel')]; S.selection = [x.t0, x.t1]; ED.i0 = x.i0; ED.i1 = x.i1; $('edTarget').value = mc.id; renderSection(); redraw(); toast('Section selected. Pick a tool in the Edit panel, such as "Set the section to one value".'); }; });
    box.querySelectorAll('[data-moff]').forEach(function (b) { b.onclick = function () { setMotor(iv[+b.getAttribute('data-moff')], 0, 'switched off'); }; });
    box.querySelectorAll('[data-mon]').forEach(function (b) { b.onclick = function () { setMotor(iv[+b.getAttribute('data-mon')], runRpm(), 'switched on'); }; });
  }
  function dataColumns(mode) {
    if (mode === 'plotted') return S.cfg.series.map(function (s) { return chById(s.chId); }).filter(function (c, i, arr) { return c && arr.indexOf(c) === i; });
    return S.channels.filter(function (c) { return c.length === S.origTime.length && c.id !== S.cfg.timeId; });
  }
  function renderData() {
    var cols = dataColumns('all'), t = S.origTime, per = 100, pages = Math.ceil(t.length / per), set = shownSet(), ws = activeWs(), edView = S.view !== 'original', canEdit = S.view !== 'overlay';
    S.dataPage = Math.max(0, Math.min(S.dataPage, pages - 1));
    var a = S.dataPage * per, b = Math.min(t.length, a + per), simTime = S.view === 'simulated' || S.view === 'corrected';
    var h = edView ? '<div class="hint">These are the values in <b>' + esc(wsName(viewWs())) + '</b> (' + esc(wmText()) + '). Shaded cells differ from the recording; point at one to see the recorded value. ' + (canEdit ? 'Click a value to change it; each change is one undoable step in the edit log.' + (simTime ? ' You can also change a time, which moves that sample and every later one.' : '') : 'Switch to Edited copy or Simulated to change values.') + ' Click a sample number to show that point on the chart.</div>'
      : '<div class="hint">The stored values at full precision, exactly as in the file. <b>Click any value to change it</b>: the change goes into the Edited copy and the screen switches to it; the original file stays unchanged. Click a sample number to show that point on the chart.</div>';
    h += '<div class="pager"><button class="btn small" id="pgPrev">‹ Prev</button><span>Rows ' + (a + 1) + '–' + b + ' of ' + t.length + '</span><button class="btn small" id="pgNext">Next ›</button><span>Go to sample # <input id="goSample" type="number" min="1" max="' + t.length + '"></span><span>Go to time <input id="goTime" type="text" placeholder="hh:mm:ss"></span></div>';
    var tm = set.time;
    h += '<table class="t" id="dataTable"><tr><th>Sample #</th><th>Time (s)</th><th>Time (hh:mm:ss)</th>' + cols.map(function (c) { return '<th>' + esc(c.group + ' / ' + c.name) + (c.unit ? ' (' + esc(c.unit) + ')' : '') + '</th>'; }).join('') + '</tr>';
    var colData = cols.map(function (c) { return set.get(c.id); });
    for (var i = a; i < b; i++) {
      var tDiff = tm[i] !== t[i];
      h += '<tr' + (i === S.highlight ? ' class="hl" id="hlrow"' : '') + '><td class="n"><a href="#" data-row="' + i + '">' + (i + 1) + '</a></td>' +
        '<td class="n' + (canEdit && simTime ? ' ed' : '') + '"' + (tDiff ? ' style="background:#ffe0b2" title="Recorded: ' + esc(exact(t[i])) + ' s"' : '') + (canEdit && simTime ? ' data-et="' + i + '"' : '') + '>' + exact(tm[i]) + '</td><td class="n">' + hms(tm[i], 2) + '</td>' +
        cols.map(function (c, k) { var v = colData[k][i], d = edView && !(v === c.data[i] || (isNaN(v) && isNaN(c.data[i]))); return '<td class="n' + (canEdit ? ' ed' : '') + '"' + (d ? ' style="background:#ffe0b2" title="Recorded: ' + esc(exact(c.data[i])) + '"' : '') + (canEdit ? ' data-ec="' + k + '" data-ei="' + i + '"' : '') + '>' + exact(v) + '</td>'; }).join('') + '</tr>';
    }
    $('tab-data').innerHTML = h + '</table>';
    $('pgPrev').onclick = function () { S.dataPage--; renderData(); };
    $('pgNext').onclick = function () { S.dataPage++; renderData(); };
    $('goSample').onchange = function () { var i = Math.round(+this.value) - 1; if (i >= 0 && i < t.length) { showRow(i); } };
    $('goTime').onchange = function () { var s = parseHms(this.value); if (isFinite(s)) showRow(C.nearestIndex(tm, s, S.monotonic)); else toast('Type the time as hh:mm or hh:mm:ss.', true); };
    function showRow(i) { S.highlight = i; S.cursor = i; S.dataPage = Math.floor(i / per); renderData(); redraw(); }
    $('dataTable').onclick = function (ev) {
      var el = ev.target;
      if (el.getAttribute && el.getAttribute('data-row') != null) { ev.preventDefault(); showRow(+el.getAttribute('data-row')); return; }
      var td = el.closest ? el.closest('td') : null; if (!td || !canEdit || td.querySelector('input')) return;
      var isT = td.getAttribute('data-et') != null, k = td.getAttribute('data-ec');
      if (!isT && k == null) return;
      var i = +(isT ? td.getAttribute('data-et') : td.getAttribute('data-ei')), old = td.textContent;
      td.innerHTML = '<input type="number" step="any" value="' + esc(old) + '" style="width:110px">';
      var inp = td.querySelector('input'); inp.focus(); inp.select();
      var done = false;
      function finish(save) {
        if (done) return; done = true;
        var v = inp.value.trim();
        if (!save || v === '' || +v === +old || !isFinite(+v)) { renderData(); return; }
        try { tableEdit(ensureEditable(), isT ? null : cols[+k], i, +v); } catch (e) { toast(e.message, true); renderData(); }
      }
      inp.onkeydown = function (e) { if (e.key === 'Enter') finish(true); else if (e.key === 'Escape') finish(false); };
      inp.onblur = function () { finish(true); };
    };
    var row = document.getElementById('hlrow'); if (row && !$('tab-data').classList.contains('hidden')) row.scrollIntoView({ block: 'nearest' });
  }
  /* one value typed in the data table becomes one undoable step on that copy */
  function tableEdit(ws, col, i, v) {
    var set = computeWs(ws), op;
    if (!col) {
      if (i > 0 && !(v > set.time[i - 1])) throw new Error('The new time must be later than the sample before it (' + exact(set.time[i - 1]) + ' s).');
      op = { id: uid(), tool: 'settime', target: null, targetRef: null, targetLabel: 'time axis (this sample and later)', i0: i, i1: i, t0: set.time[i], t1: set.time[i], params: { value: v }, enabled: true, created: nowIso(), source: 'data table' };
    } else op = { id: uid(), tool: 'setpoint', target: col.id, targetRef: refOf(col.id), targetLabel: col.name, i0: i, i1: i, t0: set.time[i], t1: set.time[i], params: { value: v }, enabled: true, created: nowIso(), source: 'data table' };
    S.highlight = i;
    wsChange(ws, function () { ws.ops.push(op); }, 'Value changed in the data table', describeOp(op));
  }
  function renderLog() {
    if (!S.tdms) return;
    $('tab-log').innerHTML = '<div class="hint">Every action on this project, oldest first. This log is saved with the project and printed on edited and simulated PDFs.</div><table class="t"><tr><th>When</th><th>Action</th><th>Details</th></tr>' +
      S.audit.map(function (a) { return '<tr><td>' + esc(new Date(a.at).toLocaleString()) + '</td><td>' + esc(a.action) + '</td><td>' + esc(a.detail) + '</td></tr>'; }).join('') + '</table>';
  }
  function renderStructure() {
    var f = S.tdms, h = '';
    f.warnings.forEach(function (w) { h += '<div class="warn">' + esc(w) + '</div>'; });
    h += '<div class="hint">TDMS segments: ' + f.segments.length + ' · Groups: ' + f.groups.length + ' · File size: ' + f.fileSize.toLocaleString() + ' bytes</div>';
    h += '<details class="ch"><summary>File properties (' + Object.keys(f.properties).length + ')</summary>' + kvTable(f.properties, f.propertyTypes) + '</details>';
    f.groups.forEach(function (g) {
      h += '<details class="ch"' + (/^(data|time)$/i.test(g.name) ? ' open' : '') + '><summary><b>' + esc(g.name) + '</b> · ' + g.channels.length + ' channels · ' + Object.keys(g.properties).length + ' properties</summary>';
      if (Object.keys(g.properties).length) h += '<details class="ch"><summary>Group properties</summary>' + kvTable(g.properties, g.propertyTypes) + '</details>';
      if (g.channels.length) {
        h += '<table class="t" style="margin:4px 0 4px 10px"><tr><th>Channel</th><th>Type</th><th>Values</th><th>First</th><th>Last</th><th>Min</th><th>Max</th><th>Missing (NaN)</th><th>Properties</th></tr>';
        g.channels.forEach(function (c) {
          var first = '', last = '', mn = '', mx = '', nan = '';
          if (c.length) { first = exact(c.data[0]); last = exact(c.data[c.length - 1]); if (c.numeric) { var lo = Infinity, hi = -Infinity, nn = 0; for (var i = 0; i < c.length; i++) { var v = c.data[i]; if (isNaN(v)) nn++; else { if (v < lo) lo = v; if (v > hi) hi = v; } } mn = isFinite(lo) ? exact(lo) : ''; mx = isFinite(hi) ? exact(hi) : ''; nan = String(nn); } }
          h += '<tr><td>' + esc(c.name) + '</td><td>' + esc(c.dataType) + (c.daqmxUnscaled ? ' (unscaled)' : '') + '</td><td class="n">' + c.length + '</td><td class="n">' + esc(first) + '</td><td class="n">' + esc(last) + '</td><td class="n">' + esc(mn) + '</td><td class="n">' + esc(mx) + '</td><td class="n">' + nan + '</td><td>' + (Object.keys(c.properties).length ? '<details><summary>' + Object.keys(c.properties).length + '</summary>' + kvTable(c.properties, c.propertyTypes) + '</details>' : '') + '</td></tr>';
        });
        h += '</table>';
      }
      h += '</details>';
    });
    $('tab-structure').innerHTML = h;
  }

  // ======================= exports =======================
  function exportKind() { return S.view === 'original' ? (S.fileStatus ? 'EDITED-TRAINING' : 'ORIGINAL') : S.view === 'corrected' ? 'EDITED-TRAINING' : S.view === 'simulated' ? 'SIMULATED-TRAINING' : 'COMPARISON-TRAINING'; }
  function exportName(ext, extra) {
    var sc = S.view === 'simulated' ? '_' + safe(activeWs().name) : S.view === 'overlay' ? '_' + safe(overlayWs().name) : '';
    return baseName() + '_' + exportKind() + sc + (extra || '') + '.' + ext;
  }
  function preExport() {
    readExportInputs();
    if (!verifyOriginal()) throw new Error('The original data check failed, so nothing was exported.');
    if (S.preview) { S.preview = null; renderPreviewBox(); redraw(); toast('The unapplied preview was left out of the export.'); }
  }
  function recordExport(name, kind) {
    S.exports.push({ at: nowIso(), file: name, kind: kind, view: S.view });
    log('Exported', name); renderExports();
  }
  function renderExports() { $('exportList').innerHTML = S.exports.length ? S.exports.map(function (e) { return esc(new Date(e.at).toLocaleString()) + ' · ' + esc(e.file); }).join('<br>') : 'None yet.'; }

  var CRC_T = (function () { var t = new Uint32Array(256); for (var n = 0; n < 256; n++) { var c = n; for (var k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; } return t; })();
  function crc32(u8, a, b) { var c = 0xFFFFFFFF; for (var i = a; i < b; i++) c = CRC_T[(c ^ u8[i]) & 0xFF] ^ (c >>> 8); return (c ^ 0xFFFFFFFF) >>> 0; }
  function pngChunk(type, data) {
    var c = new Uint8Array(12 + data.length), dv = new DataView(c.buffer);
    dv.setUint32(0, data.length); for (var i = 0; i < 4; i++) c[4 + i] = type.charCodeAt(i); c.set(data, 8);
    dv.setUint32(8 + data.length, crc32(c, 4, 8 + data.length)); return c;
  }
  function pngWithMeta(u8, dpi, text) {
    var ppm = Math.round(dpi / 0.0254), ph = new Uint8Array(9), dv = new DataView(ph.buffer); dv.setUint32(0, ppm); dv.setUint32(4, ppm); ph[8] = 1;
    var chunks = [pngChunk('pHYs', ph)];
    Object.keys(text).forEach(function (k) { var s = k + '\0' + String(text[k]).replace(/[\u2013\u2014]/g, '-').replace(/\u2192/g, '->').replace(/[^\x20-\x7e\xa0-\xff]/g, '?'), d = new Uint8Array(s.length); for (var i = 0; i < s.length; i++) d[i] = s.charCodeAt(i) & 255; chunks.push(pngChunk('tEXt', d)); });
    var add = chunks.reduce(function (a, c) { return a + c.length; }, 0), at = 33, out = new Uint8Array(u8.length + add);
    out.set(u8.subarray(0, at)); var p = at; chunks.forEach(function (c) { out.set(c, p); p += c.length; }); out.set(u8.subarray(at), p);
    return out;
  }
  function exportPng() {
    preExport();
    var e = S.cfg.exp, w = Math.max(300, +e.pngW || 1600), h = Math.max(200, +e.pngH || 900), sc = +e.pngScale || 1;
    var c = document.createElement('canvas'); c.width = Math.round(w * sc); c.height = Math.round(h * sc);
    var x = c.getContext('2d'); x.setTransform(sc, 0, 0, sc, 0, 0);
    C.draw(new C.CanvasRenderer(x), w, h, buildModel({ pad: 16 }));
    var name = exportName('png'), meta = { Title: S.cfg.style.title, Source: S.file.name + ' SHA-256 ' + S.file.sha256, 'Data type': dataTypeText(), Software: APP + ' ' + VERSION };
    if (S.view !== 'original' || S.fileStatus) { meta.Status = wmText(); var mws = viewWs(); if (mws) meta.Comment = wsMetaLines(mws).concat(mws.ops.map(describeOp)).join(' | ').slice(0, 4000); }
    c.toBlob(function (blob) {
      blob.arrayBuffer().then(function (ab) { download(name, new Blob([pngWithMeta(new Uint8Array(ab), 96 * sc, meta)], { type: 'image/png' })); recordExport(name, 'png'); toast('PNG saved: ' + c.width + ' × ' + c.height + ' px.'); });
    }, 'image/png');
  }
  function dataTypeText() {
    if (S.view === 'original') return S.fileStatus ? 'Data from a file saved as "' + S.fileStatus + '" (not an original instrument record)' : 'Original Experimental Data';
    if (S.view === 'corrected') return 'Edited copy "' + activeWs().name + '" (Edited; not a recorded test result)';
    if (S.view === 'simulated') return 'Simulated scenario "' + activeWs().name + '" (Simulated; not a test result)';
    return 'Comparison of the original with ' + overlayList().map(function (w) { return '"' + w.name + '"'; }).join(', ') + ' (Edited / Simulated)';
  }
  function wmText() { return S.view === 'original' ? S.fileStatus || '' : S.view === 'overlay' ? (overlayList().some(function (w) { return w.kind === 'simulated'; }) ? WM.overlay : WM.corrected) : WM[S.view]; }
  /* what was typed or entered by hand in a copy, for the export metadata and the edit log */
  function wsMetaLines(ws) {
    var out = [], file = testInfo();
    Object.keys(ws.meta || {}).forEach(function (k) {
      var v = ws.meta[k]; if (v === '' || v == null) return;
      out.push(HAND_FIELDS.indexOf(k) >= 0 || !file.hasOwnProperty(k) ? k + ' (entered by hand): ' + v : k + ' changed from "' + exact(file[k]) + '" to "' + v + '"');
    });
    Object.keys(ws.events || {}).forEach(function (id) {
      var e = S.events.filter(function (x) { return x.id === id; })[0], v = ws.events[id]; if (!e || v === '' || v == null) return;
      out.push('Result for ' + trimBc(e.value) + ' Bc typed as ' + hms(+v) + (e.fromFile && isFinite(e.time) ? ' (file stores ' + hms(e.time) + ')' : ''));
    });
    return out;
  }
  function fit(s, maxW, size, bold) { s = String(s); if (MiniPDF.measure(s, size, bold) <= maxW) return s; while (s.length > 1 && MiniPDF.measure(s + '…', size, bold) > maxW) s = s.slice(0, -1); return s + '…'; }
  function wrap(s, maxW, size) {
    var words = String(s).split(/\s+/), lines = [], cur = '';
    words.forEach(function (w) { var t = cur ? cur + ' ' + w : w; if (MiniPDF.measure(t, size, false) > maxW && cur) { lines.push(cur); cur = w; } else cur = t; });
    if (cur) lines.push(cur); return lines;
  }
  function exportPdf() {
    preExport();
    var e = S.cfg.exp, sizes = { A4: [595.28, 841.89], Letter: [612, 792] }, sz = sizes[e.pdfSize] || sizes.A4;
    var W = e.pdfOrient === 'landscape' ? sz[1] : sz[0], H = e.pdfOrient === 'landscape' ? sz[0] : sz[1], now = new Date();
    var doc = new MiniPDF.PdfDoc({ title: (S.cfg.style.title || baseName()) + ' - ' + dataTypeText(), producer: APP + ' ' + VERSION,
      creationDate: 'D:' + now.getFullYear() + pad2(now.getMonth() + 1) + pad2(now.getDate()) + pad2(now.getHours()) + pad2(now.getMinutes()) + pad2(now.getSeconds()) });
    var pg = doc.addPage(W, H), M = 32, y = M, info = infoFor(viewWs()), T = C.drawText, edited = S.view !== 'original' || !!S.fileStatus;
    var inChart = !!S.cfg.style.dmHeader, m290Head = !inChart && e.pdfHeader && e.pdfLayout === 'm290';
    if (m290Head) y = m290Header(pg, W, M, y, info);
    else if (e.pdfHeader && !inChart) {
      T(pg, fit(S.cfg.style.title || baseName(), W - 2 * M - 170, 13, true), M, y, { size: 13, bold: true, base: 'top' });
      T(pg, 'Thickening Time Test · M290', W - M, y + 1, { size: 9, base: 'top', align: 'right', color: '#4a5568' });
      y += 20;
      var fields = [['Test ID', info['Test ID']], ['Request ID', info['Request ID']], ['Customer', info['Customer']], ['Rig', info['Rig']], ['Well No', info['Well No']], ['Job Type', info['Job Type']],
        ['Casing/Liner Size', info['Casing/Liner Size'] || info['CasingLiner Size']], ['Cement Type', info['Cement Type']], ['Cement Weight', info['Cement Weight']], ['Tested by', info['Tested by']], ['Operator', info['Operator Name']], ['Lab', info['Lab Name']],
        ['Slurry Density', info['Slurry Density']], ['Slurry Class', info['Slurry Classification']], ['Weight', info['Weight Designation']],
        ['Test Date', [info['Test Date'], info['Test Time']].filter(Boolean).join(' ') || info['Date Time']], ['Instrument', info['Hostname'] || info['Host Name']]].filter(function (f) { return f[1] != null && String(f[1]).trim() !== ''; });
      var cols = W > 700 ? 4 : 3, cw = (W - 2 * M) / cols, rowH = 11;
      fields.forEach(function (f, i) { var cx = M + (i % cols) * cw, cy = y + Math.floor(i / cols) * rowH; T(pg, f[0] + ':', cx, cy, { size: 7.5, base: 'top', color: '#4a5568' }); T(pg, fit(String(f[1]), cw - 72, 7.5, true), cx + 70, cy, { size: 7.5, base: 'top', bold: true }); });
      y += Math.ceil(fields.length / cols) * rowH + 4; pg.line([M, y, W - M, y], '#9aa5b5', 0.6, null); y += 6;
    }
    var footerH = e.pdfFooter || edited ? 26 : 0;
    var evs = S.events.filter(function (v) { return isFinite(v.time) && v.fromFile; }), sched = e.pdfSchedule ? scheduleTable() : null, showEv = e.pdfEvents && evs.length && !m290Head && !inChart;
    var stripH = (showEv || sched) ? 14 + 10 * Math.max(showEv ? evs.length : 0, sched ? sched.rows.length : 0) + 14 : 0;
    var chartH = H - M - footerH - stripH - y;
    var model = buildModel({ pad: 4, showTitle: !e.pdfHeader, titleSize: 12, subtitleSize: 9, tickSize: 8, labelSize: 9, legendSize: 7.5, bannerSize: 10, frameWidth: 0.7, gridWidth: 0.5, eventWidth: 0.9 });
    model.series.forEach(function (s) { s.width = s.width * 0.6; });
    C.draw(pg.offset(M, y), W - 2 * M, chartH, model);
    y += chartH + 10;
    if (showEv || sched) {
      var x0 = M;
      if (showEv) {
        T(pg, 'Bc events (recorded in the file)', x0, y, { size: 8.5, bold: true, base: 'top' });
        var ty = y + 13, cx = [x0, x0 + 60, x0 + 130, x0 + 200];
        ['Threshold', 'Time (hh:mm)', 'hh:mm:ss', 'Source'].forEach(function (hd, i) { T(pg, hd, cx[i], ty, { size: 7, bold: true, base: 'top', color: '#4a5568' }); });
        evs.forEach(function (ev, i) { var yy = ty + 10 * (i + 1); T(pg, ev.valueText, cx[0], yy, { size: 7.5, base: 'top' }); T(pg, C.fmtElapsed(ev.time, false), cx[1], yy, { size: 7.5, base: 'top', bold: true }); T(pg, hms(ev.time), cx[2], yy, { size: 7.5, base: 'top' }); T(pg, 'recorded', cx[3], yy, { size: 7.5, base: 'top', color: '#4a5568' }); });
        x0 += 290;
      }
      if (sched) {
        T(pg, 'Test schedule', x0, y, { size: 8.5, bold: true, base: 'top' });
        var cwid = Math.min(80, (W - M - x0) / sched.head.length);
        sched.head.forEach(function (hd, i) { T(pg, fit(hd, cwid - 4, 7, true), x0 + i * cwid, y + 13, { size: 7, bold: true, base: 'top', color: '#4a5568' }); });
        sched.rows.forEach(function (r, j) { r.forEach(function (v, i) { T(pg, fit(v, cwid - 4, 7.5, false), x0 + i * cwid, y + 23 + 10 * j, { size: 7.5, base: 'top' }); }); });
      }
    }
    if (footerH) {
      var fy = H - M - 14;
      pg.line([M, fy - 4, W - M, fy - 4], '#c5ccd8', 0.5, null);
      T(pg, fit('Data type: ' + dataTypeText() + ' · Source file: ' + S.file.name + ' · SHA-256 ' + S.file.sha256, W - 2 * M - 110, 6.5, false), M, fy, { size: 6.5, base: 'top', color: '#4a5568' });
      T(pg, 'Generated ' + now.getFullYear() + '-' + pad2(now.getMonth() + 1) + '-' + pad2(now.getDate()) + ' ' + pad2(now.getHours()) + ':' + pad2(now.getMinutes()), W - M, fy, { size: 6.5, base: 'top', align: 'right', color: '#4a5568' });
      T(pg, edited ? wmText() + '. Contains edited or simulated values; not a certified API measurement or approved test result.' + (S.view === 'original' ? ' The file was saved from an edited copy or simulation.' : ' The edit log is on the following page(s).')
        : 'Plotted values are the recorded samples (' + S.origTime.length + ' samples); nothing was smoothed, resampled or interpolated. Times are elapsed time from the start of the test.', M, fy + 9, { size: 6, base: 'top', color: '#6b7686' });
    }
    if (edited || S.flags.length || S.review.flagged) logPages(doc, W, H);
    var name = exportName('pdf');
    download(name, new Blob([doc.output()], { type: 'application/pdf' }));
    recordExport(name, 'pdf'); toast('PDF saved.');
  }
  function hhmm(sec) { if (!isFinite(sec)) return ''; var m = Math.floor(sec / 60 + 1e-9); return pad2(Math.floor(m / 60)) + 'h:' + pad2(m % 60) + 'm'; }
  /* header like the M290 screen: Test Information Fields/Values table and Events/Results table side by side */
  function m290Header(pg, W, M, y, info) {
    var T = C.drawText, rowH = 10.5, fs = 7.5, top = y;
    var keys = Object.keys(info).filter(function (k) { return info[k] != null && String(exact(info[k])).trim() !== ''; });
    var evRows = S.events.filter(function (v) { return v.fromFile && isFinite(v.time); }).map(function (v) { return [v.value.toFixed(2) + ' Bc', hhmm(v.time)]; })
      .concat(S.pointReadings.map(function (r) { return [r.key, (+r.bc).toFixed(2) + ' Bc']; }));
    var evW = 190, infoW = W - 2 * M - evW - 12, half = Math.ceil(keys.length / 2), colW = infoW / 2;
    var nRows = Math.max(half, evRows.length);
    function table(x, w, heads, rows, split) {
      pg.rect(x, top, w, rowH * (nRows + 1) + 4, null, '#8a94a3', 0.6);
      pg.rect(x, top, w, rowH + 2, '#e8ecf2', null, 0);
      T(pg, heads[0], x + 4, top + 2, { size: fs, bold: true, base: 'top' }); T(pg, heads[1], x + split, top + 2, { size: fs, bold: true, base: 'top' });
      rows.forEach(function (r, i) { var yy = top + rowH * (i + 1) + 3; T(pg, fit(r[0], split - 8, fs, false), x + 4, yy, { size: fs, base: 'top', color: '#4a5568' }); T(pg, fit(r[1], w - split - 6, fs, true), x + split, yy, { size: fs, base: 'top', bold: true }); });
    }
    var rowsInfo = keys.map(function (k) { return [k, exact(info[k])]; });
    table(M, colW, ['Test Information Fields', 'Values'], rowsInfo.slice(0, half), 92);
    table(M + colW, colW, ['Test Information Fields', 'Values'], rowsInfo.slice(half), 92);
    table(W - M - evW, evW, ['Events', 'Results (recorded)'], evRows, 80);
    return top + rowH * (nRows + 1) + 12;
  }
  function logPages(doc, W, H) {
    var M = 36, T = C.drawText, pg, y;
    function newPage() { pg = doc.addPage(W, H); y = M; T(pg, (S.view === 'original' ? 'Review notes' : 'Edit log: ' + dataTypeText()), M, y, { size: 12, bold: true, base: 'top', color: S.view === 'original' ? '#1d2430' : '#b71c1c' }); y += 18; T(pg, 'Source: ' + S.file.name + ' · SHA-256 ' + S.file.sha256, M, y, { size: 7, base: 'top', color: '#4a5568' }); y += 14; }
    function line(s, o) { o = o || {}; wrap(s, W - 2 * M - (o.indent || 0), o.size || 8).forEach(function (l) { if (y > H - M - 12) newPage(); T(pg, l, M + (o.indent || 0), y, { size: o.size || 8, bold: o.bold, base: 'top', color: o.color }); y += (o.size || 8) * 1.35; }); }
    newPage();
    if (S.review.flagged) line('FLAGGED FOR TECHNICAL REVIEW' + (S.review.reason ? ': ' + S.review.reason : ''), { bold: true, color: '#e65100', size: 9 });
    if (S.flags.length) { y += 4; line('Review flags', { bold: true, size: 9 }); S.flags.forEach(function (f) { line('• ' + f.category + ', recorded time ' + hms(f.t0, 2) + ' to ' + hms(f.t1, 2) + (f.note ? ': ' + f.note : '') + ' (flagged ' + new Date(f.created).toLocaleString() + ')', { indent: 8 }); }); }
    var wss = S.view === 'corrected' || S.view === 'simulated' ? [activeWs()] : S.view === 'overlay' ? overlayList() : [];
    wss.forEach(function (ws) {
      y += 6; line(wsName(ws) + ': ' + ws.ops.length + ' edit step' + (ws.ops.length === 1 ? '' : 's'), { bold: true, size: 9 });
      if (!ws.ops.length) line('No edits to the curves: they are identical to the recorded data.', { indent: 8 });
      ws.ops.forEach(function (op, i) { line((i + 1) + '. ' + (op.enabled === false ? '[switched off] ' : '') + describeOp(op) + statText(op) + ' · ' + new Date(op.created).toLocaleString(), { indent: 8 }); });
      var ml = wsMetaLines(ws); if (ml.length) { line('Test information and results changed in this copy:', { indent: 8, bold: true }); ml.forEach(function (m) { line('• ' + m, { indent: 14 }); }); }
    });
    if (wss.length) { y += 6; line('The original file and its recorded values are unchanged. Bc threshold times on an edited chart are read from the edited curve, or typed by hand where the list above says so; they are not test results.', { size: 7.5, color: '#4a5568' }); }
  }

  /* ---------- Save as .tdms ----------
     Original view: the original file's own bytes, unchanged. Edited copy or simulation: a new .tdms with the same groups,
     channels and properties, the copy's values, its typed test details and results, and its status written into the
     file properties (shown first in the test information) so it can't pass as an untouched instrument record. */
  var EPOCH_1904 = Date.UTC(1904, 0, 1);
  function parseLocalStamp(v) {
    var m = /^\s*(\d{1,2})\/(\d{1,2})\/(\d{4})\s+(\d{1,2}):(\d{2})(?::(\d{2})(?:\.(\d+))?)?\s*$/.exec(v); if (!m) return null;
    var ms = new Date(+m[3], +m[1] - 1, +m[2], +m[4], +m[5], +(m[6] || 0), 0).getTime() + (m[7] ? +('0.' + m[7]) * 1000 : 0);
    if (!isFinite(ms)) return null;
    var tot = (ms - EPOCH_1904) / 1000, sec = Math.floor(tot);
    return { tdmsTimestamp: true, seconds: sec, fraction: tot - sec };
  }
  function typedValue(v, oldType) {
    if (oldType === 'Timestamp') { var ts = parseLocalStamp(v); return ts ? { v: ts, t: 'Timestamp' } : { v: v, t: 'String' }; }
    if (/^(U?Int(8|16|32|64)|Float(32|64)(WithUnit)?)$/.test(oldType || '')) { var n = Number(String(v).trim()); if (String(v).trim() !== '' && isFinite(n)) return { v: /Int/.test(oldType) ? Math.round(n) : n, t: oldType }; return { v: v, t: 'String' }; }
    return { v: String(v), t: 'String' };
  }
  function cloneProps(o) { var p = {}, t = {}; Object.keys(o.properties || {}).forEach(function (k) { p[k] = o.properties[k]; t[k] = (o.propertyTypes || {})[k]; }); return { p: p, t: t }; }
  function prepend(obj, key, val, type) { var p = {}, t = {}; p[key] = val; t[key] = type; Object.keys(obj.properties).forEach(function (k) { if (k !== key) { p[k] = obj.properties[k]; t[k] = obj.propertyTypes[k]; } }); obj.properties = p; obj.propertyTypes = t; }
  function tdmsModelFor(ws) {
    var td = S.tdms, set = shownSet(), r0 = cloneProps(td), model = { properties: r0.p, propertyTypes: r0.t, groups: [] };
    var byPath = {};
    td.groups.forEach(function (g) {
      var gp = cloneProps(g), G = { name: g.name, properties: gp.p, propertyTypes: gp.t, channels: [] };
      g.channels.forEach(function (c) {
        var cp = cloneProps(c), C = { name: c.name, dataType: c.dataType, data: c.data, properties: cp.p, propertyTypes: cp.t };
        G.channels.push(C); byPath[c.path] = C;
      });
      model.groups.push(G);
    });
    // values: every channel the copy changed, and the time channel when time was edited
    var r = computeWs(ws);
    Object.keys(r.channels || {}).forEach(function (id) { var C = byPath[id]; if (C && r.channels[id] !== chById(id).data) C.data = Float64Array.from(r.channels[id]); });
    if (set.timeEdited) {
      if (!byPath[S.cfg.timeId]) throw new Error('the time axis of this file is not a recorded channel, so edited times cannot be written into it.');
      byPath[S.cfg.timeId].data = Float64Array.from(r.time);
    }
    // test information typed for this copy
    var tig = model.groups.filter(function (g) { return /test\s*info/i.test(g.name); })[0], cap = model.groups.filter(function (g) { return /^captions?$/i.test(g.name); })[0];
    var where = {};
    if (tig) { Object.keys(model.properties).forEach(function (k) { if (k !== 'name') where[splitCamel(k)] = { o: model, k: k }; }); Object.keys(tig.properties).forEach(function (k) { where[k] = { o: tig, k: k }; }); }
    else Object.keys(model.properties).forEach(function (k) { if (k === 'name') return; var d = cap && typeof cap.properties[k] === 'string' ? cap.properties[k] : splitCamel(k); where[d] = { o: model, k: k }; });
    Object.keys(ws.meta || {}).forEach(function (k) {
      var v = ws.meta[k]; if (v === '' || v == null) return;
      var w = where[k];
      if (w) { var tv = typedValue(v, w.o.propertyTypes[w.k]); w.o.properties[w.k] = tv.v; w.o.propertyTypes[w.k] = tv.t; }
      else { var o = tig || model, key = tig ? k : k.replace(/\s+/g, ''); o.properties[key] = String(v); o.propertyTypes[key] = 'String'; if (!tig && cap) { cap.properties[key] = k; cap.propertyTypes[key] = 'String'; } }
    });
    // results: a typed time, or the time read from the copy's Bc curve when the curves were edited
    var curvesEdited = ws.ops.some(function (o) { return o.enabled !== false; });
    var evg = model.groups.filter(function (g) { return /^events?$/i.test(g.name); })[0];
    S.events.forEach(function (e) {
      if (!e.fromFile) return;
      var typed = ws.events && ws.events[e.id] != null && ws.events[e.id] !== '';
      if (!typed && !curvesEdited) return;
      var t = wsEventTime(ws, set, e).time; if (!isFinite(t)) return;
      if (evg) {
        var sp = evg.channels.filter(function (c) { return /^consistency\s*sp$/i.test(c.name); })[0], tm = evg.channels.filter(function (c) { return /^time$/i.test(c.name); })[0];
        if (sp && tm) for (var i = 0; i < sp.data.length && i < tm.data.length; i++) if (+sp.data[i] === e.value) { tm.data = Float64Array.from(tm.data); tm.data[i] = t; return; }
      }
      model.groups.forEach(function (g) {
        if (!/event/i.test(g.name)) return;
        g.channels.forEach(function (c) { Object.keys(c.properties).forEach(function (k) { var m = /^\s*([\d.]+)\s*Bc\s*$/i.exec(k); if (m && parseFloat(m[1]) === e.value && typeof c.properties[k] === 'number') c.properties[k] = t; }); });
      });
    });
    // status, first in the file's test information
    var status = wmText().replace(/–/g, '-'), note = 'Values in this file were ' + (ws.kind === 'simulated' ? 'simulated' : 'edited') + ' for training with ' + APP + '. It is not an original instrument record. Source file: ' + S.file.name + ', SHA-256 ' + S.file.sha256 + '.';
    var steps = ws.ops.filter(function (o) { return o.enabled !== false; }).map(describeOp).concat(wsMetaLines(ws)).join(' | ') || 'no changes';
    prepend(model, 'DataStatus', status, 'String'); model.properties.DataStatusNote = note; model.propertyTypes.DataStatusNote = 'String';
    model.properties.EditSteps = steps; model.propertyTypes.EditSteps = 'String'; model.properties.EditSaved = nowIso(); model.propertyTypes.EditSaved = 'String';
    if (ws.kind === 'simulated') { model.properties.SimulationName = ws.name; model.propertyTypes.SimulationName = 'String'; }
    if (cap) { prepend(cap, 'DataStatus', 'Data Status', 'String'); }
    if (tig) prepend(tig, 'Data Status', status, 'String');
    return model;
  }
  function exportTdms() {
    if (S.view === 'overlay') { toast('Choose Original, Edited copy or Simulated first, then save the .tdms.', true); return; }
    preExport();
    if (S.view === 'original') {
      download(S.file.name, new Blob([S.file.bytes], { type: 'application/octet-stream' }));
      log('Saved as .tdms', 'Original file saved unchanged as ' + S.file.name + ' (SHA-256 ' + S.file.sha256 + ')');
      return;
    }
    var ws = activeWs(), bytes = window.TDMS.write(tdmsModelFor(ws)), name = exportName('tdms');
    var chk = window.TDMS.parse(bytes.buffer); if (!chk.properties.DataStatus) throw new Error('the saved file could not be read back.');
    if (!verifyOriginal()) throw new Error('The original data check failed, so nothing was saved.');
    download(name, new Blob([bytes], { type: 'application/octet-stream' }));
    log('Saved as .tdms', wsName(ws) + ' → ' + name + ' (' + bytes.length + ' bytes; status "' + wmText() + '" written into the file properties)');
  }
  function exportCsv(scopeOverride) {
    preExport();
    var e = S.cfg.exp, scope = scopeOverride || e.csvScope, t = S.origTime, set = shownSet(), st = set.time, a = 0, b = t.length - 1;
    if (scope === 'view') { var x = S.cfg.axes.x; a = -1; for (var i = 0; i < st.length; i++) if (st[i] >= x.min && st[i] <= x.max) { if (a < 0) a = i; b = i; } if (a < 0) { toast('No samples in the time range on the chart.', true); return; } }
    else if (scope === 'sel') { var ix = selIndices(); if (!ix) { toast('Select an interval on the chart first.', true); return; } a = ix[0]; b = ix[1]; }
    var cols = dataColumns(e.csvCols), edited = S.view !== 'original', tag = S.view === 'corrected' ? 'EDITED' : S.view === 'simulated' ? 'SIMULATED' : 'EDITED ' + overlayWs().name;
    var edCols = edited ? cols.filter(function (c) { return set.edited[c.id]; }) : [];
    var q = function (s) { s = String(s); return /[",\r\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s; };
    var tname = S.cfg.timeId === '__index' ? 'Sample index' : (chById(S.cfg.timeId.replace('__wf:', '')) || {}).name;
    var head = ['Sample #', 'RECORDED ' + tname + ' (s)', 'RECORDED elapsed (hh:mm:ss.ss)'].concat(cols.map(function (c) { return 'RECORDED ' + c.name + (c.unit ? ' (' + c.unit + ')' : ''); }));
    if (edited && set.timeEdited) head.push('[' + tag + '] elapsed (s)');
    edCols.forEach(function (c) { head.push('[' + tag + '] ' + c.name + (c.unit ? ' (' + c.unit + ')' : '')); });
    if (edited) head.push('Status');
    var lines = [head.map(q).join(',')];
    for (var k = a; k <= b; k++) {
      var row = [k + 1, exact(t[k]), hms(t[k], 2)].concat(cols.map(function (c) { return k < c.data.length ? exact(c.data[k]) : ''; }));
      if (edited && set.timeEdited) row.push(exact(set.time[k]));
      edCols.forEach(function (c) { row.push(exact(set.get(c.id)[k])); });
      if (edited) row.push(wmText());
      lines.push(row.map(q).join(','));
    }
    var meta = (edited || S.fileStatus ? ['# ' + wmText()] : []).concat(['# ' + APP + ' ' + VERSION, '# Data type: ' + dataTypeText()]);
    meta.push( '# Source file: ' + S.file.name, '# Source SHA-256: ' + S.file.sha256,
      '# Rows: samples ' + (a + 1) + ' to ' + (b + 1) + ' of ' + t.length + '. RECORDED columns are the stored values exactly as in the file.');
    if (edited) {
      meta.push('# Columns marked [' + tag + '] are NOT recorded data. Edit log:');
      var ws = S.view === 'overlay' ? overlayWs() : activeWs();
      ws.ops.forEach(function (op, i) { meta.push('#   ' + (i + 1) + '. ' + (op.enabled === false ? '[switched off] ' : '') + describeOp(op) + statText(op) + ' (' + op.created + ')'); });
      wsMetaLines(ws).forEach(function (m) { meta.push('#   ' + m); });
    }
    if (S.review.flagged) meta.push('# FLAGGED FOR TECHNICAL REVIEW' + (S.review.reason ? ': ' + S.review.reason : ''));
    S.flags.forEach(function (f) { meta.push('# Flag: ' + f.category + ', recorded time ' + hms(f.t0, 2) + ' to ' + hms(f.t1, 2) + (f.note ? ': ' + f.note : '')); });
    var csv = '﻿' + meta.join('\r\n') + '\r\n' + lines.join('\r\n') + '\r\n';
    var name = exportName('csv', scope === 'all' ? '' : scope === 'view' ? '_range' : '_selection');
    download(name, new Blob([csv], { type: 'text/csv;charset=utf-8' }));
    recordExport(name, 'csv'); toast('CSV saved: ' + (b - a + 1) + ' rows.');
  }
  function readExportInputs() {
    var ex = S.cfg.exp;
    ['pngW', 'pngH', 'pngScale', 'pdfLayout', 'pdfSize', 'pdfOrient', 'csvScope', 'csvCols'].forEach(function (k) { ex[k] = $(k).value; });
    ['pdfHeader', 'pdfEvents', 'pdfSchedule', 'pdfFooter'].forEach(function (k) { ex[k] = $(k).checked; });
  }

  // ======================= chart templates =======================
  function makeTemplate() {
    readExportInputs();
    var c = JSON.parse(JSON.stringify(S.cfg));
    c.series = S.cfg.series.map(function (s) { var o = Object.assign({}, s); o.ref = refOf(s.chId); delete o.chId; return o; });
    c.timeRef = S.cfg.timeId && S.cfg.timeId.indexOf('__') !== 0 ? refOf(S.cfg.timeId) : null;
    c.tplRanges = $('tplRanges').checked;
    if (!c.tplRanges) AXKEYS.forEach(function (k) { if (c.axes[k]) { delete c.axes[k].min; delete c.axes[k].max; } });
    delete c.axes.x.min; delete c.axes.x.max; delete c.style.title; delete c.style.subtitle; delete c.timeId;
    c.app = 'M290 chart template'; c.v = 1;
    return c;
  }
  function mergeTemplate(base, t) {
    if (t.axes) Object.keys(base.axes).forEach(function (k) { if (t.axes[k]) Object.assign(base.axes[k], t.axes[k]); });
    if (t.style) Object.assign(base.style, t.style);
    if (t.exp) Object.assign(base.exp, t.exp);
    if (t.eventsShown) base.eventsShown = t.eventsShown;
    if (t.customBc) base.customBc = t.customBc.slice();
    base.tplRanges = !!t.tplRanges;
    return base;
  }
  function loadDefault() { try { var s = localStorage.getItem(STORE_KEY); return s ? JSON.parse(s) : null; } catch (e) { return null; } }
  function applyTemplate(t) {
    if (!t || t.app !== 'M290 chart template') { toast('That file is not a chart template from this workbench.', true); return; }
    var title = S.cfg.style.title, sub = S.cfg.style.subtitle, xr = [S.cfg.axes.x.min, S.cfg.axes.x.max];
    S.cfg = mergeTemplate(defaultCfg(), t); S.cfg.style.title = title; S.cfg.style.subtitle = sub;
    detectChannels(t); buildEvents(); applyTime();
    if (!t.tplRanges) autoAll(true); else fitMissingRanges();
    S.cfg.axes.x.min = xr[0]; S.cfg.axes.x.max = xr[1];
    log('Chart template applied', ''); buildUI(); renderTabs(); redraw(); toast('Template applied.');
  }

  // ======================= projects =======================
  function wsOut(ws) { return { id: ws.id, kind: ws.kind, name: ws.name, ops: ws.ops, meta: ws.meta || {}, events: ws.events || {}, undo: ws.undo, redo: ws.redo, created: ws.created }; }
  function projectJson() {
    readExportInputs();
    S.project.client = $('pjClient').value.trim(); S.project.projectId = $('pjId').value.trim(); S.project.notes = $('pjNotes').value; S.project.modified = nowIso();
    var cfg = JSON.parse(JSON.stringify(S.cfg));
    cfg.series = S.cfg.series.map(function (s) { var o = Object.assign({}, s); o.ref = refOf(s.chId); delete o.chId; return o; });
    cfg.timeRef = S.cfg.timeId && S.cfg.timeId.indexOf('__') !== 0 ? refOf(S.cfg.timeId) : null; cfg.timeSpecial = S.cfg.timeId && S.cfg.timeId.indexOf('__') === 0 ? S.cfg.timeId : null;
    return {
      app: APP, format: 1, version: VERSION, saved: nowIso(), project: S.project,
      original: { name: S.file.name, size: S.file.size, sha256: S.file.sha256, valuesFingerprint: S.origHash, base64: b64(S.file.bytes) },
      cfg: cfg, view: S.view, overlaySource: S.overlaySource, overlaySources: S.overlaySources, overlayOrig: S.overlayOrig,
      corrected: wsOut(S.corrected), scenarios: S.scenarios.map(wsOut), activeSc: S.activeSc,
      flags: S.flags, review: S.review,
      references: S.refs.map(function (r) { return { id: r.id, name: r.name, short: r.short, sha256: r.sha256, color: r.color, show: r.show, showBc: r.showBc, showTemp: r.showTemp, offset: r.offset, base64: b64(r.bytes) }; }),
      audit: S.audit, exports: S.exports
    };
  }
  function openProject(p) {
    if (!p || !/M290 TDMS Editor & Simulation Workbench$/.test(p.app || '') || !p.original) throw new Error('This is not a project file from this workbench.');
    var bytes = unb64(p.original.base64), hash = window.sha256(bytes);
    if (hash !== p.original.sha256) throw new Error('The original file inside the project does not match its recorded SHA-256. The project file may be damaged.');
    startProject(p.original.name, bytes, p.project);
    if (p.original.valuesFingerprint && p.original.valuesFingerprint !== S.origHash) throw new Error('The recorded values do not match the fingerprint saved with the project.');
    S.project = p.project;
    var saved = p.cfg;
    S.cfg = mergeTemplate(defaultCfg(), saved);
    S.cfg.style.title = saved.style.title; S.cfg.style.subtitle = saved.style.subtitle;
    detectChannels(saved);
    if (saved.timeSpecial) S.cfg.timeId = saved.timeSpecial;
    ['x'].concat(AXKEYS).forEach(function (k) { if (saved.axes[k] && isFinite(saved.axes[k].min)) { S.cfg.axes[k].min = saved.axes[k].min; S.cfg.axes[k].max = saved.axes[k].max; } });
    buildEvents(); applyTime();
    function wsIn(w) { return { id: w.id, kind: w.kind, name: w.kind === 'corrected' && w.name === 'Corrected visualization' ? 'Edited copy' : w.name, ops: w.ops || [], meta: w.meta || {}, events: w.events || {}, undo: w.undo || [], redo: w.redo || [], created: w.created }; }
    S.corrected = wsIn(p.corrected); S.scenarios = (p.scenarios || []).map(wsIn); if (!S.scenarios.length) S.scenarios = [newWs('simulated', 'Simulation 1')];
    S.activeSc = p.activeSc || S.scenarios[0].id; S.overlaySource = p.overlaySource || 'corrected'; S.overlaySources = p.overlaySources || [S.overlaySource]; S.overlayOrig = p.overlayOrig !== false;
    S.flags = p.flags || []; S.review = p.review || { flagged: false, reason: '' }; S.audit = p.audit || []; S.exports = p.exports || [];
    S.refs = [];
    (p.references || []).forEach(function (r) { try { var rb = unb64(r.base64); if (window.sha256(rb) !== r.sha256) throw new Error('checksum mismatch'); addRef(r.name, rb, r); } catch (e) { toast('Reference "' + r.name + '" could not be restored: ' + e.message, true); } });
    S.view = p.view || 'original';
    log('Project opened', 'Original file verified: SHA-256 matches ' + p.original.sha256);
    dirty = false;
    showApp(); setView(S.view);
  }
  /* one scenario as its own file: its steps, typed details, undo history and the source file it belongs to */
  function scenarioJson(ws) {
    return { app: APP + ' scenario', version: VERSION, saved: nowIso(), status: WM.simulated,
      note: 'Simulated training scenario. Not a recorded measurement. The original TDMS file is not included and was not changed.',
      source: { name: S.file.name, sha256: S.file.sha256, valuesFingerprint: S.origHash, samples: S.origTime.length },
      scenario: { name: ws.name, kind: ws.kind, ops: ws.ops, meta: ws.meta || {}, events: ws.events || {}, undo: ws.undo || [], redo: ws.redo || [], created: ws.created },
      history: S.audit.filter(function (a) { return (a.detail || '').indexOf(wsName(ws)) >= 0 || (a.detail || '').indexOf('"' + ws.name + '"') >= 0; }) };
  }
  function saveScenarioFile(ws) {
    if (!ws) throw new Error('Choose a simulation first.');
    var name = baseName() + '_SIMULATED-TRAINING_' + safe(ws.name) + '.m290scn.json';
    download(name, new Blob([JSON.stringify(scenarioJson(ws))], { type: 'application/json' }));
    log('Scenario saved to file', '"' + ws.name + '" with ' + ws.ops.length + ' edit steps → ' + name);
  }
  function openScenarioFile(p, fname) {
    if (!p || !/M290 TDMS Editor & Simulation Workbench scenario$/.test(p.app || '') || !p.scenario || !p.source) throw new Error('this is not a simulation file from this workbench.');
    if (p.source.sha256 !== S.file.sha256) throw new Error('it was saved from a different TDMS file (' + (p.source.name || 'unknown') + '). Open the project for that file first.');
    if (p.source.valuesFingerprint && p.source.valuesFingerprint !== S.origHash) throw new Error('the recorded values do not match the ones this file was saved from.');
    var w = p.scenario, base = w.name || 'Imported scenario', name = base, n = 2;
    while (S.scenarios.some(function (s) { return s.name === name; })) name = base + ' (' + n++ + ')';
    var ws = newWs('simulated', name); ws.ops = w.ops || []; ws.meta = w.meta || {}; ws.events = w.events || {}; ws.undo = w.undo || []; ws.redo = w.redo || []; if (w.created) ws.created = w.created;
    computeWs(ws);
    S.scenarios.push(ws); S.activeSc = ws.id;
    log('Scenario opened from file', '"' + name + '" from ' + fname + ' with ' + ws.ops.length + ' edit steps; source SHA-256 matches');
    if (S.view !== 'simulated') setView('simulated'); else { S.cache = {}; renderOps(); renderEditTools(); redraw(); renderEvents(); renderInfo(); }
    renderScenarios();
    toast('"' + name + '" opened.');
  }
  function saveProjectFile() {
    var p = projectJson(); log('Project saved to file', '');
    p.audit = S.audit;
    var name = safe([S.project.client, S.project.projectId].filter(Boolean).join('_') || baseName()) + projExt();
    download(name, new Blob([JSON.stringify(p)], { type: 'application/json' }));
    dirty = false; $('pjStatus').textContent = 'Saved as ' + name + ' at ' + new Date().toLocaleTimeString() + '.';
  }
  // IndexedDB library
  function idb() {
    return new Promise(function (res, rej) {
      if (!window.indexedDB) { rej(new Error('This browser has no local project store.')); return; }
      var r = indexedDB.open('m290-workbench', 1);
      r.onupgradeneeded = function () { r.result.createObjectStore('projects', { keyPath: 'key' }); };
      r.onsuccess = function () { res(r.result); }; r.onerror = function () { rej(r.error || new Error('Local project store not available.')); };
    });
  }
  function idbOp(mode, fn) { return idb().then(function (db) { return new Promise(function (res, rej) { var tx = db.transaction('projects', mode), st = tx.objectStore('projects'), rq = fn(st); tx.oncomplete = function () { res(rq && rq.result); }; tx.onerror = function () { rej(tx.error); }; }); }); }
  function saveToLibrary() {
    log('Project saved in this browser', '');
    var p = projectJson();
    var rec = { key: S.project.id, client: S.project.client, projectId: S.project.projectId, file: S.file.name, modified: p.saved, json: JSON.stringify(p) };
    idbOp('readwrite', function (st) { return st.put(rec); }).then(function () { dirty = false; $('pjStatus').textContent = 'Saved in this browser at ' + new Date().toLocaleTimeString() + '. Also keep a project file on the lab drive.'; toast('Project saved in this browser.'); })
      .catch(function (e) { toast('Could not save in this browser (' + e.message + '). Use "Save project file" instead.', true); });
  }
  function renderLibrary() {
    idbOp('readonly', function (st) { return st.getAll(); }).then(function (list) {
      list = (list || []).sort(function (a, b) { return a.modified < b.modified ? 1 : -1; });
      $('library').innerHTML = list.length ? list.map(function (r) {
        return '<div class="item"><div class="meta"><b>' + esc(r.client || '(no client)') + '</b> · ' + esc(r.projectId || '') + '<div class="hint">' + esc(r.file) + ' · saved ' + esc(new Date(r.modified).toLocaleString()) + '</div></div><button class="btn small primary" data-open="' + esc(r.key) + '">Open</button><button class="btn small" data-dl="' + esc(r.key) + '">Download</button><button class="btn small" data-rm="' + esc(r.key) + '">Delete</button></div>';
      }).join('') : '<div class="hint">No projects saved in this browser yet.</div>';
      function get(k) { return list.filter(function (r) { return r.key === k; })[0]; }
      $('library').querySelectorAll('[data-open]').forEach(function (b) { b.onclick = function () { try { openProject(JSON.parse(get(b.getAttribute('data-open')).json)); } catch (e) { toast(e.message, true); } }; });
      $('library').querySelectorAll('[data-dl]').forEach(function (b) { b.onclick = function () { var r = get(b.getAttribute('data-dl')); download(safe((r.client || '') + '_' + (r.projectId || 'project')) + projExt(), new Blob([r.json], { type: 'application/json' })); }; });
      $('library').querySelectorAll('[data-rm]').forEach(function (b) { b.onclick = function () { var r = get(b.getAttribute('data-rm')); ask('Delete the saved project "' + (r.client || '') + ' ' + (r.projectId || '') + '" from this browser? Project files you downloaded are not affected.', { ok: 'Delete' }).then(function (y) { if (y) idbOp('readwrite', function (st) { return st.delete(r.key); }).then(renderLibrary); }); }; });
    }).catch(function (e) { $('library').innerHTML = '<div class="hint">' + esc(e.message) + ' Use project files instead.</div>'; });
  }
  function goHome() {
    var go = function () { $('app').classList.add('hidden'); $('welcome').classList.remove('hidden'); renderLibrary(); };
    if (S.tdms && dirty) ask('There are unsaved changes in this project. Leave without saving?', { ok: 'Leave' }).then(function (y) { if (y) go(); }); else go();
  }

  // ======================= wiring =======================
  function wire() {
    cv = $('chart'); ov = $('overlay'); ctx = cv.getContext('2d'); octx = ov.getContext('2d'); dcv = $('diffChart'); dctx = dcv.getContext('2d');
    // phones grey out files whose type they don't know (.tdms, .m290proj), so pick any file there; the content is checked on open
    if (TOUCH) document.querySelectorAll('input[type=file]').forEach(function (i) { i.removeAttribute('accept'); });
    if (TOUCH) document.body.classList.add('touch');
    $('fileInput').onchange = function () { var f = this.files[0]; this.value = ''; if (f) openTdmsFile(f); };
    $('projInput').onchange = function () { var f = this.files[0]; this.value = ''; if (f) f.text().then(function (s) { try { openProject(JSON.parse(s)); } catch (e) { console.error(e); toast('Could not open the project: ' + e.message, true); } }); };
    var depth = 0;
    window.addEventListener('dragenter', function (e) { if (e.dataTransfer && Array.prototype.indexOf.call(e.dataTransfer.types, 'Files') >= 0) { depth++; $('drop').classList.remove('hidden'); } });
    window.addEventListener('dragleave', function () { if (--depth <= 0) { depth = 0; $('drop').classList.add('hidden'); } });
    window.addEventListener('dragover', function (e) { e.preventDefault(); });
    window.addEventListener('drop', function (e) {
      e.preventDefault(); depth = 0; $('drop').classList.add('hidden');
      var f = Array.prototype.slice.call(e.dataTransfer.files); if (!f.length) return;
      var pj = f.filter(function (x) { return /\.(m290proj|json)$/i.test(x.name); })[0], td = f.filter(function (x) { return /\.(tdms|zip)$/i.test(x.name); });
      if (pj) { pj.text().then(function (s) { try { openProject(JSON.parse(s)); } catch (er) { toast('Could not open the project: ' + er.message, true); } }); return; }
      if (!td.length) { toast('Drop a .tdms or .m290proj file.', true); return; }
      if (S.tdms && !$('app').classList.contains('hidden')) {
        ask('Add ' + td.length + ' file(s) as reference test(s) to this project?\n\nChoose "New project" to start a new project from the first file instead.', { ok: 'Add as reference', cancel: 'New project' }).then(function (asRef) {
          if (asRef) { td.forEach(loadRef); return; }
          if (!dirty) { openTdmsFile(td[0]); return; }
          ask('Start a new project? Unsaved changes in this project will be lost.', { ok: 'Start new project' }).then(function (y) { if (y) openTdmsFile(td[0]); });
        });
        return;
      }
      openTdmsFile(td[0]);
    });
    window.addEventListener('resize', resize);
    ov.addEventListener('mousedown', onDown);
    window.addEventListener('mousemove', function (e) { if (drag || e.target === ov) onMove(e); });
    window.addEventListener('mouseup', onUp);
    ov.addEventListener('mouseleave', function () { if (!drag) { clearOverlay(); drawPoint(); $('tip').classList.add('hidden'); } });
    ov.addEventListener('wheel', onWheel, { passive: false });
    ov.addEventListener('dblclick', function () { pushHistory(); autoX(); syncAxisInputs(); redraw(); });
    window.addEventListener('keydown', function (e) {
      if (!S.tdms || /INPUT|SELECT|TEXTAREA/.test(document.activeElement.tagName)) return;
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') { e.preventDefault(); e.shiftKey ? redoWs() : undoWs(); }
      else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'y') { e.preventDefault(); redoWs(); }
      else if (e.key === 'Escape') { rejectPreview(); }
    });
    document.querySelectorAll('.segbtn').forEach(function (b) { b.onclick = function () { setMouse(b.getAttribute('data-mode')); }; });
    document.querySelectorAll('.vbtn').forEach(function (b) { b.onclick = function () { setView(b.getAttribute('data-view')); log('View changed', b.textContent); }; });
    document.querySelectorAll('.stab').forEach(function (b) { b.onclick = function () { document.querySelectorAll('.stab').forEach(function (x) { x.classList.toggle('active', x === b); }); document.querySelectorAll('.spane').forEach(function (p) { p.classList.toggle('hidden', p.id !== 'sp-' + b.getAttribute('data-stab')); }); if (b.getAttribute('data-stab') === 'project') verifyOriginal(); }; });
    $('zoomIn').onclick = function () { zoomBy(1 / 1.5); }; $('zoomOut').onclick = function () { zoomBy(1.5); };
    $('back').onclick = back;
    $('resetView').onclick = function () { pushHistory(); autoX(); syncAxisInputs(); redraw(); };
    $('autoAll').onclick = function () { autoAll(); syncAxisInputs(); redraw(); };
    $('exact').onchange = function () { renderSelPanel(); };
    $('timeSel').onchange = function () {
      var sel = this, val = this.value;
      if (S.corrected.ops.length || S.scenarios.some(function (s) { return s.ops.length; })) {
        sel.value = S.cfg.timeId;
        ask('Changing the time channel changes what the existing edits refer to in time. Continue?', { ok: 'Change time channel' }).then(function (y) { if (y) { sel.value = val; setTimeChannel(val); } });
        return;
      }
      setTimeChannel(val);
    };
    function setTimeChannel(v) {
      S.cfg.timeId = v; applyTime(); $('timeHint').textContent = S.timeInfo; pushHistory(); autoX(); S.selection = null; syncAxisInputs(); redraw(); renderTabs(); log('Time channel changed', v);
    }
    $('addSeries').onclick = addSeries;
    function xRange(which) {
      return function () {
        var v = parseHms(this.value); if (!isFinite(v)) { toast('Type the time as hh:mm or hh:mm:ss (for example 04:30).', true); syncAxisInputs(); return; }
        var x = S.cfg.axes.x, lo = which === 'min' ? v : x.min, hi = which === 'max' ? v : x.max;
        if (hi <= lo) { toast('The end time has to be after the start time.', true); syncAxisInputs(); return; }
        pushHistory(); x.min = lo; x.max = hi; syncAxisInputs(); redraw();
      };
    }
    $('xMin').onchange = xRange('min'); $('xMax').onchange = xRange('max');
    $('xStep').onchange = function () { S.cfg.axes.x.step = +this.value > 0 ? +this.value : ''; redraw(); };
    $('xFormat').onchange = function () {
      var x = S.cfg.axes.x, names = { hhmm: 'hh:mm', hms: 'hh:mm:ss', min: 'min', hr: 'h', s: 's' }; x.format = this.value;
      if (/\((hh:mm|hh:mm:ss|min|h|s)\)\s*$/.test(x.label)) { x.label = x.label.replace(/\((hh:mm|hh:mm:ss|min|h|s)\)\s*$/, '(' + names[x.format] + ')'); $('xLabel').value = x.label; }
      redraw();
    };
    $('xLabel').oninput = function () { S.cfg.axes.x.label = this.value; redraw(); };
    $('xGrid').onchange = function () { S.cfg.axes.x.grid = this.checked; redraw(); };
    ['title', 'subtitle', 'gridColor', 'plotBackground', 'background', 'axisColor', 'eventColor', 'legend'].forEach(function (k) { $(k).addEventListener('input', function () { S.cfg.style[k] = this.value; redraw(); }); });
    ['titleSize', 'subtitleSize', 'tickSize', 'labelSize', 'legendSize'].forEach(function (k) { $(k).addEventListener('change', function () { var v = +this.value; if (v >= 5 && v <= 60) { S.cfg.style[k] = v; redraw(); } }); });
    ['showTitle', 'boldLabels', 'eventLabels', 'eventBox', 'origFoot', 'readouts', 'dmHeader', 'boldTicks', 'eventLines'].forEach(function (k) { $(k).onchange = function () { S.cfg.style[k] = this.checked; redraw(); }; });
    $('headerRows').onchange = function () { S.cfg.style.headerRows = Math.max(1, Math.min(30, Math.round(+this.value || 4))); redraw(); };
    $('xMinor').onchange = function () { S.cfg.style.xMinor = +this.value; redraw(); };
    $('presetM290').onclick = function () { applyM290Screen(); };
    $('presetDM').onclick = function () { applyDataManagerLayout(); };
    $('presetDefault').onclick = function () { applyReportLayout(); };
    $('addCustom').onclick = function () { var v = parseFloat($('customBc').value); if (!isFinite(v)) { toast('Type a Bc value first.', true); return; } addCustomEvent(v, false); renderEvents(); redraw(); $('customBc').value = ''; };
    document.querySelectorAll('.tab').forEach(function (b) {
      b.onclick = function () {
        document.querySelectorAll('.tab').forEach(function (x) { x.classList.toggle('active', x === b); });
        document.querySelectorAll('.tabpane').forEach(function (p) { p.classList.toggle('hidden', p.id !== 'tab-' + b.getAttribute('data-tab')); });
        var tb = b.getAttribute('data-tab'); if (tb === 'data') renderData(); if (tb === 'log') renderLog();
      };
    });
    function guard(fn, what) { return function () { try { fn(); } catch (e) { console.error(e); toast(what + ' failed: ' + e.message, true); } }; }
    $('btnPng').onclick = guard(exportPng, 'PNG export'); $('btnPdf').onclick = guard(exportPdf, 'PDF export'); $('btnCsv').onclick = guard(function () { exportCsv(); }, 'CSV export');
    $('btnTdms').onclick = guard(exportTdms, 'Saving TDMS'); $('btnSaveProj').onclick = guard(saveProjectFile, 'Saving'); $('pjSaveFile').onclick = guard(saveProjectFile, 'Saving'); $('pjSaveLib').onclick = guard(saveToLibrary, 'Saving');
    $('btnHome').onclick = goHome;
    $('saveDefault').onclick = function () { try { localStorage.setItem(STORE_KEY, JSON.stringify(makeTemplate())); toast('Saved. New projects will open with this chart style in this browser.'); } catch (e) { toast('This browser does not allow saving settings here. Use "Save template file".', true); } };
    $('clearDefault').onclick = function () { try { localStorage.removeItem(STORE_KEY); } catch (e) { /* ignore */ } toast('Default chart style cleared.'); };
    $('saveTpl').onclick = function () { download('M290_chart_template.json', new Blob([JSON.stringify(makeTemplate(), null, 2)], { type: 'application/json' })); };
    $('loadTpl').onchange = function () { var f = this.files[0]; this.value = ''; if (f) f.text().then(function (s) { try { applyTemplate(JSON.parse(s)); } catch (e) { toast('Could not read that template: ' + e.message, true); } }); };
    $('tplRanges').onchange = function () { S.cfg.tplRanges = this.checked; };
    ['pjClient', 'pjId', 'pjNotes'].forEach(function (k) { $(k).addEventListener('change', function () { var key = { pjClient: 'client', pjId: 'projectId', pjNotes: 'notes' }[k], old = S.project[key]; S.project[key] = this.value.trim(); log('Project details changed', key + ': "' + old + '" → "' + S.project[key] + '"'); updateProjInfo(); }); });
    // editing
    $('edTarget').onchange = function () { S.preview = null; renderPreviewBox(); renderParams(); redraw(); };
    $('edTool').onchange = function () { ED.tool = this.value; S.preview = null; renderPreviewBox(); renderParams(); renderSection(); redraw(); };
    function secInput(which) {
      return function () {
        var v = parseHms(this.value), t = shownSet().time; if (!isFinite(v)) { toast('Type the time as hh:mm:ss.', true); renderSection(); return; }
        var i = C.nearestIndex(t, v, shownTimeMono()); if (which === 'a') ED.i0 = i; else ED.i1 = i; renderSection(); if (S.preview) schedulePreview();
      };
    }
    $('edStart').onchange = secInput('a'); $('edEnd').onchange = secInput('b');
    $('edUseSel').onclick = function () { useSelectionForEdit(false); };
    $('edWhole').onclick = function () { ED.i0 = 0; ED.i1 = S.origTime.length - 1; renderSection(); if (S.preview) schedulePreview(); };
    $('edAccept').onclick = acceptPreview; $('edReject').onclick = rejectPreview;
    $('undo').onclick = undoWs; $('redo').onclick = redoWs;
    $('resetWs').onclick = function () { var ws = activeWs(); if (!ws || !ws.ops.length) return; ask('Remove all ' + ws.ops.length + ' edit steps from ' + wsName(ws) + '? You can bring them back with Undo.', { ok: 'Remove edits' }).then(function (y) { if (y) wsChange(ws, function () { ws.ops = []; }, 'Reset to original', 'all edit steps removed (Undo restores them)'); }); };
    $('scSel').onchange = function () { S.activeSc = this.value; S.preview = null; S.cache = {}; renderPreviewBox(); renderOps(); renderEditTools(); redraw(); renderEvents(); };
    $('scNew').onclick = function () {
      ask('Name for the new simulation:', { input: true, def: 'Simulation ' + (S.scenarios.length + 1), ok: 'Next' }).then(function (name) {
        if (!name) return;
        var q = S.corrected.ops.length ? ask('Start the new simulation from the edited copy (copy its ' + S.corrected.ops.length + ' edit steps), or from the original data?', { ok: 'From edited copy', cancel: 'From original' }) : Promise.resolve(false);
        q.then(function (fromCorr) {
          var ws = newWs('simulated', name); if (fromCorr) copyWsContent(S.corrected, ws);
          S.scenarios.push(ws); S.activeSc = ws.id; log('Scenario created', '"' + name + '"' + (fromCorr ? ' from the edited copy' : ' from the original data')); renderOps(); renderEditTools(); renderScenarios(); redraw();
        });
      });
    };
    $('scSave').onclick = function () { try { saveScenarioFile(activeWs()); } catch (e) { toast(e.message, true); } };
    $('scOpen').onchange = function () { var f = this.files[0]; this.value = ''; if (f) f.text().then(function (txt) { try { openScenarioFile(JSON.parse(txt), f.name); } catch (e) { toast('Could not open that file: ' + e.message, true); } }); };
    $('scDup').onclick = function () { var src = activeWs(); var ws = newWs('simulated', src.name + ' (copy)'); copyWsContent(src, ws); S.scenarios.push(ws); S.activeSc = ws.id; log('Scenario duplicated', '"' + src.name + '" → "' + ws.name + '"'); renderOps(); renderEditTools(); redraw(); };
    $('scRename').onclick = function () { var ws = activeWs(); ask('New name:', { input: true, def: ws.name, ok: 'Rename' }).then(function (n) { if (!n) return; log('Scenario renamed', '"' + ws.name + '" → "' + n + '"'); ws.name = n; renderEditTools(); redraw(); }); };
    $('scDel').onclick = function () { var ws = activeWs(); if (S.scenarios.length === 1) { toast('A project keeps at least one simulation. Use Reset to clear it.', true); return; } ask('Delete "' + ws.name + '" and its ' + ws.ops.length + ' edit steps?', { ok: 'Delete' }).then(function (y) { if (!y) return; S.scenarios = S.scenarios.filter(function (s) { return s !== ws; }); S.activeSc = S.scenarios[0].id; log('Scenario deleted', '"' + ws.name + '" with ' + ws.ops.length + ' steps: ' + ws.ops.map(describeOp).join(' | ')); renderOps(); renderEditTools(); redraw(); }); };
    $('flAdd').onclick = addFlag;
    $('rvFlag').onchange = function () { S.review.flagged = this.checked; S.review.reason = $('rvReason').value.trim(); S.review.at = nowIso(); log(this.checked ? 'Test flagged for technical review' : 'Technical review flag removed', S.review.reason); redraw(); };
    $('rvReason').onchange = function () { S.review.reason = this.value.trim(); if (S.review.flagged) { log('Review reason changed', S.review.reason); redraw(); } };
    $('refInput').onchange = function () { var fs = Array.prototype.slice.call(this.files); this.value = ''; fs.forEach(loadRef); };
    $('cmpRun').onclick = guard(runCompare, 'Comparison');
    $('cmpChart').onchange = function () { $('diffWrap').classList.toggle('hidden', !this.checked || !S.diff); resize(); };
  }

  // hooks for automated checks (read-only helpers)
  window.__m290 = { S: S, zipOne: zipOne, unzipTdms: unzipTdms, openAxisEditor: function (k, y) { openAxisEditor(k, y); }, closeAxisEditor: function (keep) { closeAxisEditor(keep); }, openProjectJson: function (p) { openProject(p); }, startFromBytes: function (n, b) { startProject(n, b, {}); showApp(); }, projectJson: function () { return projectJson(); }, verifyOriginal: verifyOriginal,
    setView: setView, preview: function (tool, target, i0, i1, params) { ED.tool = tool; $('edTool').value = tool; ED.i0 = i0; ED.i1 = i1; $('edTarget').value = target; Object.keys(params || {}).forEach(function (k) { ED.params[tool + '.' + k] = String(params[k]); }); doPreview(); return S.preview; },
    accept: acceptPreview, undo: undoWs, redo: redoWs, buildModel: buildModel, exportPdf: exportPdf, exportCsv: exportCsv, exportPng: exportPng, addRefBytes: function (n, b) { addRef(n, b, {}); }, runCompare: runCompare,
    flag: function (a, b, cat, note) { S.selection = [a, b]; $('flCat').value = cat; $('flNote').value = note || ''; addFlag(); }, saveProject: saveProjectFile,
    tableEdit: tableEdit, tdmsModelFor: tdmsModelFor, exportTdms: exportTdms, scenarioJson: scenarioJson, openScenarioFile: openScenarioFile, saveScenarioFile: saveScenarioFile, applyDataManagerLayout: applyDataManagerLayout, motorChannel: motorChannel, motorIntervals: motorIntervals, recipes: recipes, testInfo: testInfo, infoFor: infoFor, activeWs: activeWs, viewWs: viewWs, wsChange: wsChange, renderData: renderData, renderInfo: renderInfo, renderDmHead: renderDmHead, setInfoValue: setInfoValue, renderEvents: renderEvents, WM: WM, describeOp: describeOp, computeWs: computeWs };
  wire(); renderLibrary();
})();
