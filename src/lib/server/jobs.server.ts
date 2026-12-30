import { supabaseAdmin } from "@/integrations/supabase/client.server";
import { providerConnected, TOPAPI_VIDEO_RATIOS } from "../catalog";
import { capabilityOf } from "../studio-options";
import { imageCountOk, type ImageMode } from "../video-inputs";
import { providerReadiness } from "./public.server";

export interface SubmitItem {
  modelKey: string;
  prompt: string;
  aspectRatio?: string | undefined;
  /** TopAPI video only; ignored for every other model. */
  voice?: string | undefined;
  voiceDescription?: string | undefined;
  seconds?: number | undefined;
  size?: "360p" | "720p" | undefined;
  sourceJob?: string | undefined;
  imageMode?: ImageMode | undefined;
  /** Private ids of the caller's own uploaded images, in order. */
  imageIds?: string[] | undefined;
}

export type SubmitResult =
  | { ok: true; replayed: boolean; jobIds: string[]; total: number; balance: number }
  | { ok: false; code: string; needed?: number; balance?: number; limit?: number };

function field<T>(obj: unknown, key: string): T | undefined {
  return obj && typeof obj === "object"
    ? ((obj as Record<string, unknown>)[key] as T | undefined)
    : undefined;
}

/**
 * Prices, limits and the balance are all decided inside one database transaction. The browser
 * supplies generation options and a quoted total for comparison only.
 */
