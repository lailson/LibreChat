import React from 'react';
import { CircleCheck } from 'lucide-react';
import * as Select from '@ariakit/react/select';
import type { Option } from '~/common';
import { cn } from '~/utils/';
import './Dropdown.css';

interface DropdownProps {
  value?: string;
  label?: string;
  onChange: (value: string) => void;
  options: (string | Option | { divider: true })[];
  className?: string;
  sizeClasses?: string;
  testId?: string;
  icon?: React.ReactNode;
  iconOnly?: boolean;
  renderValue?: (option: Option) => React.ReactNode;
  ariaLabel?: string;
  'aria-labelledby'?: string;
  portal?: boolean;
}

const isDivider = (item: string | Option | { divider: true }): item is { divider: true } =>
  typeof item === 'object' && 'divider' in item;

const isOption = (item: string | Option | { divider: true }): item is Option =>
  typeof item === 'object' && 'value' in item && 'label' in item;

const Dropdown: React.FC<DropdownProps> = ({
  value: selectedValue,
  label = '',
  onChange,
  options,
  className = '',
  sizeClasses,
  testId = 'dropdown-menu',
  icon,
  iconOnly = false,
  renderValue,
  ariaLabel,
  'aria-labelledby': ariaLabelledBy,
  portal = true,
}) => {
  const handleChange = (value: string) => {
    onChange(value);
  };

  const selectProps = Select.useSelectStore({
    value: selectedValue,
    setValue: handleChange,
  });

  const getOptionObject = (val: string | undefined): Option | undefined => {
    if (val == null || val === '') {
      return undefined;
    }
    return options
      .filter((o) => !isDivider(o))
      .map((o) => (typeof o === 'string' ? { value: o, label: o } : o))
      .find((o) => isOption(o) && o.value === val) as Option | undefined;
  };

  const getOptionLabel = (currentValue: string | undefined) => {
    if (currentValue == null || currentValue === '') {
      return '';
    }
    const option = getOptionObject(currentValue);
    return option ? option.label : currentValue;
  };

  return (
    <div className={cn('relative', className)}>
      <Select.Select
        store={selectProps}
        className={cn(
          'focus:ring-offset-ring-offset relative inline-flex items-center justify-between rounded-xl border border-input bg-background px-3 py-2 text-sm text-text-primary transition-all duration-200 ease-in-out hover:bg-accent hover:text-accent-foreground focus:ring-ring-primary',
          iconOnly ? 'size-10' : 'w-fit gap-2',
          className,
        )}
        data-testid={testId}
        aria-label={ariaLabel}
        aria-labelledby={ariaLabelledBy}
      >
        <div className="flex w-full items-center gap-2">
          {icon}
          {!iconOnly && (
            <span className="block truncate">
              {label}
              {(() => {
                const matchedOption = getOptionObject(selectedValue);
                if (matchedOption && renderValue) {
                  return renderValue(matchedOption);
                }
                return getOptionLabel(selectedValue);
              })()}
            </span>
          )}
        </div>
        {!iconOnly && <Select.SelectArrow />}
      </Select.Select>
      <Select.SelectPopover
        portal={portal}
        store={selectProps}
        className={cn(
          'popover-ui z-40 text-sm',
          sizeClasses,
          className,
          'max-h-[80vh] overflow-y-auto',
          '[pointer-events:auto]', // Override body's pointer-events:none when in modal
        )}
      >
        {options.map((item, index) => {
          if (isDivider(item)) {
            return <div key={`divider-${index}`} className="my-1 border-t border-border-heavy" />;
          }

          const option = typeof item === 'string' ? { value: item, label: item } : item;
          if (!isOption(option)) {
            return null;
          }

          return (
            <Select.SelectItem
              key={`option-${index}`}
              value={String(option.value)}
              className="select-item"
              data-theme={option.value}
            >
              <div className="flex w-full items-center gap-2">
                {option.icon != null && <span>{option.icon as React.ReactNode}</span>}
                <span className="block truncate">{option.label}</span>
                {selectedValue === option.value && (
                  <span className="ml-auto pl-2">
                    <CircleCheck aria-hidden="true" className="icon-md block group-hover:hidden" />
                  </span>
                )}
              </div>
            </Select.SelectItem>
          );
        })}
      </Select.SelectPopover>
    </div>
  );
};

export default Dropdown;
