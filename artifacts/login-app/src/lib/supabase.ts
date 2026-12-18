import type { SupabaseClient } from "@supabase/supabase-js";
import { createContaboBrowserClient } from "@/lib/contabo-client";

/** First-party browser client. The exported name stays `supabase` for existing call sites. */
export const supabase = createContaboBrowserClient() as unknown as SupabaseClient;
