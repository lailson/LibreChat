import { memo, useId } from 'react';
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
const SHOWN_RELEASES = 10;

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

function ChangelogDialog({
  open,
  onOpenChange,
  triggerRef,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  triggerRef?: RefObject<HTMLButtonElement | HTMLDivElement | null>;
}) {
  const localize = useLocalize();
  const { i18n } = useTranslation();
  const notesInOtherLanguage = primaryLanguage(i18n.language) !== primaryLanguage(changelogLang);

  return (
    <OGDialog open={open} onOpenChange={onOpenChange} triggerRef={triggerRef}>
      <OGDialogContent className="w-11/12 max-w-lg">
        <OGDialogHeader>
          <OGDialogTitle>{localize('com_nav_changelog')}</OGDialogTitle>
          <OGDialogDescription>
            {localize('com_nav_changelog_description')}
            {notesInOtherLanguage && ` ${localize('com_nav_changelog_lang_notice')}`}
          </OGDialogDescription>
        </OGDialogHeader>
        {/* Focusable so a keyboard user can scroll notes taller than the dialog. */}
        <div
          role="region"
          tabIndex={0}
          aria-label={localize('com_nav_changelog')}
          className="max-h-[60vh] space-y-6 overflow-y-auto pr-1"
        >
          {releases.slice(0, SHOWN_RELEASES).map((release) => (
            <ReleaseNotes key={release.version} {...release} />
          ))}
        </div>
      </OGDialogContent>
    </OGDialog>
  );
}

export default memo(ChangelogDialog);
