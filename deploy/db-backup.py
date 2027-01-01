#!/usr/bin/env python3
"""Daily Flow Studio backup: public tables + auth users + storage index.
Reads SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY from .env beside this file.
Writes ~/flow-studio-backups/db-YYYYMMDD-HHMMSS.json.gz (0600), keeps 14."""
import gzip, json, os, sys, urllib.request, urllib.error
from datetime import datetime

APP = os.path.dirname(os.path.abspath(__file__))
env = {}
for line in open(os.path.join(APP, ".env")):
    if "=" in line and not line.startswith("#"):
        k, v = line.strip().split("=", 1)
        env[k] = v.strip('"')
URL = env["SUPABASE_URL"].rstrip("/")
KEY = env["SUPABASE_SERVICE_ROLE_KEY"]
TABLES = ["app_settings","model_prices","plans","payment_methods","payment_orders",
  "premium_prices","provider_key_settings","editor_llm_settings",
  "audio_provider_settings","muse2api_settings","editor_harness_limits",
  "wallets","credit_ledger","jobs","saved_prompts","subscriptions","user_roles",
  "sandboxes","sandbox_leases","video_inputs","admin_audit_log","editor_projects",
  "user_profiles","redeem_codes","redeem_code_redemptions","redeem_attempts"]
# provider_credentials is intentionally excluded: the table denies the service key
# (HTTP 403) and its secrets are managed through Supabase Vault instead.

def get(path, extra_headers=None):
    headers = {"apikey": KEY, "Accept": "application/json"}
    headers.update(extra_headers or {})
    req = urllib.request.Request(URL + path, headers=headers)
    if not KEY.startswith("sb_"):
        req.add_header("Authorization", "Bearer " + KEY)
    with urllib.request.urlopen(req, timeout=60) as r:
        return json.load(r)

def get_table(table):
    rows = []
    start = 0
    while True:
        try:
            page = get(
                f"/rest/v1/{table}?select=*",
                {"Range": f"{start}-{start + 999}", "Range-Unit": "items"},
            )
        except urllib.error.HTTPError as e:
            if e.code == 416:
                break
            raise
        if not isinstance(page, list):
            raise ValueError("PostgREST returned a non-list page")
        rows.extend(page)
        if len(page) < 1000:
            break
        start += 1000
    return rows

data = {"taken_at": datetime.now().isoformat(), "tables": {}}
for t in TABLES:
    try:
        data["tables"][t] = get_table(t)
    except Exception as e:
        data["tables"][t] = {"error": str(e)[:200]}
try:
    users = []
    page_number = 1
    while True:
        page = get(f"/auth/v1/admin/users?page={page_number}&per_page=1000")
        page_users = page.get("users", [])
        if not isinstance(page_users, list):
            raise ValueError("Auth admin returned a non-list user page")
        users.extend(page_users)
        if len(page_users) < 1000:
            break
        page_number += 1
    # Keep identity fields only, never password hashes or tokens.
    data["auth_users"] = [{k: u.get(k) for k in
        ("id","email","email_confirmed_at","created_at","last_sign_in_at","user_metadata")} for u in users]
except Exception as e:
    data["auth_users"] = {"error": str(e)[:200]}
try:
    data["storage_buckets"] = get("/storage/v1/bucket")
except Exception as e:
    data["storage_buckets"] = {"error": str(e)[:200]}

out_dir = os.path.expanduser("~/flow-studio-backups")
os.makedirs(out_dir, exist_ok=True)
name = "db-" + datetime.now().strftime("%Y%m%d-%H%M%S") + ".json.gz"
path = os.path.join(out_dir, name)
with gzip.open(path, "wt") as f:
    json.dump(data, f)
os.chmod(path, 0o600)
backups = sorted(f for f in os.listdir(out_dir) if f.startswith("db-") and f.endswith(".json.gz"))
for old in backups[:-14]:
    os.remove(os.path.join(out_dir, old))
counts = {t: len(v) if isinstance(v, list) else "ERR" for t, v in data["tables"].items()}
print(name, os.path.getsize(path), counts, "users", len(data.get("auth_users", [])))
