import { useMemo, type MouseEvent } from 'react';
import MarkdownIt from 'markdown-it';
import DOMPurify from 'dompurify';
import type { SourceRef } from '../../shared/types';
import { post } from '../vscode';

const parser = new MarkdownIt({ html: false, linkify: false });
parser.validateLink = (url: string) => url.startsWith('source:');

export function Markdown({ content, sources = [] }: { content: string; sources?: SourceRef[] }) {
  const html = useMemo(() => {
    const linked = content.replace(/\[S(\d+)\]/g, '[S$1](source:S$1)');
    const rendered = parser.render(linked);
    return DOMPurify.sanitize(rendered, {
      ALLOWED_URI_REGEXP: /^(?:source:|#)/i,
      FORBID_TAGS: ['style', 'iframe', 'object', 'embed', 'form'],
      FORBID_ATTR: ['style'],
    });
  }, [content]);

  const openCitation = (event: MouseEvent<HTMLDivElement>) => {
    const anchor = (event.target as HTMLElement).closest('a');
    const href = anchor?.getAttribute('href');
    if (!href?.startsWith('source:')) return;
    event.preventDefault();
    const source = sources.find((item) => item.id === href.slice(7));
    if (source) post({ type: 'openSource', location: source });
  };

  return <div className="markdown" onClick={openCitation} dangerouslySetInnerHTML={{ __html: html }} />;
}
