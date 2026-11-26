import React from 'react';
import fs from 'fs';
import path from 'path';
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
  CircleHelp,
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
  ['CircleHelpIcon', <CircleHelpIcon key="h" />, CircleHelp],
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
  it.each(cases)('%s draws the Lucide glyph and stays decorative', (_name, element, Glyph) => {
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

/** Built from parts so this guard does not match its own source. */
const RADIX_ICONS_IMPORT = `from '${['@radix-ui', 'react-icons'].join('/')}'`;
const ROOTS = ['../../../../client/src', '..'].map((dir) => path.resolve(__dirname, dir));

function sourceFiles(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      return entry.name === 'node_modules' ? [] : sourceFiles(full);
    }
    return /\.(tsx?|jsx?)$/.test(entry.name) ? [full] : [];
  });
}

describe('client icon library', () => {
  it('imports no icon from @radix-ui/react-icons', () => {
    const offenders = ROOTS.flatMap(sourceFiles).filter((file) =>
      fs.readFileSync(file, 'utf8').includes(RADIX_ICONS_IMPORT),
    );

    expect(
      offenders.map((file) => path.relative(path.resolve(__dirname, '../../../..'), file)),
    ).toEqual([]);
  });
});
