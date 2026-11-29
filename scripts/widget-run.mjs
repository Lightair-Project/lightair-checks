// The widget run (design §4.4): each widget's page, as `lightair-check widget-pages` wrote it,
// served locally and opened in headless Chromium, with this script playing Lightair's side of the
// widget bridge (the `/w/<id>/ws` WebSocket: load, fields, events, alerts, buttons). The clock is
// run 60 seconds ahead, fast. Every request is recorded: the page's own and the declared hosts
// pass, anything else is refused (as the app refuses it) and fails the check. Console errors are
// notes; main-thread time over the run is measured.
//
//   node scripts/widget-run.mjs <pages dir> <out.json>
//
// Writes the report payload's `checks` and `observed` (catalog formats §8). Exits 0 even when the
// check fails; non-zero only when it couldn't run.

import { createServer } from "node:http";
import { readFileSync, statSync, writeFileSync } from "node:fs";
import { extname, join, normalize } from "node:path";
import { WebSocketServer } from "ws";
import { chromium } from "playwright";

const [dir, outFile] = process.argv.slice(2);
if (!dir || !outFile) {
  console.error("usage: node scripts/widget-run.mjs <pages dir> <out.json>");
  process.exit(2);
}
const manifest = JSON.parse(readFileSync(join(dir, "widgets.json"), "utf8"));
const RUN_MS = Number(process.env.WIDGET_RUN_MS || 60_000);
const TYPES = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".json": "application/json", ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".gif": "image/gif", ".webp": "image/webp", ".svg": "image/svg+xml", ".woff2": "font/woff2", ".woff": "font/woff", ".ttf": "font/ttf", ".mp3": "audio/mpeg", ".ogg": "audio/ogg", ".wav": "audio/wav", ".mp4": "video/mp4", ".webm": "video/webm" };

// --- the local server: the pages and their files, and the bridge's WebSocket
const server = createServer((req, res) => {
  const url = new URL(req.url, "http://x");
  // Lightair serves its platform icons beside every page; the run draws a plain stand-in
  if (url.pathname.startsWith("/icons/")) {
    res.writeHead(200, { "content-type": "image/svg+xml" });
    return res.end('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><rect x="3" y="3" width="18" height="18" rx="5" fill="none" stroke="#9aa3b2" stroke-width="2"/></svg>');
  }
  let path = normalize(decodeURIComponent(url.pathname)).replace(/^(\.\.[/\\])+/, "");
  if (path.endsWith("/")) path += "index.html";
  const file = join(dir, path);
  try {
    if (!file.startsWith(normalize(dir)) || !statSync(file).isFile()) throw new Error();
    res.writeHead(200, { "content-type": TYPES[extname(file).toLowerCase()] || "application/octet-stream" });
    res.end(readFileSync(file));
  } catch {
    res.writeHead(404).end();
  }
});
const wss = new WebSocketServer({ noServer: true });
const sockets = new Map(); // widget id -> sockets
server.on("upgrade", (req, socket, head) => {
  const m = /^\/w\/([^/]+)\/ws/.exec(req.url);
  if (!m) return socket.destroy();
  wss.handleUpgrade(req, socket, head, (ws) => {
    const w = manifest.widgets.find((x) => x.id === m[1]);
    if (!sockets.has(m[1])) sockets.set(m[1], new Set());
    sockets.get(m[1]).add(ws);
    ws.on("close", () => sockets.get(m[1])?.delete(ws));
    ws.on("message", (raw) => {
      // what the widget asks Lightair for: answered as the app would, recorded
      let msg;
      try { msg = JSON.parse(String(raw)); } catch { return; }
      asked.push({ widget: m[1], type: msg.type });
      if (msg.type === "points") ws.send(JSON.stringify({ type: "points", ref: msg.ref, ok: true, balance: 100 }));
      if (msg.type === "fetch") {
        const host = hostOf(msg.url);
        const allowed = declared(host);
        network.push({ host, port: portOf(msg.url), allowed });
        if (!allowed) refused.push(`lightair.fetch to ${host}`);
        ws.send(JSON.stringify({ type: "fetched", ref: msg.ref, ok: false, status: 0, error: "the check doesn't fetch" }));
      }
    });
    ws.send(JSON.stringify({ type: "load", fields: w?.fields || {}, session: sampleSession, storage: {}, recents: manifest.events.slice(0, 3), data: {} }));
  });
});
// this session's totals from the sample events, shaped as Lightair's (latest of each kind, counts,
// money per currency, the biggest gift), so tickers and labels have something to show
const sampleSession = (() => {
  const kindOf = (e) => {
    const t = e.kind && e.kind.type;
    if (t === "follow") return "follow";
    if (t === "membership") return "sub";
    if (t === "raid") return "raid";
    if (t === "paid") return e.paid && e.paid.currency === "BITS" ? "cheer" : "paid";
    return t === "message" ? "message" : null;
  };
  const s = { latest: {}, counts: {}, totals: {}, top: null };
  for (const e of manifest.events) {
    const k = kindOf(e);
    if (!k) continue;
    s.counts[k] = (s.counts[k] || 0) + 1;
    if (k === "message") continue;
    const sum = {
      name: e.user ? e.user.display_name : "", platform: e.platform,
      amount: e.kind && e.kind.viewers != null ? e.kind.viewers : e.paid ? e.paid.amount : 1,
      display: e.paid ? e.paid.display : e.headline || "", currency: e.paid ? e.paid.currency : "",
      text: e.text || "", ts: e.ts_ms,
    };
    s.latest[k] = sum;
    if (e.paid) {
      s.totals[e.paid.currency] = (s.totals[e.paid.currency] || 0) + e.paid.amount;
      if (!s.top || (s.top.currency === e.paid.currency && s.top.amount < e.paid.amount)) s.top = sum;
    }
  }
  return s;
})();
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const port = server.address().port;
const origin = `127.0.0.1:${port}`;

