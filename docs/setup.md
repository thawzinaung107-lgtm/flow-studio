# Flow Studio: setup

Flow Studio ships with everything **off**: no provider is called, no credits exist and no money
is ever collected. This page lists what an operator has to do, in order, to bring it up.

## 1. What already works with no setup

- Guests: the studio composer with every model, shape, voice, direction and image-mode control
  (images are previewed on the device only), drafts kept in the browser, example gallery, example
  prompts, plans page.
- Accounts: sign up (email confirmation), sign in, sign out, password reset.
- Signed in: saved prompts, simulated KBZPay / WavePay test orders, wallet and credit history, queue
  and library (empty until generation is on).
- Operators: the Operations dashboard at `/admin`.

## 2. Make the first operator (trusted SQL, once)

Nobody can make themselves an operator from the app: `user_roles` has no insert, update or
delete permission for app users, and no screen writes to it. The first operator is created by a
trusted person running one statement against the database after that person has signed up:

```sql
insert into public.user_roles (user_id, role)
select id, 'admin' from auth.users where email = 'operator@your-company.example'
on conflict do nothing;
```

Repeat for a **second** operator. An operator cannot approve their own order, so a single
operator can never give themselves credits. To remove an operator:
`delete from public.user_roles where user_id = '<id>' and role = 'admin';`

## 3. Server settings (secrets)

All are server-only. None has a `VITE_` prefix and none is ever sent to the browser.

| Name | Needed for | Notes |
| --- | --- | --- |
| `TOPAPI_API_KEY` | Images and TopAPI video | TopAPI bearer key, one key for both. Without it image jobs and TopAPI clips are refused before any credit is reserved. |
| `TOPAPI_MEDIA_HOSTS` | Images and TopAPI video (optional) | Comma-separated hosts image and video files from TopAPI may be downloaded from. Default `topapi.tech` (sub-domains included). If TopAPI serves results from another host, add it here, or finished jobs are held for review instead of being stored. |
| `FLOW2API_URL_<KEY>` | Flow2API video | `https://` address of one sandbox's scoped gateway, e.g. `FLOW2API_URL_A1`. |
| `FLOW2API_KEY_<KEY>` | Flow2API video | The **scoped** bearer for that gateway. Never the Flow2API master key: that stays inside the Docker host. |
| `FLOW_MEDIA_HOSTS` | Flow2API video (optional) | Extra hosts Flow2API video files may be downloaded from. The sandbox's own gateway host is always allowed. |
| `FLOW2API_TIMEOUT_MS` | Flow2API video (optional) | How long one generate call may take. Default 240000. |

`<KEY>` is the "env key" you type when registering a sandbox in Operations (capitals, digits,
underscores). The database only ever stores the alias and this key, never an address or a secret.

### Operations → API Keys (dashboard saving on hold)

Sign in with an existing operator account, open **Operations**, then **API Keys**, or go directly
to `/admin?tab=api-keys`. The TopAPI card explains that one key serves **both TopAPI images and
TopAPI · Omni Flash video**, never Flow2API. It reports only whether the existing
`TOPAPI_API_KEY` environment setting is present: **Server environment key in use** or **No key set**.
For environment credentials, **Last changed** reads **Managed in server settings**; the app cannot
inspect their modification time or reveal their value.

The requested Vault migration was refused by the platform. The user explicitly chose **Hold for
Vault**, rather than the alternative encrypted-record storage. The tab therefore shows
**Vault unavailable — dashboard keys on hold**. The password field is blank and disabled, as are
**Test & save**, **Test saved connection**, and **Remove dashboard key**. Do not paste a key here:
no dashboard save, replacement, connection test or removal is available yet. Even a direct call
by an operator returns a safe `vault_unavailable` result; it neither reads a credential nor sends
a TopAPI request. Every management handler still requires authenticated operator access and
uses a private, no-store response.

