import React, { memo, useMemo, useRef, useState, useEffect } from 'react';
import { useAtomValue } from 'jotai';
import { useRecoilValue } from 'recoil';
import { useToastContext } from '@librechat/client';
import { PermissionTypes, Permissions, apiBaseUrl } from 'librechat-data-provider';
import type { TFile, TAttachment } from 'librechat-data-provider';
import {
  triggerDownload,
  handleDoubleClick,
  resolveSandboxFile,
  resolveSanitizedSandboxFile,
  isSandboxReference,
  resolveInlineMedia,
  toAbsoluteFilePath,
  mediaFileKey,
} from '~/utils';
import Mermaid, { MermaidErrorBoundary } from '~/components/Messages/Content/Mermaid';
import { NO_SHOWN_MEDIA, useCodeBlockContext, useMediaContext } from '~/Providers';
import CodeBlock from '~/components/Messages/Content/CodeBlock';
import useHasAccess from '~/hooks/Roles/useHasAccess';
import { useFileDownload } from '~/data-provider';
import LogLink from './Parts/LogLink';
import { useLocalize } from '~/hooks';
import store from '~/store';

type TCodeProps = {
  inline?: boolean;
  className?: string;
  children: React.ReactNode;
};

const isSingleLineCode = (children: React.ReactNode): boolean => {
  if (typeof children === 'string') {
    return !children.includes('\n');
  }
  if (Array.isArray(children)) {
    return children.every((child) => typeof child === 'string' && !child.includes('\n'));
  }
  return false;
};

export const code: React.ElementType = memo(function MarkdownCode({
  className,
  children,
}: TCodeProps) {
  const canRunCode = useHasAccess({
    permissionType: PermissionTypes.RUN_CODE,
    permission: Permissions.USE,
  });
  const match = /language-(\w+)/.exec(className ?? '');
  const lang = match && match[1];
  const isMath = lang === 'math';
  const isMermaid = lang === 'mermaid';
  const isSingleLine = isSingleLineCode(children);

  const { getNextIndex, getNextMermaidIndex, resetCounter } = useCodeBlockContext();
  const blockIndex = useRef(getNextIndex(isMath || isMermaid || isSingleLine)).current;
  /* Mermaid fences do not consume a code-block index, so every one of them in a
   * message would otherwise share `blockIndex` and collapse onto a single
   * artifact id. They carry their own sequence instead. */
  const mermaidIndex = useRef(isMermaid ? getNextMermaidIndex() : -1).current;

  useEffect(() => {
    resetCounter();
  }, [children, resetCounter]);

  if (isMath) {
    return <>{children}</>;
  } else if (isMermaid) {
    const content = typeof children === 'string' ? children : String(children);
    return (
      <MermaidErrorBoundary code={content}>
        <Mermaid id={`mermaid-${mermaidIndex}`}>{content}</Mermaid>
      </MermaidErrorBoundary>
    );
  } else if (isSingleLine) {
    return (
      <code onDoubleClick={handleDoubleClick} className={className}>
        {children}
      </code>
    );
  } else {
    return (
      <CodeBlock
        lang={lang ?? 'text'}
        codeChildren={children}
        blockIndex={blockIndex}
        allowExecution={canRunCode}
      />
    );
  }
});
code.displayName = 'MarkdownCode';

export const codeNoExecution: React.ElementType = memo(function MarkdownCodeNoExecution({
  className,
  children,
}: TCodeProps) {
  const match = /language-(\w+)/.exec(className ?? '');
  const lang = match && match[1];

  if (lang === 'math') {
    return children;
  } else if (lang === 'mermaid') {
    const content = typeof children === 'string' ? children : String(children);
    return <Mermaid>{content}</Mermaid>;
  } else if (isSingleLineCode(children)) {
    return (
      <code onDoubleClick={handleDoubleClick} className={className}>
        {children}
      </code>
    );
  } else {
    return <CodeBlock lang={lang ?? 'text'} codeChildren={children} allowExecution={false} />;
  }
});
codeNoExecution.displayName = 'MarkdownCodeNoExecution';

type TAnchorProps = {
  href: string;
  children: React.ReactNode;
};

const LinkAnchor = memo(function LinkAnchor({ href, children }: TAnchorProps) {
  const user = useRecoilValue(store.user);
  const { showToast } = useToastContext();
  const localize = useLocalize();

  const {
    file_id = '',
    filename = '',
    filepath,
  } = useMemo(() => {
    const pattern = new RegExp(`(?:files|outputs)/${user?.id}/([^\\s]+)`);
    const match = href.match(pattern);
    if (match && match[0]) {
      const path = match[0];
      const parts = path.split('/');
      const name = parts.pop();
      const file_id = parts.pop();
      return { file_id, filename: name, filepath: path };
    }
    return { file_id: '', filename: '', filepath: '' };
  }, [user?.id, href]);

  const { refetch: downloadFile } = useFileDownload(user?.id ?? '', file_id, { direct: false });
  const props: { target?: string; onClick?: React.MouseEventHandler } = { target: '_blank' };

  if (!file_id || !filename) {
    return (
      <a href={href} {...props}>
        {children}
      </a>
    );
  }

  const handleDownload = async (event: React.MouseEvent<HTMLAnchorElement>) => {
    event.preventDefault();
    try {
      const stream = await downloadFile();
      if (stream.data == null || stream.data === '') {
        console.error('Error downloading file: No data found');
        showToast({
          status: 'error',
          message: localize('com_ui_download_error'),
        });
        return;
      }
      triggerDownload(stream.data, filename);
    } catch (error) {
      console.error('Error downloading file:', error);
    }
  };

  props.onClick = handleDownload;
  props.target = '_blank';

  const domainServerBaseUrl = `${apiBaseUrl()}/api`;

  return (
    <a
      href={
        filepath?.startsWith('files/')
          ? `${domainServerBaseUrl}/${filepath}`
          : `${domainServerBaseUrl}/files/${filepath}`
      }
      {...props}
    >
      {children}
    </a>
  );
});
LinkAnchor.displayName = 'MarkdownLinkAnchor';

