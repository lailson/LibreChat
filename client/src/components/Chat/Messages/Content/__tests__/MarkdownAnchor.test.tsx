import React from 'react';
import { RecoilRoot } from 'recoil';
import { render, screen } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { TAttachment } from 'librechat-data-provider';
import { a as MarkdownAnchor } from '../MarkdownComponents';
import { MediaContext } from '~/Providers/MediaContext';
import { buildFilesByName } from '~/utils/media';
import MarkdownBlocks from '../MarkdownBlocks';

/** Stands in for the download link the attachment card also uses, so the
 *  assertion is about WHICH file the markdown link hands it. */
jest.mock('../Parts/LogLink', () => ({
  __esModule: true,
  default: ({
    href,
    filename,
    file_id,
    user,
    source,
    children,
  }: {
    href: string;
    filename: string;
    file_id?: string;
    user?: string;
    source?: string;
    children: React.ReactNode;
  }) => (
    <span
      data-testid="attachment-link"
      data-href={href}
      data-filename={filename}
      data-file-id={file_id}
      data-user={user}
      data-source={source}
    >
      {children}
    </span>
  ),
}));

jest.mock('~/components/Messages/Content/CodeBlock', () => ({
  __esModule: true,
  default: () => null,
}));

const pdf = {
  file_id: '7add599a',
  filename: 'codigo_numeros_primos.pdf',
  filepath: '/uploads/u1/7add599a__codigo_numeros_primos.pdf',
  user: 'u1',
  source: 'local',
  type: 'application/pdf',
  toolCallId: 'call_1',
} as unknown as TAttachment;

const renderMarkdown = (content: string, attachments: TAttachment[] = []) =>
  render(
    <QueryClientProvider client={new QueryClient()}>
      <RecoilRoot>
        <MediaContext.Provider value={{ filesByName: buildFilesByName(attachments) }}>
          <MarkdownBlocks
            content={content}
            streaming={false}
            remarkPlugins={[]}
            rehypePlugins={[]}
            components={{ a: MarkdownAnchor }}
          />
        </MediaContext.Provider>
      </RecoilRoot>
    </QueryClientProvider>,
  );

describe('markdown links to sandbox files', () => {
  it('downloads the attachment a sandbox: link names, like its card does', () => {
    const { container } = renderMarkdown(
      '[Baixar o PDF](sandbox:/mnt/data/codigo_numeros_primos.pdf)',
      [pdf],
    );
    const link = screen.getByTestId('attachment-link');
    expect(link).toHaveTextContent('Baixar o PDF');
    expect(link).toHaveAttribute('data-href', pdf.filepath);
    expect(link).toHaveAttribute('data-filename', 'codigo_numeros_primos.pdf');
    expect(link).toHaveAttribute('data-file-id', '7add599a');
    expect(link).toHaveAttribute('data-user', 'u1');
    expect(link).toHaveAttribute('data-source', 'local');
    expect(container.querySelector('a[href=""]')).toBeNull();
  });

  it('resolves the bare sandbox path the same way', () => {
    renderMarkdown('[PDF](/mnt/data/codigo_numeros_primos.pdf)', [pdf]);
    expect(screen.getByTestId('attachment-link')).toHaveAttribute('data-file-id', '7add599a');
  });

  it('downloads a file the server stored under a sanitized name once its hash matches', async () => {
    const { subtle } = jest.requireActual<typeof import('node:crypto')>('node:crypto').webcrypto;
    Object.defineProperty(globalThis.crypto, 'subtle', { value: subtle, configurable: true });
    /* `sanitizeArtifactPath('relatório final.pdf')` stores this name. */
    const report = {
      ...pdf,
      file_id: 'f-report',
      filename: 'relatório_final-d22309.pdf',
    } as unknown as TAttachment;
    renderMarkdown('[Relatório](sandbox:/mnt/data/relat%C3%B3rio%20final.pdf)', [report]);
    expect(await screen.findByTestId('attachment-link')).toHaveAttribute(
      'data-file-id',
      'f-report',
    );
  });

  it.each([
    ['a sandbox: link with no matching attachment', '[Baixar](sandbox:/mnt/data/sumiu.pdf)'],
    ['a bare sandbox path with no matching attachment', '[Baixar](/mnt/data/sumiu.pdf)'],
    ['a blocked scheme', '[Baixar](javascript:alert(1))'],
  ])('renders %s as text that cannot navigate', (_case, content) => {
    const { container } = renderMarkdown(content, [pdf]);
    expect(screen.getByText('Baixar').closest('a')).toBeNull();
    expect(container.querySelector('a')).toBeNull();
  });

  it('leaves an ordinary web link alone', () => {
    renderMarkdown('[site](https://example.com/page)');
    const link = screen.getByText('site').closest('a');
    expect(link).toHaveAttribute('href', 'https://example.com/page');
    expect(link).toHaveAttribute('target', '_blank');
  });
});
