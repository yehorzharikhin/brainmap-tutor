import { useMemo } from 'react';
import { renderMarkdown } from './RichText';

/** Renders a note: Markdown with its math typeset (S-239), sanitised all the same. */
export function Markdown({ text, className }: { text: string; className?: string }) {
  const html = useMemo(() => renderMarkdown(text), [text]);
  return <div className={`prose ${className ?? ''}`} dangerouslySetInnerHTML={{ __html: html }} />;
}
