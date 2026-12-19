// Touch fixes for the PDF Forge canvas app.
//
// Root cause 1 — touch-drag does not scroll:
// The canvas is touch-action: none, and eframe calls preventDefault() on
// touchmove, so the browser never scrolls the page. Inside the app, a
// one-finger drag is delivered as a primary-button drag. In the default
// Select tool that selects text and does not move the document. The Hand
// tool and the mouse wheel do scroll. This script turns a one-finger drag
// into wheel events (which the document and panels already scroll on) while
// the Select or Hand tool is active. Mouse, pen, pinch, text-field drags,
// and drawing-tool drags are left alone. A tap is replayed as a click.
//
// Root cause 2 — tapping an image field does nothing useful:
// choose_field_image() is compiled out of the web build. A tap on an image
// field (a button whose action is buttonImportIcon) only draws the toast
// "{name}: choosing images arrives on the web with file pickers for images".
// When that toast appears, we open a Select Image dialog, then write the
// chosen picture into the field and drop the updated PDF back onto the app.

(function () {
  var TAP_SLOP = 10;
  var LONG_PRESS_MS = 480;
  var TOAST_WIDTH = 250;

  var canvas = null;
  var stats = window.__pfStats = { start: 0, move: 0, wheel: 0 };
  var bypass = false;
  var gesture = null;
  var swallowUntil = 0;
  var toastBase = 0;
  var modalOpen = false;

  function $(id) { return document.getElementById(id); }

  function ensureCanvas() {
    if (!canvas || !canvas.isConnected) canvas = $('pdfcraft');
    return canvas;
  }

  function hookContext() {
    var orig = HTMLCanvasElement.prototype.getContext;
    HTMLCanvasElement.prototype.getContext = function (type, attrs) {
      if (type === 'webgl' || type === 'webgl2' || type === 'experimental-webgl') {
        attrs = Object.assign({}, attrs || {}, { preserveDrawingBuffer: true });
      }
      return orig.call(this, type, attrs);
    };
  }

  function glOf(c) {
    return c.getContext('webgl2') || c.getContext('webgl');
  }

  function isTouchPointer(e) {
    return e.pointerType === 'touch';
  }

  function textEditing() {
    var active = document.activeElement;
    return !!(active && active.tagName === 'INPUT' && active.type === 'text');
  }

  function inModal(e) {
    var node = e.target;
    var root = $('pf-select-image');
    return !!(root && node && root.contains(node));
  }

  // Selected quick tool. 'scroll' is Select or Hand (a finger drag should
  // scroll). 'draw' is a tool below those (pen, shapes, comments, …).
  function toolMode() {
    var c = ensureCanvas();
    if (!c || c.width < 2) return 'scroll';
    var gl = glOf(c);
    if (!gl) return 'scroll';
    var sw = Math.min(120, c.width);
    var h = c.height;
    var pix = new Uint8Array(sw * h * 4);
    gl.readPixels(0, 0, sw, h, gl.RGBA, gl.UNSIGNED_BYTE, pix);
    function at(x, yTop) {
      var gy = h - 1 - yTop;
      if (gy < 0 || x < 0 || x >= sw) return [0, 0, 0];
      var i = (gy * sw + x) * 4;
      return [pix[i], pix[i + 1], pix[i + 2]];
    }
    function isBlue(p) {
      return p[2] > 165 && p[2] > p[0] + 40 && p[2] > p[1] + 8 && p[0] < 190;
    }
    // Connected blue chips that look like the selected tool button.
    var seen = new Uint8Array(sw * h);
    var chips = [];
    for (var y = 0; y < h; y += 2) {
      for (var x = 0; x < sw; x += 2) {
        var id = y * sw + x;
        if (seen[id] || !isBlue(at(x, y))) continue;
        var x0 = x, x1 = x, y0 = y, y1 = y, count = 0;
        var stack = [[x, y]];
        seen[id] = 1;
        while (stack.length) {
          var p = stack.pop();
          var px = p[0], py = p[1];
          if (px < x0) x0 = px;
          if (px > x1) x1 = px;
          if (py < y0) y0 = py;
          if (py > y1) y1 = py;
          count++;
          var nbrs = [[px + 4, py], [px - 4, py], [px, py + 4], [px, py - 4]];
          for (var n = 0; n < nbrs.length; n++) {
            var nx = nbrs[n][0], ny = nbrs[n][1];
            if (nx < 0 || ny < 0 || nx >= sw || ny >= h) continue;
            var nid = ny * sw + nx;
            if (seen[nid] || !isBlue(at(nx, ny))) continue;
            seen[nid] = 1;
            stack.push([nx, ny]);
          }
        }
        var bw = x1 - x0, bh = y1 - y0;
        if (count >= 8 && bw >= 18 && bw <= 72 && bh >= 18 && bh <= 72 && y0 > 64) {
          chips.push({ x0: x0, x1: x1, y0: y0, y1: y1, cy: (y0 + y1) / 2 });
        }
      }
    }
    if (!chips.length) return 'scroll';
    chips.sort(function (a, b) { return a.y0 - b.y0; });
    var chip = chips[0];
    // Icons stacked in the same rail, including the selected one.
    var xL = Math.max(0, chip.x0 - 14);
    var xR = Math.min(sw - 1, chip.x1 + 14);
    var inkRows = [];
    for (var yy = 70; yy < h - 40; yy += 2) {
      var ink = false;
      for (var xx = xL; xx <= xR; xx += 2) {
        var q = at(xx, yy);
        var lum = (q[0] + q[1] + q[2]) / 3;
        var sat = Math.max(q[0], q[1], q[2]) - Math.min(q[0], q[1], q[2]);
        if (lum > 30 && lum < 190 && sat < 40) { ink = true; break; }
      }
      if (ink) inkRows.push(yy);
    }
    var bands = 0;
    var prev = -100;
    var chipBand = 0;
    var sawChip = false;
    for (var i = 0; i < inkRows.length; i++) {
      if (inkRows[i] - prev > 14) {
        bands++;
        if (!sawChip && inkRows[i] > chip.y1) sawChip = true;
        if (!sawChip) chipBand = bands;
      }
      prev = inkRows[i];
    }
    // chipBand is 1-based index of the selected icon from the top of the rail.
    if (!bands) return 'scroll';
    return chipBand <= 2 ? 'scroll' : 'draw';
  }

  function sendWheel(x, y, dx, dy) {
    var c = ensureCanvas();
    if (!c || (dx === 0 && dy === 0)) return;
    bypass = true;
    // Wheel scrolling hits whatever egui is hovering. Hover is updated from
    // mousemove, not from the touch pointer, so place it under the finger first.
    c.dispatchEvent(new MouseEvent('mousemove', {
      bubbles: true, cancelable: true, clientX: x, clientY: y
    }));
    stats.wheel++;
    c.dispatchEvent(new WheelEvent('wheel', {
      bubbles: true,
      cancelable: true,
      clientX: x,
      clientY: y,
      deltaX: dx,
      deltaY: dy,
      deltaMode: 0
    }));
    bypass = false;
  }

  function replayTap(g) {
    var c = ensureCanvas();
    if (!c) return;
    bypass = true;
    var common = {
      bubbles: true,
      cancelable: true,
      clientX: g.x,
      clientY: g.y,
      pointerId: 1,
      pointerType: 'touch',
      isPrimary: true,
      button: 0,
      buttons: 1,
      pressure: 0.5
    };
    c.dispatchEvent(new MouseEvent('mousemove', { bubbles: true, cancelable: true, clientX: g.x, clientY: g.y }));
    c.dispatchEvent(new PointerEvent('pointermove', Object.assign({}, common, { buttons: 0, pressure: 0 })));
    c.dispatchEvent(new PointerEvent('pointerdown', common));
    c.dispatchEvent(new PointerEvent('pointerup', Object.assign({}, common, { buttons: 0, pressure: 0 })));
    bypass = false;
    scheduleToastCheck();
  }

  function endGesture(g, kind) {
    if (!g || g.done) return;
    g.done = true;
    if (g.timer) clearTimeout(g.timer);
    if (kind === 'tap') replayTap(g);
    if (gesture === g) gesture = null;
  }

  function considerMove(g, x, y) {
    var dx = x - g.x;
    var dy = y - g.y;
    if (g.mode === 'pending') {
      if (dx * dx + dy * dy < TAP_SLOP * TAP_SLOP) return;
      if (g.modeLocked === 'pass') {
        g.mode = 'pass';
        // The finger already moved: hand the whole drag to the app, starting now.
        bypass = true;
        var c = ensureCanvas();
        if (c) {
          c.dispatchEvent(new MouseEvent('mousemove', {
            bubbles: true, cancelable: true, clientX: g.x, clientY: g.y
          }));
          c.dispatchEvent(new PointerEvent('pointerdown', {
            bubbles: true, cancelable: true, clientX: g.x, clientY: g.y,
            pointerId: 1, pointerType: 'touch', isPrimary: true, button: 0, buttons: 1, pressure: 0.5
          }));
        }
        bypass = false;
      } else {
        g.mode = 'scroll';
      }
      g.lastX = g.x;
      g.lastY = g.y;
    }
    if (g.mode === 'scroll') {
      var mx = x - g.lastX;
      var my = y - g.lastY;
      g.lastX = x;
      g.lastY = y;
      // Finger moving up (negative my) scrolls the document downward.
      sendWheel(x, y, -mx, -my);
    } else if (g.mode === 'pass') {
      bypass = true;
      ensureCanvas().dispatchEvent(new MouseEvent('mousemove', {
        bubbles: true, cancelable: true, clientX: x, clientY: y
      }));
      bypass = false;
    }
  }

  function onStart(e) {
    if (bypass || modalOpen || inModal(e)) return;
    var touch = e.type === 'touchstart';
    if (!touch && !isTouchPointer(e)) return;
    if (textEditing()) return;
    var point = touch ? e.changedTouches[0] : e;
    if (!point) return;
    if (touch && e.touches && e.touches.length > 1) {
      if (gesture) {
        gesture.mode = 'pass';
        gesture.modeLocked = 'pass';
      }
      return;
    }
    if (gesture && !gesture.done) {
      e.preventDefault();
      e.stopImmediatePropagation();
      return;
    }
    var mode = 'scroll';
    try { mode = toolMode(); } catch (err) { mode = 'scroll'; }
    // Drawing tools keep the real touch stream so strokes are not turned into scrolls.
    if (mode === 'draw') return;
    stats.start++;
    gesture = {
      x: point.clientX,
      y: point.clientY,
      lastX: point.clientX,
      lastY: point.clientY,
      mode: 'pending',
      modeLocked: mode === 'draw' ? 'pass' : 'scroll',
      done: false,
      timer: null
    };
    var g = gesture;
    g.timer = setTimeout(function () {
      if (!g.done && g.mode === 'pending') g.modeLocked = 'pass';
    }, LONG_PRESS_MS);
    e.preventDefault();
    e.stopImmediatePropagation();
  }

  function onMove(e) {
    if (bypass || !gesture || gesture.done) return;
    var touch = e.type === 'touchmove';
    if (!touch && !isTouchPointer(e)) return;
    var point = touch ? e.changedTouches[0] : e;
    if (!point) return;
    if (touch && e.touches && e.touches.length > 1) {
      gesture.modeLocked = 'pass';
      return;
    }
    stats.move++;
    e.preventDefault();
    e.stopImmediatePropagation();
    considerMove(gesture, point.clientX, point.clientY);
  }

  function releasePass(g) {
    if (g.mode !== 'pass') return;
    var c = ensureCanvas();
    if (!c) return;
    bypass = true;
    c.dispatchEvent(new PointerEvent('pointerup', {
      bubbles: true, cancelable: true, clientX: g.lastX, clientY: g.lastY,
      pointerId: 1, pointerType: 'touch', isPrimary: true, button: 0, buttons: 0, pressure: 0
    }));
    bypass = false;
  }

  function onEnd(e) {
    if (bypass) return;
    var touch = e.type === 'touchend' || e.type === 'touchcancel';
    if (!touch && !isTouchPointer(e)) return;
    if (!gesture || gesture.done) {
      if (Date.now() < swallowUntil) {
        e.preventDefault();
        e.stopImmediatePropagation();
      }
      return;
    }
    var point = (e.changedTouches && e.changedTouches[0]) || e;
    if (point && gesture.mode === 'pending') {
      var dx = point.clientX - gesture.x;
      var dy = point.clientY - gesture.y;
      if (dx * dx + dy * dy >= TAP_SLOP * TAP_SLOP) considerMove(gesture, point.clientX, point.clientY);
    }
    e.preventDefault();
    e.stopImmediatePropagation();
    swallowUntil = Date.now() + 500;
    var g = gesture;
    releasePass(g);
    if (e.type === 'touchcancel') endGesture(g, 'cancel');
    else if (g.mode === 'scroll' || g.mode === 'pass') endGesture(g, 'drag');
    else endGesture(g, 'tap');
  }

  function darkToastWidth() {
    var c = ensureCanvas();
    if (!c || c.width < 2) return 0;
    var gl = glOf(c);
    if (!gl) return 0;
    var w = c.width;
    var h = c.height;
    var band = Math.min(260, h);
    var pix = new Uint8Array(w * band * 4);
    gl.readPixels(0, 0, w, band, gl.RGBA, gl.UNSIGNED_BYTE, pix);
    var best = 0;
    var rows = 0;
    for (var gy = 0; gy < band; gy++) {
      var run = 0;
      var rowBest = 0;
      for (var x = 0; x < w; x++) {
        var i = (gy * w + x) * 4;
        var r = pix[i], g = pix[i + 1], b = pix[i + 2];
        if (r < 58 && g < 58 && b < 64) {
          run++;
          if (run > rowBest) rowBest = run;
        } else run = 0;
      }
      if (rowBest > best) best = rowBest;
      if (rowBest > 180) rows++;
    }
    return rows >= 8 ? best : 0;
  }

  var toastTimer = null;
  function scheduleToastCheck() {
    toastBase = darkToastWidth();
    var left = 10;
    function tick() {
      if (modalOpen) return;
      var width = darkToastWidth();
      if (width >= TOAST_WIDTH && width > toastBase + 40) {
        openModal();
        return;
      }
      if (--left > 0) toastTimer = setTimeout(tick, 50);
    }
    if (toastTimer) clearTimeout(toastTimer);
    toastTimer = setTimeout(tick, 40);
  }

  function openModal() {
    modalOpen = true;
    var root = $('pf-select-image');
    if (!root) return;
    root.hidden = false;
    var status = $('pf-select-status');
    if (status) status.textContent = '';
    var preview = $('pf-select-preview');
    if (preview) preview.removeAttribute('src');
    var apply = $('pf-select-apply');
    if (apply) apply.disabled = true;
  }

  function closeModal() {
    modalOpen = false;
    var root = $('pf-select-image');
    if (root) root.hidden = true;
    var input = $('pf-select-file');
    if (input) input.value = '';
  }

  function importIconButtons(form) {
    var out = [];
    var fields = form.getFields();
    for (var i = 0; i < fields.length; i++) {
      var name = fields[i].getName();
      var button = null;
      try { button = form.getButton(name); } catch (e) { button = null; }
      if (!button) continue;
      var dict = button.acroField && button.acroField.dict;
      if (!dict) continue;
      var js = '';
      try {
        var action = dict.lookup(PDFLib.PDFName.of('A'));
        if (action && action.lookup) {
          var raw = action.lookup(PDFLib.PDFName.of('JS'));
          if (raw && raw.decodeText) js = raw.decodeText();
          else if (raw && raw.asString) js = raw.asString();
        }
      } catch (e2) { js = ''; }
      var xfa = false;
      try {
        var flag = dict.lookup(PDFLib.PDFName.of('PCXfaImage'));
        xfa = !!(flag && flag.value === true || (flag && String(flag) === 'true'));
      } catch (e3) { xfa = false; }
      if (js.indexOf('buttonImportIcon') !== -1 || xfa) out.push(button);
    }
    return out;
  }

  async function applyImage(file) {
    var status = $('pf-select-status');
    if (!window.PDFLib) {
      status.textContent = 'The image picker failed to load. Reload the page and try again.';
      return;
    }
    if (!window.__pfPdf || !window.__pfPdf.bytes) {
      status.textContent = 'Open the PDF in this tab first, then tap the image box again.';
      return;
    }
    var name = (file.name || '').toLowerCase();
    var png = file.type === 'image/png' || name.endsWith('.png');
    var jpg = file.type === 'image/jpeg' || name.endsWith('.jpg') || name.endsWith('.jpeg');
    if (!png && !jpg) {
      status.textContent = 'Choose a PNG or JPEG image.';
      return;
    }
    status.textContent = 'Applying…';
    try {
      var imgBytes = new Uint8Array(await file.arrayBuffer());
      var doc = await PDFLib.PDFDocument.load(window.__pfPdf.bytes);
      var buttons = importIconButtons(doc.getForm());
      if (buttons.length !== 1) {
        status.textContent = buttons.length
          ? 'This PDF has more than one image field, so the picture was not applied.'
          : 'No image field in this PDF could take the picture.';
        return;
      }
      var image = png ? await doc.embedPng(imgBytes) : await doc.embedJpg(imgBytes);
      for (var i = 0; i < buttons.length; i++) buttons[i].setImage(image);
      var out = await doc.save();
      var pdfName = window.__pfPdf.name || 'document.pdf';
      window.__pfPdf = { name: pdfName, bytes: out };
      var blob = new File([out], pdfName, { type: 'application/pdf' });
      var dt = new DataTransfer();
      dt.items.add(blob);
      var c = ensureCanvas();
      var rect = c.getBoundingClientRect();
      var x = rect.left + rect.width * 0.65;
      var y = rect.top + rect.height * 0.45;
      ['dragenter', 'dragover', 'drop'].forEach(function (type) {
        c.dispatchEvent(new DragEvent(type, {
          bubbles: true, cancelable: true, clientX: x, clientY: y, dataTransfer: dt
        }));
      });
      closeModal();
    } catch (err) {
      status.textContent = 'Could not apply that image. Try a smaller PNG or JPEG.';
    }
  }

  function rememberPdfFiles(fileList) {
    var files = Array.prototype.slice.call(fileList || []);
    files.forEach(function (file) {
      var pdf = file.type === 'application/pdf' || /\.pdf$/i.test(file.name);
      if (!pdf) return;
      file.arrayBuffer().then(function (buf) {
        window.__pfPdf = { name: file.name || 'document.pdf', bytes: new Uint8Array(buf) };
      });
    });
  }

  function installModal() {
    var root = document.createElement('div');
    root.id = 'pf-select-image';
    root.hidden = true;
    root.innerHTML =
      '<div class="pf-select-backdrop" data-pf-cancel="1"></div>' +
      '<div class="pf-select-sheet" role="dialog" aria-modal="true" aria-labelledby="pf-select-title">' +
        '<h2 id="pf-select-title">Select Image</h2>' +
        '<p class="pf-select-help">Choose a PNG or JPEG to place in the image field.</p>' +
        '<label class="pf-select-pick">Select image<input id="pf-select-file" type="file" accept="image/png,image/jpeg,.png,.jpg,.jpeg"></label>' +
        '<img id="pf-select-preview" alt="" hidden>' +
        '<p id="pf-select-status" class="pf-select-status"></p>' +
        '<div class="pf-select-actions">' +
          '<button type="button" id="pf-select-cancel">Cancel</button>' +
          '<button type="button" id="pf-select-apply" disabled>Apply</button>' +
        '</div>' +
      '</div>';
    document.body.appendChild(root);
    var style = document.createElement('style');
    style.textContent =
      '#pf-select-image{position:fixed;inset:0;z-index:50;display:flex;align-items:flex-end;justify-content:center}' +
      '#pf-select-image[hidden]{display:none}' +
      '.pf-select-backdrop{position:absolute;inset:0;background:rgba(20,20,24,.45)}' +
      '.pf-select-sheet{position:relative;width:min(440px,100%);margin:0;padding:18px 18px calc(18px + env(safe-area-inset-bottom,0px));' +
        'background:#fff;color:#1c1c20;border-radius:16px 16px 0 0;box-shadow:0 -8px 30px rgba(0,0,0,.18);font:15px system-ui,sans-serif}' +
      '.pf-select-sheet h2{margin:0 0 6px;font-size:18px}' +
      '.pf-select-help{margin:0 0 12px;color:#555}' +
      '.pf-select-pick{display:flex;align-items:center;justify-content:center;min-height:48px;border:1px dashed #c5c5cc;border-radius:10px;background:#f6f6f8;font-weight:600}' +
      '.pf-select-pick input{position:absolute;width:1px;height:1px;opacity:0}' +
      '#pf-select-preview{display:block;max-width:100%;max-height:180px;margin:12px auto 0;border-radius:8px}' +
      '#pf-select-preview[hidden]{display:none}' +
      '.pf-select-status{min-height:1.2em;margin:8px 0;color:#8a2a12}' +
      '.pf-select-actions{display:flex;gap:8px;justify-content:flex-end}' +
      '.pf-select-actions button{min-height:44px;padding:0 16px;border-radius:10px;border:0;font:600 15px system-ui,sans-serif}' +
      '#pf-select-cancel{background:#ececf0;color:#1c1c20}' +
      '#pf-select-apply{background:#f26b1d;color:#fff}' +
      '#pf-select-apply:disabled{opacity:.45}' +
      '@media (prefers-color-scheme: dark){' +
        '.pf-select-sheet{background:#232328;color:#f3f3f5}' +
        '.pf-select-help{color:#c4c4cc}' +
        '.pf-select-pick{background:#2c2c32;border-color:#4a4a52;color:#f3f3f5}' +
        '#pf-select-cancel{background:#3a3a42;color:#f3f3f5}' +
      '}';
    document.head.appendChild(style);
    root.addEventListener('click', function (e) {
      if (e.target && e.target.getAttribute('data-pf-cancel') === '1') closeModal();
    });
    $('pf-select-cancel').addEventListener('click', closeModal);
    $('pf-select-file').addEventListener('change', function () {
      var file = this.files && this.files[0];
      var apply = $('pf-select-apply');
      var preview = $('pf-select-preview');
      apply.disabled = !file;
      if (!file) { preview.hidden = true; return; }
      preview.src = URL.createObjectURL(file);
      preview.hidden = false;
    });
    $('pf-select-apply').addEventListener('click', function () {
      var file = $('pf-select-file').files && $('pf-select-file').files[0];
      if (file) applyImage(file);
    });
  }

  function install() {
    hookContext();
    window.__pfToolMode = toolMode;
    window.__pfOpenSelectImage = openModal;
    var opts = { capture: true, passive: false };
    window.addEventListener('pointerdown', onStart, opts);
    window.addEventListener('pointermove', onMove, opts);
    window.addEventListener('pointerup', onEnd, opts);
    window.addEventListener('pointercancel', onEnd, opts);
    window.addEventListener('touchstart', onStart, opts);
    window.addEventListener('touchmove', onMove, opts);
    window.addEventListener('touchend', onEnd, opts);
    window.addEventListener('touchcancel', onEnd, opts);
    window.addEventListener('pointerup', function (e) {
      if (bypass || modalOpen) return;
      if (e.pointerType === 'mouse' || e.pointerType === 'pen') scheduleToastCheck();
    }, true);
    window.addEventListener('drop', function (e) { rememberPdfFiles(e.dataTransfer && e.dataTransfer.files); }, true);
    document.addEventListener('change', function (e) {
      var t = e.target;
      if (t && t.tagName === 'INPUT' && t.type === 'file' && t.id !== 'pf-select-file') rememberPdfFiles(t.files);
    }, true);
    if (document.body) installModal();
    else document.addEventListener('DOMContentLoaded', installModal);
  }

  install();
})();
