/*
 * Minimal vector PDF writer (PDF 1.4, Helvetica / Helvetica-Bold, WinAnsi encoding).
 * Page coordinates given to the renderer are top-left based, in points (1/72 in).
 */
(function (root) {
  'use strict';
  // Helvetica AFM widths for chars 32..126
  var HV = [278,278,355,556,556,889,667,191,333,333,389,584,278,333,278,278,556,556,556,556,556,556,556,556,556,556,278,278,584,584,584,556,1015,667,667,722,722,667,611,778,722,278,500,667,556,833,722,778,667,778,722,667,611,722,667,944,667,667,611,278,278,278,469,556,333,556,556,500,556,556,278,556,556,222,222,500,222,833,556,556,556,556,333,500,278,556,500,722,500,500,500,334,260,334,584];
  var HB = [278,333,474,556,556,889,722,238,333,333,389,584,278,333,278,278,556,556,556,556,556,556,556,556,556,556,333,333,584,584,584,611,975,722,722,722,722,667,611,778,722,278,556,722,611,833,722,778,667,778,722,667,611,722,667,944,667,667,611,333,278,333,584,556,333,556,611,556,611,556,333,611,611,278,278,556,278,889,611,611,611,611,389,556,333,611,556,778,556,556,500,389,280,389,584];
  // extra WinAnsi characters: unicode -> [code, normalWidth, boldWidth]
  var EXTRA = { 0xB0: [0xB0, 400, 400], 0xB7: [0xB7, 278, 278], 0x2013: [0x96, 556, 556], 0x2014: [0x97, 1000, 1000],
    0xB1: [0xB1, 584, 584], 0xB5: [0xB5, 556, 611], 0xB2: [0xB2, 333, 333], 0xB3: [0xB3, 333, 333], 0x2022: [0x95, 350, 350],
    0xD7: [0xD7, 584, 584], 0x2264: [0x3C, 584, 584], 0x2265: [0x3E, 584, 584], 0x2019: [0x92, 222, 278], 0x2018: [0x91, 222, 278],
    0x201C: [0x93, 333, 500], 0x201D: [0x94, 333, 500], 0xE9: [0xE9, 556, 556], 0x2026: [0x85, 1000, 1000] };

  function charInfo(cp, bold) {
    if (cp >= 32 && cp <= 126) return [cp, (bold ? HB : HV)[cp - 32]];
    var e = EXTRA[cp]; if (e) return [e[0], bold ? e[2] : e[1]];
    return [63, bold ? 611 : 556]; // '?'
  }
  function measure(s, size, bold) {
    var w = 0; for (var ch of String(s)) w += charInfo(ch.codePointAt(0), bold)[1];
    return w * size / 1000;
  }
  function encode(s) {
    var out = '';
    for (var ch of String(s)) {
      var code = charInfo(ch.codePointAt(0), false)[0];
      if (code === 40 || code === 41 || code === 92) out += '\\' + String.fromCharCode(code);
      else if (code < 32 || code > 126) out += '\\' + ('00' + code.toString(8)).slice(-3);
      else out += String.fromCharCode(code);
    }
    return out;
  }
  function num(v) { if (!isFinite(v)) v = 0; var s = (Math.round(v * 1000) / 1000).toString(); return s === '-0' ? '0' : s; }
  function parseColor(c) {
    if (!c) return null;
    var m = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(c);
    if (m) {
      var h = m[1]; if (h.length === 3) h = h[0] + h[0] + h[1] + h[1] + h[2] + h[2];
      return [parseInt(h.substr(0, 2), 16) / 255, parseInt(h.substr(2, 2), 16) / 255, parseInt(h.substr(4, 2), 16) / 255, 1];
    }
    m = /^rgba?\(([^)]+)\)$/i.exec(c);
    if (m) { var p = m[1].split(',').map(parseFloat); return [p[0] / 255, p[1] / 255, p[2] / 255, p.length > 3 ? p[3] : 1]; }
    if (c === 'white') return [1, 1, 1, 1]; if (c === 'black') return [0, 0, 0, 1];
    return [0, 0, 0, 1];
  }
  // blend semi-transparent colours over white (PDF 1.4 transparency avoided for compatibility)
  function solid(c) { var p = parseColor(c); if (!p) return null; var a = p[3]; return [p[0] * a + (1 - a), p[1] * a + (1 - a), p[2] * a + (1 - a)]; }

  function Page(doc, w, h) { this.doc = doc; this.w = w; this.h = h; this.ops = []; }
  Page.prototype.measure = function (s, size, bold) { return measure(s, size, bold); };
  Page.prototype._y = function (y) { return this.h - y; };
  Page.prototype.line = function (p, color, width, dash) {
    if (!(width > 0) || p.length < 4) return;
    var c = solid(color), o = this.ops;
    o.push('q ' + num(c[0]) + ' ' + num(c[1]) + ' ' + num(c[2]) + ' RG ' + num(width) + ' w 1 j ' + (dash ? '0 J [' + dash.map(num).join(' ') + '] 0 d' : '1 J [] 0 d'));
    var parts = [num(p[0]) + ' ' + num(this._y(p[1])) + ' m'];
    for (var i = 2; i < p.length; i += 2) parts.push(num(p[i]) + ' ' + num(this._y(p[i + 1])) + ' l');
    o.push(parts.join('\n')); o.push('S Q');
  };
  Page.prototype.rect = function (x, y, w, h, fill, stroke, lw) {
    var o = this.ops, Y = this._y(y + h);
    if (fill) { var f = solid(fill); o.push('q ' + num(f[0]) + ' ' + num(f[1]) + ' ' + num(f[2]) + ' rg ' + num(x) + ' ' + num(Y) + ' ' + num(w) + ' ' + num(h) + ' re f Q'); }
    if (stroke && lw > 0) { var s = solid(stroke); o.push('q ' + num(s[0]) + ' ' + num(s[1]) + ' ' + num(s[2]) + ' RG ' + num(lw) + ' w [] 0 d ' + num(x) + ' ' + num(Y) + ' ' + num(w) + ' ' + num(h) + ' re S Q'); }
  };
  Page.prototype.circle = function (x, y, r, fill, stroke) {
    var k = 0.5523 * r, Y = this._y(y), o = this.ops;
    var path = num(x + r) + ' ' + num(Y) + ' m ' +
      num(x + r) + ' ' + num(Y + k) + ' ' + num(x + k) + ' ' + num(Y + r) + ' ' + num(x) + ' ' + num(Y + r) + ' c ' +
      num(x - k) + ' ' + num(Y + r) + ' ' + num(x - r) + ' ' + num(Y + k) + ' ' + num(x - r) + ' ' + num(Y) + ' c ' +
      num(x - r) + ' ' + num(Y - k) + ' ' + num(x - k) + ' ' + num(Y - r) + ' ' + num(x) + ' ' + num(Y - r) + ' c ' +
      num(x + k) + ' ' + num(Y - r) + ' ' + num(x + r) + ' ' + num(Y - k) + ' ' + num(x + r) + ' ' + num(Y) + ' c h';
    var f = fill ? solid(fill) : null, s = stroke ? solid(stroke) : null;
    o.push('q ' + (f ? num(f[0]) + ' ' + num(f[1]) + ' ' + num(f[2]) + ' rg ' : '') + (s ? num(s[0]) + ' ' + num(s[1]) + ' ' + num(s[2]) + ' RG 1 w [] 0 d ' : '') +
      path + (f && s ? ' B' : f ? ' f' : ' S') + ' Q');
  };
  Page.prototype.text = function (s, x, y, size, bold, color, angle) {
    var c = solid(color) || [0, 0, 0], a = (angle || 0) * Math.PI / 180;
    // canvas angle is clockwise in y-down space; PDF is y-up, so negate
    var cs = Math.cos(-a), sn = Math.sin(-a);
    this.ops.push('BT /' + (bold ? 'F2' : 'F1') + ' ' + num(size) + ' Tf ' + num(c[0]) + ' ' + num(c[1]) + ' ' + num(c[2]) + ' rg ' +
      num(cs) + ' ' + num(sn) + ' ' + num(-sn) + ' ' + num(cs) + ' ' + num(x) + ' ' + num(this._y(y)) + ' Tm (' + encode(s) + ') Tj ET');
  };
  Page.prototype.clip = function (x, y, w, h) { this.ops.push('q ' + num(x) + ' ' + num(this._y(y + h)) + ' ' + num(w) + ' ' + num(h) + ' re W n'); };
  Page.prototype.unclip = function () { this.ops.push('Q'); };
  /* convenience: translate a sub-area so chart drawing can use local coordinates */
  Page.prototype.offset = function (dx, dy) {
    var self = this;
    return {
      measure: function (s, z, b) { return measure(s, z, b); },
      line: function (p, c, w, d) { var q = p.slice(); for (var i = 0; i < q.length; i += 2) { q[i] += dx; q[i + 1] += dy; } self.line(q, c, w, d); },
      rect: function (x, y, w, h, f, s, lw) { self.rect(x + dx, y + dy, w, h, f, s, lw); },
      circle: function (x, y, r, f, s) { self.circle(x + dx, y + dy, r, f, s); },
      text: function (s, x, y, z, b, c, a) { self.text(s, x + dx, y + dy, z, b, c, a); },
      clip: function (x, y, w, h) { self.clip(x + dx, y + dy, w, h); },
      unclip: function () { self.unclip(); }
    };
  };

  function PdfDoc(info) { this.pages = []; this.info = info || {}; }
  PdfDoc.prototype.addPage = function (w, h) { var p = new Page(this, w, h); this.pages.push(p); return p; };
  PdfDoc.prototype.output = function () {
    var objs = []; // index -> string body
    function add(body) { objs.push(body); return objs.length; }
    var font1 = add('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>');
    var font2 = add('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>');
    var pagesId = objs.length + 1; objs.push(null);
    var kids = [];
    var self = this;
    this.pages.forEach(function (p) {
      var content = p.ops.join('\n');
      var bytes = latin1Length(content);
      var cid = add('<< /Length ' + bytes + ' >>\nstream\n' + content + '\nendstream');
      var pid = add('<< /Type /Page /Parent ' + pagesId + ' 0 R /MediaBox [0 0 ' + num(p.w) + ' ' + num(p.h) + '] /Contents ' + cid +
        ' 0 R /Resources << /Font << /F1 ' + font1 + ' 0 R /F2 ' + font2 + ' 0 R >> >> >>');
      kids.push(pid + ' 0 R');
    });
    objs[pagesId - 1] = '<< /Type /Pages /Kids [' + kids.join(' ') + '] /Count ' + kids.length + ' >>';
    var catalog = add('<< /Type /Catalog /Pages ' + pagesId + ' 0 R >>');
    var infoStr = '<< /Producer (' + encode(self.info.producer || 'M290 TDMS Viewer') + ') /Title (' + encode(self.info.title || '') + ')' +
      (self.info.creationDate ? ' /CreationDate (' + self.info.creationDate + ')' : '') + ' >>';
    var infoId = add(infoStr);
    var out = '%PDF-1.4\n%âãÏÓ\n', offsets = [];
    objs.forEach(function (body, i) { offsets.push(latin1Length(out)); out += (i + 1) + ' 0 obj\n' + body + '\nendobj\n'; });
    var xref = latin1Length(out);
    out += 'xref\n0 ' + (objs.length + 1) + '\n0000000000 65535 f \n';
    offsets.forEach(function (o) { out += ('0000000000' + o).slice(-10) + ' 00000 n \n'; });
    out += 'trailer\n<< /Size ' + (objs.length + 1) + ' /Root ' + catalog + ' 0 R /Info ' + infoId + ' 0 R >>\nstartxref\n' + xref + '\n%%EOF\n';
    var u8 = new Uint8Array(out.length);
    for (var i = 0; i < out.length; i++) u8[i] = out.charCodeAt(i) & 0xFF;
    return u8;
  };
  function latin1Length(s) { return s.length; } // every char we emit is a single byte (encode() escapes the rest)

  var api = { PdfDoc: PdfDoc, measure: measure };
  if (typeof module !== 'undefined' && module.exports) module.exports = api; else root.MiniPDF = api;
})(typeof window !== 'undefined' ? window : this);
