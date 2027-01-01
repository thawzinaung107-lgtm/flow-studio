#!/usr/bin/env node
// Read-only readiness check for the three external systems Flow Studio depends on:
// GitHub (repo, Actions variables, latest run), Supabase (project, SQL, public auth
// endpoint) and the cPanel host (SSH, app directory, server .env, local health).
//
// Credentials come from the environment only and are never printed. Missing values are
// reported as "skip" so the script is safe to run before anything is configured.
//
//   GITHUB_TOKEN               PAT or fine-grained token with repo + Actions read
//   SUPABASE_ACCESS_TOKEN      Supabase personal access token (sbp_...)
//   SUPABASE_PROJECT_REF       defaults to the ref inside SUPABASE_URL
//   SUPABASE_URL               https://<ref>.supabase.co
//   SUPABASE_PUBLISHABLE_KEY   sb_publishable_... (public, safe to read)
//   CPANEL_HOST, CPANEL_PORT, CPANEL_USER, CPANEL_SSH_KEY_PATH
//   CPANEL_SSH_KEY             alternative: key body in the variable (stored in a 0600 temp file)
//   GITHUB_REPO                defaults to thawzinaung107-lgtm/flow-studio

import { spawnSync } from "node:child_process";
import { mkdtempSync, writeFileSync, rmSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const repoSlug = process.env.GITHUB_REPO || "thawzinaung107-lgtm/flow-studio";
const [owner, repo] = repoSlug.split("/");

const results = [];
const record = (system, name, state, detail) => results.push({ system, name, state, detail });

function env(name) {
  const v = process.env[name];
  return v && v.trim() ? v.trim() : undefined;
}

async function request(url, init = {}, timeoutMs = 20000) {
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), timeoutMs);
  try {
    const res = await fetch(url, { ...init, signal: ac.signal });
    const text = await res.text();
    let json;
    try {
      json = text ? JSON.parse(text) : undefined;
    } catch {
      json = undefined;
    }
    return { status: res.status, ok: res.ok, json, text };
  } finally {
    clearTimeout(timer);
  }
}

// ---------------------------------------------------------------- GitHub
async function checkGitHub() {
  const token = env("GITHUB_TOKEN") || env("GH_TOKEN");
  if (!token) {
    record("github", "token", "skip", "GITHUB_TOKEN is not set");
    return;
  }
  const headers = {
    Authorization: `Bearer ${token}`,
    Accept: "application/vnd.github+json",
    "X-GitHub-Api-Version": "2022-11-28",
    "User-Agent": "flow-studio-connection-check",
  };
  const api = "https://api.github.com";

  try {
    const me = await request(`${api}/user`, { headers });
    if (!me.ok) {
      record("github", "auth", "fail", `GET /user -> HTTP ${me.status}`);
      return;
    }
    record("github", "auth", "ok", `authenticated as ${me.json?.login}`);

    const r = await request(`${api}/repos/${owner}/${repo}`, { headers });
    if (!r.ok) {
      record("github", "repo", "fail", `GET repo -> HTTP ${r.status}`);
      return;
    }
    const canPush = Boolean(r.json?.permissions?.push);
    record(
      "github",
      "repo",
      canPush ? "ok" : "fail",
      `${owner}/${repo} default=${r.json?.default_branch} push=${canPush}`,
    );

    const vars = await request(`${api}/repos/${owner}/${repo}/actions/variables?per_page=100`, {
      headers,
    });
    if (vars.ok) {
      const names = new Set((vars.json?.variables ?? []).map((v) => v.name));
      const required = ["SUPABASE_URL", "SUPABASE_PUBLISHABLE_KEY", "SUPABASE_PROJECT_ID"];
      const missing = required.filter((n) => !names.has(n));
      record(
        "github",
        "actions-variables",
        missing.length === 0 ? "ok" : "fail",
        missing.length === 0 ? `present: ${required.join(", ")}` : `missing: ${missing.join(", ")}`,
      );
      const urlVar = (vars.json?.variables ?? []).find((v) => v.name === "SUPABASE_URL")?.value;
      const refVar = (vars.json?.variables ?? []).find(
        (v) => v.name === "SUPABASE_PROJECT_ID",
      )?.value;
      const ref = projectRef();
      if (ref && refVar && refVar !== ref) {
        record("github", "actions-variables-match", "fail", `variable ref ${refVar} != ${ref}`);
      } else if (ref && urlVar && !urlVar.includes(ref)) {
        record(
          "github",
          "actions-variables-match",
          "fail",
          "SUPABASE_URL does not contain project ref",
        );
      } else if (ref && refVar) {
        record("github", "actions-variables-match", "ok", `ref ${refVar}`);
      }
    } else {
      record(
        "github",
        "actions-variables",
        "skip",
        `HTTP ${vars.status} (token needs Actions variables: read)`,
      );
    }

    const runs = await request(`${api}/repos/${owner}/${repo}/actions/runs?per_page=1`, {
      headers,
    });
    if (runs.ok) {
      const run = runs.json?.workflow_runs?.[0];
      if (!run) {
        record("github", "latest-run", "skip", "no workflow runs yet");
      } else {
        const fresh = run.status === "completed" && run.conclusion === "success";
        record(
          "github",
          "latest-run",
          fresh ? "ok" : "warn",
          `#${run.run_number} ${run.name} ${run.status}/${run.conclusion} sha=${String(run.head_sha).slice(0, 7)}`,
        );
      }
    } else {
      record("github", "latest-run", "skip", `HTTP ${runs.status} (token needs Actions: read)`);
    }
  } catch (err) {
    record("github", "network", "fail", String(err?.message ?? err));
  }
}

