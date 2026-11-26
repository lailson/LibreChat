import React from 'react';
import { render } from '@testing-library/react';
import {
  Pin,
  Mic,
  Lock,
  User,
  Check,
  Plus,
  Blocks as LucideBlocks,
  Square,
  Trash2,
  PinOff,
  Ellipsis,
  Database,
  CircleQuestionMark,
  FileSearch,
  PanelLeft,
  AudioLines,
  FastForward,
  MessagesSquare,
  X,
  Sparkles as LucideSparkles,
} from 'lucide-react';
import type { LucideIcon } from 'lucide-react';
import {
  Blocks,
  PinIcon,
  Sidebar,
  LockIcon,
  UserIcon,
  DataIcon,
  Sparkles,
  CheckMark,
  CrossIcon,
  DotsIcon,
  TrashIcon,
  VectorIcon,
  SpeechIcon,
  ContinueIcon,
  ListeningIcon,
  CircleHelpIcon,
  MessagesSquared,
  SquirclePlusIcon,
  StopGeneratingIcon,
} from './index';

type Case = [name: string, element: React.ReactElement, glyph: LucideIcon];

/** Generic glyphs of the shared icon set: each wrapper must draw Lucide's glyph so the
 *  client keeps one visual language. Provider marks, file tiles and illustrations are
 *  intentionally outside this list. */
const cases: Case[] = [
  ['Blocks', <Blocks key="b" />, LucideBlocks],
  ['CheckMark', <CheckMark key="c" />, Check],
  ['CircleHelpIcon', <CircleHelpIcon key="h" />, CircleQuestionMark],
  ['ContinueIcon', <ContinueIcon key="co" />, FastForward],
  ['CrossIcon', <CrossIcon key="x" />, X],
  ['DataIcon', <DataIcon key="d" />, Database],
  ['DotsIcon', <DotsIcon key="do" />, Ellipsis],
  ['ListeningIcon', <ListeningIcon key="l" />, Mic],
  ['LockIcon', <LockIcon key="lo" />, Lock],
  ['MessagesSquared', <MessagesSquared key="m" />, MessagesSquare],
  ['PinIcon', <PinIcon key="p" />, Pin],
  ['PinIcon unpin', <PinIcon key="pu" unpin />, PinOff],
  ['Sidebar', <Sidebar key="s" />, PanelLeft],
  ['Sparkles', <Sparkles key="sp" />, LucideSparkles],
  ['SpeechIcon', <SpeechIcon key="sh" />, AudioLines],
  ['SquirclePlusIcon', <SquirclePlusIcon key="sq" />, Plus],
  ['StopGeneratingIcon', <StopGeneratingIcon key="st" />, Square],
  ['TrashIcon', <TrashIcon key="t" />, Trash2],
  ['UserIcon', <UserIcon key="u" />, User],
  ['VectorIcon', <VectorIcon key="v" />, FileSearch],
];

function svgOf(element: React.ReactElement): SVGSVGElement {
  const { container } = render(element);
  const svg = container.querySelector('svg');
  if (!svg) {
    throw new Error('no svg rendered');
  }
  return svg;
}

describe('shared generic icons use Lucide', () => {
  it.each(cases)('%s draws the Lucide glyph', (_name, element, Glyph) => {
    const svg = svgOf(element);
    const expected = svgOf(<Glyph />);

    expect(svg.innerHTML).toBe(expected.innerHTML);
    expect(svg).toHaveClass('lucide');
    expect(svg).toHaveAttribute('aria-hidden', 'true');
  });

  it('keeps the caller className on the rendered glyph', () => {
    expect(svgOf(<TrashIcon className="text-text-secondary" />)).toHaveClass('text-text-secondary');
    expect(svgOf(<Sidebar className="icon-md" />)).toHaveClass('icon-md');
    expect(svgOf(<CircleHelpIcon className="h-4 w-4" />)).toHaveClass('h-4', 'w-4');
  });
});

describe('wrapper appearance contracts', () => {
  const appearances: [React.ReactElement, string, string][] = [
    [<Blocks key="Blocks" />, '24', ''],
    [<CheckMark key="CheckMark" />, '24', 'h-4 w-4'],
    [<ListeningIcon key="ListeningIcon" />, '24', ''],
    [<MessagesSquared key="MessagesSquared" />, '24', ''],
    [<Sidebar key="Sidebar" />, '24', ''],
    [<SpeechIcon key="SpeechIcon" />, '24', ''],
    [<CircleHelpIcon key="CircleHelpIcon" />, '1em', 'icon-md-heavy'],
    [<ContinueIcon key="ContinueIcon" />, '19', 'h-3 w-3'],
    [<CrossIcon key="CrossIcon" />, '1em', 'h-4 w-4'],
    [<DataIcon key="DataIcon" />, '18', 'icon-sm'],
    [<DotsIcon key="DotsIcon" />, '1em', 'h-4 w-4 flex-shrink-0 text-text-secondary'],
    [<LockIcon key="LockIcon" />, '16', ''],
    [<PinIcon key="PinIcon" />, '24', 'icon-sm'],
    [<Sparkles key="Sparkles" />, '24', 'icon-md shrink-0'],
    [<SquirclePlusIcon key="SquirclePlusIcon" />, '1em', 'text-3xl'],
    [<StopGeneratingIcon key="StopGeneratingIcon" />, '1em', 'h-3 w-3 text-text-secondary'],
    [<TrashIcon key="TrashIcon" />, '1em', 'icon-md h-4 w-4'],
    [<UserIcon key="UserIcon" />, '18', ''],
    [<VectorIcon key="VectorIcon" />, '20', ''],
  ];
  it.each(appearances)('preserves size and default classes (%#)', (element, size, classes) => {
    const svg = svgOf(element);
    expect(svg).toHaveAttribute('width', size);
    expect(svg).toHaveAttribute('height', size);
    for (const name of classes.split(' ').filter(Boolean)) {
      expect(svg).toHaveClass(name);
    }
  });

  it('forwards configurable sizes', () => {
    for (const element of [
      <CircleHelpIcon key="CircleHelpIcon" size="2em" />,
      <Sparkles key="Sparkles" size={32} />,
    ]) {
      const svg = svgOf(element);
      expect(svg).toHaveAttribute('width', String(element.props.size));
      expect(svg).toHaveAttribute('height', String(element.props.size));
    }
  });

  it('keeps the stop glyph stroke heavier', () => {
    expect(svgOf(<StopGeneratingIcon key="StopGeneratingIcon" />)).toHaveAttribute(
      'stroke-width',
      '2.5',
    );
  });

  it('continues horizontally without rotation', () => {
    const svg = svgOf(<ContinueIcon key="ContinueIcon" />);
    expect(svg).not.toHaveAttribute('transform');
    expect(svg.getAttribute('class')).not.toMatch(/rotate/);
    expect(svg.style.transform).toBe('');
  });

  it.each(['icon-md', 'icon-sm'])('keeps trash at stroke 2 with legacy %s sizing', (className) => {
    expect(svgOf(<TrashIcon key="TrashIcon" className={className} />)).toHaveStyle({
      strokeWidth: '2',
    });
  });
});
