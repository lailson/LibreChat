import { SYSTEM_TENANT_ID, tenantStorage } from '@librechat/data-schemas';

/** Runs an administrative CLI operation in the explicitly selected tenant. */
export function runWithTenantCli<T>(
  tenantId: string | undefined,
  task: () => Promise<T>,
): Promise<T> {
  if (
    !tenantId ||
    tenantId === SYSTEM_TENANT_ID ||
    tenantId.length > 128 ||
    !/^[-a-zA-Z0-9_.]+$/.test(tenantId)
  ) {
    throw new Error('A valid tenant ID is required');
  }
  return tenantStorage.run({ tenantId }, task);
}