// -------------------------------------------------------------- Supabase
function projectRef() {
  const explicit = env("SUPABASE_PROJECT_REF");
  if (explicit) return explicit;
  const url = env("SUPABASE_URL");
  const m = url && url.match(/^https:\/\/([a-z0-9]+)\.supabase\.co\/?$/i);
  return m ? m[1] : undefined;
}

async function checkSupabase() {
  const ref = projectRef();
  const pat = env("SUPABASE_ACCESS_TOKEN");
  const url = env("SUPABASE_URL") || (ref ? `https://${ref}.supabase.co` : undefined);
  const anon = env("SUPABASE_PUBLISHABLE_KEY");

  if (!ref) {
    record("supabase", "project-ref", "skip", "SUPABASE_PROJECT_REF / SUPABASE_URL not set");
  } else {
    record("supabase", "project-ref", "ok", ref);
  }

  if (url && anon) {
    try {
      const h = await request(`${url}/auth/v1/settings`, { headers: { apikey: anon } });
      if (h.ok) {
        const providers = Object.entries(h.json?.external ?? {})
          .filter(([, on]) => on)
          .map(([k]) => k);
        record(
          "supabase",
          "public-auth",
          "ok",
          `HTTP 200, providers: ${providers.join(", ") || "none"}`,
        );
      } else {
        record("supabase", "public-auth", "fail", `HTTP ${h.status}`);
      }
    } catch (err) {
      record("supabase", "public-auth", "fail", String(err?.message ?? err));
    }
  } else {
    record("supabase", "public-auth", "skip", "SUPABASE_URL or SUPABASE_PUBLISHABLE_KEY not set");
  }

  const secret = env("SUPABASE_SERVICE_ROLE_KEY");
  if (url && secret) {
    try {
      const s = await request(`${url}/auth/v1/admin/users?per_page=1`, {
        headers: { apikey: secret, Authorization: `Bearer ${secret}` },
      });
      record(
        "supabase",
        "service-key",
        s.ok ? "ok" : "fail",
        s.ok ? `HTTP 200, admin API accepted the key` : `HTTP ${s.status}`,
      );
    } catch (err) {
      record("supabase", "service-key", "fail", String(err?.message ?? err));
    }
  } else {
    record("supabase", "service-key", "skip", "SUPABASE_SERVICE_ROLE_KEY is not set");
  }

  if (!pat) {
    record("supabase", "management-api", "skip", "SUPABASE_ACCESS_TOKEN is not set");
  } else if (!ref) {
    record("supabase", "management-api", "skip", "project ref unknown");
  } else {
    const headers = { Authorization: `Bearer ${pat}`, "Content-Type": "application/json" };
    try {
      const p = await request(`https://api.supabase.com/v1/projects/${ref}`, { headers });
      if (!p.ok) {
        record("supabase", "management-api", "fail", `GET project -> HTTP ${p.status}`);
        return;
      }
      record(
        "supabase",
        "management-api",
        "ok",
        `project "${p.json?.name}" region=${p.json?.region} status=${p.json?.status}`,
      );
      const q = await request(`https://api.supabase.com/v1/projects/${ref}/database/query`, {
        method: "POST",
        headers,
        body: JSON.stringify({ query: "select now() as server_time, current_user as role" }),
      });
      if (q.ok) {
        const row = Array.isArray(q.json) ? q.json[0] : undefined;
        record("supabase", "sql", "ok", `query ok role=${row?.role ?? "?"}`);
      } else {
        record(
          "supabase",
          "sql",
          "fail",
          `query -> HTTP ${q.status} ${String(q.text).slice(0, 120)}`,
        );
      }
    } catch (err) {
      record("supabase", "network", "fail", String(err?.message ?? err));
    }
  }
}

