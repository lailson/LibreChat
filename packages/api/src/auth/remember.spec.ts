import { verify } from 'jsonwebtoken';
import { createTwoFactorLoginToken, resolveRememberedSessionExpiry } from './remember';

const week = 7 * 24 * 60 * 60 * 1000;
const month = 30 * 24 * 60 * 60 * 1000;

describe('remembered login sessions', () => {
  it.each([undefined, false])(
    'preserves the default for %s without loading config',
    async (rememberMe) => {
      const getConfig = jest.fn();
      await expect(
        resolveRememberedSessionExpiry({
          rememberMe,
          hasSession: false,
          defaultExpiry: week,
          getConfig,
        }),
      ).resolves.toBe(week);
      expect(getConfig).not.toHaveBeenCalled();
    },
  );

  it('extends only explicitly remembered new sessions', async () => {
    const getConfig = jest.fn().mockResolvedValue({});
    await expect(
      resolveRememberedSessionExpiry({
        rememberMe: true,
        hasSession: false,
        defaultExpiry: week,
        getConfig,
      }),
    ).resolves.toBe(month);
    expect(getConfig).toHaveBeenCalledTimes(1);
  });

  it('reuses loaded configuration and never shortens the current default', async () => {
    const getConfig = jest.fn();
    for (const duration of [week / 2, month * 2]) {
      await expect(
        resolveRememberedSessionExpiry({
          rememberMe: true,
          hasSession: false,
          defaultExpiry: week,
          config: { registration: { rememberMeDurationMs: duration } },
          getConfig,
        }),
      ).resolves.toBe(Math.max(week, duration));
    }
    expect(getConfig).not.toHaveBeenCalled();
  });

  it('does not change lifetime when rotating an existing session', async () => {
    const getConfig = jest.fn();
    await expect(
      resolveRememberedSessionExpiry({
        rememberMe: true,
        hasSession: true,
        defaultExpiry: week,
        getConfig,
      }),
    ).resolves.toBe(week);
    expect(getConfig).not.toHaveBeenCalled();
  });

  it.each([undefined, false, true])(
    'signs the preference into the 2FA challenge: %s',
    (rememberMe) => {
      const token = createTwoFactorLoginToken('operator-id', 'test-secret', rememberMe);
      expect(verify(token, 'test-secret')).toMatchObject({
        userId: 'operator-id',
        twoFAPending: true,
        rememberMe: rememberMe === true,
      });
      expect(() => verify(token, 'wrong-secret')).toThrow();
    },
  );
});
