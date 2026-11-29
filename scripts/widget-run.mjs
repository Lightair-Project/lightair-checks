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
    ws.send(JSON.stringify({ type: "load", fields: w?.fields || {}, session: {}, storage: {}, recents: manifest.events.slice(0, 3), data: {} }));
  });
});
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
const MAX_PREVIEWS = 4;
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
    // the listing's pictures: the first widgets as they look after a minute of events and an
    // alert, over a neutral backdrop (widgets are transparent), as WebP
    if (previews.length < MAX_PREVIEWS) {
      try {
        // a short burst of distinct events first, so lists and chat show more than one line
        manifest.events.forEach((e, i) => send({ type: "event", event: { ...e, id: 1000 + i, native_id: `preview-${i}` } }));
        await page.clock.runFor(800);
        send({ type: "alert", event: manifest.events.find((e) => e.kind && e.kind.type === "paid") || manifest.events[0] });
        await page.clock.runFor(1500);
        await page.waitForTimeout(300);
        await page.addStyleTag({ content: "html{background:#24272d !important}" });
        const png = await page.screenshot({ type: "png" });
        const webp = await page.evaluate(async (b64) => {
          const img = new Image();
          img.src = "data:image/png;base64," + b64;
          await img.decode();
          // the catalog keeps pictures under 100 KB: lower the quality, then the size, to fit
          for (const scale of [1, 0.75, 0.5]) {
            const c = document.createElement("canvas");
            c.width = Math.round(img.width * scale); c.height = Math.round(img.height * scale);
            c.getContext("2d").drawImage(img, 0, 0, c.width, c.height);
            for (const q of [0.86, 0.72, 0.58]) {
              const b64 = c.toDataURL("image/webp", q).split(",")[1];
              if (b64.length * 0.75 < 95_000) return b64;
            }
          }
          return null;
        }, png.toString("base64"));
        if (webp) previews.push({ name: (w.path.split("/").pop() || w.id).slice(0, 80), webp_base64: webp });
      } catch (e) {
        note(`couldn't take its picture: ${String(e.message || e).slice(0, 120)}`, w.path);
      }
    }
    await context.close();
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
