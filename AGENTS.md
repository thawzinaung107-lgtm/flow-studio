<!-- LOVABLE:BEGIN -->
> [!IMPORTANT]
> This project is connected to [Lovable](https://lovable.dev). Avoid rewriting
> published git history — force pushing, or rebasing/amending/squashing commits
> that are already pushed — as it rewrites history on Lovable's side and the
> user will likely lose their project history.
>
> Commits you push to the connected branch sync back to Lovable and show up in
> the editor, so keep the branch in a working state.

## What Lovable manages

Rules outside this block are the project's own. Change the pieces below in
Lovable, not by hand. With the [Lovable MCP](https://mcp.lovable.dev)
connected, `send_message` asks Lovable to do it; otherwise ask the user to
use the editor.

- **Database.** Do not add or edit `supabase/migrations/` or `drizzle/`.
  Ask Lovable to change the schema.
- **Generated files.** Do not edit a file whose header says it is automatically
  generated.
- **AI gateway.** Keep model calls on Lovable's gateway, and keep
  `LOVABLE_API_KEY` out of browser code.
- **Connectors.** Lovable provides native connectors. `list_connectors` shows
  which are enabled; `get_connector_setup_url` only returns the dashboard link. When a
  connector is enabled, calls go through the connector gateway and need
  `LOVABLE_API_KEY`. When Lovable does not provide one, users can bring their
  own key and store it in Secrets.
- **Secrets.** Lovable manages them. Do not put secret values in the repo.
<!-- LOVABLE:END -->

## Project rules

- Provider calls live only in `src/lib/server/*.server.ts`; each image or video goes to the provider stored on the job (Flow2API or TopAPI) and the worker never falls back from one to the other. Why: keys stay server-side, each provider's rules stay in one adapter, and a job is produced and billed once by the provider the customer chose.
- Credits change only inside the database functions (`create_jobs`, `finalize_job`, `review_payment_order`), called with the service client. Why: one transaction decides price and balance, so nothing can be charged or granted twice.
- A provider request whose outcome is unknown moves the job to `needs_review`; never add an automatic resend. Why: a resend can produce and bill the same work twice.
- Sandbox rows hold an alias and env key only; addresses and keys come from `FLOW2API_URL_<KEY>` / `FLOW2API_KEY_<KEY>`. Why: no secret or internal address ever reaches the database or browser.
- Pure logic (adapters, worker) takes its `fetch` and store as arguments and is covered in `src/test/`; database rules are covered by `db/tests/credits.sql`. Why: lifecycle rules are testable without live providers.
- Payment mode, recipients and order proof change only through their database functions (`set_payments_mode`, `save_payment_method`, `create_transfer_order`, `submit_payment_proof`); receipts stay in the private `payment-proofs` bucket and are read only through server-made signed links. Why: the live-payment guard and test/live separation live in the database, and recipients and receipts never reach an unauthorised browser.
- A job's provider, model, prompt, price and `provider_inputs` are written once by `create_jobs` and guarded by a database trigger; adapters build requests only from those stored values. Why: retries and later passes reuse identical inputs, and nothing can re-route or re-price a job.
- Image inputs for video are private uploads in the `video-inputs` bucket recorded in `video_inputs`; a job stores only their ids, and the worker signs short-lived links for TopAPI or verifies and inlines the owner's files for Flow2API right before the one provider request. Why: no outside address, link or file data is ever stored with a job or shown to another person.
- What a model accepts is defined once in `capabilityOf` (`src/lib/studio-options.ts`); the composer offers a control only where it says the provider has a native setting, and anything else is prompt text labelled as guidance. Why: the app never promises a length, resolution or sound setting a provider can't take.

- An open, signed-in app may advance only its own user's due TopAPI jobs, through `advanceOwnJobs` → `claim_own_jobs` (server-only, owner from the session, no ids from the client); Flow2API and other users' jobs move only via the worker endpoint. Why: jobs progress without a schedule while every step keeps the same atomic claim, so nothing is sent or settled twice.
- TopAPI job answers are read only by `readJobStatus` (`topapi.server.ts`); an unknown status or a finish without a usable link is `unrecognized` → `needs_review`, never pending, failed or refunded. Why: one place decides what a provider answer means, and anything unclear goes to a person.

- Dashboard TopAPI credential management is held for Vault: never use the retired provider_credentials table/routines or alternate encryption. Keep the existing environment-only provider path until Vault integration is authorized. Why: the user explicitly rejected alternative storage after Vault migration access was refused.
