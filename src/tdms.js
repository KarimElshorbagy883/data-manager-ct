/*
 * TDMS (v1/v2, "TDSm") reader for the browser and Node.
 * Reads the file exactly as stored: no scaling, no resampling, no interpolation.
 * Supports: multiple segments, new/reused object lists, raw data index reuse,
 * interleaved and contiguous data, big- and little-endian segments, all numeric
 * types, booleans, timestamps, strings, complex numbers (kept as [re, im]),
 * DAQmx raw data (raw values, unscaled), truncated final segments.
 */
(function (root) {
  'use strict';

  var TYPES = {
    0x00: { name: 'Void', size: 0 },
    0x01: { name: 'Int8', size: 1 },
    0x02: { name: 'Int16', size: 2 },
    0x03: { name: 'Int32', size: 4 },
    0x04: { name: 'Int64', size: 8 },
    0x05: { name: 'UInt8', size: 1 },
    0x06: { name: 'UInt16', size: 2 },
    0x07: { name: 'UInt32', size: 4 },
    0x08: { name: 'UInt64', size: 8 },
    0x09: { name: 'Float32', size: 4 },
    0x0A: { name: 'Float64', size: 8 },
    0x0B: { name: 'ExtendedFloat', size: 16 },
    0x19: { name: 'Float32WithUnit', size: 4 },
    0x1A: { name: 'Float64WithUnit', size: 8 },
    0x1B: { name: 'ExtendedFloatWithUnit', size: 16 },
    0x20: { name: 'String', size: 0 },
    0x21: { name: 'Boolean', size: 1 },
    0x44: { name: 'Timestamp', size: 16 },
    0x08000C: { name: 'ComplexSingle', size: 8 },
    0x10000D: { name: 'ComplexDouble', size: 16 },
    0xFFFFFFFF: { name: 'DAQmxRawData', size: 0 }
  };
  var NUMERIC = { Int8: 1, Int16: 1, Int32: 1, Int64: 1, UInt8: 1, UInt16: 1, UInt32: 1, UInt64: 1,
    Float32: 1, Float64: 1, Float32WithUnit: 1, Float64WithUnit: 1, Boolean: 1, DAQmxRawData: 1 };

  var TOC_META = 1 << 1, TOC_NEWOBJ = 1 << 2, TOC_RAW = 1 << 3, TOC_INTERLEAVED = 1 << 5,
    TOC_BIGENDIAN = 1 << 6, TOC_DAQMX = 1 << 7;
  var NO_DATA = 0xFFFFFFFF, SAME_AS_PREV = 0x00000000,
    DAQMX_FORMAT_CHANGING = 0x00001269, DAQMX_DIGITAL_LINE = 0x0000126A;
  var EPOCH_1904_MS = Date.UTC(1904, 0, 1);
  var TWO64 = 18446744073709551616;

  function typeInfo(code) {
    var t = TYPES[code >>> 0];
    if (!t) throw new Error('Unknown TDMS data type 0x' + (code >>> 0).toString(16));
    return t;
  }

  function utf8(bytes) {
    if (typeof TextDecoder !== 'undefined') return new TextDecoder('utf-8').decode(bytes);
    return Buffer.from(bytes).toString('utf8');
  }

  /* Timestamp: uint64 fraction (2^-64 s) then int64 seconds since 1904-01-01 UTC.
     Returned as {seconds (since 1904), fraction (0..1), iso, ms (since 1970)} */
  function readTimestamp(dv, off, le) {
    var fracLo, fracHi, secLo, secHi;
    if (le) {
      fracLo = dv.getUint32(off, true); fracHi = dv.getUint32(off + 4, true);
      secLo = dv.getUint32(off + 8, true); secHi = dv.getInt32(off + 12, true);
    } else {
      secHi = dv.getInt32(off, false); secLo = dv.getUint32(off + 4, false);
      fracHi = dv.getUint32(off + 8, false); fracLo = dv.getUint32(off + 12, false);
    }
    var seconds = secHi * 4294967296 + secLo;
    var fraction = (fracHi * 4294967296 + fracLo) / TWO64;
    return makeTimestamp(seconds, fraction);
  }
  function makeTimestamp(seconds, fraction) {
    var ms = EPOCH_1904_MS + seconds * 1000 + fraction * 1000;
    var iso = '';
    try {
      var d = new Date(Math.floor(ms));
      // keep microseconds from the fraction
      var micro = Math.floor(fraction * 1e6);
      iso = d.toISOString().replace(/\.\d{3}Z$/, '.' + String(micro).padStart(6, '0') + 'Z');
    } catch (e) { iso = 'invalid'; }
    return { tdmsTimestamp: true, seconds: seconds, fraction: fraction, ms: ms, iso: iso };
  }

  function readScalar(dv, off, t, le) {
    switch (t.name) {
      case 'Int8': return dv.getInt8(off);
      case 'UInt8': return dv.getUint8(off);
      case 'Int16': return dv.getInt16(off, le);
      case 'UInt16': return dv.getUint16(off, le);
      case 'Int32': return dv.getInt32(off, le);
      case 'UInt32': return dv.getUint32(off, le);
      case 'Int64': return Number(dv.getBigInt64(off, le));
      case 'UInt64': return Number(dv.getBigUint64(off, le));
      case 'Float32': case 'Float32WithUnit': return dv.getFloat32(off, le);
      case 'Float64': case 'Float64WithUnit': return dv.getFloat64(off, le);
      case 'Boolean': return dv.getUint8(off) !== 0 ? 1 : 0;
      case 'Timestamp': return readTimestamp(dv, off, le);
      case 'ComplexSingle': return [dv.getFloat32(off, le), dv.getFloat32(off + 4, le)];
      case 'ComplexDouble': return [dv.getFloat64(off, le), dv.getFloat64(off + 8, le)];
      default: throw new Error('Cannot read values of type ' + t.name);
    }
  }

  function Reader(dv, pos, le) { this.dv = dv; this.pos = pos; this.le = le; }
  Reader.prototype.u8 = function () { var v = this.dv.getUint8(this.pos); this.pos += 1; return v; };
  Reader.prototype.u32 = function () { var v = this.dv.getUint32(this.pos, this.le); this.pos += 4; return v; };
  Reader.prototype.u64 = function () { var v = Number(this.dv.getBigUint64(this.pos, this.le)); this.pos += 8; return v; };
  Reader.prototype.str = function () {
    var n = this.u32();
    var s = utf8(new Uint8Array(this.dv.buffer, this.dv.byteOffset + this.pos, n));
    this.pos += n; return s;
  };
  Reader.prototype.value = function (code) {
    var t = typeInfo(code);
    if (t.name === 'String') return this.str();
    var v = readScalar(this.dv, this.pos, t, this.le);
    this.pos += t.size; return v;
  };

  function parsePath(path) {
    // '/' -> root, "/'Group'" -> group, "/'Group'/'Channel'" ; quotes inside names doubled
    if (path === '/') return { kind: 'root' };
    var parts = [], i = 0;
    while (i < path.length) {
      if (path[i] !== '/' || path[i + 1] !== "'") throw new Error('Bad TDMS object path: ' + path);
      i += 2; var s = '';
      while (i < path.length) {
        if (path[i] === "'") {
          if (path[i + 1] === "'") { s += "'"; i += 2; continue; }
          i += 1; break;
        }
        s += path[i]; i += 1;
      }
      parts.push(s);
    }
    if (parts.length === 1) return { kind: 'group', group: parts[0] };
    if (parts.length === 2) return { kind: 'channel', group: parts[0], channel: parts[1] };
    throw new Error('Bad TDMS object path: ' + path);
  }

  function readDaqmxIndex(r, header) {
    var dataType = r.u32(); // 0xFFFFFFFF
    var dim = r.u32();
    var numValues = r.u64();
    var nScalers = r.u32(), scalers = [];
    for (var i = 0; i < nScalers; i++) {
      if (header === DAQMX_DIGITAL_LINE) {
        scalers.push({ dataType: r.u32(), rawBufferIndex: r.u32(), rawByteOffset: r.u32(),
          sampleFormat: r.u8(), scaleId: r.u32(), digital: true });
      } else {
        scalers.push({ dataType: r.u32(), rawBufferIndex: r.u32(), rawByteOffset: r.u32(),
          sampleFormat: r.u32(), scaleId: r.u32() });
      }
    }
    var nWidths = r.u32(), widths = [];
    for (var j = 0; j < nWidths; j++) widths.push(r.u32());
    return { daqmx: true, dataTypeCode: dataType, type: TYPES[0xFFFFFFFF], dim: dim, numValues: numValues,
      scalers: scalers, widths: widths, totalSize: null };
  }

  /* DAQmx scaler data types (not TDMS type codes) */
  var DAQMX_TYPES = { 0: ['UInt8', 1], 1: ['Int8', 1], 2: ['UInt16', 2], 3: ['Int16', 2], 4: ['UInt32', 4],
    5: ['Int32', 4], 6: ['UInt64', 8], 7: ['Int64', 8], 8: ['Float32', 4], 9: ['Float64', 8],
    0xFFFFFFFF: ['Int32', 4] };

  function parse(arrayBuffer, options) {
    options = options || {};
    var buf = Object.prototype.toString.call(arrayBuffer) === '[object ArrayBuffer]' ? arrayBuffer :
      arrayBuffer.buffer.slice(arrayBuffer.byteOffset, arrayBuffer.byteOffset + arrayBuffer.byteLength);
    var dv = new DataView(buf);
    var fileSize = buf.byteLength;
    var warnings = [];
    var objects = {};       // path -> object record
    var objectOrder = [];   // paths in order of first appearance
    var segments = [];
    var prevList = null;    // [{path, index}] active object list from previous segment
    var lastIndex = {};     // path -> last raw data index seen
    var pos = 0, segNo = 0;

    function getObj(path) {
      var o = objects[path];
      if (!o) {
        var p = parsePath(path);
        o = { path: path, kind: p.kind, group: p.group, channel: p.channel, properties: {},
          propertyTypes: {}, chunks: [], typeName: null, count: 0 };
        objects[path] = o; objectOrder.push(path);
      }
      return o;
    }

    while (pos + 28 <= fileSize) {
      var tag = String.fromCharCode(dv.getUint8(pos), dv.getUint8(pos + 1), dv.getUint8(pos + 2), dv.getUint8(pos + 3));
      if (tag === 'TDSh') throw new Error('This is a .tdms_index file. It holds only the index, not the recorded data. Open the matching .tdms file instead.');
      if (tag !== 'TDSm') {
        if (segNo === 0) throw new Error('Not a TDMS file (missing TDSm tag).');
        warnings.push('Unexpected bytes at offset ' + pos + ' (no TDSm tag). Reading stopped there.');
        break;
      }
      var toc = dv.getUint32(pos + 4, true);
      var le = !(toc & TOC_BIGENDIAN);
      var version = dv.getUint32(pos + 8, le);
      var nextOff = dv.getBigUint64(pos + 12, le);
      var rawOff = Number(dv.getBigUint64(pos + 20, le));
      var leadEnd = pos + 28;
      var segEnd;
      var incomplete = false;
      if (nextOff === 0xFFFFFFFFFFFFFFFFn || leadEnd + Number(nextOff) > fileSize) {
        segEnd = fileSize; incomplete = true;
        warnings.push('Segment ' + segNo + ' is incomplete (the file may have been cut off while recording). Data present up to the end of the file was read; nothing was filled in.');
      } else segEnd = leadEnd + Number(nextOff);
      var dataStart = leadEnd + rawOff;

      // ---- metadata ----
      var list;
      if (toc & TOC_META) {
        list = (toc & TOC_NEWOBJ) || !prevList ? [] : prevList.map(function (e) { return { path: e.path, index: e.index }; });
        var r = new Reader(dv, leadEnd, le);
        var nObj = r.u32();
        for (var k = 0; k < nObj; k++) {
          var path = r.str();
          var obj = getObj(path);
          var hdr = r.u32();
          var index;
          if (hdr === NO_DATA) index = null;
          else if (hdr === SAME_AS_PREV) {
            index = lastIndex[path];
            if (!index) throw new Error('Object ' + path + ' reuses a raw data index that was never defined.');
          } else if (hdr === DAQMX_FORMAT_CHANGING || hdr === DAQMX_DIGITAL_LINE) {
            index = readDaqmxIndex(r, hdr);
          } else {
            var idxStart = r.pos;
            var dtype = r.u32();
            var dim = r.u32();
            var nv = r.u64();
            var t = typeInfo(dtype);
            var total = null;
            if (t.name === 'String') total = r.u64();
            index = { daqmx: false, dataTypeCode: dtype, type: t, dim: dim, numValues: nv, totalSize: total };
            r.pos = idxStart - 4 + hdr; // header value is the index length in bytes, including itself
          }
          if (index) lastIndex[path] = index;
          var nProps = r.u32();
          for (var q = 0; q < nProps; q++) {
            var pname = r.str();
            var ptype = r.u32();
            obj.properties[pname] = r.value(ptype);
            obj.propertyTypes[pname] = typeInfo(ptype).name;
          }
          var existing = -1;
          for (var e = 0; e < list.length; e++) if (list[e].path === path) { existing = e; break; }
          if (existing >= 0) list[existing].index = index;
          else list.push({ path: path, index: index });
        }
      } else {
        list = prevList ? prevList.map(function (e) { return { path: e.path, index: e.index }; }) : [];
      }
      prevList = list;

      // ---- raw data ----
      var seg = { number: segNo, offset: pos, toc: toc, version: version, littleEndian: le,
        interleaved: !!(toc & TOC_INTERLEAVED), objects: list.length, chunks: 0, incomplete: incomplete };
      segments.push(seg);
      if ((toc & TOC_RAW) || (toc & TOC_DAQMX)) {
        var active = list.filter(function (e) { return e.index && e.index.numValues > 0; });
        var dataLen = segEnd - dataStart;
        if (active.length && dataLen > 0) readRaw(dv, dataStart, dataLen, active, seg, le, getObj, warnings);
      }
      pos = segEnd; segNo++;
    }

    // ---- assemble ----
    var root = { properties: {}, propertyTypes: {} };
    var groups = [], groupMap = {};
    objectOrder.forEach(function (path) {
      var o = objects[path];
      if (o.kind === 'root') { root.properties = o.properties; root.propertyTypes = o.propertyTypes; return; }
      var gname = o.group;
      var g = groupMap[gname];
      if (!g) { g = { name: gname, properties: {}, propertyTypes: {}, channels: [] }; groupMap[gname] = g; groups.push(g); }
      if (o.kind === 'group') { g.properties = o.properties; g.propertyTypes = o.propertyTypes; return; }
    });
    objectOrder.forEach(function (path) {
      var o = objects[path];
      if (o.kind !== 'channel') return;
      var g = groupMap[o.group];
      if (!g) { g = { name: o.group, properties: {}, propertyTypes: {}, channels: [] }; groupMap[o.group] = g; groups.push(g); }
      g.channels.push(finishChannel(o));
    });
    return { properties: root.properties, propertyTypes: root.propertyTypes, groups: groups,
      segments: segments, warnings: warnings, fileSize: fileSize };
  }

  function chunkSizeOf(index) {
    if (index.daqmx) return null;
    if (index.type.name === 'String') return index.totalSize;
    return index.type.size * index.numValues;
  }

  function readRaw(dv, start, len, active, seg, le, getObj, warnings) {
    // DAQmx segments: all DAQmx objects share raw buffers; widths describe a stride per buffer.
    var hasDaqmx = active.some(function (e) { return e.index.daqmx; });
    if (hasDaqmx) return readDaqmx(dv, start, len, active, seg, le, getObj, warnings);

    var chunkSize = 0;
    active.forEach(function (e) { chunkSize += chunkSizeOf(e.index); });
    if (chunkSize <= 0) return;
    var nChunks = Math.floor(len / chunkSize);
    var rem = len - nChunks * chunkSize;
    var interleaved = !!(seg.toc & TOC_INTERLEAVED);
    var p = start;
    for (var c = 0; c < nChunks; c++) {
      if (interleaved) { readInterleaved(dv, p, active, le, getObj, null); }
      else {
        var q = p;
        active.forEach(function (e) { q = readContiguous(dv, q, e, le, getObj, e.index.numValues, Infinity); });
      }
      p += chunkSize;
    }
    seg.chunks = nChunks;
    if (rem > 0) {
      // partial final chunk (file cut off): read only complete values that are present
      if (interleaved) {
        var stride = 0; active.forEach(function (e) { stride += e.index.type.size; });
        var nSamples = Math.floor(rem / stride);
        if (nSamples > 0) readInterleaved(dv, p, active, le, getObj, nSamples);
      } else {
        var q2 = p, end = p + rem;
        for (var i = 0; i < active.length && q2 < end; i++) {
          var e = active[i];
          if (e.index.type.name === 'String') {
            if (q2 + chunkSizeOf(e.index) <= end) q2 = readContiguous(dv, q2, e, le, getObj, e.index.numValues, end);
            else break;
          } else {
            var n = Math.min(e.index.numValues, Math.floor((end - q2) / e.index.type.size));
            if (n > 0) q2 = readContiguous(dv, q2, e, le, getObj, n, end); else break;
          }
        }
      }
      warnings.push('Segment ' + seg.number + ' ends with ' + rem + ' bytes of a partial data chunk; only complete values were read.');
    }
  }

  function readContiguous(dv, p, e, le, getObj, n, end) {
    var obj = getObj(e.path), t = e.index.type;
    if (obj.typeName && obj.typeName !== t.name) obj.mixedTypes = true;
    obj.typeName = t.name;
    if (t.name === 'String') {
      var offsets = [], base = p + 4 * n, prev = 0, vals = [];
      for (var i = 0; i < n; i++) offsets.push(dv.getUint32(p + 4 * i, le));
      for (var j = 0; j < n; j++) {
        vals.push(utf8(new Uint8Array(dv.buffer, dv.byteOffset + base + prev, offsets[j] - prev)));
        prev = offsets[j];
      }
      obj.chunks.push({ kind: 'array', values: vals });
      obj.count += n;
      return p + e.index.totalSize;
    }
    if (t.name === 'Float64' || t.name === 'Float64WithUnit') {
      var arr = new Float64Array(n);
      for (var k = 0; k < n; k++) arr[k] = dv.getFloat64(p + 8 * k, le);
      obj.chunks.push({ kind: 'typed', values: arr });
    } else if (t.name === 'Float32' || t.name === 'Float32WithUnit') {
      var a32 = new Float64Array(n); // float32 values held exactly in float64
      for (var m = 0; m < n; m++) a32[m] = dv.getFloat32(p + 4 * m, le);
      obj.chunks.push({ kind: 'typed', values: a32 });
    } else if (t.name === 'Timestamp' || t.name.indexOf('Complex') === 0 || t.name === 'Void' || t.name.indexOf('Extended') === 0) {
      var list = [];
      if (t.name.indexOf('Extended') === 0) { obj.unsupported = 'Extended precision values are not decoded.'; }
      else for (var s = 0; s < n; s++) list.push(readScalar(dv, p + t.size * s, t, le));
      obj.chunks.push({ kind: 'array', values: list });
    } else {
      var a = new Float64Array(n);
      for (var z = 0; z < n; z++) a[z] = readScalar(dv, p + t.size * z, t, le);
      obj.chunks.push({ kind: 'typed', values: a });
    }
    obj.count += n;
    return p + t.size * n;
  }

  function readInterleaved(dv, p, active, le, getObj, nLimit) {
    var stride = 0;
    active.forEach(function (e) {
      if (e.index.type.name === 'String') throw new Error('Interleaved string data is not valid TDMS.');
      stride += e.index.type.size;
    });
    var n = nLimit == null ? active[0].index.numValues : nLimit;
    var off = 0;
    active.forEach(function (e) {
      var obj = getObj(e.path), t = e.index.type;
      obj.typeName = t.name;
      var numeric = NUMERIC[t.name];
      var out = numeric ? new Float64Array(n) : [];
      for (var i = 0; i < n; i++) {
        var v = readScalar(dv, p + i * stride + off, t, le);
        if (numeric) out[i] = v; else out.push(v);
      }
      obj.chunks.push({ kind: numeric ? 'typed' : 'array', values: out });
      obj.count += n;
      off += t.size;
    });
  }

  function readDaqmx(dv, start, len, active, seg, le, getObj, warnings) {
    // Raw buffers are laid out one after another per chunk; each buffer has a stride (width) per sample.
    var widths = null, nValues = null;
    active.forEach(function (e) {
      if (!e.index.daqmx) throw new Error('Segments mixing DAQmx and standard raw data are not supported.');
      if (!widths) { widths = e.index.widths; nValues = e.index.numValues; }
    });
    var bufSizes = widths.map(function (w) { return w * nValues; });
    var chunkSize = bufSizes.reduce(function (a, b) { return a + b; }, 0);
    var nChunks = Math.floor(len / chunkSize);
    if (len - nChunks * chunkSize > 0) warnings.push('DAQmx segment ' + seg.number + ' has a partial chunk that was not read.');
    for (var c = 0; c < nChunks; c++) {
      var chunkStart = start + c * chunkSize;
      active.forEach(function (e) {
        var obj = getObj(e.path);
        obj.typeName = 'DAQmxRawData';
        obj.daqmx = true;
        var sc = e.index.scalers[0];
        var bufStart = chunkStart;
        for (var b = 0; b < sc.rawBufferIndex; b++) bufStart += bufSizes[b];
        var w = widths[sc.rawBufferIndex];
        var dt = DAQMX_TYPES[sc.dataType] || ['Int32', 4];
        var t = { name: dt[0], size: dt[1] };
        var out = new Float64Array(nValues);
        for (var i = 0; i < nValues; i++) {
          if (sc.digital) {
            var byteOff = bufStart + i * w + Math.floor(sc.rawByteOffset / 8);
            out[i] = (dv.getUint8(byteOff) >> (sc.rawByteOffset % 8)) & 1;
          } else out[i] = readScalar(dv, bufStart + i * w + sc.rawByteOffset, t, le);
        }
        obj.chunks.push({ kind: 'typed', values: out });
        obj.count += nValues;
      });
    }
    seg.chunks = nChunks;
  }

  function finishChannel(o) {
    var numeric = o.typeName ? !!NUMERIC[o.typeName] : false;
    var data;
    if (numeric) {
      data = new Float64Array(o.count);
      var at = 0;
      o.chunks.forEach(function (ch) {
        if (ch.kind === 'typed') { data.set(ch.values, at); at += ch.values.length; }
        else { for (var i = 0; i < ch.values.length; i++) data[at++] = ch.values[i]; }
      });
    } else {
      data = [];
      o.chunks.forEach(function (ch) { for (var i = 0; i < ch.values.length; i++) data.push(ch.values[i]); });
    }
    return { name: o.channel, group: o.group, path: o.path, dataType: o.typeName || 'NoData', numeric: numeric,
      length: o.count, data: data, properties: o.properties, propertyTypes: o.propertyTypes,
      daqmxUnscaled: !!o.daqmx, unsupported: o.unsupported || null };
  }

  /* ---------- writer: one little-endian segment with every object's metadata, then each channel's values ----------
     model = { properties, propertyTypes, groups: [ { name, properties, propertyTypes, channels: [ { name, dataType, data, properties, propertyTypes } ] } ] } */
  var CODE = {}; Object.keys(TYPES).forEach(function (k) { CODE[TYPES[k].name] = +k; });
  function enc(s) { return typeof TextEncoder !== 'undefined' ? new TextEncoder().encode(String(s)) : Uint8Array.from(Buffer.from(String(s), 'utf8')); }
  function quote(n) { return "'" + String(n).replace(/'/g, "''") + "'"; }
  function Writer() { this.parts = []; this.size = 0; }
  Writer.prototype.bytes = function (b) { this.parts.push(b); this.size += b.length; };
  Writer.prototype.num = function (n, fn, k) { var b = new Uint8Array(n), dv = new DataView(b.buffer); dv[fn](0, k, true); this.bytes(b); };
  Writer.prototype.u32 = function (v) { this.num(4, 'setUint32', v >>> 0); };
  Writer.prototype.u64 = function (v) { this.num(8, 'setBigUint64', BigInt(Math.round(v))); };
  Writer.prototype.str = function (s) { var b = enc(s); this.u32(b.length); this.bytes(b); };
  Writer.prototype.scalar = function (tn, v) {
    switch (tn) {
      case 'Int8': return this.num(1, 'setInt8', v); case 'UInt8': return this.num(1, 'setUint8', v);
      case 'Int16': return this.num(2, 'setInt16', v); case 'UInt16': return this.num(2, 'setUint16', v);
      case 'Int32': return this.num(4, 'setInt32', v); case 'UInt32': return this.num(4, 'setUint32', v);
      case 'Int64': return this.num(8, 'setBigInt64', BigInt(Math.round(v))); case 'UInt64': return this.num(8, 'setBigUint64', BigInt(Math.round(v)));
      case 'Float32': case 'Float32WithUnit': return this.num(4, 'setFloat32', v);
      case 'Float64': case 'Float64WithUnit': return this.num(8, 'setFloat64', v);
      case 'Boolean': return this.num(1, 'setUint8', v ? 1 : 0);
      case 'Timestamp': {
        var fr = BigInt.asUintN(64, BigInt(Math.floor((v.fraction || 0) * 4294967296)) * 4294967296n);
        var b = new Uint8Array(16), dv = new DataView(b.buffer); dv.setBigUint64(0, fr, true); dv.setBigInt64(8, BigInt(v.seconds), true); return this.bytes(b);
      }
      default: throw new Error('Cannot write values of type ' + tn);
    }
  };
  Writer.prototype.out = function () { var o = new Uint8Array(this.size), at = 0; this.parts.forEach(function (b) { o.set(b, at); at += b.length; }); return o; };
  function writeProps(w, props, types) {
    var keys = Object.keys(props || {}); w.u32(keys.length);
    keys.forEach(function (k) {
      var v = props[k], tn = (types && types[k]) || (typeof v === 'number' ? 'Float64' : v && v.tdmsTimestamp ? 'Timestamp' : 'String');
      if (CODE[tn] == null) throw new Error('Cannot write property type ' + tn);
      w.str(k); w.u32(CODE[tn]);
      if (tn === 'String') w.str(v == null ? '' : v); else w.scalar(tn, v);
    });
  }
  function write(model) {
    var meta = new Writer(), raw = new Writer(), objs = [{ path: '/', props: model.properties, types: model.propertyTypes }];
    model.groups.forEach(function (g) {
      objs.push({ path: '/' + quote(g.name), props: g.properties, types: g.propertyTypes });
      g.channels.forEach(function (c) { objs.push({ path: '/' + quote(g.name) + '/' + quote(c.name), props: c.properties, types: c.propertyTypes, ch: c }); });
    });
    meta.u32(objs.length);
    objs.forEach(function (o) {
      meta.str(o.path);
      var c = o.ch, n = c && c.data ? c.data.length : 0, tn = c && c.dataType;
      if (!c || !n || tn === 'NoData') meta.u32(0xFFFFFFFF);
      else {
        if (CODE[tn] == null || tn === 'DAQmxRawData') throw new Error('Cannot write channel "' + c.name + '" of type ' + tn);
        if (tn === 'String') {
          var bs = [], tot = 0; for (var i = 0; i < n; i++) { var b = enc(c.data[i] == null ? '' : c.data[i]); bs.push(b); tot += b.length; }
          meta.u32(28); meta.u32(CODE[tn]); meta.u32(1); meta.u64(n); meta.u64(tot + 4 * n);
          var end = 0; bs.forEach(function (b) { end += b.length; raw.u32(end); }); bs.forEach(function (b) { raw.bytes(b); });
        } else {
          meta.u32(20); meta.u32(CODE[tn]); meta.u32(1); meta.u64(n);
          for (var j = 0; j < n; j++) raw.scalar(tn, c.data[j]);
        }
      }
      writeProps(meta, o.props, o.types);
    });
    var m = meta.out(), r = raw.out(), head = new Writer();
    head.bytes(enc('TDSm')); head.u32(TOC_META | TOC_NEWOBJ | TOC_RAW); head.u32(4713); head.u64(m.length + r.length); head.u64(m.length);
    var all = new Writer(); all.bytes(head.out()); all.bytes(m); all.bytes(r); return all.out();
  }

  var api = { parse: parse, write: write, TYPES: TYPES };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.TDMS = api;
})(typeof window !== 'undefined' ? window : this);