The alternative storage was retired in a tracked follow-up migration: its table and all five
routines are inaccessible to visitors, customers and the service role, and marked deprecated.
The unused encryption secret generated during the initial attempt was removed. Nothing reads
or writes that storage; no Vault contents or live key values were inspected or modified.
Existing environment-based TopAPI generation, submission readiness and worker processing are
unchanged. No switches were enabled and no provider connection was tested.

**Remaining work:** once Vault migrations are permitted, implement the fixed Vault credential,
operator-only save/replace/remove routines, atomic rotation with in-flight job protection,
metadata-only status and readiness, explicit free catalogue testing, and safe unavailable/no-fallback
handling. The current tab is a deliberately held interface, not a completed Vault integration.
Synthetic catalogue tests cover the future fixed request and sanitized failures; they do not
claim actual Vault storage, rotation, invalid-key preservation or live connectivity has been tested.

## 4. Turn generation on (Operations → Switches)

1. **Commercial permissions verified**: switch on only after you have confirmed commercial-use
   rights with TopAPI and for the accounts behind your Flow sandboxes. While off, nothing is sent.
2. **Image generation**: needs `TOPAPI_API_KEY`.
3. **Video generation (all video)**: the shared switch for both video providers. Off stops all
   new video. It does not need a Flow sandbox by itself.
   - Flow2API models also need at least one sandbox that is active and passed a health check in
     the last five minutes (see `sandbox-expansion.md`).
   - **TopAPI video · Omni Flash · 10s** also needs its own switch (off by default) and
     `TOPAPI_API_KEY`. It needs no sandbox and does not depend on the image switch.

The studio shows each video provider's state separately ("Flow2API · ready", "TopAPI · not ready
yet") and blocks Generate for a model whose own provider is not ready.

### The two video providers never stand in for each other

- The customer picks the model, and with it the provider. Provider, model, prompt, price and
  inputs are stored with the job at submit and the database refuses any later change to them.
- The worker routes on the stored provider: a Flow2API clip takes a sandbox lease and one
  `generateContent` call; a TopAPI clip takes no lease, one `POST /public/v1/video/generate`
  and is then polled. If a provider is down, its jobs wait, fail with a refund or are held for
  review. They are never sent to the other provider.
- Each job reserves and settles or returns only its own model's price.

### TopAPI video: what is sent

`POST https://topapi.tech/public/v1/video/generate` with
`{ prompt, service: "veo", modelFamily: "omniFlash", duration: 10, aspectRatio: "16:9" | "9:16", videoImageMode }`,
plus `images` for an image mode (below) and `voice` (`aria` or `helio`) and `voice_description` (up to 600 characters) only when the
customer chose them. Sound is always on at the provider, so `generate_audio` is never sent.
Square clips and other lengths are refused before anything is reserved. The request carries
`Idempotency-Key: <the job's own id>`. The returned `job_id` is saved before any status check,
then `GET /public/v1/jobs/{id}` is polled across worker passes, waiting as long as the provider
asks (`poll_after_ms`, `X-Poll-After-Ms`, `Retry-After`; between 2 and 120 seconds). Before
sending, the worker checks that `GET /public/v1/models` lists `video.byService.veo` and names
the Omni Flash family; if not, the job fails with a refund and nothing is sent.

#### Image-to-video (TopAPI only)

`videoImageMode` is one of the four documented values, with exact image counts:

| Mode | Images | Sent as |
| --- | --- | --- |
| `text` | none | `images` is left out |
| `startFrame` | exactly 1 | `images: [start]` |
| `startAndEnd` | exactly 2, in order (the composer has a Swap button) | `images: [start, end]` |
| `reference` | 1 to 5 | `images: [...]` in the order shown |

- The customer uploads JPEG, PNG or WebP files of up to 8 MB each while signed in. The type is
  decided from the file's first bytes. Files go to the private `video-inputs` bucket in the
  owner's own folder and are recorded in `video_inputs`; a row is never edited after upload. The
  browser can't write there and never sees a file's location, only a thumbnail link that stops
  working after 2 minutes. A guest only gets a preview on their own device; nothing is uploaded.
