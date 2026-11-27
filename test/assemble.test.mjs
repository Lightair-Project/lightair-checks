// The runner's result the catalog decides on: every checker output merged, and a scanner hit
// failing the package with the file it was found in.

import { strict as assert } from "node:assert";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

const script = new URL("../scripts/assemble.mjs", import.meta.url).pathname;

function assemble(files) {
  const dir = mkdtempSync(join(tmpdir(), "assemble-"));
  mkdirSync(join(dir, "out"));
  for (const [name, text] of Object.entries(files)) writeFileSync(join(dir, "out", name), text);
  execFileSync(process.execPath, [script, "linux"], { cwd: dir, stdio: "ignore" });
  return JSON.parse(readFileSync(join(dir, "out", "linux.json"), "utf8"));
}

const check = (name, verdict) => ({ name, version: "1.0.0", results: [{ verdict, message: name, file: null }] });

test("a malware signature found by the scanner fails the package, naming the file", () => {
  const r = assemble({
    "static-0.json": JSON.stringify({ checks: [check("files", "pass")] }),
    "clamav.txt": "extracted/0/widgets/w/main.js: Js.Trojan.Miner FOUND\npkgs/neon.airpkg: OK\n",
  });
  const c = r.checks.find((c) => c.name === "clamav");
  assert.deepEqual(c.results.map((x) => [x.verdict, x.file]), [["fail", "widgets/w/main.js"]]);
});

test("every checker's checks and observations are merged into one result", () => {
  const r = assemble({
    "static-0.json": JSON.stringify({ checks: [check("files", "pass")] }),
    "run-0.json": JSON.stringify({ checks: [check("run", "note")], observed: { network: [{ host: "x.example", port: 443, allowed: false }] } }),
    "widget-0.json": JSON.stringify({ checks: [check("widget-run", "fail")] }),
  });
  assert.deepEqual(r.checks.map((c) => c.name).sort(), ["files", "run", "widget-run"]);
  assert.equal(r.observed.network[0].host, "x.example");
});

test("no more than four previews reach the catalog", () => {
  const previews = Array.from({ length: 7 }, (_, i) => ({ name: `p${i}`, webp_base64: "AA==" }));
  const r = assemble({ "run-0.json": JSON.stringify({ checks: [], previews }) });
  assert.equal(r.previews.length, 4);
});
