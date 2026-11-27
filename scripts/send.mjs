// The report job: reads each runner's result (untrusted data from jobs that ran package code),
// adds the malware-database lookups (these need a key, so they run here, not next to package
// code), and sends one report per runner to the catalog with this job's GitHub OIDC token.

import { existsSync, readFileSync, statSync } from "node:fs";

const { ID, VERSION, RUNNERS, NONCES, CALLBACK, AUDIENCE, ABUSECH_AUTH_KEY } = process.env;
const nonces = JSON.parse(NONCES || "{}");
const MAX = 8 * 1024 * 1024;

if (!CALLBACK.startsWith(`${AUDIENCE}/`)) throw new Error("The callback isn't the catalog's: no report is sent.");

async function abusech(endpoint, form) {
  if (!ABUSECH_AUTH_KEY) return null;
  const r = await fetch(endpoint, { method: "POST", headers: { "Auth-Key": ABUSECH_AUTH_KEY }, body: new URLSearchParams(form) });
  return r.ok ? r.json() : null;
}

async function token() {
  const url = `${process.env.ACTIONS_ID_TOKEN_REQUEST_URL}&audience=${encodeURIComponent(AUDIENCE)}`;
  const r = await fetch(url, { headers: { authorization: `bearer ${process.env.ACTIONS_ID_TOKEN_REQUEST_TOKEN}` } });
  if (!r.ok) throw new Error(`No OIDC token: ${r.status}`);
  return (await r.json()).value;
}

function pick(o) {
  // Only the fields a report has; anything else a tampered result might carry is dropped.
  return {
    checks: Array.isArray(o.checks) ? o.checks : [],
    observed: o.observed && typeof o.observed === "object" ? o.observed : {},
    previews: Array.isArray(o.previews) ? o.previews.slice(0, 4) : [],
    code: Array.isArray(o.code) ? o.code : [],
    files: Array.isArray(o.files) ? o.files : [],
  };
}

for (const runner of RUNNERS.split(",").map((s) => s.trim()).filter(Boolean)) {
  const file = `results/${runner}.json`;
  let result;
  if (existsSync(file) && statSync(file).size <= MAX) {
    try {
      result = pick(JSON.parse(readFileSync(file, "utf8")));
    } catch {
      result = null;
    }
  }
  if (!result) {
    result = pick({ checks: [{ name: "runner", version: "1", results: [{ verdict: "fail", message: `The ${runner} checks couldn't run or wrote no result.`, file: null }] }] });
  }

  const lookups = [];
  if (!ABUSECH_AUTH_KEY) {
    lookups.push({ verdict: "note", message: "Malware database lookups were skipped (no key set).", file: null });
  } else {
    for (const f of result.files) {
      const r = await abusech("https://mb-api.abuse.ch/api/v1/", { query: "get_info", hash: f.archive_sha256 ?? "" });
      if (r?.query_status === "ok") lookups.push({ verdict: "fail", message: `${f.platform}'s file is known malware (MalwareBazaar).`, file: null });
    }
    const hosts = new Set((result.observed.network ?? []).map((n) => n.host).filter(Boolean));
    for (const c of result.code) for (const m of c.text.matchAll(/https?:\/\/([a-z0-9.-]+)/gi)) hosts.add(m[1].toLowerCase());
    for (const host of [...hosts].slice(0, 50)) {
      const r = await abusech("https://urlhaus-api.abuse.ch/v1/host/", { host });
      if (r?.query_status === "ok") lookups.push({ verdict: "fail", message: `It refers to ${host}, a known malware host (URLhaus).`, file: null });
    }
    if (!lookups.length) lookups.push({ verdict: "pass", message: "Not in the malware databases.", file: null });
  }
  result.checks.push({ name: "reputation", version: "1", results: lookups });

  const payload = { format: 1, id: ID, version: VERSION, runner, nonce: nonces[runner] ?? "", ...result };
  const envelope = { type: "report", payload: Buffer.from(JSON.stringify(payload)).toString("base64"), signatures: [] };
  const r = await fetch(CALLBACK, {
    method: "POST",
    headers: { authorization: `Bearer ${await token()}`, "content-type": "application/json" },
    body: JSON.stringify(envelope),
  });
  console.log(`${runner}: ${r.status} ${await r.text()}`);
  if (!r.ok && r.status !== 409) process.exitCode = 1;
}
