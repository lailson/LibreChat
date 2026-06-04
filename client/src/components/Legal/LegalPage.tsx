import { useEffect, useMemo } from 'react';
import { useRecoilValue } from 'recoil';

import type { PolicyDescriptor, TPolicyConfig } from './policies';
import MarkdownLite from '~/components/Chat/Messages/Content/MarkdownLite';
import { useGetStartupConfig } from '~/data-provider';
import { useDocumentTitle, useLocalize } from '~/hooks';
import store from '~/store';

const normalizeContent = (raw: TPolicyConfig['modalContent']): string => {
  if (typeof raw === 'string') {
    return raw;
  }
  if (Array.isArray(raw)) {
    return raw.join('\n');
  }
  return '';
};

const formatLastUpdated = (raw: string | undefined, locale: string): string | null => {
  if (raw == null || raw === '') {
    return null;
  }
  const date = new Date(raw);
  if (Number.isNaN(date.getTime())) {
    return null;
  }
  return new Intl.DateTimeFormat(locale, { timeZone: 'UTC' }).format(date);
};

export default function LegalPage({ descriptor }: { descriptor: PolicyDescriptor }) {
  const localize = useLocalize();
  const lang = useRecoilValue(store.lang);
  const { data: startupConfig } = useGetStartupConfig();

  const policy = startupConfig?.interface?.[descriptor.configKey];
  const externalUrl = policy?.externalUrl;
  const title = policy?.modalTitle ?? localize(descriptor.titleKey);
  const content = useMemo(() => normalizeContent(policy?.modalContent), [policy?.modalContent]);
  const lastUpdated = formatLastUpdated(policy?.lastUpdated, lang);

  const appTitle = startupConfig?.appTitle ?? 'LabsChat';
  useDocumentTitle(`${title} - ${appTitle}`);

  const shouldRedirect = content === '' && externalUrl != null;
  useEffect(() => {
    if (shouldRedirect && externalUrl != null) {
      window.location.replace(externalUrl);
    }
  }, [shouldRedirect, externalUrl]);

  if (shouldRedirect) {
    return null;
  }

  return (
    <div className="bg-surface-primary text-text-primary">
      <div className="mx-auto flex min-h-screen max-w-3xl flex-col gap-6 py-10 pb-5 pt-2 sm:px-8 md:px-10">
        <header className="space-y-2">
          <h1 className="text-3xl font-semibold text-text-primary">{title}</h1>
          {lastUpdated != null && (
            <p className="text-sm text-text-secondary">
              {localize('com_ui_last_updated')}: {lastUpdated}
            </p>
          )}
        </header>

        <div className="space-y-6 rounded-2xl border border-border-light bg-surface-secondary p-6 shadow-sm">
          {content ? (
            <div className="prose dark:prose-invert max-w-none text-justify !text-text-primary [&_li]:text-justify [&_p]:text-justify">
              <MarkdownLite content={content} />
            </div>
          ) : (
            <p className="text-base text-text-secondary">
              {localize('com_ui_policy_unconfigured')}
            </p>
          )}
        </div>
      </div>
    </div>
  );
}
