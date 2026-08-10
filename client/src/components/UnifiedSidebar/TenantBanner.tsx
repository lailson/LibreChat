import { TENANT_BANNER } from '~/utils/logoPath';
import { useGetStartupConfig } from '~/data-provider';
import { useLocalize, useAppTitle } from '~/hooks';

/** Optional tenant brand banner pinned to the bottom of the expanded sidebar. */
export default function TenantBanner() {
  const localize = useLocalize();
  const appTitle = useAppTitle();
  const { data: startupConfig } = useGetStartupConfig();

  if (startupConfig?.interface?.tenantBanner !== true) {
    return null;
  }

  return (
    <div className="shrink-0 px-3 pt-2">
      <img
        src={startupConfig.interface.tenantBannerPath ?? TENANT_BANNER}
        alt={localize('com_ui_logo', { 0: appTitle })}
        className="h-auto w-full object-contain"
      />
    </div>
  );
}