export async function submitJobs(
  userId: string,
  batchKey: string,
  items: SubmitItem[],
  outputs = 1,
  expectedTotal?: number,
  scope: "studio" | "editor" = "studio",
): Promise<SubmitResult> {
  if (!Number.isInteger(outputs) || outputs < 1 || outputs > 4)
    return { ok: false, code: "bad_request" };
  const keys = [...new Set(items.map((i) => i.modelKey))];
  const { data: models, error } = await supabaseAdmin
    .from("model_prices")
    .select("model_key, kind, provider")
    .in("model_key", keys)
    .eq("active", true);
  if (error) throw new Error("Could not read the model list");
  // Recovery jobs are only reserved by the owner-checked Editor transaction.
  if (
    models.some((m) => m.provider === "jcsdo" || (m.provider === "muse2api" && scope !== "editor"))
  )
    return { ok: false, code: "unknown_model" };
  if (models.length !== keys.length) return { ok: false, code: "unknown_model" };

  // Fail closed before reserving anything when the provider behind a job isn't connected.
  // Each model is checked against its own provider: a TopAPI clip needs no Flow2API sandbox and a
  // Flow2API clip is never handed to TopAPI.
  const conn = await providerReadiness();
  if (models.some((m) => m.provider === "muse2api")) {
    conn.museReady = await import("./muse2api.server").then((m) => m.muse2ApiConnected());
    if (!/^editor-[0-9a-f-]{36}-[0-9]+$/.test(batchKey)) return { ok: false, code: "bad_request" };
  }
  const byKey = new Map(
    models.map((m) => [
      m.model_key,
      {
        model_key: m.model_key,
        kind: m.kind === "video" ? ("video" as const) : ("image" as const),
        provider:
          m.provider === "muse2api"
            ? ("muse2api" as const)
            : m.provider === "flow2api"
              ? ("flow2api" as const)
              : ("topapi" as const),
      },
    ]),
  );
  for (const route of byKey.values()) {
    if (!providerConnected(route, conn)) return { ok: false, code: "provider_unconfigured" };
  }
  const isTopVideo = (key: string) =>
    byKey.get(key)?.kind === "video" && byKey.get(key)?.provider === "topapi";
  if (
    items.some(
      (i) =>
        isTopVideo(i.modelKey) &&
        !(TOPAPI_VIDEO_RATIOS as readonly string[]).includes(i.aspectRatio ?? ""),
    )
  ) {
    return { ok: false, code: "bad_aspect_ratio" };
  }

  // Image inputs: exact counts per mode, video only, and every image must be the caller's
  // own upload. All of this is settled before anything is reserved; the database checks it again.
  const wanted = new Set<string>();
  for (const i of items) {
    const mode = i.imageMode ?? "text";
    const ids = i.imageIds ?? [];
    const route = byKey.get(i.modelKey);
    if (route?.provider === "muse2api") {
      if (mode !== "text" || ids.length) return { ok: false, code: "bad_images" };
      const cap = capabilityOf(route);
      if (cap.shape.type !== "native" || !cap.shape.ratios.includes(i.aspectRatio ?? ""))
        return { ok: false, code: "bad_aspect_ratio" };
      if (
        i.sourceJob ||
        i.size ||
        (i.seconds !== undefined && (route.kind !== "video" || i.seconds !== 5))
      )
        return { ok: false, code: "bad_controls" };
    }
    if (byKey.get(i.modelKey)?.kind !== "video") {
      if (mode !== "text" || ids.length > 0) return { ok: false, code: "bad_images" };
      continue;
    }
    const model = byKey.get(i.modelKey);
    if (model?.provider === "flow2api") {
      const cap = capabilityOf(model, mode);
      if (!cap.imageModes.includes(mode) || ids.length > (cap.referenceLimit ?? 0))
        return { ok: false, code: "bad_images" };
      if (
        !cap.durations?.includes(i.seconds ?? 8) ||
        (i.size === "360p" && cap.resolution !== "select")
      )
        return { ok: false, code: "bad_controls" };
      if (!!cap.extend !== !!i.sourceJob) return { ok: false, code: "bad_source" };
      if (i.aspectRatio && i.aspectRatio !== "16:9" && i.aspectRatio !== "9:16")
        return { ok: false, code: "bad_aspect_ratio" };
    }
    if (!imageCountOk(mode, ids.length) || new Set(ids).size !== ids.length)
      return { ok: false, code: "bad_images" };
    ids.forEach((id) => wanted.add(id));
  }
  if (wanted.size > 0) {
    const owned = await supabaseAdmin
      .from("video_inputs")
      .select("id")
      .eq("user_id", userId)
      .in("id", [...wanted]);
    if (owned.error) throw new Error("Could not check the attached images");
    if (owned.data.length !== wanted.size) return { ok: false, code: "bad_images" };
  }
  // Each prompt is queued `outputs` times: separate jobs, each reserved and billed on its own.
  const expanded = items.flatMap((i) => Array.from({ length: outputs }, () => i));

  const res = await supabaseAdmin.rpc("create_jobs", {
    _user: userId,
    _batch_key: batchKey,
    _items: expanded.map((i) => ({
      // A stale quote may veto the transaction, never set its price.
      ...(expectedTotal === undefined ? {} : { expected_total: expectedTotal }),
      model_key: i.modelKey,
      prompt: i.prompt,
      aspect_ratio: i.aspectRatio ?? null,
      ...(isTopVideo(i.modelKey) && i.voice ? { voice: i.voice } : {}),
      ...(isTopVideo(i.modelKey) && i.voiceDescription
        ? { voice_description: i.voiceDescription }
        : {}),
      ...(byKey.get(i.modelKey)?.provider === "flow2api" && byKey.get(i.modelKey)?.kind === "video"
        ? {
            ...(i.seconds !== undefined ? { duration: i.seconds } : {}),
            ...(i.size !== undefined ? { resolution: i.size } : {}),
            ...(i.sourceJob ? { source_job: i.sourceJob } : {}),
          }
        : {}),
      ...(i.imageMode && i.imageMode !== "text"
        ? { video_image_mode: i.imageMode, images: i.imageIds ?? [] }
        : {}),
    })),
  });
  if (res.error) throw new Error("The job could not be queued");
  const out = res.data;
  if (field<boolean>(out, "ok") !== true) {
    const needed = field<number>(out, "needed");
    const balance = field<number>(out, "balance");
    const limit = field<number>(out, "limit");
    return {
      ok: false,
      code: field<string>(out, "code") ?? "bad_request",
      ...(needed !== undefined ? { needed } : {}),
      ...(balance !== undefined ? { balance } : {}),
      ...(limit !== undefined ? { limit } : {}),
    };
  }
  return {
    ok: true,
    replayed: field<boolean>(out, "replayed") === true,
    jobIds: field<string[]>(out, "job_ids") ?? [],
    total: field<number>(out, "total") ?? 0,
    balance: field<number>(out, "balance") ?? 0,
  };
}

export async function cancelJob(userId: string, jobId: string): Promise<string> {
  const res = await supabaseAdmin.rpc("cancel_job", { _user: userId, _job: jobId });
  if (res.error) throw new Error("The job could not be canceled");
  return res.data ?? "not_found";
}
