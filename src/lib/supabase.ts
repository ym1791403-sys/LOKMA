import { createClient, type SupabaseClient } from '@supabase/supabase-js';

const supabaseUrl = import.meta.env.VITE_SUPABASE_URL as string | undefined;
const supabaseAnonKey = import.meta.env.VITE_SUPABASE_ANON_KEY as string | undefined;

export const isSupabaseConfigured = Boolean(supabaseUrl && supabaseAnonKey);

export const supabase: SupabaseClient = createClient(
  supabaseUrl ?? 'https://placeholder.supabase.co',
  supabaseAnonKey ?? 'placeholder-anon-key',
);

export async function testConnection(): Promise<{ ok: boolean; message?: string }> {
  if (!isSupabaseConfigured) {
    return {
      ok: false,
      message: 'إعدادات قاعدة البيانات Supabase غير مكتملة في المشروع.',
    };
  }
  try {
    const { error } = await supabase.from('config').select('id').limit(1);
    if (error) throw error;
    return { ok: true };
  } catch (error) {
    if (error instanceof Error && /failed to fetch|network|offline/i.test(error.message)) {
      console.error('Please check your Supabase configuration.');
      return {
        ok: false,
        message: 'تعذّر الاتصال بقاعدة بيانات Supabase. يرجى التحقق من الإعدادات.',
      };
    }
    return { ok: true };
  }
}
