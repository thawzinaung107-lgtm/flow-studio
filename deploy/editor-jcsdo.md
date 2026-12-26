# Editor image recovery

This branch ships disabled. The image feeder can request one replacement for an Editor image with a terminal `PROVIDER_OVERLOADED` error and a matching live refund. It does not process completed projects, normal Studio requests, videos, canceled jobs, uncertain outcomes or other failures.

## Activation for a future deployment

1. Test with an isolated database containing the Editor operations and `db/scene-fpi-controls.sql`. Apply `db/operations/editor-jcsdo-image-failover.sql` and run `db/tests/editor-jcsdo-image-failover.sql` using a fixture admin. The test rolls back. The migration creates a disabled model and a service-only function.
2. Deploy the matching code and migration while the model is inactive. Ensure every worker runs this version before enabling. The rollout can affect eligible failures in projects still generating, including projects resumed after a restart.
3. Confirm the model and live price in [the catalog](https://api.jencastudio.com/v1/models). The selection is Google Nano Banana 2 `model-5c508b68-dfb0-463c-bc6f-5753459b7141`, text-to-image, 1k, with 9:16, 16:9 or 1:1 source frames. The public [price matrix](https://api.jencastudio.com/v1/pricing) listed 1,696 Jcsdo credits per 1k generation on 2026-12-26. The catalog lists a default rate (`input_mode: null`, `price_unit: per_generation`) for this text-only model. The worker checks the current price before dispatch but cannot lock it. This provider cost is separate from the Scene Flow credit. Choose a provider budget before activation.
4. Configure server environment variables on the app and worker. Set `JENCA_API_KEY` through server secrets, `JENCA_IMAGE_MAX_CREDITS` to a positive integer in Jcsdo credits per request, and `EDITOR_JENCA_FAILOVER=true`. Never put a key in a browser variable. The MCP endpoint is fixed to [Jcsdo's documented server](https://jcsdo.online/docs/ai). The public price request carries no credentials. Only the image prompt, model, mode, aspect ratio and resolution go to the authenticated generation tool.
5. Enable the admin model **Editor image recovery · JPI** at 1 Scene Flow credit. The existing commercial and image switches must also be on. A replacement uses the normal reservation and settlement functions. A free primary requires the corresponding free allowance to have been restored and still available. A replacement cannot exceed the original Scene Flow charge.
6. Verify a single authorized live fixture before wider use. Confirm one original refund, one replacement with batch key `editor-jpi-<original job UUID>`, and the replacement in the same scene slot. Check that the private result renders. Local fixture tests exercise the protocol without a real provider key.

## Stop or investigate

Deactivate the JPI model to prevent new reservations. Queued jobs can still finish. Disable the environment flag on every worker to prevent new dispatches as well. Allow in-flight requests to finish. Keep the provider constraints for historical rows.

A request with no reliable result or a failed media save goes to `needs_review`. Check provider usage and the private media store before resolving it. Jcsdo standard image generation does not provide a polling ID or client idempotency key. Never repeat a paid request after a lost response. A rejected or failed replacement gets no second automatic attempt. A manual generation is a new run.
