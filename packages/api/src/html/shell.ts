import { logger } from '@librechat/data-schemas';
import type { ConfiguredFooterSource } from './footer';
import { injectConfiguredFooterBootstrap } from './footer';
import { injectSocialMeta } from './socialMeta';

/** The deployment's settings the shell carries, as the server holds them at boot. */
export interface IndexShellSource {
  env: {
    APP_TITLE?: string;
    APP_DESCRIPTION?: string;
    CUSTOM_FOOTER?: string;
    DOMAIN_CLIENT?: string;
  };
  /** The deployment's base interface config; overrides resolve later, in `/api/config`. */
  interfaceConfig?: ConfiguredFooterSource['interfaceConfig'];
  /** Directory the shell is served from. */
  distDir: string;
}

/**
 * Prepares the build's `index.html` for this deployment, once, at boot: the
 * base href for a subpath, the configured-footer answer and the brand's title
 * and link preview tags. Every request is served this one shell, so nothing
 * here may depend on the caller.
 *
 * A malformed `DOMAIN_CLIENT` throws, as boot always has; one that parses but
 * is not http(s) still sets the base href and only loses the preview image.
 */
export const buildIndexShell = (html: string, source: IndexShellSource): string => {
  const { env } = source;
  const clientUrl = env.DOMAIN_CLIENT ? new URL(env.DOMAIN_CLIENT) : null;
  const pathname = clientUrl?.pathname ?? '/';
  const basePath = pathname.endsWith('/') ? pathname : `${pathname}/`;
  const isWeb = clientUrl?.protocol === 'http:' || clientUrl?.protocol === 'https:';
  /* `undefined` (unset) previews quietly; `null` (not http(s)) warns. */
  let siteRoot: string | null | undefined;
  if (clientUrl != null) {
    siteRoot = isWeb ? `${clientUrl.origin}${basePath}` : null;
  }

  let shell = html;
  if (basePath !== '/') {
    logger.info(`Setting base href to ${basePath}`);
    shell = shell.replace(/base href="\/"/, () => `base href="${basePath}"`);
  }

  /* The composer lays out against whether a footer bar sits beneath it, and
     `/api/config` answers that only after it has painted. */
  shell = injectConfiguredFooterBootstrap(shell, {
    customFooter: env.CUSTOM_FOOTER,
    interfaceConfig: source.interfaceConfig,
  });

  return injectSocialMeta(shell, {
    appTitle: env.APP_TITLE,
    appDescription: env.APP_DESCRIPTION,
    siteRoot,
    distDir: source.distDir,
  });
};
