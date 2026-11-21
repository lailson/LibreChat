import { ThemeSelector } from '@librechat/client';
import { TStartupConfig } from 'librechat-data-provider';
import { ErrorMessage } from '~/components/Auth/ErrorMessage';
import { TranslationKeys, useLocalize } from '~/hooks';
import { DEV_LOGO, PLATFORM_IMAGE, TENANT_BANNER } from '~/utils/logoPath';
import { Banner } from '../Banners';
import Footer from './Footer';
import SocialLoginRender from './SocialLoginRender';

function AuthLayout({
  children,
  header,
  isFetching,
  startupConfig,
  startupConfigError,
  pathname,
  error,
}: {
  children: React.ReactNode;
  header: React.ReactNode;
  isFetching: boolean;
  startupConfig: TStartupConfig | null | undefined;
  startupConfigError: unknown | null | undefined;
  pathname: string;
  error: TranslationKeys | null;
}) {
  const localize = useLocalize();

  const hasStartupConfigError = startupConfigError !== null && startupConfigError !== undefined;
  const DisplayError = () => {
    if (hasStartupConfigError) {
      return (
        <div className="mx-auto sm:max-w-sm">
          <ErrorMessage>{localize('com_auth_error_login_server')}</ErrorMessage>
        </div>
      );
    } else if (error === 'com_auth_error_invalid_reset_token') {
      return (
        <div className="mx-auto sm:max-w-sm">
          <ErrorMessage>
            {localize('com_auth_error_invalid_reset_token')}{' '}
            <a className="font-semibold text-brand-primary hover:underline" href="/forgot-password">
              {localize('com_auth_click_here')}
            </a>{' '}
            {localize('com_auth_to_try_again')}
          </ErrorMessage>
        </div>
      );
    } else if (error != null && error) {
      return (
        <div className="mx-auto sm:max-w-sm">
          <ErrorMessage>{localize(error)}</ErrorMessage>
        </div>
      );
    }
    return null;
  };

  return (
    <div className="relative flex min-h-screen flex-col overflow-hidden bg-surface-primary">
      <Banner />

      {/* md:items-stretch — em telas médias+ o card estica pela altura
          disponível em vez de centrar no próprio min-h de 560px: a coluna da
          imagem (object-cover) acompanha e o fundo da página deixa de aparecer
          como faixa do fundo da página entre o card e o rodapé. Abaixo de md a coluna da
          imagem é hidden e o centrado segue valendo. */}
      <div className="relative z-10 flex flex-1 items-center justify-center px-4 py-8 md:items-stretch md:px-8">
        <div className="grid w-full max-w-5xl overflow-hidden rounded-3xl border border-border-light bg-surface-dialog shadow-2xl backdrop-blur-md md:grid-cols-2">
          <section className="hidden min-h-[560px] overflow-hidden md:flex">
            <img
              /* caminho do startup config com cache-buster `?v=N` (inventário,
                 mesmo fluxo do banner); sem ele, o asset fixo do bundle */
              src={startupConfig?.interface?.platformImagePath ?? PLATFORM_IMAGE}
              className="h-full w-full object-cover"
              alt=""
              aria-hidden="true"
            />
          </section>

          <section className="flex min-h-[560px] flex-col justify-center px-6 py-8 sm:px-10">
            <div className="mb-6 flex h-20 items-center justify-center">
              {startupConfig?.interface?.tenantBanner === true ? (
                <img
                  src={startupConfig?.interface?.tenantBannerPath ?? TENANT_BANNER}
                  className="h-full w-full object-contain"
                  alt={localize('com_ui_logo', {
                    0: startupConfig?.appTitle ?? import.meta.env.VITE_APP_TITLE ?? 'LabsChat',
                  })}
                />
              ) : (
                <span className="inline-block rounded-xl bg-surface-tertiary px-4 py-2 font-sans text-3xl font-semibold tracking-tight text-text-primary">
                  {startupConfig?.appTitle ?? import.meta.env.VITE_APP_TITLE ?? 'LabsChat'}
                </span>
              )}
            </div>

            <DisplayError />

            <h1
              className="mb-4 min-h-8 text-center text-2xl font-semibold text-text-primary"
              style={{ userSelect: 'none' }}
              aria-hidden={!header || hasStartupConfigError || isFetching}
            >
              {!hasStartupConfigError && !isFetching && header ? header : null}
            </h1>

            {children}
            {!pathname.includes('2fa') &&
              (pathname.includes('login') || pathname.includes('register')) && (
                <SocialLoginRender startupConfig={startupConfig} />
              )}
          </section>
        </div>
      </div>

      <div className="fixed bottom-2 right-2 z-30">
        <ThemeSelector />
      </div>
      <footer className="relative z-20 flex items-center justify-between px-4 pb-4 md:px-6">
        <Footer startupConfig={startupConfig} />
        <div className="flex items-center gap-2">
          <img
            src={DEV_LOGO}
            className="h-7 w-7 object-contain"
            alt={localize('com_ui_logo', { 0: 'Capybara Labs' })}
          />
          <div className="hidden h-7 flex-col justify-center whitespace-nowrap md:flex">
            {/* eslint-disable-next-line i18next/no-literal-string */}
            <p className="text-xs font-semibold leading-[0.875rem] text-text-primary">
              LabsChat.Ai
            </p>
            {/* eslint-disable-next-line i18next/no-literal-string */}
            <p className="text-[0.625rem] leading-[0.875rem] text-text-secondary">
              by Capybara Labs
            </p>
          </div>
        </div>
      </footer>
    </div>
  );
}

export default AuthLayout;
