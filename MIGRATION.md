# Flow Studio — Lovable → cPanel migration (started 2026-12-20)

Source: Lovable project "Flow Studio" 23d50453-bf60-4025-afb8-a1e641303fbc
(Garima's workspace, user is admin/owner), latest commit 01283009.
Code extracted in full via Lovable get_diff against the empty tree:
170 files, line counts verified against the files-changed index.
Gallery images (6) downloaded from the Lovable asset CDN into public/gallery/
and src/lib/examples.ts repointed to /gallery/*.jpg; favicon.svg recreated
from the FlowMark component (diff carries no image bytes).

Verified locally 2026-12-20: bun install, 150/150 vitest tests pass,
NITRO_PRESET=node-server build OK (.output 5.2 MB), /auth + gallery + favicon
200, home SSR 500 without SUPABASE_SERVICE_ROLE_KEY (expected: server
functions need the service-role client).

Live state at extraction (Lovable Cloud / Supabase): 1 auth user (admin),
0 jobs, 0 wallets/ledger, 1 pending test payment order, 3 storage objects
(2 smoke-test media ~10 MB, 1 sample proof), switches ON (commercial,
image, video, TopAPI video), payments test mode. TopAPI key lives in
Lovable Secrets (TOPAPI_API_KEY, write-only); dashboard Vault key on hold.

## Decision pending (user, 2026-12-20)
A) cPanel frontend + keep Lovable Cloud backend — needs the service-role
   key out of Lovable Cloud (may be write-only) and keeps Lovable cost.
B) cPanel frontend + own Supabase project (recommended) — run
   drizzle/migrations 0000-0007, recreate admin + user_roles row, copy
   3 storage objects, set env; free tier pauses after ~1 week inactive,
   Pro is $25/mo. Needs the user's Supabase account.
C) Full cPanel rewrite (Postgres 13 + own auth/storage) — cheapest
   monthly, biggest work/risk (19 RPCs, RLS, signed URLs, auth).

## Deploy pattern (any route)
Subdomain flow.aitoolsbydavid.xyz (to confirm) with .htaccess proxy to
127.0.0.1:34570, app root ~/flow-studio (deploy/app.js + .output + .env
0600), Node 22/24 from /opt/alt, watchdog cron ensure-running, worker
cron POST /api/public/worker/tick with own secret (LOVABLE_CRON_SECRET
env name kept or renamed in code), AutoSSL for the subdomain.
Env needed: SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY,
SUPABASE_SERVICE_ROLE_KEY, VITE_SUPABASE_URL, VITE_SUPABASE_PUBLISHABLE_KEY
(build-time), TOPAPI_API_KEY (user re-enters, never in chat),
LOVABLE_CRON_SECRET (generate new), optional FLOW2API_URL_<KEY>/KEY_<KEY>.

## Update 2026-12-20 evening — B route executed
User created Supabase account + project "Flow" (ref siicgyzsgnpcpqxinxxs,
eu-west-2, free plan) and supplied a PAT via Secure Vault (custom.supabase
connector). Migrations 0000-0007 ran via Management API query endpoint,
3 private buckets created, switches set ON as in Lovable, prices/plans
match seed export, auth site_url/redirects set to flow.aitoolsbydavid.xyz.
Deployed to cPanel ~/flow-studio (Node, 127.0.0.1:34570, subdomain proxy,
watchdog + worker cron every minute); server .env 0600 written by script
(secret key never printed), TOPAPI_API_KEY line left empty for the user.
Verified: public https home/auth 200, worker tick 401 without secret and
ok with it. Remaining: user signs up admin account (then grant user_roles
admin + copy Bagan smoke files), user fills TOPAPI_API_KEY in server .env,
then restart + generation test. Lovable copy untouched as fallback.
Generation test PASSED 2026-12-20 23:03 Yangon: operator grant 100 live
credits (ledger), user submitted ChatGPT Image Medium (8 credits) in the
app, job succeeded, settle once, balance 92, 3.3 MB PNG in private media
bucket. End-to-end migration verified.
R2 media storage LIVE 2026-12-21: user created bucket flow-studio-media +
scoped token, filled R2 lines in server .env himself. Verified PUT/GET/LIST/
DELETE from cPanel; existing library image copied Supabase -> R2 byte-identical
(3,343,330 bytes, sha256 match). App restarted with R2 env; Supabase media
bucket kept as fallback copy. Daily DB backup live since 2026-12-20.
Auth brand email LIVE 2026-12-22: cPanel SMTP blocked from Supabase, moved to
Resend (domain verified, DKIM/SPF DNS in cPanel zone), Supabase SMTP
smtp.resend.com:587 user resend, sender Flow Studio <noreply@aitoolsbydavid.xyz>,
branded templates installed. Recovery test mail returned 200.
Register collects phone (metadata, +95 normalised, no verification).

Singapore migration 2026-12-27: new Supabase project Flow SG
(fsbxnqmgdznhyhyphmvr, ap-southeast-1). Schema from repo migrations/operations
plus live-only constraints/functions copied from London (editor/JPI drift).
Data, auth users/identities, storage buckets/objects copied; counts verified
equal (7 users, 95 jobs, 192 ledger, 2578 credits). Google OAuth + Resend
SMTP secrets re-entered by owner; templates copied. Server .env (backup
.env.bak-london) and GitHub vars switched; deploy run 52004176493 success;
worker tick ok; recovery mail 200. London project kept as fallback - do not
delete until owner decides. DB password for Flow SG in private/sg-db-pass.txt.
