import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@/integrations/supabase/types";
import type { VideoRates } from "../catalog";

// Local overlay until the managed Supabase types include the pricing operation.
type PricingDatabase = Database & {
  public: {
    Tables: {
      model_prices: {
        Row: { video_rates: VideoRates | null };
        Update: { video_rates?: VideoRates | null };
      };
    };
  };
};
export function pricingClient(client: SupabaseClient<Database>) {
  return client as unknown as SupabaseClient<PricingDatabase>;
}
