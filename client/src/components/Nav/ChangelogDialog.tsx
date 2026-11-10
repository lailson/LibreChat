import { memo, useId, useRef, useState, useLayoutEffect } from 'react';
import { useTranslation } from 'react-i18next';
import {
  OGDialog,
  OGDialogTitle,
  OGDialogHeader,
  OGDialogContent,
  OGDialogDescription,
} from '@librechat/client';
import type { RefObject } from 'react';
import type { Release } from '~/changelog';
import { changelogLang, releases } from '~/changelog';
import { useLocalize } from '~/hooks';

/** The dialog shows the most recent releases only; older notes stay in the file. */
export const SHOWN_RELEASES = 10;

const primaryLanguage = (lang: string) => lang.split('-')[0].toLowerCase();

function ReleaseNotes({ version, items }: Release) {
  const localize = useLocalize();
  const headingId = useId();

  return (
    <section aria-labelledby={headingId}>
      <h3 id={headingId} className="mb-2 text-sm font-semibold text-text-primary">
        {localize('com_nav_changelog_version', { version })}
      </h3>
      <ul lang={changelogLang} className="list-disc space-y-2 pl-5 text-sm text-text-secondary">
        {items.map((item, index) => (
          <li key={`${index}-${item}`}>{item}</li>
        ))}
      </ul>
    </section>
  );
}

/** Takes keyboard focus only while the notes overflow, so the keys can scroll them. */
function ReleaseList() {
  const listRef = useRef<HTMLDivElement>(null);
  const [scrollable, setScrollable] = useState(false);

  useLayoutEffect(() => {
    const el = listRef.current;
    if (!el) {
      return;
    }
    const measure = () => setScrollable(el.scrollHeight > el.clientHeight);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  return (
    <div
      ref={listRef}
      role="group"
      tabIndex={scrollable ? 0 : undefined}
      className="max-h-[60vh] space-y-6 overflow-y-auto pr-1"
    >
      {releases.slice(0, SHOWN_RELEASES).map((release) => (
        <ReleaseNotes key={release.version} {...release} />
      ))}
    </div>
  );
}

/** Mounted only while open, so it takes no `open` prop. */
function ChangelogDialog({
  onOpenChange,
  triggerRef,
}: {
  onOpenChange: (open: boolean) => void;
  triggerRef?: RefObject<HTMLButtonElement | HTMLDivElement | null>;
}) {
  const localize = useLocalize();
  const { i18n } = useTranslation();
  const notesInOtherLanguage = primaryLanguage(i18n.language) !== primaryLanguage(changelogLang);

  return (
    <OGDialog open onOpenChange={onOpenChange} triggerRef={triggerRef}>
      <OGDialogContent className="w-11/12 max-w-lg">
        <OGDialogHeader>
          <OGDialogTitle>{localize('com_nav_changelog')}</OGDialogTitle>
          <OGDialogDescription>
            {localize('com_nav_changelog_description')}
            {notesInOtherLanguage && (
              <span className="block">{localize('com_nav_changelog_lang_notice')}</span>
            )}
          </OGDialogDescription>
        </OGDialogHeader>
        <ReleaseList />
      </OGDialogContent>
    </OGDialog>
  );
}

export default memo(ChangelogDialog);
