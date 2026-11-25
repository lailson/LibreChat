import React from 'react';
import { render, screen } from '@testing-library/react';
import { Progress } from './Progress';

function indicator(): HTMLElement {
  return screen.getByRole('progressbar').firstElementChild as HTMLElement;
}

describe('Progress', () => {
  it('keeps the inverted-surface fill by default and honors reduced motion', () => {
    render(<Progress value={30} aria-label="usage" />);

    expect(screen.getByRole('progressbar', { name: 'usage' })).toHaveAttribute(
      'aria-valuenow',
      '30',
    );
    expect(indicator()).toHaveClass('bg-surface-inverted', 'motion-reduce:transition-none');
    expect(indicator()).toHaveStyle({ transform: 'translateX(-70%)' });
  });

  it.each([
    ['warning', 'bg-status-warning'],
    ['error', 'bg-status-error'],
  ] as const)('uses the semantic %s tone', (tone, token) => {
    render(<Progress value={90} tone={tone} aria-label="usage" />);

    expect(indicator()).toHaveClass(token);
    expect(indicator()).not.toHaveClass('bg-surface-inverted');
  });
});
