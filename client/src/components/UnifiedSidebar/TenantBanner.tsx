import { useState } from 'react';
import { TENANT_BANNER } from '~/utils/logoPath';
import { useGetStartupConfig } from '~/data-provider';
import { useLocalize, useAppTitle } from '~/hooks';

/** Optional tenant brand banner pinned to the bottom of the expanded sidebar. */
export default function TenantBanner() {
  const localize = useLocalize();
  const appTitle = useAppTitle();
  const { data: startupConfig } = useGetStartupConfig();
  const [erroredBannerSrc, setErroredBannerSrc] = useState<string | null>(null);

  if (startupConfig?.interface?.tenantBanner !== true) {
    return null;
  }

  const brandLogoSrc = startupConfig.interface.tenantBannerPath ?? TENANT_BANNER;
  const bannerError = erroredBannerSrc === brandLogoSrc;

  return (
    <div className="shrink-0 px-3 pt-2">
      {brandLogoSrc && !bannerError ? (
        <img
          src={brandLogoSrc}
          alt={localize('com_ui_logo', { 0: appTitle })}
          /** Altura teto-padronizada (21/09: logos de tenant gigantes na
           *  sidebar — SEBRAE/SESI ocupavam a gaveta inteira). w-auto +
           *  centralizado: quadradas e horizontais no mesmo corpo visual. */
          className="mx-auto max-h-16 w-auto object-contain"
          onError={() => setErroredBannerSrc(brandLogoSrc)}
        />
      ) : (
        <div className="flex w-full items-center justify-center rounded-xl bg-surface-tertiary px-3 py-2 text-center text-sm font-semibold text-text-primary">
          {appTitle}
        </div>
      )}
    </div>
  );
}
