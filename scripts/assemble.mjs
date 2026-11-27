// Merges the checker's outputs and the scanners' into one result for a runner:
// out/<runner>.json, in the report payload's shape (catalog formats §8, §10). No network.

import { existsSync, readFileSync, readdirSync, writeFileSync } from "node:fs";

const runner = process.argv[2];
const out = { runner, checks: [], observed: { network: [], files: [], processes: [], sandbox_violations: [] }, previews: [], code: [], files: [] };
const CODE_MAX = 512 * 1024;
let codeSize = 0;

for (const name of readdirSync("out").filter((n) => /^(static|run|widget|helper)-\d+\.json$/.test(n)).sort()) {
  const o = JSON.parse(readFileSync(`out/${name}`, "utf8"));
  out.checks.push(...(o.checks ?? []));
  for (const k of Object.keys(out.observed)) out.observed[k].push(...(o.observed?.[k] ?? []));
  out.previews.push(...(o.previews ?? []));
  for (const c of o.code ?? []) {
    if (codeSize + c.text.length > CODE_MAX) break;
    codeSize += c.text.length;
    out.code.push(c);
  }
  out.files.push(...(o.files ?? []));
}
out.previews = out.previews.slice(0, 4);

const scanner = (name, file, parse) => {
  if (!existsSync(file)) return;
  const hits = parse(readFileSync(file, "utf8"));
  out.checks.push({
    name,
    version: "1",
    results: hits.length ? hits.map((h) => ({ verdict: "fail", message: h.message, file: h.file })) : [{ verdict: "pass", message: `${name}: nothing found.`, file: null }],
  });
};
scanner("clamav", "out/clamav.txt", (t) =>
  t.split("\n").filter((l) => l.endsWith(" FOUND")).map((l) => {
    const [file, sig] = l.replace(/ FOUND$/, "").split(": ");
    return { file: file.replace(/^(pkgs|extracted\/\d+)\//, ""), message: `Malware signature ${sig}.` };
  }),
);
scanner("yara", "out/yara.txt", (t) =>
  t.split("\n").filter(Boolean).map((l) => {
    const [rule, ...file] = l.split(" ");
    return { file: file.join(" ").replace(/^extracted\/\d+\//, ""), message: `Matches the known-bad pattern ${rule}.` };
  }),
);

writeFileSync(`out/${runner}.json`, JSON.stringify(out));
console.log(`${runner}: ${out.checks.length} check(s), ${out.files.length} file(s).`);
