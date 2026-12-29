import type { RuntimeMode } from '@/domain/types';
import { createSupabaseServerClient } from '@/lib/supabase/server';
import type { CadenceRepository } from './repository';
import { SqliteCadenceRepository } from './sqlite-repository';
import { SupabaseCadenceRepository } from './supabase-repository';

export function getRuntimeMode(): RuntimeMode {
  const hasSupabaseUrl = Boolean(process.env.NEXT_PUBLIC_SUPABASE_URL?.trim());
  const hasSupabaseKey = Boolean(
    process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY?.trim() ||
      process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY?.trim()
  );

  // If Supabase credentials are configured, ALWAYS use Supabase Auth + RLS (never demo bypass).
  if (hasSupabaseUrl && hasSupabaseKey) {
    return 'supabase';
  }

  // Synthetic demo mode is allowed only when explicitly opted in and Supabase is absent.
  if (process.env.CADENCE_DEMO_MODE === 'true') {
    return 'demo';
  }

  return 'unconfigured';
}

const globalForSqlite = globalThis as unknown as {
  __cadenceSqliteRepo?: SqliteCadenceRepository;
  __cadenceSqlitePath?: string;
};

export function getDemoSqliteRepository(): SqliteCadenceRepository {
  const dbPath = process.env.CADENCE_SQLITE_PATH?.trim() || '.data/cadence-local.sqlite';
  if (!globalForSqlite.__cadenceSqliteRepo || globalForSqlite.__cadenceSqlitePath !== dbPath) {
    globalForSqlite.__cadenceSqliteRepo = new SqliteCadenceRepository(dbPath, { seedIfEmpty: true });
    globalForSqlite.__cadenceSqlitePath = dbPath;
  }
  return globalForSqlite.__cadenceSqliteRepo;
}

export async function getRepository(): Promise<{ mode: RuntimeMode; repo: CadenceRepository | null }> {
  const mode = getRuntimeMode();
  if (mode === 'supabase') {
    const client = await createSupabaseServerClient();
    return { mode, repo: new SupabaseCadenceRepository(client) };
  }
  if (mode === 'demo') {
    return { mode, repo: getDemoSqliteRepository() };
  }
  return { mode, repo: null };
}