- A job stores **only the private image ids** (`provider_inputs.images`), never a link or file
  data. Counts, order, ownership and "TopAPI video only" are checked on the server before credits
  are reserved, again inside `create_jobs`, and by a database constraint on the job itself.
  Outside addresses can't be supplied anywhere.
- The documented `images` field takes a URL or Base64. This app sends URLs: right before the one
  provider request, the worker makes a signed HTTPS link for each of the job owner's own files,
  valid for 15 minutes, in the stored order. The links are never stored or logged, and are
  stripped from any provider message before it is saved. If a file is gone the job fails with a
  refund and nothing is sent; if a link can't be made the job waits and retries (nothing has
  been sent at that point).
- Clean-up: each worker pass removes images older than 24 hours that no waiting, running or held
  job names. An image a job still needs is never removed, by the owner or by the clean-up. Each
  person can upload 40 images a day.
- Flow2API clips and image jobs can never carry images: the server refuses them and the database
  refuses to store them.

### Studio controls: exactly what each model accepts

The composer only offers a control where the provider has a real setting for it. Everything else
is shown as a plain fact, not a switch.

| | Image models (TopAPI) | TopAPI · Omni Flash · 10s | Flow2API video (4 models) |
| --- | --- | --- | --- |
| Shape | 1:1, 16:9, 9:16, 4:3 (sent) | 16:9 or 9:16 (sent) | not a setting: "Ask for landscape / vertical" is added to the prompt as a request only |
| Clip length | – | 10 seconds, fixed | set by the provider; nothing is sent |
| Resolution | – | provider's native size; nothing is sent | set by the provider; nothing is sent |
| Audio | – | always on, can't be muted; `generate_audio` is never sent | set by the provider; nothing is sent |
| Voice (who speaks) | – | provider default, Aria or Helio, plus a description of up to 600 characters | not selectable |
| Image inputs | – | text, start frame, start + end, reference | none |

The scoped Flow2API gateway takes a model and text only, so no 720p/4K, 8 or 15 second or mute
option exists anywhere in the app.

- **Outputs per prompt (1 to 4)** and **Batch** multiply: prompts × outputs separate jobs, each
  with its own reserve and its own provider request. The server does the multiplying and the
  result must fit the per-submission and in-progress limits under Operations → Switches.
- **Advanced → Direction** (camera movement, angle, style, light, motion, things to avoid) and
  the Flow2API framing request are prompt guidance: one sentence added after the customer's own
  words, once per prompt, at submit. The original text (Burmese included) is never rewritten, the
  final text is shown before submitting and it must still fit in 4,000 characters. Camera
  movement and motion are left out of image prompts.
- **Enhance** builds a suggestion on the device from the direction picks plus one short quality
  line. No AI service is called. It can be edited, reset, applied and undone.
- **Saved settings** and **saved @cast voices** are kept in the browser on that device, one set
  per account (guests have their own). A saved voice is a named speaker and description, not a
  voice clone. Images and prompts are not part of a saved setting.

## 5. Start the background worker

Jobs are processed on the server by `POST /api/public/worker/tick`, which only accepts the
server-only scheduler secret (`LOVABLE_CRON_SECRET`); the publishable key is refused. Until a
schedule calls it, queued jobs wait. Options:

- Ask Lovable to "schedule the worker every minute". This runs about 1,440 times a day and keeps
  the database awake, which adds running cost, so it is left off until generation is on.
- For a first test, press **Run worker now** in Operations; each press is one pass.

### Without a schedule: TopAPI jobs advance while the owner's app is open

No schedule is needed for TopAPI images and TopAPI video. While a signed-in person has Flow
Studio open (any page), the app asks the server to move **that person's own** due TopAPI jobs one
step: send once, then check status, then store the file and settle.

- The owner is the verified session. The call carries no job id, address or amount, and returns
  only counts and a waiting time.
- It uses the same atomic claim and lease as the background worker (`claim_own_jobs`, server
  only), limited to the caller's own TopAPI jobs, at most two per call. Two tabs, or a tab and
  the background worker, can never send or settle the same job twice.
