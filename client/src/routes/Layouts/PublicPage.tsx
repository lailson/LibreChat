import { Outlet, useNavigate } from 'react-router-dom';
import { useGetStartupConfig } from '~/data-provider';
import { useLocalize } from '~/hooks';
import { FAVICON_96 } from '~/utils/logoPath';

const CONTAINER = 'mx-auto w-full max-w-4xl px-5 sm:px-8 md:px-10';

export default function PublicPageLayout() {
  const localize = useLocalize();
  const navigate = useNavigate();
  const { data: startupConfig } = useGetStartupConfig({
    enabled: true,
  });

  return (
    <div className="min-h-screen bg-surface-primary text-text-primary">
      <header className="bg-surface-secondary/70 supports-[backdrop-filter]:bg-surface-secondary/50 border-b border-border-light backdrop-blur">
        <div className={`${CONTAINER} flex items-center justify-between py-4`}>
          <div className="flex items-center gap-3">
            <span className="flex size-10 shrink-0 items-center justify-center">
              <img
                src={FAVICON_96}
                alt=""
                aria-hidden="true"
                className="size-8 rounded-md object-cover"
              />
            </span>
            <span className="text-lg font-semibold text-text-primary">
              {startupConfig?.appTitle ?? 'LabsChat'}
            </span>
          </div>
          <nav className="flex items-center gap-4 text-sm font-medium">
            <button
              onClick={() => navigate(-1)}
              className="rounded-lg bg-surface-submit px-3 py-2 text-white transition-colors hover:bg-surface-submit-hover"
            >
              {localize('com_ui_back')}
            </button>
          </nav>
        </div>
      </header>

      <main className={`${CONTAINER} py-10`}>
        <Outlet />
      </main>
    </div>
  );
}
