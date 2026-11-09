import os from 'os';
import fs from 'fs';
import path from 'path';
import express from 'express';
import request from 'supertest';
import { logger } from '@librechat/data-schemas';
import { createTenantManifestHandler } from './manifest';

jest.mock('@librechat/data-schemas', () => ({
  logger: { warn: jest.fn() },
}));

const appFor = (appTitle: string | undefined, distDir: string) => {
  const app = express();
  app.get('/manifest.webmanifest', createTenantManifestHandler({ appTitle, distDir }));
  app.use(express.static(distDir));
  return app;
};

describe('createTenantManifestHandler', () => {
  let distDir: string;

  beforeEach(() => {
    jest.clearAllMocks();
    distDir = fs.mkdtempSync(path.join(os.tmpdir(), 'manifest-'));
    fs.writeFileSync(
      path.join(distDir, 'manifest.webmanifest'),
      JSON.stringify({ name: 'LabsChat', short_name: 'LabsChat', display: 'standalone' }),
    );
  });

  afterEach(() => {
    fs.rmSync(distDir, { recursive: true, force: true });
  });

  it("names the manifest after the tenant and keeps the build's other fields", async () => {
    const response = await request(appFor('Sebrae "PI" $&', distDir)).get('/manifest.webmanifest');

    expect(response.status).toBe(200);
    expect(response.headers['cache-control']).toBe('no-store');
    expect(response.headers['content-type']).toContain('application/manifest+json');
    expect(JSON.parse(response.text)).toEqual({
      name: 'Sebrae "PI" $&',
      short_name: 'Sebrae "PI" $&',
      display: 'standalone',
    });
  });

  it('falls through to the static file without APP_TITLE', async () => {
    for (const title of [undefined, '   ']) {
      const response = await request(appFor(title, distDir)).get('/manifest.webmanifest');

      expect(response.status).toBe(200);
      expect(JSON.parse(response.text).name).toBe('LabsChat');
    }
    expect(logger.warn).not.toHaveBeenCalled();
  });

  it.each([
    ['invalid', () => fs.writeFileSync(path.join(distDir, 'manifest.webmanifest'), '{not json')],
    ['missing', () => fs.rmSync(path.join(distDir, 'manifest.webmanifest'))],
  ])('falls through and warns when the manifest is %s', async (_case, breakManifest) => {
    breakManifest();
    const app = express();
    app.get(
      '/manifest.webmanifest',
      createTenantManifestHandler({ appTitle: 'Tenant', distDir }),
      (_req, res) => {
        res.send('next handler');
      },
    );

    const response = await request(app).get('/manifest.webmanifest');

    expect(response.text).toBe('next handler');
    expect(logger.warn).toHaveBeenCalledTimes(1);
  });
});