- It asks again after the provider's own waiting hint, never sooner than 4 seconds or later than
  30, pauses while the tab is in the background, and stops completely when nothing is in
  progress. When nothing is due it reads one small list and calls no provider.
- Closing the app pauses progress safely: nothing is resent or charged twice, and the job picks
  up when the owner comes back, or sooner if a schedule or **Run worker now** runs. The Queue
  page says this while jobs are in progress.
- Flow2API video is never moved by this path; it still needs a schedule or **Run worker now**.
- The switches still apply: with generation off or TopAPI not connected, nothing is sent.

One pass refreshes sandbox health, recovers stuck jobs and moves up to five jobs forward. A
video pass waits for the sandbox's answer, so keep `FLOW2API_TIMEOUT_MS` under the time your
hosting allows a request to run; if a call is cut off, the job is held for review, not resent.

### Provider tests in the library

Files an operator copied into a person's own private folder at
`<their account id>/smoke-tests/<run name>/` appear in that person's Library under **Provider
tests**, marked "Not jobs · no credits used", with a fresh preview link and a download button.
The list is read with the signed-in person's own access, so storage rules decide what is
returned; only images and videos are shown, and the section is absent when there are none. They
are files, not jobs: no queue entry, wallet movement or ledger row exists for them.

## 6. Prices and plans

Model prices (credits per job) are edited in Operations → Pricing. Credit packs and 30-day
subscriptions are edited in Operations → Payments: credits, a price in **whole MMK** and a
"Real price" tick. The seeded numbers are examples and are shown as "example price" until an
operator ticks them. Credits and kyat are whole numbers everywhere.

## 7. Payments: manual KBZPay and WavePay transfers

There is no payment provider and nothing is charged automatically. A customer transfers money
themselves and an operator checks it. Nothing renews by itself: a subscription is one 30-day
period, and a new period needs a new order.

### Test mode (the default)

- Orders are simulations. No recipient is ever shown and the customer is told not to send money.
- Test orders use the built-in sample receipt. The server accepts only that
  exact image for a test order, so no real screenshot or personal detail is stored.
- Approval adds **test credits**, kept apart from the real balance. They cannot be spent on
  generation. Test orders, credit history rows and periods are all marked `test`.

### Going live (Operations → Payments)

Live payments can only be switched on when all of these hold, and the same rule blocks any later
change that would break them (the database enforces it, not just the screen):

1. At least one method (KBZPay or WavePay) has an account name **and** number and is switched on.
2. Every plan on sale has an MMK price above zero that an operator ticked as the real price.

Enter your own recipient details there. None are seeded and the app never invents one. They are
stored in a table only the server can read, and shown only to a signed-in customer on their own
live, unpaid order. Switching back to test mode is always allowed. An order keeps the mode it was
created in, so a test order approved later still adds test credits only.

### What the customer does

1. Picks a plan and a method. The amount comes from the server's price at that moment and is
   fixed on the order; the browser never sends an amount or a credit count.
2. Sees the exact amount and the recipient (each with a copy button), sends the transfer in their
   wallet app, then uploads a receipt photo or screenshot (JPEG, PNG or WebP, up to 5 MB).
   The server checks the file type and computes its SHA-256 digest.
3. Watches the order: needs receipt → in review → approved or rejected, with the operator's reason.

### What the operator does (Operations → Orders)

Match the receipt amount, time and transfer reference against the receiving wallet statement
before you approve an order. Check that the transfer has not already been credited. Different
images of the same transfer can pass the file check. Explain any rejection to the buyer.

### Rules the database keeps

- Apply the standalone receipt migration before deploying the receipt-only form. The server
  passes a file digest in the existing proof RPC. Legacy payments keep their original references.
- An identical receipt cannot be attached to another pending or approved live order, even
  across payment methods. Rejection or cancellation releases the receipt.
- A live approval requires a receipt. Test samples cannot be submitted for live orders.
- An operator cannot review their own order. One grant per order, ever.
- Approval adds the credits and, for a subscription, one period that starts when the current one
  of the same mode ends. Every review, recipient change and mode switch is written to the
  operator log.
