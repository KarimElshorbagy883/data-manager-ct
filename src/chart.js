/*
 * Chart drawing shared by the screen (canvas), PNG export (canvas) and PDF export (vector).
 * A renderer R provides: measure(text,size,bold), line(flatPts,color,width,dash), rect(x,y,w,h,fill,stroke,lw),
 * circle(x,y,r,fill,stroke), text(str,x,y,size,bold,color,angle) [x,y = baseline start], clip(x,y,w,h), unclip().
 * Data points are drawn exactly at their recorded (time, value); consecutive samples are joined by straight
 * segments, and a missing value (NaN) breaks the line. Nothing is smoothed, resampled or interpolated.
 */
(function (root) {
  'use strict';

  // ---------- formatting ----------
  function pad2(n) { return (n < 10 ? '0' : '') + n; }
  /* Elapsed seconds -> h:mm[:ss[.ss]]; truncates (never rounds up to a time not yet reached) */
  function fmtElapsed(sec, withSeconds, secDecimals) {
    if (sec == null || !isFinite(sec)) return '';
    var neg = sec < 0; var s = Math.abs(sec);
    var h = Math.floor(s / 3600), m = Math.floor((s - h * 3600) / 60), r = s - h * 3600 - m * 60;
    var out = pad2(h) + ':' + pad2(m);
    if (withSeconds) {
      if (secDecimals) {
        var f = Math.pow(10, secDecimals);
        var rr = Math.floor(r * f + 1e-9) / f;
        var str = rr.toFixed(secDecimals);
        out += ':' + (rr < 10 ? '0' : '') + str;
      } else out += ':' + pad2(Math.floor(r + 1e-9));
    }
    return (neg ? '-' : '') + out;
  }
  function fmtTimeTick(sec, fmt, step) {
    if (fmt === 'min') return trimNum(sec / 60, decimalsForStep(step / 60));
    if (fmt === 'hr') return trimNum(sec / 3600, decimalsForStep(step / 3600));
    if (fmt === 's') return trimNum(sec, decimalsForStep(step));
    if (fmt === 'hms') return fmtElapsed(sec, true, 0);
    return fmtElapsed(sec, step < 60 && step % 60 !== 0, 0); // hh:mm
  }
  function decimalsForStep(step) {
    if (!isFinite(step) || step <= 0) return 0;
    var d = 0; while (d < 8 && Math.abs(Math.round(step * Math.pow(10, d)) - step * Math.pow(10, d)) > 1e-9 * Math.pow(10, d)) d++;
    return d;
  }
  function trimNum(v, dec) { return Math.abs(v) < 1e-12 ? '0' : v.toFixed(dec); }

  // ---------- ticks ----------
  function niceStep(range, target) {
    if (!(range > 0)) return 1;
    var raw = range / Math.max(1, target), mag = Math.pow(10, Math.floor(Math.log10(raw))), n = raw / mag;
    var s = n <= 1 ? 1 : n <= 2 ? 2 : n <= 2.5 ? 2.5 : n <= 5 ? 5 : 10;
    return s * mag;
  }
  var TIME_STEPS = [1, 2, 5, 10, 15, 30, 60, 120, 300, 600, 900, 1200, 1800, 3600, 7200, 10800, 14400, 21600, 43200, 86400, 172800];
  function niceTimeStep(range, target) {
    var raw = range / Math.max(1, target);
    for (var i = 0; i < TIME_STEPS.length; i++) if (TIME_STEPS[i] >= raw) return TIME_STEPS[i];
    return niceStep(range, target);
  }
  function ticks(min, max, step) {
    var out = [];
    if (!(step > 0) || !isFinite(min) || !isFinite(max) || max <= min) return out;
    var first = Math.ceil(min / step - 1e-9) * step;
    for (var v = first, i = 0; v <= max + step * 1e-9 && i < 500; i++, v = first + i * step) out.push(Math.abs(v) < step * 1e-9 ? 0 : v);
    return out;
  }

  // ---------- text helpers (identical placement for canvas and PDF) ----------
  /* align: left|center|right ; base: alpha|middle|top|bottom ; angle in degrees (0 or -90) */
  function drawText(R, s, x, y, o) {
    s = String(s);
    if (!s) return;
    var size = o.size, w = R.measure(s, size, o.bold);
    var dx = o.align === 'center' ? -w / 2 : o.align === 'right' ? -w : 0;
    var dy = o.base === 'middle' ? 0.35 * size : o.base === 'top' ? 0.76 * size : o.base === 'bottom' ? -0.22 * size : 0;
    var a = (o.angle || 0) * Math.PI / 180, c = Math.cos(a), sn = Math.sin(a);
    R.text(s, x + dx * c - dy * sn, y + dx * sn + dy * c, size, !!o.bold, o.color || '#000', o.angle || 0);
  }

  // ---------- model helpers ----------
  /* first index with t >= x (t ascending) */
  function lowerBound(t, x) {
    var lo = 0, hi = t.length;
    while (lo < hi) { var mid = (lo + hi) >> 1; if (t[mid] < x) lo = mid + 1; else hi = mid; }
    return lo;
  }
  function nearestIndex(t, x, monotonic) {
    var n = t.length; if (!n) return -1;
    if (monotonic) {
      var i = lowerBound(t, x);
      if (i <= 0) return 0; if (i >= n) return n - 1;
      return (x - t[i - 1] <= t[i] - x) ? i - 1 : i;
    }
    var best = -1, bd = Infinity;
    for (var k = 0; k < n; k++) { var d = Math.abs(t[k] - x); if (d < bd) { bd = d; best = k; } }
    return best;
  }

  // ---------- layout ----------
  /*
   * model = { time: Float64Array, monotonic, series:[{label,color,width,dash,axis,data,markers,visible}],
   *   axes:{ x:{min,max,step,format,label}, bc:{...}, temp:{...}, press:{...} } (y axes: min,max,step,decimals,label,grid,side),
   *   events:[{time,label,short,show,value}], style:{...}, selection:[t0,t1]|null }
   */
  function usedAxes(model) {
    var used = {};
    model.series.forEach(function (s) { if (s.visible && s.data) used[s.axis] = true; });
    return used;
  }
  function yTickInfo(ax, plotH, size) {
    var step = ax.step > 0 ? ax.step : niceStep(ax.max - ax.min, Math.max(2, Math.floor(plotH / (size * 3.2))));
    var dec = ax.decimals != null && ax.decimals !== '' ? +ax.decimals : decimalsForStep(step);
    var tv = ticks(ax.min, ax.max, step);
    return { step: step, dec: dec, vals: tv, labels: tv.map(function (v) { return trimNum(v, dec); }) };
  }

  function layout(R, W, H, model) {
    var st = model.style, fs = st.tickSize, ls = st.labelSize;
    var used = usedAxes(model);
    var top = st.pad, bottom = H - st.pad, left = st.pad, right = W - st.pad;
    var L = { W: W, H: H, used: used };
    if (model.banner) { L.bannerY = top; top += st.bannerSize * 1.9 + 4; }
    if (model.header) { L.headerY = top; L.headerH = headerHeight(st, model.header); top += L.headerH + 6; }
    if (model.review) { L.reviewY = top; top += st.legendSize * 1.7 + 4; }
    if (st.showTitle && st.title) { L.titleY = top; top += st.titleSize * 1.3; }
    if (st.showTitle && st.subtitle) { L.subtitleY = top; top += st.subtitleSize * 1.4; }
    if (st.showTitle && (st.title || st.subtitle)) top += st.titleSize * 0.4;
    if (model.footnote) { bottom -= st.legendSize * 1.4; L.footY = bottom + st.legendSize * 0.3; }
    if (st.legend === 'below') {
      L.legendItems = legendItems(model);
      L.legendRows = legendRows(R, L.legendItems, right - left, st.legendSize);
      L.legendH = L.legendRows.length * st.legendSize * 1.5 + 4;
      bottom -= L.legendH; L.legendTop = bottom + 4;
    }
    if (model.readout) { L.readoutY = top + 2; top += st.legendSize * 2.1 + 6; }
    // x axis labels area
    bottom -= fs * 1.6 + (model.axes.x.label ? ls * 1.5 : 0);
    top += fs * 0.6;
    var plotH0 = bottom - top;
    // y axes widths
    function axWidth(key) {
      var ax = model.axes[key]; var info = yTickInfo(ax, plotH0, fs), mw = 0;
      info.labels.forEach(function (s) { mw = Math.max(mw, R.measure(s, fs, !!st.boldTicks)); });
      return { info: info, w: mw + fs * 0.8 + (ax.label ? ls * 1.6 : 0) + 6 };
    }
    L.axisInfo = {};
    // axes are placed by side (left/right) and order (0 = next to the plot, higher = further out)
    var keys = Object.keys(model.axes).filter(function (k) { return k !== 'x'; });
    var DEF_ORDER = { bc: 0, temp: 0, press: 1, aux: 2 };
    function sideOf(k) { return model.axes[k].side || (k === 'bc' ? 'left' : 'right'); }
    function orderOf(k) { var o = model.axes[k].order; return o != null && o !== '' ? +o : (DEF_ORDER[k] != null ? DEF_ORDER[k] : 9); }
    function shown(k) { var a = model.axes[k]; return !a.hidden && (used[k] || (a.always != null ? a.always : (k === 'bc' || k === 'temp'))); }
    function sideList(side) {
      return keys.filter(function (k) { return shown(k) && sideOf(k) === side; })
        .sort(function (a, b) { return orderOf(a) - orderOf(b); });
    }
    var leftList = sideList('left'), rightList = sideList('right');
    var lw = leftList.map(function (k) { return axWidth(k); }), totalL = lw.reduce(function (a, b) { return a + b.w; }, 0);
    var lpos = left + totalL;
    leftList.forEach(function (k, i) { L.axisInfo[k] = { info: lw[i].info, side: 'left', pos: lpos, inner: i === 0 }; lpos -= lw[i].w; });
    left += totalL;
    var widths = rightList.map(function (k) { return axWidth(k); });
    var totalR = widths.reduce(function (a, b) { return a + b.w; }, 0);
    var pos = right - totalR;
    rightList.forEach(function (k, i) { L.axisInfo[k] = { info: widths[i].info, side: 'right', pos: pos, inner: i === 0 }; pos += widths[i].w; });
    right -= totalR;
    L.firstRight = rightList.length ? L.axisInfo[rightList[0]].pos : null;
    // half a tick label at the end of the x axis
    if (!rightList.length) right = Math.min(right, W - st.pad - R.measure('00:00', fs, false) / 2);
    L.plot = { x: left, y: top, w: Math.max(10, right - left), h: Math.max(10, bottom - top) };
    // recompute y tick info with the final height
    Object.keys(L.axisInfo).forEach(function (k) { L.axisInfo[k].info = yTickInfo(model.axes[k], L.plot.h, fs); });
    return L;
  }

  function legendItems(model) {
    var items = [];
    model.series.forEach(function (s) { if (s.visible && s.data && !s.noLegend) items.push({ type: 'series', s: s, text: s.label }); });
    if (model.style.eventBox) model.events.forEach(function (e) { if (e.show && e.summary) items.push({ type: e.noLine ? 'note' : 'event', e: e, text: e.summary }); });
    return items;
  }
  function legendRows(R, items, maxW, size) {
    var rows = [[]], x = 0;
    items.forEach(function (it) {
      var w = (it.type === 'series' ? size * 2.2 : size * 0.9) + R.measure(it.text, size, false) + size * 1.4;
      if (x + w > maxW && rows[rows.length - 1].length) { rows.push([]); x = 0; }
      rows[rows.length - 1].push({ it: it, w: w }); x += w;
    });
    return rows;
  }

  // ---------- Data Manager style header: two small tables above the chart ----------
  /* header = { tables: [ { cols: [a, b], rows: [[a, b], ...] }, ... ], rows: n } */
  function headerHeight(st, h) { var rs = st.headerSize || st.legendSize; return (h.rows + 1) * rs * 1.55 + 2; }
  function drawHeader(R, x0, y0, st, h) {
    var rs = st.headerSize || st.legendSize, rh = rs * 1.55, x = x0;
    h.tables.forEach(function (tb) {
      var cw = [0, 0];
      [tb.cols].concat(tb.rows).forEach(function (r, ri) { for (var c = 0; c < 2; c++) cw[c] = Math.max(cw[c], R.measure(String(r[c] == null ? '' : r[c]), rs, ri === 0)); });
      cw = cw.map(function (w, i) { return Math.min(Math.max(w + 12, rs * 6), i === 0 ? rs * 14 : rs * 22); });
      var tw = cw[0] + cw[1], th = (h.rows + 1) * rh;
      R.rect(x, y0, tw, th, '#ffffff', '#a0a0a0', 0.8);
      R.rect(x, y0, tw, rh, '#f4f4f4', null, 0);
      R.line([x, y0 + rh, x + tw, y0 + rh], '#c8c8c8', 0.8, null);
      R.line([x + cw[0], y0, x + cw[0], y0 + th], '#e2e2e2', 0.8, null);
      [tb.cols].concat(tb.rows.slice(0, h.rows)).forEach(function (r, ri) {
        for (var c = 0; c < 2; c++) {
          var t = String(r[c] == null ? '' : r[c]), maxw = cw[c] - 8;
          while (t.length > 1 && R.measure(t, rs, ri === 0) > maxw) t = t.slice(0, -1);
          drawText(R, t, x + (c ? cw[0] : 0) + 4, y0 + rh * ri + rh / 2, { size: rs, bold: ri === 0, base: 'middle', color: st.textColor });
        }
      });
      x += tw + rs * 0.8;
    });
  }

  // ---------- draw ----------
  function draw(R, W, H, model) {
    var st = model.style;
    var L = layout(R, W, H, model);
    var P = L.plot, ax = model.axes, fs = st.tickSize, ls = st.labelSize;
    if (st.background) R.rect(0, 0, W, H, st.background, null, 0);
    if (L.bannerY != null) {
      var bh = st.bannerSize * 1.9;
      R.rect(st.pad, L.bannerY, W - 2 * st.pad, bh, model.banner.fill, model.banner.color, 1.2);
      drawText(R, model.banner.text, W / 2, L.bannerY + bh / 2, { size: st.bannerSize, bold: true, align: 'center', base: 'middle', color: model.banner.color });
    }
    if (L.reviewY != null) {
      var rh = st.legendSize * 1.7;
      R.rect(st.pad, L.reviewY, W - 2 * st.pad, rh, '#fff3e0', '#e65100', 1);
      drawText(R, model.review, st.pad + 6, L.reviewY + rh / 2, { size: st.legendSize, bold: true, base: 'middle', color: '#e65100' });
    }
    if (L.headerY != null) drawHeader(R, st.pad, L.headerY, st, model.header);
    if (L.footY != null) drawText(R, model.footnote, st.pad, L.footY, { size: st.legendSize * 0.9, base: 'top', color: st.mutedColor });
    // title
    if (L.titleY != null) drawText(R, st.title, W / 2, L.titleY, { size: st.titleSize, bold: true, align: 'center', base: 'top', color: st.textColor });
    if (L.subtitleY != null) drawText(R, st.subtitle, W / 2, L.subtitleY, { size: st.subtitleSize, align: 'center', base: 'top', color: st.mutedColor });
    if (st.plotBackground) R.rect(P.x, P.y, P.w, P.h, st.plotBackground, null, 0);

    var X = function (t) { return P.x + (t - ax.x.min) / (ax.x.max - ax.x.min) * P.w; };
    function Yf(k) { var a = ax[k]; return function (v) { return P.y + P.h - (v - a.min) / (a.max - a.min) * P.h; }; }

    // x ticks
    var xStep = ax.x.step > 0 ? ax.x.step : niceTimeStep(ax.x.max - ax.x.min, Math.max(2, Math.floor(P.w / (fs * 6.5))));
    var xt = ticks(ax.x.min, ax.x.max, xStep);
    // grids
    if (st.xGrid) {
      var minor = Math.max(1, Math.round(+st.xMinor || 1));
      if (minor > 1) ticks(ax.x.min, ax.x.max, xStep / minor).forEach(function (t) { var x = X(t); R.line([x, P.y, x, P.y + P.h], st.minorGridColor || st.gridColor, st.gridWidth * 0.8, null); });
      xt.forEach(function (t) { var x = X(t); R.line([x, P.y, x, P.y + P.h], st.gridColor, st.gridWidth, null); });
    }
    Object.keys(L.axisInfo).forEach(function (k) {
      if (!ax[k].grid) return; var Y = Yf(k);
      L.axisInfo[k].info.vals.forEach(function (v) { var y = Y(v); R.line([P.x, y, P.x + P.w, y], st.gridColor, st.gridWidth, null); });
    });

    // selection band
    if (model.selection) {
      var s0 = Math.max(ax.x.min, Math.min(model.selection[0], model.selection[1]));
      var s1 = Math.min(ax.x.max, Math.max(model.selection[0], model.selection[1]));
      if (s1 > s0) R.rect(X(s0), P.y, X(s1) - X(s0), P.h, 'rgba(255,193,7,0.18)', null, 0);
    }

    // review flags (shaded intervals)
    R.clip(P.x, P.y, P.w, P.h);
    (model.flags || []).forEach(function (f) {
      var a0 = Math.max(ax.x.min, Math.min(f.t0, f.t1)), a1 = Math.min(ax.x.max, Math.max(f.t0, f.t1));
      if (a1 < a0) return;
      var fx0 = X(a0), fx1 = Math.max(X(a1), fx0 + 2);
      R.rect(fx0, P.y, fx1 - fx0, P.h, 'rgba(230,81,0,0.10)', null, 0);
      R.line([fx0, P.y, fx0, P.y + P.h], '#e65100', 0.8, [3, 3]);
      R.line([fx1, P.y, fx1, P.y + P.h], '#e65100', 0.8, [3, 3]);
      drawText(R, f.label, fx0 + 3, P.y + P.h - 4, { size: st.legendSize * 0.9, base: 'bottom', color: '#e65100', bold: true });
    });
    R.unclip();
    // series
    R.clip(P.x, P.y, P.w, P.h);
    model.series.forEach(function (s) {
      if (!s.visible || !s.data || !ax[s.axis]) return;
      var t = s.time || model.time, i0 = 0, i1 = t.length - 1;
      if (s.monotonic !== false && model.monotonic) { i0 = Math.max(0, lowerBound(t, ax.x.min) - 1); i1 = Math.min(t.length - 1, lowerBound(t, ax.x.max)); }
      var Y = Yf(s.axis), d = s.data, n = Math.min(d.length, t.length), pts = [];
      var end = Math.min(i1, n - 1);
      for (var i = i0; i <= end; i++) {
        var v = d[i], tt = t[i];
        if (!isFinite(v) || !isFinite(tt)) { if (pts.length >= 4) R.line(pts, s.color, s.width, s.dash); else if (pts.length === 2 && s.width) R.circle(pts[0], pts[1], s.width, s.color, null); pts = []; continue; }
        pts.push(X(tt), Y(v));
      }
      if (pts.length >= 4) R.line(pts, s.color, s.width, s.dash); else if (pts.length === 2) R.circle(pts[0], pts[1], s.width, s.color, null);
      if (s.markers) {
        for (var j = i0; j <= end; j++) if (isFinite(d[j]) && isFinite(t[j])) R.circle(X(t[j]), Y(d[j]), Math.max(1.2, s.width * 1.1), s.color, null);
      }
    });

    // edit-status mark for edited / simulated data, bottom centre of the plot, above the curves
    if (model.watermark) {
      var wsz = Math.max(9, Math.round(st.legendSize * 0.85)), ww = R.measure(model.watermark, wsz, false) + 10, wh = wsz * 1.5;
      var wx = P.x + P.w / 2 - ww / 2, wy = P.y + P.h - wh - 3;
      R.rect(wx, wy, ww, wh, 'rgba(255,255,255,0.75)', null, 0);
      drawText(R, model.watermark, P.x + P.w / 2, wy + wh / 2, { size: wsz, align: 'center', base: 'middle', color: model.watermarkColor || '#7b818c' });
    }
    // events
    var evs = st.eventLines === false ? [] : model.events.filter(function (e) { return e.show && !e.noLine && e.time >= ax.x.min && e.time <= ax.x.max; });
    var labelBoxes = [];
    evs.forEach(function (e) {
      var x = X(e.time);
      R.line([x, P.y, x, P.y + P.h], st.eventColor, st.eventWidth, [5, 4]);
      var bk = model.bcAxis || 'bc'; if (e.pointValue != null && ax[bk] && isFinite(e.pointValue)) R.circle(x, Yf(bk)(e.pointValue), 3, st.eventColor, '#ffffff');
    });
    if (st.eventLabels) {
      var es = st.legendSize, lh = es * 1.35;
      evs.slice().sort(function (a, b) { return a.time - b.time; }).forEach(function (e) {
        var x = X(e.time) + 3, w = R.measure(e.short, es, false) + 6, y = P.y + 4, guard = 0;
        while (guard++ < 40 && labelBoxes.some(function (b) { return x < b.x + b.w && x + w > b.x && y < b.y + lh && y + lh > b.y; })) y += lh;
        if (x + w > P.x + P.w) x = X(e.time) - 3 - w;
        labelBoxes.push({ x: x, y: y, w: w });
        R.rect(x, y, w, lh, 'rgba(255,255,255,0.85)', null, 0);
        drawText(R, e.short, x + 3, y + lh / 2, { size: es, base: 'middle', color: st.eventColor });
      });
    }
    R.unclip();

    // cursor (dotted vertical line at a chosen sample)
    if (model.cursor != null && model.cursor >= ax.x.min && model.cursor <= ax.x.max) { var cx = X(model.cursor); R.line([cx, P.y, cx, P.y + P.h], st.cursorColor || '#222222', Math.max(0.8, st.frameWidth), [2, 3]); }
    // frame
    R.rect(P.x, P.y, P.w, P.h, null, st.axisColor, st.frameWidth);
    // readout boxes: name + value at the cursor, in each curve's colour
    if (L.readoutY != null) {
      var rs = st.legendSize, rx = P.x, bh2 = rs * 2.0;
      model.readout.forEach(function (it) {
        var nw = R.measure(it.label, rs * 0.85, false) + 8, vw = Math.max(R.measure(it.value, rs, true), R.measure('0000.0', rs, true)) + 10;
        if (rx + nw + vw > P.x + P.w) return;
        R.rect(rx, L.readoutY, nw + vw, bh2, '#ffffff', '#555555', 0.8);
        R.rect(rx + nw, L.readoutY + 2, vw - 2, bh2 - 4, '#ffffff', '#555555', 0.6);
        drawText(R, it.label, rx + 4, L.readoutY + bh2 / 2, { size: rs * 0.85, base: 'middle', color: it.color || st.textColor });
        drawText(R, it.value, rx + nw + 4, L.readoutY + bh2 / 2, { size: rs, bold: true, base: 'middle', color: it.color || st.textColor });
        rx += nw + vw + rs * 1.6;
      });
    }

    // x axis ticks + labels
    // when the labels would touch, label every 2nd (3rd, ...) tick; every tick keeps its mark and grid line
    var xEvery = 1;
    if (xt.length > 1) {
      var gap = Math.abs(X(xt[1]) - X(xt[0])), wMax = 0;
      xt.forEach(function (tv) { wMax = Math.max(wMax, R.measure(fmtTimeTick(tv, ax.x.format, xStep), fs, !!st.boldTicks)); });
      while (gap * xEvery < wMax + 6 && xEvery < xt.length) xEvery++;
    }
    xt.forEach(function (tv, i) {
      var x = X(tv);
      R.line([x, P.y + P.h, x, P.y + P.h + 4], st.axisColor, st.frameWidth, null);
      if (i % xEvery === 0) drawText(R, fmtTimeTick(tv, ax.x.format, xStep), x, P.y + P.h + 6, { size: fs, align: 'center', base: 'top', color: st.textColor, bold: !!st.boldTicks });
    });
    if (ax.x.label) drawText(R, ax.x.label, P.x + P.w / 2, P.y + P.h + 6 + fs * 1.3 + 2, { size: ls, align: 'center', base: 'top', color: st.textColor, bold: st.boldLabels });

    // y axes
    Object.keys(L.axisInfo).forEach(function (k) {
      var A = L.axisInfo[k], a = ax[k], Y = Yf(k), info = A.info;
      var col = a.color || st.axisColor;
      var xpos = A.inner ? (A.side === 'left' ? P.x : P.x + P.w) : A.pos;
      if (!A.inner) R.line([xpos, P.y, xpos, P.y + P.h], col, st.frameWidth, null);
      var dir = A.side === 'left' ? -1 : 1, maxW = 0;
      info.vals.forEach(function (v, i) {
        var y = Y(v);
        R.line([xpos, y, xpos + dir * 4, y], col, st.frameWidth, null);
        drawText(R, info.labels[i], xpos + dir * 6, y, { size: fs, align: dir < 0 ? 'right' : 'left', base: 'middle', color: a.color || st.textColor, bold: !!st.boldTicks });
        maxW = Math.max(maxW, R.measure(info.labels[i], fs, !!st.boldTicks));
      });
      if (a.label) {
        // rotated -90 (reads bottom to top); glyphs extend from the baseline toward -x
        var lx = dir < 0 ? xpos - 6 - maxW - ls * 0.6 : xpos + 6 + maxW + ls * 0.4 + ls * 0.74;
        drawText(R, a.label, lx, P.y + P.h / 2, { size: ls, align: 'center', base: 'alpha', angle: -90, color: a.color || st.textColor, bold: st.boldLabels });
      }
    });

    // legend
    if (st.legend !== 'none') drawLegend(R, L, model);
    return L;
  }

  function drawLegend(R, L, model) {
    var st = model.style, size = st.legendSize, P = L.plot, lh = size * 1.5;
    var items = L.legendItems || legendItems(model);
    if (!items.length) return;
    function drawItem(it, x, y) {
      if (it.type === 'series') {
        R.line([x, y, x + size * 1.6, y], it.s.color, Math.max(1, it.s.width), it.s.dash);
        drawText(R, it.text, x + size * 2.2, y, { size: size, base: 'middle', color: st.textColor });
      } else if (it.type === 'note') {
        drawText(R, it.text, x + size * 0.9, y, { size: size, base: 'middle', color: st.mutedColor });
      } else {
        R.line([x + size * 0.3, y - size * 0.45, x + size * 0.3, y + size * 0.45], st.eventColor, st.eventWidth, [2, 2]);
        drawText(R, it.text, x + size * 0.9, y, { size: size, base: 'middle', color: st.textColor });
      }
    }
    if (st.legend === 'below') {
      L.legendRows.forEach(function (row, r) {
        var tw = row.reduce(function (a, b) { return a + b.w; }, 0), x = L.W / 2 - tw / 2, y = L.legendTop + r * lh + lh / 2;
        row.forEach(function (c) { drawItem(c.it, x, y); x += c.w; });
      });
      return;
    }
    var w = 0;
    items.forEach(function (it) { w = Math.max(w, (it.type === 'series' ? size * 2.2 : size * 0.9) + R.measure(it.text, size, false)); });
    w += size * 1.2; var h = items.length * lh + size * 0.6;
    var x = st.legend.indexOf('left') >= 0 ? P.x + 8 : P.x + P.w - w - 8;
    var y = st.legend.indexOf('bottom') >= 0 ? P.y + P.h - h - 8 : P.y + 8;
    R.rect(x, y, w, h, 'rgba(255,255,255,0.92)', st.gridColor, 0.8);
    items.forEach(function (it, i) { drawItem(it, x + size * 0.6, y + size * 0.3 + lh * i + lh / 2); });
  }

  // ---------- canvas renderer ----------
  function CanvasRenderer(ctx, fontFamily) {
    this.ctx = ctx; this.font = fontFamily || 'Arial, Helvetica, sans-serif';
  }
  CanvasRenderer.prototype.measure = function (s, size, bold) {
    this.ctx.font = (bold ? 'bold ' : '') + size + 'px ' + this.font; return this.ctx.measureText(s).width;
  };
  CanvasRenderer.prototype.line = function (p, color, width, dash) {
    var c = this.ctx; if (!(width > 0) || p.length < 4) return;
    if (this.dpr && p.length === 4 && width <= 1.5 && !dash && (p[0] === p[2] || p[1] === p[3])) {
      // thin straight lines (grid, ticks, frame) snapped to whole screen pixels so they stay sharp like the instrument software
      var d = this.dpr, lw = Math.max(1, Math.round(width * d)), off = lw % 2 ? 0.5 : 0, sn = function (v) { return (Math.round(v * d - off) + off) / d; };
      p = p[0] === p[2] ? [sn(p[0]), p[1], sn(p[2]), p[3]] : [p[0], sn(p[1]), p[2], sn(p[3])];
      c.beginPath(); c.moveTo(p[0], p[1]); c.lineTo(p[2], p[3]); c.strokeStyle = color; c.lineWidth = lw / d; c.lineCap = 'butt'; c.setLineDash([]); c.stroke(); return;
    }
    c.beginPath(); c.moveTo(p[0], p[1]);
    for (var i = 2; i < p.length; i += 2) c.lineTo(p[i], p[i + 1]);
    c.strokeStyle = color; c.lineWidth = width; c.lineJoin = 'round'; c.lineCap = dash ? 'butt' : 'round';
    c.setLineDash(dash || []); c.stroke(); c.setLineDash([]);
  };
  CanvasRenderer.prototype.rect = function (x, y, w, h, fill, stroke, lw) {
    var c = this.ctx;
    if (fill) { c.fillStyle = fill; c.fillRect(x, y, w, h); }
    if (stroke && lw > 0) { c.strokeStyle = stroke; c.lineWidth = lw; c.setLineDash([]); c.strokeRect(x, y, w, h); }
  };
  CanvasRenderer.prototype.circle = function (x, y, r, fill, stroke) {
    var c = this.ctx; c.beginPath(); c.arc(x, y, r, 0, Math.PI * 2);
    if (fill) { c.fillStyle = fill; c.fill(); }
    if (stroke) { c.strokeStyle = stroke; c.lineWidth = 1; c.setLineDash([]); c.stroke(); }
  };
  CanvasRenderer.prototype.text = function (s, x, y, size, bold, color, angle) {
    var c = this.ctx; c.save(); c.translate(x, y); if (angle) c.rotate(angle * Math.PI / 180);
    c.font = (bold ? 'bold ' : '') + size + 'px ' + this.font; c.fillStyle = color; c.textAlign = 'left'; c.textBaseline = 'alphabetic';
    c.fillText(s, 0, 0); c.restore();
  };
  CanvasRenderer.prototype.clip = function (x, y, w, h) { var c = this.ctx; c.save(); c.beginPath(); c.rect(x, y, w, h); c.clip(); };
  CanvasRenderer.prototype.unclip = function () { this.ctx.restore(); };

  var api = { draw: draw, layout: layout, CanvasRenderer: CanvasRenderer, fmtElapsed: fmtElapsed, fmtTimeTick: fmtTimeTick,
    niceStep: niceStep, niceTimeStep: niceTimeStep, ticks: ticks, nearestIndex: nearestIndex, lowerBound: lowerBound,
    drawText: drawText, decimalsForStep: decimalsForStep, headerHeight: headerHeight };
  if (typeof module !== 'undefined' && module.exports) module.exports = api; else root.M290Chart = api;
})(typeof window !== 'undefined' ? window : this);
