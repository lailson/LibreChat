import { sign } from 'jsonwebtoken';
import type { TCustomConfig } from 'librechat-data-provider';

type SessionConfig = Pick<TCustomConfig, 'registration'>;

/** Existing sessions keep their original absolute expiry, including after rotation. */
export async function resolveRememberedSessionExpiry({
  rememberMe,
  hasSession,
  defaultExpiry,
  config,
  getConfig,
}: {
  rememberMe?: boolean;
  hasSession: boolean;
  defaultExpiry: number;
  config?: SessionConfig;
  getConfig: () => Promise<SessionConfig>;
}): Promise<number> {
  if (hasSession || rememberMe !== true) {
    return defaultExpiry;
  }
  const resolvedConfig = config ?? (await getConfig());
  const rememberedExpiry =
    resolvedConfig.registration?.rememberMeDurationMs ?? 30 * 24 * 60 * 60 * 1000;
  return Math.max(defaultExpiry, rememberedExpiry);
}

/** Bind the device preference to the signed challenge, never to browser storage. */
export function createTwoFactorLoginToken(
  userId: string,
  secret: string,
  rememberMe?: boolean,
): string {
  return sign({ userId, twoFAPending: true, rememberMe: rememberMe === true }, secret, {
    expiresIn: '5m',
  });
}
