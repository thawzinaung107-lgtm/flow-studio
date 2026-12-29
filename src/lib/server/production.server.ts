import { supabaseAdmin } from "@/integrations/supabase/client.server";
import { runWorkerOnce } from "./store.server";

// A slow pass must not overlap the next tick. Database leases still arbitrate
// between the web client, the scheduler and a manual Operations run.
export function startProductionWorker() {
  let running = false;
  const tick = async () => {
    if (running) return;
    running = true;
    try {
      const { data, error } = await supabaseAdmin
        .from("app_settings")
        .select("commercial_terms_verified,image_generation_enabled,video_generation_enabled")
        .eq("id", true)
        .single();
      if (error) throw error;
      if (
        !data?.commercial_terms_verified ||
        !(data.image_generation_enabled || data.video_generation_enabled)
      )
        return;
      await runWorkerOnce();
    } catch {
      console.error("[worker] Scheduled pass failed");
    } finally {
      running = false;
    }
  };
  const resume = () =>
    void import("./editor-generate.server")
      .then(({ recoverEditorRenders }) => recoverEditorRenders())
      .catch(() => console.warn("[editor] recovery scan failed"));
  const recovery = setInterval(resume, 30000);
  if (typeof recovery === "object") recovery.unref?.();
  resume();
  const interval = setInterval(tick, 60_000);
  if (typeof interval === "object") interval.unref?.();
  void tick();
  return () => {
    clearInterval(interval);
    clearInterval(recovery);
  };
}