// ---------------------------------------------------------------- cPanel
const REMOTE_PROBE = `
d="$HOME/flow-studio"
echo "host=$(hostname 2>/dev/null)"
if [ -d "$d" ]; then echo "appdir=yes"; else echo "appdir=no"; fi
if [ -f "$d/.env" ]; then echo "env=yes"; echo "env_mode=$(stat -c %a "$d/.env" 2>/dev/null)"; else echo "env=no"; fi
if [ -f "$d/.output/server/index.mjs" ]; then echo "build=yes"; else echo "build=no"; fi
node_bin="$(ls -d /opt/alt/alt-nodejs*/root/usr/bin/node 2>/dev/null | sort -V | tail -1)"
echo "node=\${node_bin:-none}"
code=$(curl -s -m 8 -o /dev/null -w '%{http_code}' http://127.0.0.1:34570/auth 2>/dev/null)
echo "local_auth=$code"
echo "disk_free_mb=$(df -Pm "$d" 2>/dev/null | awk 'NR==2{print $4}')"
echo "disk_used_pct=$(df -Pm "$d" 2>/dev/null | awk 'NR==2{print $5}')"
echo "worker_crons=$(crontab -l 2>/dev/null | grep -c 'worker-tick.sh')"
worker_mode=$(sed -n 's/^FLOW_STUDIO_WORKER=//p' "$d/.env" 2>/dev/null | tr -d '"\\047 ' | tail -1)
echo "worker_mode=\${worker_mode:-internal}"
keys=$(sed -n 's/^\\([A-Za-z_][A-Za-z0-9_]*\\)=.*/\\1/p' "$d/.env" 2>/dev/null | sort -u | tr '\\n' ',')
echo "env_keys=$keys"
`;

function parseProbe(out) {
  const map = {};
  for (const line of out.split(/\r?\n/)) {
    const i = line.indexOf("=");
    if (i > 0) map[line.slice(0, i)] = line.slice(i + 1);
  }
  return map;
}

