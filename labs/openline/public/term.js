// Minimal VT100/xterm-compatible terminal emulator rendered on a canvas.
// Shared by the OpenLine and SCJPT Range browser surfaces. No dependencies.
(function () {
  'use strict';

  var ANSI16 = [
    '#1c1c22', '#e5484d', '#46a758', '#d6a01a', '#4f7fd6', '#a35fd6', '#3aa6b9', '#c7c7d1',
    '#6b6b78', '#ff6b73', '#6ee08a', '#f3c969', '#7ea6ff', '#d79bf7', '#6fd6e8', '#ffffff'
  ];

  function xterm256(n) {
    if (n < 16) return ANSI16[Math.max(0, n)];
    if (n >= 232) {
      var v = 8 + (n - 232) * 10;
      return 'rgb(' + v + ',' + v + ',' + v + ')';
    }
    var idx = n - 16;
    var r = Math.floor(idx / 36);
    var g = Math.floor((idx % 36) / 6);
    var b = idx % 6;
    var steps = [0, 95, 135, 175, 215, 255];
    return 'rgb(' + steps[r] + ',' + steps[g] + ',' + steps[b] + ')';
  }

  function blankCell() {
    return { c: ' ', fg: null, bg: null, a: 0 };
  }

  window.createTerminal = function (root, opts) {
    opts = opts || {};
    var canvas = root.querySelector('canvas');
    var ta = root.querySelector('textarea');
    var ctx = canvas.getContext('2d');
    var fontSize = opts.fontSize || 14;
    var fontFamily = opts.fontFamily || 'ui-monospace, SFMono-Regular, Menlo, Consolas, "Liberation Mono", monospace';
    var font = fontSize + 'px ' + fontFamily;
    var metricsCtx = document.createElement('canvas').getContext('2d');
    metricsCtx.font = font;
    var cw = Math.max(6, Math.ceil(metricsCtx.measureText('M').width * 100) / 100);
    var ch = Math.round(fontSize * 1.34);

    var cols = opts.cols || 100;
    var rows = opts.rows || 30;
    var lines = [];
    var hist = [];
    var MAX_HIST = 2000;
    var viewOffset = 0;
    var cx = 0;
    var cy = 0;
    var saved = null;
    var scrollTop = 0;
    var scrollBottom = rows - 1;
    var curFg = null;
    var curBg = null;
    var curAttrs = 0;
    var modes = { cursorKeys: false, autowrap: true, cursorVisible: true, insert: false };
    var alt = null;
    var wrapPending = false;
    var lastChar = ' ';
    var focused = false;
    var decoder = new TextDecoder('utf-8');
    var encoder = new TextEncoder();
    var state = 0;
    var csiBuf = '';
    var escChar = '';
    var raf = 0;
    var resizeTimer = 0;

    function blankRow() {
      var row = new Array(cols);
      for (var i = 0; i < cols; i += 1) row[i] = blankCell();
      return row;
    }

    function resetScreen() {
      lines = [];
      for (var i = 0; i < rows; i += 1) lines.push(blankRow());
      hist = [];
      viewOffset = 0;
      cx = 0;
      cy = 0;
      saved = null;
      scrollTop = 0;
      scrollBottom = rows - 1;
      curFg = null;
      curBg = null;
      curAttrs = 0;
      modes.cursorKeys = false;
      modes.autowrap = true;
      modes.cursorVisible = true;
      modes.insert = false;
      alt = null;
      wrapPending = false;
      lastChar = ' ';
      state = 0;
      csiBuf = '';
      escChar = '';
    }

    function reset() {
      resetScreen();
      try { decoder = new TextDecoder('utf-8'); } catch (err) { /* ignore */ }
      scheduleDraw();
    }

    function saveCursor() {
      saved = { x: cx, y: cy, fg: curFg, bg: curBg, a: curAttrs };
    }

    function restoreCursor() {
      if (!saved) return;
      cx = Math.min(cols - 1, Math.max(0, saved.x));
      cy = Math.min(rows - 1, Math.max(0, saved.y));
      curFg = saved.fg;
      curBg = saved.bg;
      curAttrs = saved.a;
      wrapPending = false;
    }

    function blankAbove() {
      var row = blankRow();
      if (hist.length >= MAX_HIST) {
        hist.shift();
        if (viewOffset > 0) viewOffset = Math.min(hist.length, viewOffset);
      }
      hist.push(row);
      if (viewOffset > 0) viewOffset = Math.min(hist.length, viewOffset + 1);
      return row;
    }

    function scrollUp(top, bottom, n) {
      for (var k = 0; k < n; k += 1) {
        if (top === 0 && bottom === rows - 1 && !alt) {
          blankAbove();
          lines.shift();
          lines.push(blankRow());
        } else {
          lines.splice(top, 1);
          lines.splice(bottom, 0, blankRow());
        }
      }
    }

    function scrollDown(top, bottom, n) {
      for (var k = 0; k < n; k += 1) {
        lines.splice(bottom, 1);
        lines.splice(top, 0, blankRow());
      }
    }

    function index() {
      if (cy === scrollBottom) scrollUp(scrollTop, scrollBottom, 1);
      else if (cy < rows - 1) cy += 1;
      wrapPending = false;
    }

    function reverseIndex() {
      if (cy === scrollTop) scrollDown(scrollTop, scrollBottom, 1);
      else if (cy > 0) cy -= 1;
      wrapPending = false;
    }

    function putChar(chr) {
      if (wrapPending) {
        cx = 0;
        if (modes.autowrap) index();
        wrapPending = false;
      }
      if (modes.insert) {
        var row = lines[cy];
        row.splice(cx, 0, blankCell());
        if (row.length > cols) row.length = cols;
      }
      var cell = lines[cy][cx];
      cell.c = chr;
      cell.fg = curFg;
      cell.bg = curBg;
      cell.a = curAttrs;
      lastChar = chr;
      if (cx < cols - 1) {
        cx += 1;
      } else if (modes.autowrap) {
        wrapPending = true;
      }
    }

    function eraseCell(cell) {
      cell.c = ' ';
      cell.fg = null;
      cell.bg = curBg;
      cell.a = 0;
    }

    function clearRange(rowIdx, from, to) {
      var row = lines[rowIdx];
      var a = Math.max(0, from);
      var b = Math.min(cols - 1, to);
      for (var x = a; x <= b; x += 1) eraseCell(row[x]);
    }

    function sgr(buf) {
      var tokens;
      if (buf.indexOf(':') >= 0) {
        tokens = buf.split(';').map(function (part) { return part.split(':'); });
        applySgrColon(tokens);
        return;
      }
      tokens = buf === '' ? ['0'] : buf.split(';');
      for (var i = 0; i < tokens.length; i += 1) {
        var n = parseInt(tokens[i], 10);
        if (!Number.isFinite(n)) n = 0;
        if (n === 0) { curFg = null; curBg = null; curAttrs = 0; }
        else if (n === 1) curAttrs |= 1;
        else if (n === 2) curAttrs |= 2;
        else if (n === 3) curAttrs |= 4;
        else if (n === 4) curAttrs |= 8;
        else if (n === 5 || n === 6) curAttrs |= 32;
        else if (n === 7) curAttrs |= 16;
        else if (n === 8) curAttrs |= 64;
        else if (n === 9) curAttrs |= 128;
        else if (n === 22) curAttrs &= ~3;
        else if (n === 23) curAttrs &= ~4;
        else if (n === 24) curAttrs &= ~8;
        else if (n === 25) curAttrs &= ~32;
        else if (n === 27) curAttrs &= ~16;
        else if (n === 28) curAttrs &= ~64;
        else if (n === 29) curAttrs &= ~128;
        else if (n >= 30 && n <= 37) curFg = ANSI16[n - 30];
        else if (n === 38) {
          if (parseInt(tokens[i + 1], 10) === 5) { curFg = xterm256(parseInt(tokens[i + 2], 10) || 0); i += 2; }
          else if (parseInt(tokens[i + 1], 10) === 2) {
            curFg = 'rgb(' + (parseInt(tokens[i + 2], 10) || 0) + ',' + (parseInt(tokens[i + 3], 10) || 0) + ',' + (parseInt(tokens[i + 4], 10) || 0) + ')';
            i += 4;
          }
        } else if (n === 39) curFg = null;
        else if (n >= 40 && n <= 47) curBg = ANSI16[n - 40];
        else if (n === 48) {
          if (parseInt(tokens[i + 1], 10) === 5) { curBg = xterm256(parseInt(tokens[i + 2], 10) || 0); i += 2; }
          else if (parseInt(tokens[i + 1], 10) === 2) {
            curBg = 'rgb(' + (parseInt(tokens[i + 2], 10) || 0) + ',' + (parseInt(tokens[i + 3], 10) || 0) + ',' + (parseInt(tokens[i + 4], 10) || 0) + ')';
            i += 4;
          }
        } else if (n === 49) curBg = null;
        else if (n >= 90 && n <= 97) curFg = ANSI16[n - 90 + 8];
        else if (n >= 100 && n <= 107) curBg = ANSI16[n - 100 + 8];
      }
    }

    function applySgrColon(groups) {
      for (var i = 0; i < groups.length; i += 1) {
        var g = groups[i].map(function (v) { return parseInt(v, 10) || 0; });
        if (g[0] === 38 || g[0] === 48) {
          var color = null;
          if (g[1] === 5) color = xterm256(g[2] || 0);
          else if (g[1] === 2) {
            var off = g.length >= 6 ? 3 : 2;
            color = 'rgb(' + (g[off] || 0) + ',' + (g[off + 1] || 0) + ',' + (g[off + 2] || 0) + ')';
          }
          if (g[0] === 38) curFg = color; else curBg = color;
        } else {
          sgr(g.join(';'));
        }
      }
    }

    function setMode(priv, num, on) {
      if (priv === '?') {
        if (num === 1) modes.cursorKeys = on;
        else if (num === 7) modes.autowrap = on;
        else if (num === 25) modes.cursorVisible = on;
        else if (num === 1049 || num === 1047 || num === 47) {
          if (on && !alt) {
            alt = { lines: lines, x: cx, y: cy };
            lines = [];
            for (var i = 0; i < rows; i += 1) lines.push(blankRow());
            cx = 0; cy = 0; wrapPending = false;
          } else if (!on && alt) {
            lines = alt.lines; cx = alt.x; cy = alt.y; alt = null; wrapPending = false;
          }
        }
      } else if (num === 4) {
        modes.insert = on;
      }
    }

    function csiDispatch(finalCh) {
      var priv = '';
      var buf = csiBuf;
      if (buf && '?>=!'.indexOf(buf[0]) >= 0) {
        priv = buf[0];
        buf = buf.slice(1);
      }
      var parts = buf === '' ? [] : buf.split(';');
      var p = parts.map(function (v) { var n = parseInt(v, 10); return Number.isFinite(n) ? n : 0; });
      var n1 = p[0] || 0;
      var n = n1 || 1;

      switch (finalCh) {
        case 'A': cy = Math.max(scrollTop <= cy ? scrollTop : 0, cy - n); wrapPending = false; break;
        case 'B': cy = Math.min(scrollBottom >= cy ? scrollBottom : rows - 1, cy + n); wrapPending = false; break;
        case 'C': cx = Math.min(cols - 1, cx + n); wrapPending = false; break;
        case 'D': cx = Math.max(0, cx - n); wrapPending = false; break;
        case 'E': cy = Math.min(rows - 1, cy + n); cx = 0; wrapPending = false; break;
        case 'F': cy = Math.max(0, cy - n); cx = 0; wrapPending = false; break;
        case 'G': case '`': cx = Math.min(cols - 1, Math.max(0, n - 1)); wrapPending = false; break;
        case 'd': cy = Math.min(rows - 1, Math.max(0, n - 1)); wrapPending = false; break;
        case 'H': case 'f':
          cy = Math.min(rows - 1, Math.max(0, (p[0] || 1) - 1));
          cx = Math.min(cols - 1, Math.max(0, (p[1] || 1) - 1));
          wrapPending = false;
          break;
        case 'J': {
          var mode = n1;
          if (mode === 0) {
            clearRange(cy, cx, cols - 1);
            for (var y = cy + 1; y < rows; y += 1) clearRange(y, 0, cols - 1);
          } else if (mode === 1) {
            for (var y1 = 0; y1 < cy; y1 += 1) clearRange(y1, 0, cols - 1);
            clearRange(cy, 0, cx);
          } else {
            for (var y2 = 0; y2 < rows; y2 += 1) clearRange(y2, 0, cols - 1);
            if (mode === 3) { hist = []; viewOffset = 0; }
          }
          break;
        }
        case 'K': {
          var kMode = n1;
          if (kMode === 0) clearRange(cy, cx, cols - 1);
          else if (kMode === 1) clearRange(cy, 0, cx);
          else clearRange(cy, 0, cols - 1);
          break;
        }
        case 'L':
          if (cy >= scrollTop && cy <= scrollBottom) {
            for (var li = 0; li < n; li += 1) {
              lines.splice(scrollBottom, 1);
              lines.splice(cy, 0, blankRow());
            }
            wrapPending = false;
          }
          break;
        case 'M':
          if (cy >= scrollTop && cy <= scrollBottom) {
            for (var mi = 0; mi < n; mi += 1) {
              lines.splice(cy, 1);
              lines.splice(scrollBottom, 0, blankRow());
            }
            wrapPending = false;
          }
          break;
        case 'P': {
          var rowP = lines[cy];
          rowP.splice(cx, n);
          while (rowP.length < cols) rowP.push(blankCell());
          break;
        }
        case '@': {
          var rowI = lines[cy];
          var ins = [];
          for (var ii = 0; ii < n; ii += 1) ins.push(blankCell());
          rowI.splice.apply(rowI, [cx, 0].concat(ins));
          if (rowI.length > cols) rowI.length = cols;
          break;
        }
        case 'X':
          for (var xi = 0; xi < n && cx + xi < cols; xi += 1) eraseCell(lines[cy][cx + xi]);
          break;
        case 'S': scrollUp(scrollTop, scrollBottom, n); break;
        case 'T': scrollDown(scrollTop, scrollBottom, n); break;
        case 'r': {
          var top = Math.max(0, (p[0] || 1) - 1);
          var bottom = Math.min(rows - 1, (p[1] || rows) - 1);
          if (top < bottom) {
            scrollTop = top;
            scrollBottom = bottom;
            cx = 0; cy = 0; wrapPending = false;
          }
          break;
        }
        case 's': saveCursor(); break;
        case 'u': restoreCursor(); break;
        case 'm': sgr(buf); break;
        case 'h':
          for (var hi = 0; hi < p.length; hi += 1) setMode(priv, p[hi], true);
          break;
        case 'l':
          for (var lo = 0; lo < p.length; lo += 1) setMode(priv, p[lo], false);
          break;
        case 'n':
          if (n1 === 6) sendString('\x1b[' + (cy + 1) + ';' + (cx + 1) + 'R');
          else if (n1 === 5) sendString('\x1b[0n');
          break;
        case 'c':
          if (p.length === 0 || p[0] === 0) sendString('\x1b[?1;2c');
          break;
        case 'b':
          if (lastChar) { for (var bi = 0; bi < n; bi += 1) putChar(lastChar); }
          break;
        default:
          break;
      }
    }

    function handleControl(code) {
      if (code === 0x1b) { state = 1; return true; }
      if (code === 0x0d) { cx = 0; wrapPending = false; return true; }
      if (code === 0x0a || code === 0x0b || code === 0x0c) { index(); return true; }
      if (code === 0x08) { cx = Math.max(0, cx - 1); wrapPending = false; return true; }
      if (code === 0x09) { cx = Math.min(cols - 1, (Math.floor(cx / 8) + 1) * 8); wrapPending = false; return true; }
      return code < 0x20 || code === 0x7f;
    }

    function feedString(str) {
      for (var i = 0; i < str.length; i += 1) {
        var ch = str[i];
        var code = str.charCodeAt(i);
        if (state === 0) {
          if (handleControl(code)) continue;
          if (code >= 0xd800 && code <= 0xdbff && i + 1 < str.length) {
            ch = str.slice(i, i + 2);
            i += 1;
          }
          putChar(ch);
        } else if (state === 1) {
          if (ch === '[') { state = 2; csiBuf = ''; }
          else if (ch === ']') { state = 3; }
          else if (ch === 'P' || ch === '^' || ch === '_') { state = 3; }
          else if (ch === '(' || ch === ')' || ch === '*' || ch === '+' || ch === '#' || ch === '%') { state = 5; }
          else {
            state = 0;
            if (ch === '7') saveCursor();
            else if (ch === '8') restoreCursor();
            else if (ch === 'M') reverseIndex();
            else if (ch === 'D') index();
            else if (ch === 'E') { cx = 0; index(); }
            else if (ch === 'c') resetScreen();
          }
        } else if (state === 2) {
          if (code >= 0x40 && code <= 0x7e) {
            state = 0;
            csiDispatch(ch);
          } else if (code === 0x1b) {
            state = 1;
          } else if (code === 0x18 || code === 0x1a) {
            state = 0;
          } else if (csiBuf.length < 512) {
            csiBuf += ch;
          }
        } else if (state === 3) {
          if (code === 0x07) state = 0;
          else if (code === 0x1b) state = 4;
        } else if (state === 4) {
          if (ch === '\\') state = 0;
          else state = 3;
        } else if (state === 5) {
          state = 0;
        }
      }
    }

    function write(input) {
      var bytes = input instanceof Uint8Array ? input : encoder.encode(String(input));
      var text;
      try {
        text = decoder.decode(bytes, { stream: true });
      } catch (err) {
        text = '';
      }
      if (text) feedString(text);
      if (viewOffset === 0) scheduleDraw();
    }

    function writeText(str) {
      feedString(String(str));
      scheduleDraw();
    }

    function onResizeCb() {
      if (typeof opts.onResize === 'function') opts.onResize(cols, rows);
    }

    function applyGridSize(newCols, newRows) {
      newCols = Math.max(20, newCols);
      newRows = Math.max(5, newRows);
      if (newCols === cols && newRows === rows) return;
      var oldCols = cols;
      cols = newCols;
      rows = newRows;
      function fixRow(row) {
        if (row.length > cols) row.length = cols;
        while (row.length < cols) row.push(blankCell());
      }
      lines.forEach(fixRow);
      hist.forEach(fixRow);
      if (lines.length > rows) {
        lines.length = rows;
      } else {
        while (lines.length < rows) lines.push(blankRow());
      }
      cx = Math.min(cx, cols - 1);
      cy = Math.min(cy, rows - 1);
      scrollTop = 0;
      scrollBottom = rows - 1;
      wrapPending = false;
      scheduleDraw();
    }

    function fit() {
      var width = root.clientWidth;
      var height = root.clientHeight;
      if (!width || !height) return;
      var newCols = Math.floor((width - 18) / cw);
      var newRows = Math.floor((height - 14) / ch);
      newCols = Math.max(20, Math.min(240, newCols));
      newRows = Math.max(5, Math.min(90, newRows));
      if (newCols !== cols || newRows !== rows) {
        applyGridSize(newCols, newRows);
        onResizeCb();
      }
      sizeCanvas();
    }

    function sizeCanvas() {
      var dpr = window.devicePixelRatio || 1;
      var w = cols * cw + 18;
      var h = rows * ch + 14;
      canvas.style.width = w + 'px';
      canvas.style.height = h + 'px';
      canvas.width = Math.round(w * dpr);
      canvas.height = Math.round(h * dpr);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.textBaseline = 'top';
      ctx.font = font;
      scheduleDraw();
    }

    function scheduleDraw() {
      if (raf) return;
      raf = window.requestAnimationFrame(function () {
        raf = 0;
        draw();
      });
    }

    function draw() {
      var background = opts.background || '#070709';
      var defaultFg = opts.foreground || '#d5d5de';
      var accent = opts.cursor || '#e5484d';
      var w = cols * cw + 18;
      var h = rows * ch + 14;
      ctx.fillStyle = background;
      ctx.fillRect(0, 0, w, h);
      ctx.font = font;
      ctx.textBaseline = 'top';
      var start = hist.length - viewOffset;
      for (var r = 0; r < rows; r += 1) {
        var idx = start + r;
        var row = null;
        if (idx >= 0 && idx < hist.length) row = hist[idx];
        else if (idx >= hist.length && idx < hist.length + rows) row = lines[idx - hist.length];
        if (!row) continue;
        var y = 7 + r * ch;
        for (var x = 0; x < cols; x += 1) {
          var cell = row[x];
          if (!cell) continue;
          var px = 9 + x * cw;
          var fg = cell.fg || defaultFg;
          var bg = cell.bg;
          if (cell.a & 16) {
            var tmp = fg;
            fg = bg || background;
            bg = tmp;
          }
          if (bg) {
            ctx.fillStyle = bg;
            ctx.fillRect(px, y, cw, ch);
          }
          if (cell.c !== ' ' && !(cell.a & 64)) {
            var color = fg;
            if (cell.a & 2) ctx.globalAlpha = 0.65;
            ctx.fillStyle = color;
            ctx.fillText(cell.c, px, y + 1);
            ctx.globalAlpha = 1;
            if (cell.a & 8) {
              ctx.fillStyle = color;
              ctx.fillRect(px, y + ch - 2, cw, 1);
            }
            if (cell.a & 128) {
              ctx.fillStyle = color;
              ctx.fillRect(px, y + Math.floor(ch / 2), cw, 1);
            }
          }
        }
      }
      if (modes.cursorVisible && viewOffset === 0) {
        var cxPos = 9 + cx * cw;
        var cyPos = 7 + cy * ch;
        if (focused) {
          ctx.fillStyle = accent;
          ctx.fillRect(cxPos, cyPos, cw, ch);
          var cellC = lines[cy] && lines[cy][cx] ? lines[cy][cx].c : ' ';
          if (cellC !== ' ') {
            ctx.fillStyle = '#08080a';
            ctx.fillText(cellC, cxPos, cyPos + 1);
          }
        } else {
          ctx.strokeStyle = accent;
          ctx.lineWidth = 1;
          ctx.strokeRect(cxPos + 0.5, cyPos + 0.5, cw - 1, ch - 1);
        }
      }
    }

    function sendBytes(bytes) {
      if (typeof opts.onInput === 'function') opts.onInput(bytes);
    }

    function sendString(str) {
      sendBytes(encoder.encode(str));
    }

    function handleKey(e) {
      if (e.isComposing) return;
      var seq = '';
      var app = modes.cursorKeys;
      if (e.ctrlKey && !e.altKey && !e.metaKey) {
        var lower = e.key.toLowerCase();
        if (lower === 'v') return;
        if (lower >= 'a' && lower <= 'z') seq = String.fromCharCode(lower.charCodeAt(0) - 96);
        else if (e.key === '[') seq = '\x1b';
        else if (e.key === '\\') seq = '\x1c';
        else if (e.key === ']') seq = '\x1d';
        else if (e.key === '^') seq = '\x1e';
        else if (e.key === '_') seq = '\x1f';
        else if (e.key === ' ' || e.key === '@') seq = '\x00';
        else return;
      } else if (e.altKey && !e.ctrlKey && !e.metaKey && e.key.length === 1) {
        seq = '\x1b' + e.key;
      } else {
        switch (e.key) {
          case 'Enter': seq = '\r'; break;
          case 'Backspace': seq = '\x7f'; break;
          case 'Tab': seq = '\t'; break;
          case 'Escape': seq = '\x1b'; break;
          case 'ArrowUp': seq = app ? '\x1bOA' : '\x1b[A'; break;
          case 'ArrowDown': seq = app ? '\x1bOB' : '\x1b[B'; break;
          case 'ArrowRight': seq = app ? '\x1bOC' : '\x1b[C'; break;
          case 'ArrowLeft': seq = app ? '\x1bOD' : '\x1b[D'; break;
          case 'Home': seq = app ? '\x1bOH' : '\x1b[H'; break;
          case 'End': seq = app ? '\x1bOF' : '\x1b[F'; break;
          case 'Insert': seq = '\x1b[2~'; break;
          case 'Delete': seq = '\x1b[3~'; break;
          case 'PageUp': seq = '\x1b[5~'; break;
          case 'PageDown': seq = '\x1b[6~'; break;
          case 'F1': seq = '\x1bOP'; break;
          case 'F2': seq = '\x1bOQ'; break;
          case 'F3': seq = '\x1bOR'; break;
          case 'F4': seq = '\x1bOS'; break;
          case 'F5': seq = '\x1b[15~'; break;
          case 'F6': seq = '\x1b[17~'; break;
          case 'F7': seq = '\x1b[18~'; break;
          case 'F8': seq = '\x1b[19~'; break;
          case 'F9': seq = '\x1b[20~'; break;
          case 'F10': seq = '\x1b[21~'; break;
          case 'F11': seq = '\x1b[23~'; break;
          case 'F12': seq = '\x1b[24~'; break;
          default:
            if (e.key.length === 1 && !e.metaKey) seq = e.key;
        }
      }
      if (seq) {
        e.preventDefault();
        sendString(seq);
      }
    }

    ta.addEventListener('keydown', handleKey);
    ta.addEventListener('paste', function (e) {
      var text = (e.clipboardData || window.clipboardData).getData('text');
      if (text) {
        e.preventDefault();
        sendString(text.replace(/\r?\n/g, '\r'));
      }
    });
    ta.addEventListener('compositionend', function (e) {
      if (e.data) sendString(e.data);
    });
    ta.addEventListener('focus', function () { focused = true; root.classList.add('is-focused'); scheduleDraw(); });
    ta.addEventListener('blur', function () { focused = false; root.classList.remove('is-focused'); scheduleDraw(); });
    ta.addEventListener('input', function () { ta.value = ''; });
    root.addEventListener('mousedown', function (e) {
      if (e.target !== ta) {
        e.preventDefault();
        ta.focus();
      }
    });
    root.addEventListener('wheel', function (e) {
      if (!hist.length) return;
      e.preventDefault();
      var delta = e.deltaY > 0 ? -3 : 3;
      viewOffset = Math.max(0, Math.min(hist.length, viewOffset + delta));
      scheduleDraw();
    }, { passive: false });
    root.addEventListener('click', function () { ta.focus(); });

    window.addEventListener('resize', function () {
      window.clearTimeout(resizeTimer);
      resizeTimer = window.setTimeout(fit, 120);
    });

    resetScreen();
    sizeCanvas();
    fit();

    return {
      write: write,
      writeText: writeText,
      reset: reset,
      focus: function () { ta.focus(); },
      fit: fit,
      send: sendString,
      dimensions: function () { return { cols: cols, rows: rows }; },
    };
  };
})();
