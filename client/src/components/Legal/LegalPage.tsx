import { useEffect, useMemo } from 'react';
import { useRecoilValue } from 'recoil';
import MarkdownLite from '~/components/Chat/Messages/Content/MarkdownLite';
import { useGetStartupConfig } from '~/data-provider';
import { useDocumentTitle, useLocalize } from '~/hooks';
import store from '~/store';
import type { PolicyDescriptor } from './policies';
import { normalizePolicyContent, resolvePolicy } from './policies';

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
  const resolution = resolvePolicy(policy);
  const title = policy?.pageTitle ?? localize(descriptor.titleKey);
  const content = useMemo(() => normalizePolicyContent(policy?.pageContent), [policy?.pageContent]);
  const lastUpdated = formatLastUpdated(policy?.lastUpdated, lang);

  const appTitle = startupConfig?.appTitle ?? 'LabsChat';
  useDocumentTitle(`${title} - ${appTitle}`);

  const externalUrl = resolution.kind === 'external' ? resolution.url : undefined;
  useEffect(() => {
    if (externalUrl != null) {
      window.location.replace(externalUrl);
    }
  }, [externalUrl]);

  if (resolution.kind === 'external') {
    return null;
  }

  return (
    <div className="flex w-full flex-col gap-6">
      <header className="space-y-2">
        <h1 className="break-words text-2xl font-semibold text-text-primary sm:text-3xl">
          {title}
        </h1>
        {lastUpdated != null && (
          <p className="text-sm text-text-secondary">
            {localize('com_ui_last_updated')}: {lastUpdated}
          </p>
        )}
      </header>

      <div className="rounded-2xl border border-border-light bg-surface-secondary p-4 shadow-sm sm:p-6 md:p-8">
        {content ? (
          <div className="prose prose-sm dark:prose-invert sm:prose-base w-full min-w-0 !max-w-none text-left !text-text-primary [overflow-wrap:anywhere] sm:text-justify [&_a]:!text-text-primary [&_a]:[overflow-wrap:anywhere] [&_h2]:mt-8 [&_h2]:!text-text-primary [&_h3]:!text-text-primary [&_li]:text-left sm:[&_li]:text-justify [&_p]:text-left sm:[&_p]:text-justify [&_pre]:overflow-x-auto">
            <MarkdownLite content={content} />
          </div>
        ) : (
          <p className="text-base text-text-secondary">{localize('com_ui_policy_unconfigured')}</p>
        )}
      </div>
    </div>
  );
}