- App users cannot write orders, wallets, credit history, prices or recipients directly.

### Receipts

Receipts live in a private storage area with no public address and no direct access for app
users. The buyer and operators open one through a link that the server creates after checking
who is asking and that stops working after 60 seconds. A receipt is deleted when its order is
canceled or the proof is replaced.

## 8. How credits stay correct

- The browser sends only model and prompt. Price, user and balance are decided in one database
  transaction (`create_jobs`) that locks the wallet.
- Each batch carries a key unique per user; repeating it returns the same jobs and charges nothing.
- A job is closed once: `settle` (kept) or `refund` (returned). Unique indexes make a second
  closing row impossible.
- Operations shows "Ledger vs wallets drift"; it must be 0.

## 9. When the outcome of a request is unknown

If the request that starts work times out, drops or returns a server error, the job becomes
**Held for review**. It is never sent again automatically, and credits stay reserved. In
Operations → Jobs an operator can:

- **Check provider again** (TopAPI image and video jobs that have a provider job id): asks TopAPI
  for status only. Flow2API jobs have nothing to ask and never show this.
- **Return credits**: closes the job as failed and refunds once. For a held Flow2API video, first
  look at the sandbox's own logs to see whether a video was actually made; for a held TopAPI job,
  check your TopAPI usage first.

A TopAPI image or clip is also held (never resent, never refunded automatically) when the
provider answers 409 "already in progress", finishes without a link of the right kind, reports a
status the app does not know, or returns a file that is not on an approved host, is not a real
image (PNG/JPEG/WebP, up to 20 MB) or video (MP4/WebM, up to 40 MB).

How a TopAPI job answer is read (images and video share `GET /public/v1/jobs/{id}`):

| Meaning | Accepted |
| --- | --- |
| Still working | `queued`, `pending`, `submitted`, `accepted`, `waiting`, `processing`, `running`, `in_progress`, `generating`, `started` |
| Finished | `completed`, `succeeded`, `success`, `done`, `finished` |
| Failed (credits returned once) | `failed`, `error`, `errored`, `canceled`, `cancelled` |
| Image link | `imageUrl`, `image_url`, or the first entry of `imageUrls` / `image_urls`, in `result` |
| Video link | `videoUrl`, `video_url`, or the first entry of `videoUrls` / `video_urls`, in `result` |

The answer may sit at the top level or under `data` or `job`. Both the image and the video
request carry `Idempotency-Key: <the job's own id>`.

## 10. Checks

- `bun run test`: quote and batch rules, MMK and transaction-ID rules, receipt type and size checks,
  test/live proof separation, all three provider paths (TopAPI images, TopAPI video, Flow2API
  video), result-URL safety, the full job lifecycle (success, failure, rejection, unknown outcome,
  racing workers, capacity), provider routing (no fallback either way, TopAPI video with no
  sandbox and images off), submitting with mocked providers, image-to-video (exact counts per
  mode, owner-only private ids, links made once right before the request, refund when a file is
  gone, no second request when the outcome is unknown), output counts, the capability map, prompt
  direction added once after the original text, page gating and the worker endpoint's secret check.
- Dashboard-key hold checks: management actions stay disabled for both missing and present
  environment settings; no mutation runs; future fixed model-list verification uses synthetic
  fixtures only and sanitizes auth, timeout, network, rate-limit and malformed responses.
- Rollback-only privilege checks confirmed that the retired alternative credential table and
  routines are unavailable to anon, authenticated and service_role. They did not read credentials.
- Browser checks at 360 × 800 and 1280 × 1800 used intercepted fixture replies for an operator,
  without creating or logging into a real account: `/admin?tab=api-keys`, tab changes, reload,
  blank disabled password field, held actions, unchanged switches and no sideways overflow.
  A real guest was redirected to sign-in. Actual operator authorization was not exercised with
  a live operator account in the browser.
