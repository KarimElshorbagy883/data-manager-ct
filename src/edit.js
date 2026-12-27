/*
 * Editing tools for the workbench. Every tool is a pure function: it reads an input array and returns a NEW
 * array. The recorded (original) arrays are never written to. Edits are stored as operations and replayed on
 * copies of the original data whenever the edited view is needed.
 */
(function (root) {
  'use strict';

  function copy(a) { return new Float64Array(a); }
  function clampIdx(i, n) { return Math.max(0, Math.min(n - 1, i | 0)); }

  // ---------- moving average (centred, window shrinks at the ends; NaN ignored) ----------
  function movingAverage(x, win, i0, i1) {
    var n = x.length, h = Math.floor(win / 2), out = copy(x);
    for (var i = i0; i <= i1; i++) {
      var s = 0, c = 0;
      for (var k = Math.max(0, i - h); k <= Math.min(n - 1, i + h); k++) if (isFinite(x[k])) { s += x[k]; c++; }
      if (c) out[i] = s / c;
    }
    return out;
  }

  // ---------- median (centred, window shrinks at the ends; NaN ignored) ----------
  function median(arr) {
    var a = arr.filter(isFinite).sort(function (p, q) { return p - q; }), m = a.length;
    if (!m) return NaN;
    return m % 2 ? a[(m - 1) / 2] : (a[m / 2 - 1] + a[m / 2]) / 2;
  }
  function medianFilter(x, win, i0, i1) {
    var n = x.length, h = Math.floor(win / 2), out = copy(x);
    for (var i = i0; i <= i1; i++) {
      var w = []; for (var k = Math.max(0, i - h); k <= Math.min(n - 1, i + h); k++) w.push(x[k]);
      var m = median(w); if (isFinite(m)) out[i] = m;
    }
    return out;
  }

  // ---------- Savitzky-Golay (same as scipy.signal.savgol_filter, mode='interp') ----------
  function solve(A, b) { // Gaussian elimination with partial pivoting
    var n = b.length, M = A.map(function (r, i) { return r.slice().concat([b[i]]); });
    for (var c = 0; c < n; c++) {
      var p = c; for (var r = c + 1; r < n; r++) if (Math.abs(M[r][c]) > Math.abs(M[p][c])) p = r;
      var t = M[c]; M[c] = M[p]; M[p] = t;
      for (r = c + 1; r < n; r++) { var f = M[r][c] / M[c][c]; for (var k = c; k <= n; k++) M[r][k] -= f * M[c][k]; }
    }
    var xs = new Array(n);
    for (r = n - 1; r >= 0; r--) { var s = M[r][n]; for (k = r + 1; k < n; k++) s -= M[r][k] * xs[k]; xs[r] = s / M[r][r]; }
    return xs;
  }
  /* least-squares polynomial fit of y over positions 0..m-1, evaluated at position pos */
  function polyFitEval(y, order, positions) {
    var m = y.length, A = [], b = [];
    for (var r = 0; r <= order; r++) {
      A.push([]); var sb = 0;
      for (var c = 0; c <= order; c++) { var s = 0; for (var i = 0; i < m; i++) s += Math.pow(i, r + c); A[r].push(s); }
      for (i = 0; i < m; i++) sb += Math.pow(i, r) * y[i];
      b.push(sb);
    }
    var co = solve(A, b);
    return positions.map(function (p) { var v = 0; for (var k = co.length - 1; k >= 0; k--) v = v * p + co[k]; return v; });
  }
  function sgCoeffs(win, order) {
    // weights giving the fitted value at the window centre
    var h = (win - 1) / 2, A = [];
    for (var r = 0; r <= order; r++) { A.push([]); for (var c = 0; c <= order; c++) { var s = 0; for (var i = -h; i <= h; i++) s += Math.pow(i, r + c); A[r].push(s); } }
    var w = [];
    for (var j = -h; j <= h; j++) {
      var e = []; for (r = 0; r <= order; r++) e.push(Math.pow(j, r));
      w.push(e);
    }
    // c = (A^-1 * e)[0] for each j
    var inv0 = solve(A, [1].concat(new Array(order).fill(0)));
    return w.map(function (e) { var s = 0; for (var k = 0; k <= order; k++) s += inv0[k] * e[k]; return s; });
  }
  function savitzkyGolay(x, win, order, i0, i1) {
    var n = x.length; win = win | 0; if (win % 2 === 0) win += 1;
    if (win > n) win = n % 2 ? n : n - 1;
    if (order >= win) order = win - 1;
    var h = (win - 1) / 2, w = sgCoeffs(win, order), out = copy(x);
    for (var i = Math.max(i0, h); i <= Math.min(i1, n - 1 - h); i++) {
      var s = 0; for (var k = -h; k <= h; k++) s += w[k + h] * x[i + k]; out[i] = s;
    }
    // edges: fit a polynomial to the first/last window, as scipy mode='interp'
    if (i0 < h) {
      var pos = []; for (var a = i0; a < Math.min(h, i1 + 1); a++) pos.push(a);
      var v = polyFitEval(Array.prototype.slice.call(x, 0, win), order, pos); pos.forEach(function (p, q) { out[p] = v[q]; });
    }
    if (i1 > n - 1 - h) {
      var pos2 = []; for (var b = Math.max(n - h, i0); b <= i1; b++) pos2.push(b - (n - win));
      var v2 = polyFitEval(Array.prototype.slice.call(x, n - win, n), order, pos2); pos2.forEach(function (p, q) { out[p + n - win] = v2[q]; });
    }
    return out;
  }

  // ---------- low-pass: 2nd-order Butterworth, zero phase (same as scipy filtfilt(butter(2, Wn), padtype='odd')) ----------
  function butter2(Wn) {
    var K = Math.tan(Math.PI * Wn / 2), r2 = Math.SQRT2, norm = 1 / (1 + r2 * K + K * K);
    var b0 = K * K * norm;
    return { b: [b0, 2 * b0, b0], a: [1, 2 * (K * K - 1) * norm, (1 - r2 * K + K * K) * norm] };
  }
  function lfilterZi(b, a) {
    // (I - A^T) zi = b[1:] - a[1:]*b[0], with A the companion matrix (scipy.signal.lfilter_zi)
    var B = [b[1] - a[1] * b[0], b[2] - a[2] * b[0]];
    var M = [[1 + a[1], -1], [a[2], 1]];
    return solve(M, B);
  }
  function lfilter(b, a, x, zi) {
    var y = new Float64Array(x.length), z0 = zi[0], z1 = zi[1];
    for (var i = 0; i < x.length; i++) {
      var xi = x[i], yi = b[0] * xi + z0;
      z0 = b[1] * xi - a[1] * yi + z1;
      z1 = b[2] * xi - a[2] * yi;
      y[i] = yi;
    }
    return y;
  }
  function filtfilt(b, a, x) {
    var n = x.length, pad = 9;
    if (n <= pad) return copy(x);
    var ext = new Float64Array(n + 2 * pad);
    for (var i = 0; i < pad; i++) ext[i] = 2 * x[0] - x[pad - i];
    for (i = 0; i < n; i++) ext[pad + i] = x[i];
    for (i = 0; i < pad; i++) ext[pad + n + i] = 2 * x[n - 1] - x[n - 2 - i];
    var zi = lfilterZi(b, a);
    var y = lfilter(b, a, ext, [zi[0] * ext[0], zi[1] * ext[0]]);
    y.reverse();
    var y2 = lfilter(b, a, y, [zi[0] * y[0], zi[1] * y[0]]);
    y2.reverse();
    return y2.slice(pad, pad + n);
  }
  /* cutoff given as the shortest period kept, in samples (>= 2.5) */
  function lowPass(x, periodSamples, i0, i1) {
    var n = x.length, Wn = Math.min(0.99, 2 / Math.max(2.02, periodSamples));
    var f = butter2(Wn), margin = Math.ceil(periodSamples * 3) + 10;
    var a = Math.max(0, i0 - margin), b = Math.min(n - 1, i1 + margin);
    var seg = Array.prototype.slice.call(x, a, b + 1);
    if (seg.some(function (v) { return !isFinite(v); })) throw new Error('The low-pass filter needs a section without missing values. Fill the gap first (Interpolate across).');
    var y = filtfilt(f.b, f.a, Float64Array.from(seg)), out = copy(x);
    for (var i = i0; i <= i1; i++) out[i] = y[i - a];
    return out;
  }

  // ---------- spike removal (Hampel: point vs. local median, scaled MAD) ----------
  function removeSpikes(x, half, nsig, i0, i1, maxRunArg) {
    var n = x.length, out = copy(x), flagged = [];
    for (var i = i0; i <= i1; i++) {
      var w = []; for (var k = Math.max(0, i - half); k <= Math.min(n - 1, i + half); k++) w.push(x[k]);
      var med = median(w); if (!isFinite(med)) continue;
      var mad = median(w.map(function (v) { return Math.abs(v - med); })) * 1.4826;
      if (isFinite(x[i]) && mad > 0 && Math.abs(x[i] - med) > nsig * mad) flagged.push(i);
    }
    // a spike is short: runs of more than maxRun consecutive flagged samples are a real change
    // in the curve (for example the Bc rise at thickening) and are left as recorded
    var maxRun = maxRunArg == null ? 3 : maxRunArg, kept = [], runs = [], cur = null;
    flagged.forEach(function (i) { if (cur && i === cur[1] + 1) cur[1] = i; else { cur = [i, i]; runs.push(cur); } });
    flagged = [];
    runs.forEach(function (r) { if (r[1] - r[0] + 1 <= maxRun) { for (var i = r[0]; i <= r[1]; i++) flagged.push(i); } else kept.push(r); });
    // replace flagged points by straight lines between the nearest unflagged neighbours (by time index)
    var isF = {}; flagged.forEach(function (i) { isF[i] = 1; });
    flagged.forEach(function (i) {
      var l = i - 1; while (l >= 0 && (isF[l] || !isFinite(x[l]))) l--;
      var r = i + 1; while (r < n && (isF[r] || !isFinite(x[r]))) r++;
      if (l >= 0 && r < n) out[i] = x[l] + (x[r] - x[l]) * (i - l) / (r - l);
      else out[i] = l >= 0 ? x[l] : x[r];
    });
    return { data: out, flagged: flagged, keptRuns: kept };
  }

  // ---------- linear interpolation across a section (endpoints kept, inner points replaced) ----------
  function interpolateAcross(x, t, i0, i1) {
    var out = copy(x);
    if (i1 - i0 < 2) return out;
    var x0 = x[i0], x1 = x[i1], t0 = t[i0], t1 = t[i1];
    if (!isFinite(x0) || !isFinite(x1)) throw new Error('Both ends of the section must have a recorded value.');
    for (var i = i0 + 1; i < i1; i++) out[i] = t1 > t0 ? x0 + (x1 - x0) * (t[i] - t0) / (t1 - t0) : x0 + (x1 - x0) * (i - i0) / (i1 - i0);
    return out;
  }

  // ---------- offset / scale a section, with optional taper at both ends (simulation only) ----------
  function offsetScale(x, add, mult, taper, i0, i1) {
    var out = copy(x), len = i1 - i0 + 1, tp = Math.max(0, Math.min(Math.floor(len / 2), taper | 0));
    for (var i = i0; i <= i1; i++) {
      var w = 1;
      if (tp > 0) { var d = Math.min(i - i0, i1 - i); if (d < tp) w = (d + 1) / (tp + 1); }
      var target = x[i] * mult + add;
      out[i] = x[i] + (target - x[i]) * w;
    }
    return out;
  }

  // ---------- time stretch/compress of a section (simulation only; applies to the shared time axis) ----------
  function timeScale(t, factor, i0, i1) {
    var out = copy(t), n = t.length, a = t[i0];
    for (var i = i0 + 1; i <= i1; i++) out[i] = a + (t[i] - a) * factor;
    var shift = (t[i1] - a) * (factor - 1);
    for (i = i1 + 1; i < n; i++) out[i] = t[i] + shift;
    return out;
  }

  // ---------- training fluctuations (simulation only) ----------
  /* seeded random numbers, so a scenario rebuilds identically every time it is opened */
  function rng(seed) { var a = (seed >>> 0) || 1; return function () { a = (a + 0x6D2B79F5) >>> 0; var t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }
  /* adds a fluctuation of the given amplitude to x[i0..i1]:
     kind 'random' = smooth random wandering with knots every `period` seconds, 'wave' = a sine wave of that period.
     taper (samples) fades it in and out at the ends of the section. */
  function addFluctuation(x, t, amp, period, kind, seed, taper, i0, i1) {
    var out = copy(x); if (!(amp > 0) || !(period > 0)) return out;
    var r = rng(seed), t0 = t[i0], knots = [], span = t[i1] - t0, nk = Math.ceil(span / period) + 2;
    for (var k = 0; k < nk; k++) knots.push(r() * 2 - 1);
    var n = i1 - i0 + 1;
    for (var i = i0; i <= i1; i++) {
      var u = (t[i] - t0) / period, f;
      if (kind === 'wave') f = Math.sin(2 * Math.PI * u);
      else { var j = Math.floor(u), fr = u - j, w = (1 - Math.cos(Math.PI * fr)) / 2; f = knots[j] * (1 - w) + knots[Math.min(j + 1, nk - 1)] * w; }
      var wgt = 1, pos = i - i0;
      if (taper > 0) wgt = Math.min(1, (pos + 1) / (taper + 1), (n - pos) / (taper + 1));
      if (isFinite(x[i])) out[i] = x[i] + amp * f * wgt;
    }
    return out;
  }
  /* moves one sample to a new time; every later sample moves by the same amount, so time keeps increasing */
  function setTime(t, i0, value) {
    var out = copy(t), d = value - t[i0];
    for (var i = i0; i < t.length; i++) out[i] = t[i] + d;
    return out;
  }

  function stats(before, after, i0, i1) {
    var changed = 0, maxAbs = 0, ss = 0, cnt = 0, at = -1;
    for (var i = i0; i <= i1; i++) {
      var a = before[i], b = after[i];
      if (a === b || (isNaN(a) && isNaN(b))) continue;
      changed++;
      if (isFinite(a) && isFinite(b)) { var d = Math.abs(b - a); if (d > maxAbs) { maxAbs = d; at = i; } ss += d * d; cnt++; }
    }
    return { changed: changed, maxAbs: maxAbs, maxAt: at, rms: cnt ? Math.sqrt(ss / cnt) : 0 };
  }

  /*
   * Apply a list of operations to copies of the original arrays.
   * original = { time: Float64Array, channels: {id: Float64Array} }
   * op = { tool, target (channel id), i0, i1, params, enabled }
   */
  function applyOps(original, ops) {
    var time = original.time, ch = {};
    function get(id) { if (!ch[id]) ch[id] = original.channels[id]; return ch[id]; }
    var results = [];
    ops.forEach(function (op) {
      if (op.enabled === false) { results.push(null); return; }
      var r = applyOne(op, time, get);
      if (r.time) time = r.time;
      if (r.data) ch[op.target] = r.data;
      results.push(r);
    });
    return { time: time, channels: ch, results: results };
  }
  function applyOne(op, time, get) {
    var p = op.params || {}, n = time.length, i0 = clampIdx(op.i0, n), i1 = clampIdx(op.i1, n);
    if (i1 < i0) { var tmp = i0; i0 = i1; i1 = tmp; }
    var x = op.target ? get(op.target) : null, out, extra = {};
    switch (op.tool) {
      case 'ma': out = movingAverage(x, +p.win, i0, i1); break;
      case 'median': out = medianFilter(x, +p.win, i0, i1); break;
      case 'sg': out = savitzkyGolay(x, +p.win, +p.order, i0, i1); break;
      case 'lowpass': out = lowPass(x, +p.periodSamples, i0, i1); break;
      case 'spike': var s = removeSpikes(x, +p.half, +p.nsig, i0, i1, p.maxRun == null ? 3 : +p.maxRun); out = s.data; extra.flagged = s.flagged; extra.keptRuns = s.keptRuns; break;
      case 'interp': out = interpolateAcross(x, time, i0, i1); break;
      case 'setpoint': out = copy(x); out[i0] = +p.value; break;
      case 'setvalue': out = copy(x); for (var q = i0; q <= i1; q++) out[q] = +p.value; break;
      case 'noise': out = addFluctuation(x, time, +p.amp, +p.period, p.kind === 'wave' || +p.kind === 1 ? 'wave' : 'random', +p.seed || 1, +p.taper || 0, i0, i1); break;
      case 'settime': if (i0 > 0 && !(+p.value > time[i0 - 1])) throw new Error('The new time must be later than the sample before it.'); return { time: setTime(time, i0, +p.value), stats: { changed: n - i0 } };
      case 'offset': out = offsetScale(x, +p.add || 0, p.mult == null || p.mult === '' ? 1 : +p.mult, +p.taper || 0, i0, i1); break;
      case 'timescale': return { time: timeScale(time, +p.factor, i0, i1), stats: { changed: Math.max(0, n - i0 - 1) } };
      default: throw new Error('Unknown tool ' + op.tool);
    }
    return { data: out, stats: stats(x, out, i0, i1), extra: extra };
  }

  var api = { movingAverage: movingAverage, medianFilter: medianFilter, savitzkyGolay: savitzkyGolay, lowPass: lowPass,
    removeSpikes: removeSpikes, interpolateAcross: interpolateAcross, offsetScale: offsetScale, timeScale: timeScale, addFluctuation: addFluctuation, setTime: setTime,
    applyOps: applyOps, applyOne: applyOne, stats: stats, butter2: butter2, filtfilt: filtfilt };
  if (typeof module !== 'undefined' && module.exports) module.exports = api; else root.M290Edit = api;
})(typeof window !== 'undefined' ? window : this);