/**
 * The attachment a sandbox link names. A plain name resolves at once; a name
 * the server sanitized needs its hash recomputed, which Web Crypto does
 * asynchronously, so that link stays text until the match is confirmed.
 */
function useSandboxFile(href: string): TAttachment | undefined {
  const { filesByPath } = useMediaContext();
  const exact = useMemo(() => resolveSandboxFile(href, filesByPath), [href, filesByPath]);
  const [sanitized, setSanitized] = useState<{
    href: string;
    files: typeof filesByPath;
    file: TAttachment;
  }>();
  useEffect(() => {
    if (exact != null) {
      return;
    }
    let live = true;
    /** Only a match changes what renders; a miss or a digest failure leaves
     *  the text, and the `href`/`files` tags keep a stale match off a new link
     *  or a changed set of attachments. */
    resolveSanitizedSandboxFile(href, filesByPath)
      .then((file) => {
        if (live && file != null) {
          setSanitized({ href, files: filesByPath, file });
        }
      })
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, [exact, href, filesByPath]);
  const current = sanitized?.href === href && sanitized.files === filesByPath;
  return exact ?? (current ? sanitized.file : undefined);
}

const SandboxAnchor = memo(function SandboxAnchor({ href, children }: TAnchorProps) {
  const attachment = useSandboxFile(href);
  if (attachment == null) {
    return <span>{children}</span>;
  }
  const file = attachment as Partial<TFile>;
  return (
    <LogLink
      href={file.filepath ?? ''}
      filename={file.filename ?? ''}
      file_id={file.file_id}
      user={file.user}
      source={file.source}
    >
      {children}
    </LogLink>
  );
});
SandboxAnchor.displayName = 'MarkdownSandboxAnchor';

/**
 * A link to a file in the code-execution sandbox (`sandbox:/mnt/data/x.pdf`)
 * names a file the turn produced, not an address. It downloads through the
 * same path as that file's attachment card; with no matching attachment it is
 * plain text, because every navigation it could make lands on a new chat.
 */
export const a: React.ElementType = memo(function MarkdownAnchor({ href, children }: TAnchorProps) {
  /** react-markdown blanks a destination whose scheme it does not allow, and
   *  an empty `href` under `<base href="/">` opens the app root. */
  if (!href) {
    return <span>{children}</span>;
  }
  if (isSandboxReference(href)) {
    return <SandboxAnchor href={href}>{children}</SandboxAnchor>;
  }
  return <LinkAnchor href={href}>{children}</LinkAnchor>;
});
a.displayName = 'MarkdownAnchor';

type TParagraphProps = {
  children: React.ReactNode;
};

export const p: React.ElementType = memo(function MarkdownParagraph({ children }: TParagraphProps) {
  return <p className="mb-2 whitespace-pre-wrap">{children}</p>;
});
p.displayName = 'MarkdownParagraph';

type TTableProps = {
  children: React.ReactNode;
};

export const table: React.ElementType = memo(function MarkdownTable({ children }: TTableProps) {
  return (
    <div className="markdown-table-wrapper w-full max-w-full">
      <table>{children}</table>
    </div>
  );
});
table.displayName = 'MarkdownTable';

type TImageProps = {
  src?: string;
  alt?: string;
  title?: string;
  className?: string;
  style?: React.CSSProperties;
};

export const img: React.ElementType = memo(function MarkdownImage({
  src,
  alt,
  title,
  className,
  style,
}: TImageProps) {
  // Get the base URL from the API endpoints
  const baseURL = apiBaseUrl();
  /** A model writing `![DTI](5_dti.png)` is naming a file its run produced,
   *  not a path the browser can fetch. Resolving the reference against the
   *  turn's attachments is what turns those into the chart instead of a
   *  broken-image glyph; a reply embedding a chart an earlier turn drew
   *  resolves against that turn's files. */
  const { attachmentsByName, resolvePriorMedia, shownMediaAtom } = useMediaContext();
  const shownMedia = useAtomValue(shownMediaAtom ?? NO_SHOWN_MEDIA);

  const { resolved, ownTurn } = useMemo(() => {
    if (!src) {
      return { resolved: undefined, ownTurn: false };
    }
    const own = resolveInlineMedia(src, attachmentsByName);
    if (own != null) {
      return { resolved: own, ownTurn: true };
    }
    return { resolved: resolvePriorMedia?.(src), ownTurn: false };
  }, [src, attachmentsByName, resolvePriorMedia]);

  const fixedSrc = useMemo(() => {
    if (!src) return src;
    return toAbsoluteFilePath(resolved?.filepath ?? src, baseURL);
  }, [src, resolved, baseURL]);

  /** This turn's card already shows the file: the inline reference is the
   *  same chart a second time. Keyed on what is MOUNTED, not on parsing the
   *  markdown, so a card that is not on screen never hides its only copy. */
  const fileKey = ownTurn && resolved != null ? mediaFileKey(resolved) : undefined;
  if (fileKey != null && (shownMedia.get(fileKey) ?? 0) > 0) {
    return null;
  }
  /** A sandbox path nothing in the thread stored is not an address the app
   *  serves; requesting it only produces a 404 and a broken-image glyph. */
  if (resolved == null && isSandboxReference(src)) {
    return alt ? <span className="italic text-text-secondary">{alt}</span> : null;
  }

  return <img src={fixedSrc} alt={alt} title={title} className={className} style={style} />;
});
img.displayName = 'MarkdownImage';
