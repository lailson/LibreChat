import React, { useState } from 'react';
import { atom } from 'jotai';
import { render, act } from '@testing-library/react';
import type { TAttachment, TMessage } from 'librechat-data-provider';
import type { ShownMedia } from '~/Providers/MediaContext';
import { buildAttachmentsByName, resolveAncestorMedia } from '~/utils/media';
import { img as MarkdownImage } from '../MarkdownComponents';
import { MediaContext } from '~/Providers/MediaContext';
import Attachment from '../Parts/Attachment';

jest.mock('librechat-data-provider', () => ({
  ...jest.requireActual('librechat-data-provider'),
  apiBaseUrl: () => 'https://chat.example.com',
}));

jest.mock('~/hooks', () => ({
  useLocalize: () => (key: string) => key,
  useAttachmentPreviewSync: () => ({ status: 'ready', previewError: undefined, isPolling: false }),
  useExpandCollapse: () => ({ style: {}, ref: { current: null } }),
}));

jest.mock('~/components/Chat/Messages/Content/Image', () => ({
  __esModule: true,
  default: ({ imagePath }: { imagePath: string }) => (
    <img alt="" data-testid="card-image" src={imagePath} />
  ),
}));

/** The chart from the task #448 reproduction: the code run stored it under
 *  `/images/…`, and the reply embedded it as `/mnt/data/grafico_y_x2.png`. */
const chart = {
  file_id: 'f-chart',
  filename: 'grafico_y_x2.png',
  filepath: '/images/u1/7e8e71cc-grafico_y_x2.png',
  width: 1050,
  height: 700,
  toolCallId: 'call-1',
} as unknown as TAttachment;

const served = `https://chat.example.com${chart.filepath}`;

function Turn({
  attachments,
  src,
  showCard,
  resolvePriorMedia,
}: {
  attachments: TAttachment[];
  src: string;
  showCard: boolean;
  resolvePriorMedia?: (src: string) => TAttachment | undefined;
}) {
  const [shownMediaAtom] = useState(() => atom<ShownMedia>(new Map<string, number>()));
  const media = {
    attachmentsByName: buildAttachmentsByName(attachments),
    resolvePriorMedia,
    shownMediaAtom,
  };
  return (
    <MediaContext.Provider value={media}>
      {showCard && attachments.map((a) => <Attachment key={a.filepath} attachment={a} />)}
      <div data-testid="markdown">
        <MarkdownImage src={src} alt="Gráfico de y = x²" />
      </div>
    </MediaContext.Provider>
  );
}

const inlineImage = (container: HTMLElement) =>
  container.querySelector('[data-testid="markdown"] img');

describe('inline chart already shown as the code output (same turn)', () => {
  it('draws the chart once: the card stays, the inline copy is dropped', () => {
    const { container, getAllByTestId } = render(
      <Turn attachments={[chart]} src="/mnt/data/grafico_y_x2.png" showCard />,
    );
    expect(getAllByTestId('card-image')).toHaveLength(1);
    expect(inlineImage(container)).toBeNull();
    expect(container.querySelectorAll('img')).toHaveLength(1);
  });

  it('keeps the inline chart when no card of it is on screen', () => {
    const { container } = render(
      <Turn attachments={[chart]} src="/mnt/data/grafico_y_x2.png" showCard={false} />,
    );
    expect(inlineImage(container)).toHaveAttribute('src', served);
  });

  it('brings the inline chart back when the card unmounts', () => {
    const { container, rerender } = render(
      <Turn attachments={[chart]} src="grafico_y_x2.png" showCard />,
    );
    expect(inlineImage(container)).toBeNull();
    act(() => {
      rerender(<Turn attachments={[chart]} src="grafico_y_x2.png" showCard={false} />);
    });
    expect(inlineImage(container)).toHaveAttribute('src', served);
  });

  it('does not hide an inline image of a different file', () => {
    const other = {
      ...chart,
      file_id: 'f-other',
      filename: 'outro.png',
      filepath: '/images/u1/outro.png',
    } as unknown as TAttachment;
    const { container } = render(
      <Turn attachments={[chart, other]} src="/mnt/data/outro.png" showCard={false} />,
    );
    expect(inlineImage(container)).toHaveAttribute(
      'src',
      'https://chat.example.com/images/u1/outro.png',
    );
  });
});

describe('inline chart drawn by an earlier turn (separate turn)', () => {
  const messages = [
    { messageId: 'u1', parentMessageId: '00000000-0000-0000-0000-000000000000' },
    { messageId: 'a1', parentMessageId: 'u1', attachments: [chart] },
    { messageId: 'u2', parentMessageId: 'a1' },
    { messageId: 'a2', parentMessageId: 'u2' },
  ] as unknown as TMessage[];
  const resolvePriorMedia = (src: string) => resolveAncestorMedia(src, messages, 'a2');

  it("requests the earlier turn's stored file instead of /mnt/data (no 404)", () => {
    const { container } = render(
      <Turn
        attachments={[]}
        src="/mnt/data/grafico_y_x2.png"
        showCard={false}
        resolvePriorMedia={resolvePriorMedia}
      />,
    );
    expect(inlineImage(container)).toHaveAttribute('src', served);
  });

  it("is not suppressed by the earlier turn's card", () => {
    const { container } = render(
      <Turn
        attachments={[]}
        src="/mnt/data/grafico_y_x2.png"
        showCard
        resolvePriorMedia={resolvePriorMedia}
      />,
    );
    expect(inlineImage(container)).toHaveAttribute('src', served);
  });

  it('shows the alt text, not a request bound to 404, when nothing stored the file', () => {
    const { container, getByText } = render(
      <Turn
        attachments={[]}
        src="/mnt/data/nao_existe.png"
        showCard={false}
        resolvePriorMedia={resolvePriorMedia}
      />,
    );
    expect(container.querySelector('img')).toBeNull();
    expect(getByText('Gráfico de y = x²')).toBeInTheDocument();
  });
});