// --- what's allowed
const hostOf = (u) => { try { return new URL(u).hostname.toLowerCase(); } catch { return String(u).slice(0, 80); } };
const portOf = (u) => { try { const x = new URL(u); return Number(x.port) || (x.protocol === "https:" || x.protocol === "wss:" ? 443 : 80); } catch { return 0; } };
const declared = (host) =>
  manifest.hosts.some((r) => r === "*" || r === host || (r.startsWith("*.") && (host === r.slice(2) || host.endsWith(r.slice(1)))));

const network = [];
const refused = [];
const asked = [];
const results = [];
const previews = [];
const shots = [];
const MAX_SHOTS = 12;
const note = (message, file = null) => results.push({ verdict: "note", message, file });
const fail = (message, file = null) => results.push({ verdict: "fail", message, file });

const browser = await chromium.launch({ channel: process.env.WIDGET_RUN_CHANNEL || undefined, headless: true });
try {
  for (const w of manifest.widgets) {
    const context = await browser.newContext({ viewport: { width: Math.min(w.width, 1920), height: Math.min(w.height, 1080) } });
    const page = await context.newPage();
    const errors = [];
    // (a request this run refused shows as ERR_BLOCKED_BY_CLIENT: it's reported as a refusal)
    page.on("console", (m) => { if (m.type() === "error" && !m.text().includes("ERR_BLOCKED_BY_CLIENT")) errors.push(m.text().slice(0, 200)); });
    page.on("pageerror", (e) => errors.push(String(e.message || e).slice(0, 200)));
    page.on("popup", (p) => { refused.push(`a window (${p.url()})`); p.close().catch(() => {}); });
    await page.route("**/*", (route) => {
      const url = route.request().url();
      const u = new URL(url);
      if (["data:", "blob:", "about:"].includes(u.protocol)) return route.continue();
      if (u.host === origin) return route.continue();
      const host = u.hostname.toLowerCase();
      const allowed = declared(host);
      network.push({ host, port: portOf(url), allowed });
      if (allowed) return route.continue();
      refused.push(`${host} (${route.request().resourceType()})`);
      return route.abort("blockedbyclient");
    });
    await page.clock.install();
    const cdp = await context.newCDPSession(page);
    await cdp.send("Performance.enable");
    await page.goto(`http://${origin}/w/${w.id}/`, { waitUntil: "load", timeout: 30_000 }).catch((e) => fail(`the page didn't load: ${e.message}`, w.path));
    const send = (msg) => sockets.get(w.id)?.forEach((s) => s.send(JSON.stringify(msg)));
    // a minute of a stream, fast: events and alerts, then each button
    const steps = 12;
    for (let i = 0; i < steps; i++) {
      const e = manifest.events[i % manifest.events.length];
      send({ type: "event", event: e });
      if (i % 3 === 0) send({ type: "alert", event: e });
      if (i === steps / 2) send({ type: "fields", fields: w.fields });
      await page.clock.runFor(RUN_MS / steps);
      await page.waitForTimeout(50);
    }
    for (const b of w.buttons) {
      send({ type: "button", name: b });
      await page.clock.runFor(1000);
    }
    const metrics = Object.fromEntries((await cdp.send("Performance.getMetrics")).metrics.map((m) => [m.name, m.value]));
    const busy = metrics.TaskDuration ?? 0;
    if (busy > 10) fail(`it kept the main thread busy for ${busy.toFixed(1)} s over a minute`, w.path);
    else if (busy > 3) note(`it kept the main thread busy for ${busy.toFixed(1)} s over a minute`, w.path);
    if (metrics.JSHeapUsedSize > 256 * 1024 * 1024) fail(`it used ${(metrics.JSHeapUsedSize / 1048576).toFixed(0)} MB of memory`, w.path);
    for (const e of [...new Set(errors)].slice(0, 5)) note(`console error: ${e}`, w.path);
    if (!sockets.get(w.id)?.size) note("it never connected to Lightair's bridge", w.path);
    // the listing's pictures: each widget as it looks after a minute of events, a burst of
    // distinct ones (so lists and chat show more than a line) and an alert, kept transparent;
    // put together into the pictures after the run
    if (shots.length < MAX_SHOTS) {
      try {
        manifest.events.forEach((e, i) => send({ type: "event", event: { ...e, id: 1000 + i, native_id: `preview-${i}` } }));
        await page.clock.runFor(800);
        send({ type: "alert", event: manifest.events.find((e) => e.kind && e.kind.type === "paid") || manifest.events[0] });
        await page.clock.runFor(1500);
        await page.waitForTimeout(300);
        const png = await page.screenshot({ type: "png", omitBackground: true });
        shots.push({ name: (w.path.split("/").pop() || w.id).slice(0, 80), kind: w.kind || "custom", width: w.width, height: w.height, png: png.toString("base64") });
      } catch (e) {
        note(`couldn't take its picture: ${String(e.message || e).slice(0, 120)}`, w.path);
      }
    }
    await context.close();
  }
  if (shots.length) {
    try {
      previews.push(...(await compose(browser, shots)));
    } catch (e) {
      note(`couldn't put its pictures together: ${String(e.message || e).slice(0, 120)}`);
    }
  }
} finally {
  await browser.close();
  server.close();
}

