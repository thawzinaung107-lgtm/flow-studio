# Adding video capacity: more Flow sandboxes

Flow2API video models run only through self-hosted Flow2API sandboxes that you run. Flow Studio
never creates, resizes or removes one: this is a manual procedure. TopAPI (images, and the
separate "TopAPI · Omni Flash · 10s" video model) is unaffected by anything here: it uses no
sandbox, and a Flow2API clip is never moved to it when sandboxes are full or down.

## What a sandbox is

One Docker deployment of Flow2API with **its own account allocation**, fronted by a gateway that
exposes only:

- `GET /v1/models`
- `POST /v1beta/models/{model}:generateContent`

with a **scoped** bearer key. The Flow2API master key and its admin and token endpoints stay
inside the Docker network and are never given to Flow Studio.

Rules:

- One account allocation per sandbox. Never point two sandboxes at the same accounts: their
  limits would be counted twice and both would fail together.
- Only use accounts you are authorised to use commercially.
- Each sandbox gets its own scoped key, so one can be revoked without touching the others.

## How Flow Studio chooses a sandbox

Under a database lock, for each video job, it picks a sandbox that is `active`, `healthy`, passed
a health check in the last 5 minutes, lists the job's model, is below its **max at once**, and is
below its **daily budget**. Among those it takes the least loaded (live jobs ÷ max), and holds a
lease that expires after 15 minutes. If none qualifies the job waits (up to 30 minutes, then it
is refunded).

Only `veo-3.1-lite`, `veo-3.1-fast`, `veo-3.1-quality` and `omni-1.2-flash` are ever requested,
and only on a sandbox whose own model list includes them.

## Add a sandbox

1. **Stand it up** on your Docker host with a fresh account allocation. Confirm from inside the
   network that `GET /v1/models` with the scoped key returns the models you expect and that the
   master key is not reachable through the gateway.
2. **Add server settings** `FLOW2API_URL_<KEY>` (https) and `FLOW2API_KEY_<KEY>` (scoped key),
   choosing a new `<KEY>` such as `B2`.
3. **Register** it in Operations → Video sandboxes with an alias, that env key, **max at once =
   1** and a small **daily budget** (for example 10). It starts `offline`.
4. **Check health**. It must show `healthy`, the models you expect, and no "server settings
   missing" badge.

## Canary

1. Press **Activate**. It runs a fresh health check first; a sandbox that fails gets no jobs.
2. Keep max at once at 1 and submit a few real jobs from a test account.
3. Watch for a day (see thresholds). Then raise max at once one step at a time, and the daily
   budget with it. Never raise both sharply on the same day.

## Monitor

In Operations:

| Signal | Healthy | Act when |
| --- | --- | --- |
| Health | `healthy`, last check under 2 min ago | `unhealthy`, or failures in a row ≥ 3 → Drain |
| Load | below max most of the time | pinned at max with jobs waiting → add capacity |
| Jobs held for review | 0 | any → inspect that sandbox's logs before returning credits |
| Failed video jobs | occasional | more than about 5% over an hour → Drain and investigate |
| Daily budget | not reached before evening | reached early → raise deliberately or add a sandbox |

On the Docker host also watch container restarts, memory, and the account allocation's own
usage and limits; Flow Studio cannot see those.

## Budget guardrails

- **Daily budget** per sandbox caps how many jobs it may start per day, whatever the demand.
- **Max at once** caps parallel load.
- **Per-person limits** (jobs in progress, jobs per minute, prompts per batch) are in Operations
  → Switches.
- **Credit prices** per video model decide what a job costs a customer; set them above your real
  cost per job before opening up.
- The **Video generation** switch stops all new video immediately, on both providers.

## Roll back

1. **Drain**: no new jobs go to it; jobs already sent finish.
2. When load shows 0, **Take offline**.
3. If it was misbehaving, revoke its scoped key on the gateway and remove its two server
   settings. Other sandboxes are unaffected.
4. Any job it left **Held for review**: check its logs to see whether a video was produced, then
   return the credits.

## Recovery behaviour

- A sandbox that fails a health check is skipped until it passes again; nothing is retried on it
  meanwhile.
- If a generate call times out or the connection drops, the sandbox is marked unhealthy and the
  job is held for review. It is **not** resent to another sandbox, because the first one may
  still be producing the video.
- A lease that outlives 15 minutes is released automatically so capacity is not lost.
- A sandbox whose server settings are missing is treated as unavailable: nothing is sent.
