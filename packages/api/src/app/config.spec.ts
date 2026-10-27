import type { AppConfig } from '@librechat/data-schemas';
import { getBalanceConfig } from './config';

describe('getBalanceConfig', () => {
  it('keeps the audit reconcile schedule out of what reaches the startup config', () => {
    const appConfig = {
      balance: {
        enabled: true,
        startBalance: 1000,
        auditReconcile: {
          enabled: true,
          schedule: '0 4 * * *',
          timezone: 'America/Sao_Paulo',
          windowHours: 48,
        },
      },
    } as AppConfig;

    const balance = getBalanceConfig(appConfig);

    expect(balance).toMatchObject({ enabled: true, startBalance: 1000 });
    expect(balance).not.toHaveProperty('auditReconcile');
    expect(appConfig.balance?.auditReconcile?.enabled).toBe(true);
  });
});