async function checkCPanel() {
  const host = env("CPANEL_HOST");
  const user = env("CPANEL_USER");
  const port = env("CPANEL_PORT") || "22";
  let keyPath = env("CPANEL_SSH_KEY_PATH");
  const keyBody = env("CPANEL_SSH_KEY");

  if (!host || !user) {
    record("cpanel", "ssh", "skip", "CPANEL_HOST / CPANEL_USER not set");
    return;
  }

  let tempDir;
  if (!keyPath && keyBody) {
    tempDir = mkdtempSync(join(tmpdir(), "fs-ssh-"));
    keyPath = join(tempDir, "id_deploy");
    writeFileSync(keyPath, keyBody.endsWith("\n") ? keyBody : `${keyBody}\n`, { mode: 0o600 });
  }
  if (!keyPath || !existsSync(keyPath)) {
    record("cpanel", "ssh", "skip", "CPANEL_SSH_KEY_PATH or CPANEL_SSH_KEY not provided");
    if (tempDir) rmSync(tempDir, { recursive: true, force: true });
    return;
  }

  try {
    const sshArgs = [
      "-i",
      keyPath,
      "-p",
      port,
      "-o",
      "BatchMode=yes",
      "-o",
      "ConnectTimeout=15",
      "-o",
      "StrictHostKeyChecking=accept-new",
      `${user}@${host}`,
      "bash -s",
    ];
    const run = spawnSync("ssh", sshArgs, {
      input: REMOTE_PROBE,
      encoding: "utf8",
      timeout: 60000,
    });
    if (run.error) {
      record("cpanel", "ssh", "fail", String(run.error.message ?? run.error));
      return;
    }
    if (run.status !== 0 && !run.stdout) {
      record(
        "cpanel",
        "ssh",
        "fail",
        `exit ${run.status}: ${String(run.stderr).trim().slice(0, 160)}`,
      );
      return;
    }
    const p = parseProbe(run.stdout || "");
    record("cpanel", "ssh", "ok", `connected host=${p.host ?? "?"}`);

    record(
      "cpanel",
      "app-dir",
      p.appdir === "yes" && p.build === "yes" ? "ok" : "fail",
      `~/flow-studio appdir=${p.appdir} build=${p.build}`,
    );
    const modeOk = p.env === "yes" && p.env_mode === "600";
    record(
      "cpanel",
      "server-env",
      modeOk ? "ok" : "fail",
      p.env === "yes" ? `present mode=${p.env_mode ?? "?"}` : "missing",
    );

    if (p.env_keys) {
      const keys = new Set(p.env_keys.split(",").filter(Boolean));
      const need = [
        "SUPABASE_URL",
        "SUPABASE_PUBLISHABLE_KEY",
        "SUPABASE_SERVICE_ROLE_KEY",
        "LOVABLE_CRON_SECRET",
      ];
      const missing = need.filter((k) => !keys.has(k));
      record(
        "cpanel",
        "runtime-keys",
        missing.length === 0 ? "ok" : "fail",
        missing.length === 0 ? `${keys.size} keys configured` : `missing: ${missing.join(", ")}`,
      );
    }

    record("cpanel", "node", p.node && p.node !== "none" ? "ok" : "warn", p.node ?? "unknown");
    record(
      "cpanel",
      "local-auth",
      p.local_auth === "200" ? "ok" : "fail",
      `http://127.0.0.1:34570/auth -> ${p.local_auth ?? "?"}`,
    );
    const workerMode = (p.worker_mode || "internal").trim() || "internal";
    const cronCount = Number(p.worker_crons || 0);
    if (workerMode === "external") {
      record(
        "cpanel",
        "worker",
        cronCount > 0 ? "ok" : "fail",
        `external scheduler, worker-tick cron entries: ${cronCount}`,
      );
    } else {
      record("cpanel", "worker", "ok", `in-process (FLOW_STUDIO_WORKER=${workerMode})`);
    }
    const free = Number(p.disk_free_mb);
    record(
      "cpanel",
      "disk",
      Number.isFinite(free) && free > 500 ? "ok" : "warn",
      `free=${p.disk_free_mb ?? "?"}MB used=${p.disk_used_pct ?? "?"}`,
    );
  } catch (err) {
    record("cpanel", "ssh", "fail", String(err?.message ?? err));
  } finally {
    if (tempDir) rmSync(tempDir, { recursive: true, force: true });
  }
}

// ------------------------------------------------------------------ main
const label = { ok: "ok  ", warn: "warn", fail: "FAIL", skip: "skip" };

await Promise.all([checkGitHub(), checkSupabase(), checkCPanel()]);

const order = { github: 0, supabase: 1, cpanel: 2 };
results.sort((a, b) => order[a.system] - order[b.system]);

let failed = 0;
let skipped = 0;
for (const r of results) {
  if (r.state === "fail") failed += 1;
  if (r.state === "skip") skipped += 1;
  console.log(`[${label[r.state]}] ${r.system.padEnd(8)} ${r.name.padEnd(24)} ${r.detail ?? ""}`);
}
console.log(`\n${results.length - failed - skipped} ok, ${skipped} skipped, ${failed} failed`);
process.exit(failed > 0 || skipped > 0 ? 1 : 0);
