// Headless Chromium with touch emulation. Not a physical iPhone.
// Run: node tests/touch-usability.mjs
import { chromium } from 'playwright-core';
import fs from 'fs';
import zlib from 'zlib';
const PORT = 8765;

function longPdf() {
  const contents = [];
  for (let i = 1; i <= 8; i++) {
    contents.push(`BT /F1 24 Tf 72 720 Td (PAGE ${i} MARKER LINE FOR SCROLL TEST) Tj ET\nBT /F1 18 Tf 72 680 Td (Body line A on page ${i}) Tj ET\n`);
  }
  const objects = [];
  const offsets = [0];
  const parts = [Buffer.from('%PDF-1.4\n')];
  function add(body) {
    offsets.push(parts.reduce((n, p) => n + p.length, 0));
    const n = offsets.length - 1;
    parts.push(Buffer.from(`${n} 0 obj\n`));
    parts.push(Buffer.isBuffer(body) ? body : Buffer.from(body));
    parts.push(Buffer.from('\nendobj\n'));
    return n;
  }
  const pageIds = [];
  const contentIds = [];
  // catalog 1, pages 2, font 3, then pairs
  const font = 3;
  let next = 4;
  for (let i = 0; i < 8; i++) {
    pageIds.push(next++);
    contentIds.push(next++);
  }
  add('<< /Type /Catalog /Pages 2 0 R >>');
  add(`<< /Type /Pages /Count 8 /Kids [${pageIds.map((id) => id + ' 0 R').join(' ')}] >>`);
  add('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>');
  for (let i = 0; i < 8; i++) {
    const stream = Buffer.from(contents[i]);
    add(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents ${contentIds[i]} 0 R /Resources << /Font << /F1 ${font} 0 R >> >> >>`);
    add(Buffer.concat([Buffer.from(`<< /Length ${stream.length} >>\nstream\n`), stream, Buffer.from('endstream')]));
  }
  const xref = parts.reduce((n, p) => n + p.length, 0);
  const nobj = offsets.length;
  let xrefBody = `xref\n0 ${nobj}\n0000000000 65535 f \n`;
  for (let i = 1; i < offsets.length; i++) xrefBody += `${String(offsets[i]).padStart(10, '0')} 00000 n \n`;
  parts.push(Buffer.from(xrefBody));
  parts.push(Buffer.from(`trailer << /Size ${nobj} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`));
  return Buffer.concat(parts);
}

function samplePng() {
  const w = 80, h = 80;
  const rgb = [220, 80, 40];
  function chunk(type, data) {
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length);
    const body = Buffer.concat([Buffer.from(type), data]);
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(zlib.crc32(body) >>> 0);
    return Buffer.concat([len, body, crc]);
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0);
  ihdr.writeUInt32BE(h, 4);
  ihdr[8] = 8;
  ihdr[9] = 2;
  const raw = Buffer.alloc((w * 3 + 1) * h);
  for (let y = 0; y < h; y++) {
    raw[y * (w * 3 + 1)] = 0;
    for (let x = 0; x < w; x++) {
      const o = y * (w * 3 + 1) + 1 + x * 3;
      raw[o] = rgb[0]; raw[o + 1] = rgb[1]; raw[o + 2] = rgb[2];
    }
  }
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk('IHDR', ihdr),
    chunk('IDAT', zlib.deflateSync(raw)),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

async function imageFieldPdf(page) {
  const b64 = await page.evaluate(async () => {
    const doc = await PDFLib.PDFDocument.create();
    const pdfPage = doc.addPage([612, 792]);
    pdfPage.drawText('IMAGE FIELD PAGE', { x: 72, y: 730, size: 22 });
    const form = doc.getForm();
    const button = form.createButton('Image1');
    button.addToPage('Image', pdfPage, { x: 160, y: 430, width: 240, height: 180 });
    const action = doc.context.obj({
      S: 'JavaScript',
      JS: PDFLib.PDFHexString.fromText('event.target.buttonImportIcon();'),
    });
    button.acroField.dict.set(PDFLib.PDFName.of('A'), action);
    const bytes = await doc.save();
    let s = '';
    for (let i = 0; i < bytes.length; i++) s += String.fromCharCode(bytes[i]);
    return btoa(s);
  });
  return Buffer.from(b64, 'base64');
}

function diffBytes(a, b) {
  let n = 0;
  const len = Math.min(a.length, b.length);
  for (let i = 0; i < len; i++) if (a[i] !== b[i]) n++;
  return n + Math.abs(a.length - b.length);
}

async function dropFile(page, bytes, name, type) {
  const b64 = Buffer.from(bytes).toString('base64');
  await page.evaluate(async ({ b64, name, type }) => {
    const bin = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
    const file = new File([bin], name, { type });
    const dt = new DataTransfer();
    dt.items.add(file);
    const c = document.getElementById('pdfcraft');
    const r = c.getBoundingClientRect();
    const x = r.left + r.width * 0.62;
    const y = r.top + r.height * 0.45;
    for (const kind of ['dragenter', 'dragover', 'drop']) {
      c.dispatchEvent(new DragEvent(kind, { bubbles: true, cancelable: true, clientX: x, clientY: y, dataTransfer: dt }));
    }
  }, { b64, name, type });
}

async function touchDrag(cdp, x1, y1, x2, y2, steps = 12) {
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: x1, y: y1, id: 1 }] });
  for (let i = 1; i <= steps; i++) {
    await cdp.send('Input.dispatchTouchEvent', {
      type: 'touchMove',
      touchPoints: [{ x: x1 + (x2 - x1) * i / steps, y: y1 + (y2 - y1) * i / steps, id: 1 }],
    });
    await new Promise((r) => setTimeout(r, 16));
  }
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
}

async function main() {
  const browser = await chromium.launch({
    executablePath: '/usr/local/bin/google-chrome',
    args: ['--no-sandbox', '--disable-dev-shm-usage'],
    headless: true,
  });
  const context = await browser.newContext({
    viewport: { width: 390, height: 844 },
    hasTouch: true,
    isMobile: true,
    deviceScaleFactor: 1,
  });
  const page = await context.newPage();
  page.on('pageerror', (err) => console.log('PAGEERROR', err.message));
  page.on('console', (m) => { if (m.type() === 'error') console.log('ERR', m.text().slice(0, 240)); });
  await page.goto(`http://127.0.0.1:${PORT}/?nosw=1`, { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => document.getElementById('pdfcraft')?.width > 0);
  await page.waitForTimeout(600);

  await dropFile(page, longPdf(), 'long.pdf', 'application/pdf');
  await page.waitForTimeout(1500);
  const mode = await page.evaluate(() => window.__pfToolMode && window.__pfToolMode());
  console.log('tool mode on select', mode);

  await page.evaluate(() => {
    window.__wheels = [];
    window.addEventListener('wheel', (e) => {
      window.__wheels.push({ y: e.deltaY, x: e.deltaX, trusted: e.isTrusted, target: e.target && e.target.id });
    }, true);
  });
  const cdp = await context.newCDPSession(page);
  const before = await page.screenshot();
  await touchDrag(cdp, 250, 640, 250, 280);
  await page.waitForTimeout(400);
  const after = await page.screenshot();
  fs.writeFileSync('/tmp/fix-scroll-before.png', before);
  fs.writeFileSync('/tmp/fix-scroll-after.png', after);
  const scrollDiff = diffBytes(before, after);
  console.log('select-tool touch drag diff', scrollDiff);
  if (scrollDiff < 2000) throw new Error('touch drag did not scroll the document');

  // A lower quick tool (pen / comment) must keep real drags, not turn them into wheels.
  const wheelsAtPen = await page.evaluate(() => window.__pfStats.wheel);
  let penMode = 'scroll';
  for (const y of [300, 340, 380, 420]) {
    await page.touchscreen.tap(42, y);
    await page.waitForTimeout(280);
    penMode = await page.evaluate(() => window.__pfToolMode());
    console.log('tool tap', y, penMode);
    if (penMode === 'draw') break;
  }
  if (penMode !== 'draw') throw new Error('drawing tool was classified as scroll');
  await touchDrag(cdp, 250, 520, 250, 300);
  await page.waitForTimeout(200);
  const wheelsAfterPen = await page.evaluate(() => window.__pfStats.wheel);
  if (wheelsAfterPen !== wheelsAtPen) throw new Error('drawing-tool drag was scrolled');
  await page.touchscreen.tap(40, 200);
  await page.waitForTimeout(200);

  // A tap still activates a control: the three-dots menu.
  await page.touchscreen.tap(118, 68);
  await page.waitForTimeout(500);
  const menu = await page.screenshot();
  fs.writeFileSync('/tmp/fix-menu.png', menu);
  const menuDiff = diffBytes(after, menu);
  console.log('three-dots tap diff', menuDiff);
  if (menuDiff < 2000) throw new Error('tap did not open the menu');
  await page.keyboard.press('Escape');
  await page.waitForTimeout(300);

  // Desktop-style mouse wheel still scrolls, and a mouse drag is not hijacked
  // into an extra jump beyond what the app already does (select tool: no scroll).
  const desktop = await browser.newContext({ viewport: { width: 1100, height: 800 }, hasTouch: false });
  const dpage = await desktop.newPage();
  await dpage.goto(`http://127.0.0.1:${PORT}/?nosw=1`, { waitUntil: 'domcontentloaded' });
  await dpage.waitForFunction(() => document.getElementById('pdfcraft')?.width > 0);
  await dpage.waitForTimeout(500);
  await dropFile(dpage, longPdf(), 'long.pdf', 'application/pdf');
  await dpage.waitForTimeout(1200);
  const wheelsBefore = await dpage.evaluate(() => window.__pfStats.wheel);
  const mouseBefore = await dpage.screenshot();
  await dpage.mouse.move(700, 500);
  await dpage.mouse.down();
  await dpage.mouse.move(700, 200, { steps: 8 });
  await dpage.mouse.up();
  await dpage.waitForTimeout(300);
  const mouseAfter = await dpage.screenshot();
  const wheelsAfter = await dpage.evaluate(() => window.__pfStats.wheel);
  console.log('mouse drag wheel events', wheelsAfter - wheelsBefore);
  if (wheelsAfter !== wheelsBefore) throw new Error('mouse drag was turned into a touch scroll');
  fs.writeFileSync('/tmp/fix-mouse-before.png', mouseBefore);
  fs.writeFileSync('/tmp/fix-mouse-after.png', mouseAfter);
  await dpage.mouse.move(700, 400);
  await dpage.mouse.wheel(0, 600);
  await dpage.waitForTimeout(300);
  const wheeled = await dpage.screenshot();
  const wheelDiff = diffBytes(mouseAfter, wheeled);
  console.log('mouse wheel diff', wheelDiff);
  if (wheelDiff < 2000) throw new Error('mouse wheel stopped scrolling');

  // Image field: tap opens Select Image, picking a PNG applies it.
  const ipage = await context.newPage();
  await ipage.goto(`http://127.0.0.1:${PORT}/?nosw=1`, { waitUntil: 'domcontentloaded' });
  await ipage.waitForFunction(() => document.getElementById('pdfcraft')?.width > 0 && window.PDFLib);
  await ipage.waitForTimeout(500);
  const fieldPdf = await imageFieldPdf(ipage);
  await dropFile(ipage, fieldPdf, 'image-field.pdf', 'application/pdf');
  await ipage.waitForTimeout(1500);
  const stored = await ipage.evaluate(() => window.__pfPdf && window.__pfPdf.bytes && window.__pfPdf.bytes.length);
  console.log('stored pdf bytes', stored);
  if (!stored) throw new Error('opened PDF was not remembered');

  // Find the field's light rectangle and tap it.
  const spot = await ipage.evaluate(() => {
    const c = document.getElementById('pdfcraft');
    const gl = c.getContext('webgl2');
    const w = c.width, h = c.height;
    const pix = new Uint8Array(w * h * 4);
    gl.readPixels(0, 0, w, h, gl.RGBA, gl.UNSIGNED_BYTE, pix);
    const mask = new Uint8Array(w * h);
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const gy = h - 1 - y;
        const i = (gy * w + x) * 4;
        const r = pix[i], g = pix[i + 1], b = pix[i + 2];
        if (r >= 165 && r <= 195 && g >= 170 && g <= 200 && b >= 190 && b <= 220 && b >= r + 12) mask[y * w + x] = 1;
      }
    }
    const seen = new Uint8Array(w * h);
    let best = null;
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const id = y * w + x;
        if (!mask[id] || seen[id]) continue;
        const stack = [[x, y]];
        seen[id] = 1;
        let n = 0, x0 = x, x1 = x, y0 = y, y1 = y;
        while (stack.length) {
          const [cx, cy] = stack.pop();
          n++;
          if (cx < x0) x0 = cx;
          if (cx > x1) x1 = cx;
          if (cy < y0) y0 = cy;
          if (cy > y1) y1 = cy;
          const next = [[cx + 1, cy], [cx - 1, cy], [cx, cy + 1], [cx, cy - 1]];
          for (const [nx, ny] of next) {
            if (nx < 0 || ny < 0 || nx >= w || ny >= h) continue;
            const nid = ny * w + nx;
            if (!mask[nid] || seen[nid]) continue;
            seen[nid] = 1;
            stack.push([nx, ny]);
          }
        }
        const bw = x1 - x0, bh = y1 - y0;
        if (n > 800 && bw > 40 && bh > 40 && (!best || n > best.n)) best = { x: Math.round((x0 + x1) / 2), y: Math.round((y0 + y1) / 2), n, bw, bh };
      }
    }
    return best;
  });
  console.log('image field spot', spot);
  if (!spot) throw new Error('image field was not visible');
  await ipage.touchscreen.tap(spot.x, spot.y);
  await ipage.waitForSelector('#pf-select-image:not([hidden])', { timeout: 3000 });
  console.log('select image dialog opened');
  const png = samplePng();
  await ipage.setInputFiles('#pf-select-file', { name: 'sample.png', mimeType: 'image/png', buffer: png });
  await ipage.click('#pf-select-apply');
  await ipage.waitForTimeout(1800);
  const orange = await ipage.evaluate(() => {
    const c = document.getElementById('pdfcraft');
    const gl = c.getContext('webgl2');
    const w = c.width, h = c.height;
    const pix = new Uint8Array(w * h * 4);
    gl.readPixels(0, 0, w, h, gl.RGBA, gl.UNSIGNED_BYTE, pix);
    let n = 0;
    for (let i = 0; i < pix.length; i += 16) {
      const r = pix[i], g = pix[i + 1], b = pix[i + 2];
      if (r > 180 && g < 130 && b < 100) n++;
    }
    return n;
  });
  await ipage.screenshot({ path: '/tmp/fix-image-applied.png' });
  console.log('orange samples', orange);
  const dialogGone = await ipage.evaluate(() => document.getElementById('pf-select-image').hidden);
  if (!dialogGone) throw new Error('Select Image dialog stayed open');
  if (orange < 20) throw new Error('selected image was not applied to the field');

  // Desktop click on the same kind of image box opens the dialog too.
  const cpage = await desktop.newPage();
  await cpage.goto(`http://127.0.0.1:${PORT}/?nosw=1`, { waitUntil: 'domcontentloaded' });
  await cpage.waitForFunction(() => document.getElementById('pdfcraft')?.width > 0);
  await cpage.waitForTimeout(400);
  await dropFile(cpage, fieldPdf, 'image-field.pdf', 'application/pdf');
  await cpage.waitForTimeout(1200);
  const dspot = await cpage.evaluate(() => window.__pfToolMode && document.body && (function find() {
    const c = document.getElementById('pdfcraft');
    const gl = c.getContext('webgl2');
    const w = c.width, h = c.height;
    const pix = new Uint8Array(w * h * 4);
    gl.readPixels(0, 0, w, h, gl.RGBA, gl.UNSIGNED_BYTE, pix);
    let best = null;
    const seen = new Uint8Array(w * h);
    const mask = new Uint8Array(w * h);
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      const i = ((h - 1 - y) * w + x) * 4;
      const r = pix[i], g = pix[i + 1], b = pix[i + 2];
      if (r >= 165 && r <= 195 && g >= 170 && g <= 200 && b >= 190 && b <= 220 && b >= r + 12) mask[y * w + x] = 1;
    }
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      const id = y * w + x;
      if (!mask[id] || seen[id]) continue;
      const stack = [[x, y]]; seen[id] = 1;
      let n = 0, x0 = x, x1 = x, y0 = y, y1 = y;
      while (stack.length) {
        const [cx, cy] = stack.pop();
        n++;
        if (cx < x0) x0 = cx; if (cx > x1) x1 = cx; if (cy < y0) y0 = cy; if (cy > y1) y1 = cy;
        for (const [nx, ny] of [[cx+1,cy],[cx-1,cy],[cx,cy+1],[cx,cy-1]]) {
          if (nx<0||ny<0||nx>=w||ny>=h) continue;
          const nid = ny * w + nx;
          if (!mask[nid] || seen[nid]) continue;
          seen[nid] = 1; stack.push([nx, ny]);
        }
      }
      const bw = x1 - x0, bh = y1 - y0;
      if (n > 800 && bw > 40 && bh > 40 && (!best || n > best.n)) best = { x: (x0+x1)/2, y: (y0+y1)/2, n };
    }
    return best;
  })());
  console.log('desktop field spot', dspot);
  if (!dspot) throw new Error('desktop image field was not visible');
  await cpage.mouse.click(dspot.x, dspot.y);
  await cpage.waitForSelector('#pf-select-image:not([hidden])', { timeout: 3000 });
  console.log('desktop click opened Select Image');
  await cpage.click('#pf-select-cancel');

  await browser.close();
  console.log('ALL CHECKS PASSED');
}

main().catch((err) => {
  console.error('FAIL', err);
  process.exit(1);
});
