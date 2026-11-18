import { SYSTEM_TENANT_ID } from '@librechat/data-schemas';
import type { AppConfig } from '@librechat/data-schemas';

export type SweepConfigLoader = (options?: {
  tenantId?: string;
  failClosed?: boolean;
}) => Promise<AppConfig | undefined>;

/** Resolves one tenant's deletion configuration without falling back to global config. */
export async function loadTenantSweepConfig(
  tenantId: string,
  loadAppConfig?: SweepConfigLoader,
): Promise<AppConfig> {
  if (
    !tenantId ||
    tenantId === SYSTEM_TENANT_ID ||
    tenantId.length > 128 ||
    !/^[-a-zA-Z0-9_.]+$/.test(tenantId) ||
    !loadAppConfig
  ) {
    throw new Error('Tenant configuration is required for expired file deletion');
  }
  const config = await loadAppConfig({ tenantId, failClosed: true });
  if (!config) {
    throw new Error('Tenant configuration is unavailable for expired file deletion');
  }
  return config;
}
