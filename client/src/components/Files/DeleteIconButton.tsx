import React from 'react';
import { Button, TrashIcon } from '@librechat/client';

import useLocalize from '~/hooks/useLocalize';

type DeleteIconButtonProps = {
  onClick: () => void;
};

export default function DeleteIconButton({ onClick }: DeleteIconButtonProps) {
  const localize = useLocalize();
  return (
    <div className="w-fit">
      <Button
        aria-label={localize('com_ui_delete')}
        variant="destructive"
        className="p-3"
        onClick={onClick}
      >
        <TrashIcon />
      </Button>
    </div>
  );
}
