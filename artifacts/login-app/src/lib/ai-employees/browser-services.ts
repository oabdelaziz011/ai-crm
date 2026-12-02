/**
 * Browser-only AI employee services singleton (uses Vite/browser Supabase client).
 * API server must call createAiEmployeeServices(client) from ./index instead.
 */
import { supabase } from "@/lib/supabase";
import { createAiEmployeeServices } from "./index";

let cached: ReturnType<typeof createAiEmployeeServices> | null = null;

export function getAiEmployeeServices() {
  if (!cached) {
    cached = createAiEmployeeServices(supabase);
  }
  return cached;
}
