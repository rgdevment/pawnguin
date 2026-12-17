export interface RankingSecrets {
  ACCOUNT_SECRET?: string;
  TURNSTILE_SITE_KEY?: string;
  TURNSTILE_SECRET?: string;
  ADMIN_TOKEN?: string;
  DEBUG_RECORDS?: string;
}

export type RankingEnv = Env & RankingSecrets;
