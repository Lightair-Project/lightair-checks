// Downloads a version's package files (the FILES input) into pkgs/, refusing anything that isn't
// what the release lists. Writes pkgs/list.tsv: path, url, platform. `node download.mjs macos`
// takes only macOS's files (and "any"); windows likewise.

import { createWriteStream, mkdirSync, writeFileSync } from "node:fs";
import { basename } from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";

const only = process.argv[2];
const anyHost = process.env.ANY_HOST === "true";
const files = JSON.parse(process.env.FILES ?? "[]");
const MAX = 2 * 1024 ** 3;

mkdirSync("pkgs", { recursive: true });
const rows = [];
for (const [i, f] of files.entries()) {
  if (only && !(f.platform === "any" || f.platform.startsWith(only))) continue;
  const url = new URL(f.url);
  if (url.protocol !== "https:") throw new Error(`${f.url} isn't HTTPS.`);
  if (!anyHost && url.hostname !== "github.com") throw new Error(`${f.url} isn't a GitHub Release file.`);
  if (!(f.size > 0 && f.size <= MAX)) throw new Error(`${f.url} has an impossible size.`);
  const r = await fetch(url, { redirect: "follow" });
  if (!r.ok || !r.body) throw new Error(`${f.url}: ${r.status}`);
  const name = basename(url.pathname).replace(/[^A-Za-z0-9._-]/g, "_");
  const path = `pkgs/${i + 1}-${name}`;
  let size = 0;
  const counted = Readable.fromWeb(r.body).on("data", (c) => {
    size += c.length;
    if (size > f.size) counted.destroy(new Error(`${f.url} is larger than the release says.`));
  });
  await pipeline(counted, createWriteStream(path));
  if (size !== f.size) throw new Error(`${f.url} is ${size} bytes, not ${f.size}.`);
  rows.push([path, f.url, f.platform].join("\t"));
}
writeFileSync("pkgs/list.tsv", rows.length ? `${rows.join("\n")}\n` : "");
console.log(`Downloaded ${rows.length} file(s).`);