- Parser and progress checks: sanitised copies of two real job answers and the real model list
  (finished image, finished video, every offered option found, a switched-off service refused),
  wrapper and spelling variants, finished-without-a-link and unknown statuses held for review,
  the image request's key and 409 handling, signed result downloads with no credentials, the
  owner-only progress pass (own TopAPI jobs only, racing tabs and worker, one settle, one refund,
  bounded per call) and the library's provider-test listing.
- Browser checks at 360 × 800 and 1280 × 1800 with intercepted fixture replies (no account was
  created or signed in): the library's **Provider tests** section, preview, download request, the
  plain empty library when there are none, the Queue notice, and progress calls that run while
  jobs are in progress and stop when none are.
- `db/tests/credits.sql`: runs inside one transaction and rolls back. It first sets the switches
  to a known starting point inside that transaction, so it passes whatever the operator has on.
  Also covers `claim_own_jobs` (server only, own due TopAPI jobs only, no double claim). Covers reserve, replay,
  limits, settle/refund once, KBZPay/WavePay orders (server amount, proof required, duplicate IDs,
  test and live credits kept apart, the live-payment guard, no client writes), one grant per order,
  no self-approval, stale-dispatch recovery, sandbox selection, TopAPI video (own switch and
  price, fixed inputs, no cross-billing), image inputs (owner-only, exact counts, never for
  Flow2API or image jobs, in-use files kept, daily allowance) and output counts (one reserve per
  output, limits apply). Run it with the database tools as an operator: it needs
  rights the app's own roles do not have. Success ends with `FLOW_DB_TESTS_PASSED (rolled back)`.

## 11. Not verified here

Verified against TopAPI with status-only requests on two real, already finished jobs (one image,
one 10-second clip) and the real model list, through the app's own adapter:

- The model list is read correctly: every offered image option and the Omni Flash clip are
  found. A service marked `false` under `availability` is treated as unavailable.
- A finished image answers `completed` with `result.imageUrl`; a finished clip answers
  `succeeded` with `result.video_url` (and a `video_urls` list). Before this fix the clip answer
  was held for review as an unknown status; it is now read as finished.
- Both files are served from `topapi.tech`, already on the allowlist, so no host was added. Both
  downloaded with no credentials sent and passed the byte checks (PNG, MP4).
- Both requests accepted an `Idempotency-Key` header.

Still not verified, and worth one real job each through the app:

- A whole job through Flow Studio itself (submit, progress in the open app, library, settle). The
  two real jobs were direct provider tests, not app jobs.
- Which in-progress words TopAPI uses between acceptance and the end, and whether it ever sends
  waiting hints. An unknown word is held for review rather than waited on.
- No live call was made to Flow2API.
- The video gateway is handled to this contract: an authenticated `GET /v1/models` answering
  `{ data: [{ id, object: "model" }] }` (this is also the only health check; no `/health` endpoint
  is assumed), and a `generateContent` answer whose `candidates[0].content.parts[]` holds
  `fileData.fileUri` or an `https` link in text. Anything else is held for review. If the video
  link points at a host other than the gateway's own, add that host to `FLOW_MEDIA_HOSTS`.
- TopAPI video: whether `voice_description` may be sent without `voice`.
- TopAPI image-to-video was built from the published `videoImageMode` values and tested against
  fixtures only. Unconfirmed: that TopAPI fetches a signed link within its 15 minutes (it may
  fetch later if it queues the job first; if so, raise `DISPATCH_LINK_SECONDS` in
  `src/lib/server/inputs.server.ts`), TopAPI's own limits on image size, dimensions and type,
  and whether the model list says which image modes are available (it is not checked for them).
  A provider refusal fails the job with a refund.
- Image upload itself (a signed-in person adding a file) was not exercised in a browser here,
  because no account was created for this work; its rules are covered by the automated checks.
- The TopAPI video price (70 credits) is an example. Set your own under Operations → Pricing
  before switching it on.
- No real transfer was made. The live payment screens (recipient display, real screenshot upload)
  share their code with the test flow but were only exercised in test mode.
