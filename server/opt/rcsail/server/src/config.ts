export function getPublicSiteBaseUrl(): string {
  const raw = (process.env.SITE_ADDRESS || '').trim();
  if (!raw) throw new Error('SITE_ADDRESS must be set');
  const withProto = /^https?:\/\//i.test(raw) ? raw : `https://${raw}`;
  return withProto.replace(/\/+$/, '');
}

export function validateStartupConfig(): void {
  const errors: string[] = [];
  const isPlaceholder = (v: string) => /changeme|dev-secret|placeholder/i.test(v);

  const jwtSecret = (process.env.JWT_SECRET || '').trim();
  if (!jwtSecret || jwtSecret.length < 32 || isPlaceholder(jwtSecret)) {
    errors.push('JWT_SECRET must be set to a non-placeholder value of at least 32 characters');
  }

  const dbUrl = (process.env.DATABASE_URL || '').trim();
  if (!dbUrl || isPlaceholder(dbUrl)) {
    errors.push('DATABASE_URL must be set without placeholder passwords');
  }

  const lkSecret = (process.env.LIVEKIT_API_SECRET || '').trim();
  if (!lkSecret || lkSecret.length < 32 || isPlaceholder(lkSecret)) {
    errors.push('LIVEKIT_API_SECRET must be set to a non-placeholder value of at least 32 characters');
  }

  const site = (process.env.SITE_ADDRESS || '').trim();
  if (!site) {
    errors.push('SITE_ADDRESS must be set');
  }

  const rawOtpExp = (process.env.OTP_EXPIRY_MINUTES || '').trim();
  if (rawOtpExp) {
    const n = Number(rawOtpExp);
    if (!Number.isInteger(n) || n < 1 || n > 120) {
      errors.push('OTP_EXPIRY_MINUTES must be an integer between 1 and 120');
    }
  }

  const rawTz = (process.env.DEFAULT_TIMEZONE || '').trim();
  if (rawTz) {
    try {
      new Intl.DateTimeFormat('en-GB', { timeZone: rawTz });
    } catch {
      errors.push(`DEFAULT_TIMEZONE is not a valid IANA timezone: ${rawTz}`);
    }
  }

  if (errors.length > 0) {
    console.error('[FATAL] Startup configuration validation failed:');
    for (const err of errors) console.error(`  - ${err}`);
    process.exit(1);
  }
}
