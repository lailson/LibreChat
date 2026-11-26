import React from 'react';
import { MemoryRouter } from 'react-router-dom';
import { FormProvider, useForm } from 'react-hook-form';
import userEvent from '@testing-library/user-event';
import { fireEvent, render, screen } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { flexRender, getCoreRowModel, useReactTable } from '@tanstack/react-table';
import type { TFile, TPlugin } from 'librechat-data-provider';
import AssistantTool from '~/components/SidePanel/Builder/AssistantTool';
import VectorStoreListItem from '../VectorStore/VectorStoreListItem';
import VectorStorePreview from '../VectorStore/VectorStorePreview';
import { fileTableColumns } from '../FileList/FileTableColumns';
import FileListItem2 from '../FileList/FileListItem2';
import ptBR from '~/locales/pt-BR/translation.json';
import DeleteIconButton from '../DeleteIconButton';
import FilePreview from '../FileList/FilePreview';
import i18n from '~/locales/i18n';

const file: TFile = {
  _id: 'file',
  file_id: 'file',
  filename: 'example.txt',
  type: 'text/plain',
  bytes: 10,
  embedded: false,
  object: 'file',
  usage: 0,
  user: 'user',
  filepath: '/example.txt',
};

function Wrapper({ children }: { children: React.ReactNode }) {
  const form = useForm({ defaultValues: { functions: ['search'] } });
  const [client] = React.useState(() => new QueryClient());
  return (
    <QueryClientProvider client={client}>
      <MemoryRouter>
        <FormProvider {...form}>{children}</FormProvider>
      </MemoryRouter>
    </QueryClientProvider>
  );
}

function Actions() {
  const table = useReactTable({
    data: [file],
    columns: fileTableColumns,
    getCoreRowModel: getCoreRowModel(),
  });
  const cell = table
    .getRowModel()
    .rows[0].getAllCells()
    .find((entry) => entry.column.id === 'actions');
  return cell ? <>{flexRender(cell.column.columnDef.cell, cell.getContext())}</> : null;
}

describe.each([
  [
    'en',
    'Delete',
    'More options',
    'Delete Tool',
    'Remove from vector store',
    'Remove from conversation',
    'Remove file',
  ],
  [
    'pt-BR',
    'Excluir',
    'Mais opções',
    'Excluir Ferramenta',
    'Remover do armazenamento vetorial',
    'Remover da conversa',
    'Remover arquivo',
  ],
])('icon button names in %s', (locale, remove, more, tool, vector, thread, attachment) => {
  beforeEach(async () => {
    i18n.addResourceBundle('pt-BR', 'translation', ptBR);
    await i18n.changeLanguage(locale);
  });
  afterAll(async () => {
    await i18n.changeLanguage('en');
  });

  it('names the shared delete button', () => {
    const onClick = jest.fn();
    render(<DeleteIconButton onClick={onClick} />, { wrapper: Wrapper });
    fireEvent.click(screen.getByRole('button', { name: remove }));
    expect(onClick).toHaveBeenCalledTimes(1);
  });

  it('names both file list actions', () => {
    render(<FileListItem2 file={file} attachedVectorStores={[]} deleteFile={jest.fn()} />, {
      wrapper: Wrapper,
    });
    expect(screen.getByRole('button', { name: more })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: remove })).toBeInTheDocument();
  });

  it('names both vector store list actions', () => {
    render(
      <VectorStoreListItem
        vectorStore={{ _id: 'vs', name: 'Store', object: 'vector_store', created_at: '2026' }}
        deleteVectorStore={jest.fn()}
      />,
      { wrapper: Wrapper },
    );
    expect(screen.getByRole('button', { name: more })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: remove })).toBeInTheDocument();
  });

  it('names the table action', () => {
    render(<Actions />, { wrapper: Wrapper });
    expect(screen.getByRole('button', { name: more })).toBeInTheDocument();
  });

  it('names each removal action in the file preview', () => {
    render(<FilePreview />, { wrapper: Wrapper });
    expect(screen.getByRole('button', { name: remove })).toBeInTheDocument();
    for (const label of [vector, thread]) {
      const buttons = screen.getAllByRole('button', { name: label });
      expect(buttons).toHaveLength(label === vector ? 3 : 7);
    }
  });

  it('names each attachment removal in the vector store preview', () => {
    render(<VectorStorePreview />, { wrapper: Wrapper });
    expect(screen.getByRole('button', { name: remove })).toBeInTheDocument();
    expect(screen.getAllByRole('button', { name: attachment })).toHaveLength(4);
  });

  it('reveals the assistant tool removal to keyboard users', async () => {
    const user = userEvent.setup();
    const plugin: TPlugin = {
      name: 'Search',
      pluginKey: 'search',
      description: 'Search',
      authConfig: [],
    };
    render(<AssistantTool tool="search" allTools={[plugin]} assistant_id="assistant" />, {
      wrapper: Wrapper,
    });
    const button = screen.getByRole('button', { name: tool });
    expect(button).toHaveClass('opacity-0');

    await user.tab();
    expect(button).toHaveFocus();
    expect(button).toHaveClass('opacity-100');
    expect(button).not.toHaveClass('pointer-events-none');

    await user.tab();
    expect(button).not.toHaveFocus();
    expect(button).toHaveClass('opacity-0');
  });
});
