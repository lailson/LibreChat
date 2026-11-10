import { memo, useId } from 'react';
import {
  OGDialog,
  OGDialogTitle,
  OGDialogHeader,
  OGDialogContent,
  OGDialogDescription,
} from '@librechat/client';
import type { RefObject } from 'react';
import { changelogLang, releases } from '~/changelog';
import { useLocalize } from '~/hooks';

function ReleaseNotes({ version, items }: { version: string; items: string[] }) {
  const localize = useLocalize();
  const headingId = useId();

  return (
    <section aria-labelledby={headingId}>
      <h3 id={headingId} className="mb-2 text-sm font-semibold text-text-primary">
        {localize('com_nav_changelog_version', { version })}
      </h3>
      <ul lang={changelogLang} className="list-disc space-y-2 pl-5 text-sm text-text-secondary">
        {items.map((item) => (
          <li key={item}>{item}</li>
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

  return (
    <OGDialog open={open} onOpenChange={onOpenChange} triggerRef={triggerRef}>
      <OGDialogContent className="w-11/12 max-w-lg">
        <OGDialogHeader>
          <OGDialogTitle>{localize('com_nav_changelog')}</OGDialogTitle>
          <OGDialogDescription>{localize('com_nav_changelog_description')}</OGDialogDescription>
        </OGDialogHeader>
        <div className="space-y-6">
          {releases.map((release) => (
            <ReleaseNotes key={release.version} version={release.version} items={release.items} />
          ))}
        </div>
      </OGDialogContent>
    </OGDialog>
  );
}

export default memo(ChangelogDialog);
