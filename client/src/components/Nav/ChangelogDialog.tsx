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

/** The dialog shows this many of the most recent releases that have notes; older notes
 *  stay in the file. */
export const SHOWN_RELEASES = 10;

const primaryLanguage = (lang: string) => lang.split('-')[0].toLowerCase();

/** One kind of change under its own heading. */
function NoteGroup({ label, items }: { label: string; items: string[] }) {
  const headingId = useId();

  return (
    <div>
      <h4 id={headingId} className="mb-1 text-sm font-medium text-text-primary">
        {label}
      </h4>
      <ul
        lang={changelogLang}
        aria-labelledby={headingId}
        className="list-disc space-y-2 pl-5 text-sm text-text-secondary"
      >
        {items.map((item, index) => (
          <li key={`${index}-${item}`}>{item}</li>
        ))}
      </ul>
    </div>
  );
}

function ReleaseNotes({ version, novidades, correcoes }: Release) {
  const localize = useLocalize();
  const headingId = useId();

  return (
    <section aria-labelledby={headingId} className="space-y-3">
      <h3 id={headingId} className="text-base font-semibold text-text-primary">
        {localize('com_nav_changelog_version', { version })}
      </h3>
      {novidades.length > 0 && (
        <NoteGroup label={localize('com_nav_changelog_features')} items={novidades} />
      )}
      {correcoes.length > 0 && (
        <NoteGroup label={localize('com_nav_changelog_fixes')} items={correcoes} />
      )}
    </section>
  );
}

const hasNotes = ({ novidades, correcoes }: Release) =>
  novidades.length > 0 || correcoes.length > 0;

/** The releases the dialog lists: one with nothing to tell the user is skipped, not shown empty. */
const shownReleases = () => releases.filter(hasNotes).slice(0, SHOWN_RELEASES);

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
      {shownReleases().map((release) => (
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
