export interface AppConfig {
  port: number;
  totpSecret: string;
  adminToken: string | null;
  databaseUrl: string | null;
  staticDir: string;
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): AppConfig {
  const isProd = env.NODE_ENV === 'production';
  const totpSecret = env.TOTP_SECRET ?? '';
  if (isProd && !totpSecret) {
    throw new Error('TOTP_SECRET e obrigatorio em producao (NODE_ENV=production)');
  }
  return {
    port: Number(env.PORT ?? 8787),
    totpSecret: totpSecret || 'JBSWY3DPEHPK3PXP',
    adminToken: env.ADMIN_TOKEN ?? null,
    databaseUrl: env.DATABASE_URL ?? null,
    staticDir: env.STATIC_DIR ?? ''
  };
}