for (const r of [...new Set(refused)]) fail(`it reached an address the package didn't declare: ${r}`);
if (!manifest.widgets.length) note("no widgets to run");
if (!results.length) results.push({ verdict: "pass", message: `${manifest.widgets.length} widget(s) ran for a minute without a problem`, file: null });
const seen = new Set();
const uniqueNetwork = network.filter((n) => { const k = `${n.host}:${n.port}:${n.allowed}`; return !seen.has(k) && seen.add(k); });
const out = {
  checks: [{ name: "widget-run", version: "1.1.0", results }],
  previews,
  observed: { network: uniqueNetwork, files: [], processes: [], sandbox_violations: [] },
};
writeFileSync(outFile, JSON.stringify(out, null, 1));
console.log(`widget run: ${manifest.widgets.length} widget(s), ${results.filter((r) => r.verdict === "fail").length} failure(s)`);

// The listing's pictures, from the widgets' own transparent shots: first a scene with every widget
// placed as on a stream (anything full-screen behind, an alert box in the middle, the tallest
// widget at the left, the rest along the right, the top and the bottom), then the first widgets
// one by one, cropped to what they draw. WebP, each under the catalog's 100 KB.
async function compose(browser, shots) {
  const ctx = await browser.newContext({ viewport: { width: 800, height: 600 } });
  const page = await ctx.newPage();
  const out = await page.evaluate(async (shots) => {
    const load = async (s) => { const i = new Image(); i.src = "data:image/png;base64," + s.png; await i.decode(); return i; };
    const imgs = await Promise.all(shots.map(load));
    const backdrop = (c, w, h) => {
      const g = c.createRadialGradient(w * 0.62, h * 0.38, 0, w * 0.5, h * 0.5, w * 0.75);
      g.addColorStop(0, "#3a4660"); g.addColorStop(0.55, "#1d2433"); g.addColorStop(1, "#11151d");
      c.fillStyle = g; c.fillRect(0, 0, w, h);
    };
    const webp = (canvas) => {
      for (const scale of [1, 0.8, 0.6, 0.45]) {
        const c = document.createElement("canvas");
        c.width = Math.round(canvas.width * scale); c.height = Math.round(canvas.height * scale);
        c.getContext("2d").drawImage(canvas, 0, 0, c.width, c.height);
        for (const q of [0.86, 0.72, 0.58]) {
          const b64 = c.toDataURL("image/webp", q).split(",")[1];
          if (b64.length * 0.75 < 95_000) return b64;
        }
      }
      return null;
    };
    // what a shot draws: its bounding box where it isn't transparent
    const bounds = (img) => {
      const c = document.createElement("canvas"); c.width = img.width; c.height = img.height;
      const x = c.getContext("2d"); x.drawImage(img, 0, 0);
      const d = x.getImageData(0, 0, img.width, img.height).data;
      let x0 = img.width, y0 = img.height, x1 = -1, y1 = -1;
      for (let y = 0; y < img.height; y += 2) for (let xx = 0; xx < img.width; xx += 2) {
        if (d[(y * img.width + xx) * 4 + 3] > 12) { if (xx < x0) x0 = xx; if (xx > x1) x1 = xx; if (y < y0) y0 = y; if (y > y1) y1 = y; }
      }
      return x1 < 0 ? null : { x: x0, y: y0, w: x1 - x0 + 2, h: y1 - y0 + 2 };
    };
    const results = [];

    // the scene, at 1920×1080
    const W = 1920, H = 1080, M = 40;
    const scene = document.createElement("canvas"); scene.width = W; scene.height = H;
    const c = scene.getContext("2d"); backdrop(c, W, H);
    const items = shots.map((s, i) => ({ s, img: imgs[i], b: bounds(imgs[i]) })).filter((it) => it.b);
    const full = items.filter((it) => it.s.width >= 1600 && it.s.height >= 900);
    for (const it of full) c.drawImage(it.img, 0, 0, W, H);
    const rest = items.filter((it) => !full.includes(it));
    const placed = [];
    const free = (r) => r.x >= M && r.y >= M && r.x + r.w <= W - M && r.y + r.h <= H - M &&
      placed.every((p) => r.x + r.w + 16 <= p.x || p.x + p.w + 16 <= r.x || r.y + r.h + 16 <= p.y || p.y + p.h + 16 <= r.y);
    const put = (it, x, y) => { const r = { x, y, w: it.b.w, h: it.b.h }; if (!free(r)) return false; placed.push(r); c.drawImage(it.img, it.b.x, it.b.y, it.b.w, it.b.h, x, y, it.b.w, it.b.h); return true; };
    const alert = rest.find((it) => it.s.kind === "alert-box");
    if (alert) put(alert, Math.round((W - alert.b.w) / 2), Math.round((H - alert.b.h) / 2));
    const others = rest.filter((it) => it !== alert).sort((a, b) => b.b.h - a.b.h);
    const tall = others.find((it) => it.b.h > it.b.w);
    if (tall) put(tall, M, H - M - tall.b.h);
    for (const it of others.filter((o) => o !== tall)) {
      const spots = [];
      for (let y = M; y + it.b.h <= H - M; y += 20) spots.push([W - M - it.b.w, y]);
      for (let x = M; x + it.b.w <= W - M; x += 20) spots.push([x, M], [x, H - M - it.b.h]);
      spots.sort((a, b) => Math.hypot(a[0] + it.b.w / 2 - W / 2, a[1] + it.b.h / 2 - H / 2) < Math.hypot(b[0] + it.b.w / 2 - W / 2, b[1] + it.b.h / 2 - H / 2) ? 1 : -1);
      for (const [x, y] of spots) if (put(it, x, y)) break;
    }
    const sceneShot = webp(scene);
    if (sceneShot) results.push({ name: "scene", webp_base64: sceneShot });

    // the first widgets one by one, cropped, on the same backdrop
    for (const it of rest.slice(0, 3)) {
      const pad = 48, w = Math.max(it.b.w + pad * 2, 640), h = Math.max(it.b.h + pad * 2, 400);
      const one = document.createElement("canvas"); one.width = w; one.height = h;
      const x = one.getContext("2d"); backdrop(x, w, h);
      x.drawImage(it.img, it.b.x, it.b.y, it.b.w, it.b.h, Math.round((w - it.b.w) / 2), Math.round((h - it.b.h) / 2), it.b.w, it.b.h);
      const b64 = webp(one);
      if (b64) results.push({ name: it.s.name, webp_base64: b64 });
    }
    return results;
  }, shots);
  await ctx.close();
  return out.slice(0, 4);
}
