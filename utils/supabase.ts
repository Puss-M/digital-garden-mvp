import { createClient } from '@supabase/supabase-js';

const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
const key = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
export const configured = Boolean(url && key);
function connect(url: string, key: string) { return createClient(url, key); }
let client: ReturnType<typeof connect> | undefined;

export function getSupabase() {
  if (!url || !key) throw new Error('Supabase is not configured.');
  return client ??= connect(url, key);
}
