import React from 'react';
import { Pencil } from 'lucide-react';
import { cn } from '~/utils';

type IconProps = {
  className?: string;
  size?: string;
};

const EditIcon: React.ForwardRefExoticComponent<IconProps & React.RefAttributes<SVGSVGElement>> =
  React.forwardRef<SVGSVGElement, IconProps>(
    ({ className = 'icon-md', size = '1.2em' }: IconProps, ref) => (
      <Pencil ref={ref} size={size} aria-hidden="true" className={cn(className)} />
    ),
  );

EditIcon.displayName = 'EditIcon';

export default EditIcon;
