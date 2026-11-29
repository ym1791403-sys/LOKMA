import { createClient, type SupabaseClient } from '@supabase/supabase-js';

// Server-only Supabase client (service_role key). NEVER import this file from
// client/browser code — it must only run on the Node server (server.ts), where
// process.env is available. The service_role key bypasses Row Level Security,
// so keep it out of the browser bundle and out of source control.
export const supabaseAdmin: SupabaseClient = createClient(
  process.env.SUPABASE_URL ?? 'https://placeholder.supabase.co',
  process.env.SUPABASE_SERVICE_ROLE_KEY ?? 'placeholder-service-role-key',
  {
    auth: {
      autoRefreshToken: false,
      persistSession: false,
    },
  },
);
