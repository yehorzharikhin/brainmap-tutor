import { strToU8, zipSync } from 'fflate';

/**
 * A Markdown text as a small Word document (S-229: the cheat sheet's Word
 * download). Headings, paragraphs, bullet and numbered lines, code blocks,
 * bold, italic and inline code; math stays as written. No dependency beyond
 * the zip writer the server already has; the result opens in Word, Pages,
 * LibreOffice and Google Docs.
 */

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

interface Run {
  text: string;
  bold?: boolean;
  italic?: boolean;
  code?: boolean;
}

/** Inline Markdown into runs: **bold**, *italic* or _italic_, `code`. */
export function inlineRuns(text: string): Run[] {
  const runs: Run[] = [];
  const re = /(\*\*|__)(.+?)\1|`([^`]+)`|(?<![\w*])[*_](?![\s*_])(.+?)(?<![\s*_])[*_](?![\w*])/g;
  let at = 0;
  for (const m of text.matchAll(re)) {
    if (m.index > at) runs.push({ text: text.slice(at, m.index) });
    if (m[2] !== undefined) runs.push({ text: m[2], bold: true });
    else if (m[3] !== undefined) runs.push({ text: m[3], code: true });
    else runs.push({ text: m[4]!, italic: true });
    at = m.index + m[0].length;
  }
  if (at < text.length) runs.push({ text: text.slice(at) });
  return runs.filter((r) => r.text.length > 0);
}

const runXml = (r: Run) => {
  const props = [r.bold ? '<w:b/>' : '', r.italic ? '<w:i/>' : '', r.code ? '<w:rFonts w:ascii="Consolas" w:hAnsi="Consolas" w:cs="Consolas"/>' : ''].join('');
  return `<w:r>${props ? `<w:rPr>${props}</w:rPr>` : ''}<w:t xml:space="preserve">${esc(r.text)}</w:t></w:r>`;
};

const paragraph = (runs: Run[], style?: string, indent = 0) =>
  `<w:p>${style || indent ? `<w:pPr>${style ? `<w:pStyle w:val="${style}"/>` : ''}${indent ? `<w:ind w:left="${indent}" w:hanging="240"/>` : ''}</w:pPr>` : ''}${runs.map(runXml).join('')}</w:p>`;

/** The body paragraphs of `word/document.xml` for a Markdown text. */
export function markdownParagraphs(markdown: string): string[] {
  const out: string[] = [];
  let text: string[] = [];
  let fence = false;
  const flush = () => {
    if (text.length) out.push(paragraph(inlineRuns(text.join(' '))));
    text = [];
  };
  for (const raw of markdown.replace(/\r\n?/g, '\n').split('\n')) {
    if (/^\s*```/.test(raw)) {
      flush();
      fence = !fence;
      continue;
    }
    if (fence) {
      out.push(paragraph([{ text: raw || ' ', code: true }], 'Code'));
      continue;
    }
    const line = raw.trimEnd();
    if (!line.trim()) {
      flush();
      continue;
    }
    const heading = /^(#{1,6})\s+(.*)$/.exec(line.trim());
    if (heading) {
      flush();
      out.push(paragraph(inlineRuns(heading[2]!.replace(/\s+#+$/, '')), `Heading${Math.min(3, heading[1]!.length)}`));
      continue;
    }
    const item = /^(\s*)([-*+]|\d+[.)])\s+(.*)$/.exec(line);
    if (item) {
      flush();
      const depth = Math.min(4, Math.floor(item[1]!.replace(/\t/g, '  ').length / 2));
      const mark = /\d/.test(item[2]!) ? `${item[2]!.replace(')', '.')} ` : '• ';
      out.push(paragraph([{ text: mark }, ...inlineRuns(item[3]!)], 'ListParagraph', 360 + depth * 360));
      continue;
    }
    if (/^\s*\|/.test(line)) {
      flush();
      if (/^\s*\|?[\s:|-]+\|?\s*$/.test(line)) continue; // the row under a table's header
      out.push(paragraph(inlineRuns(line.trim().replace(/^\||\|$/g, '').split('|').map((c) => c.trim()).join('    '))));
      continue;
    }
    if (/^\s*(---+|\*\*\*+)\s*$/.test(line)) {
      flush();
      continue;
    }
    text.push(line.trim().replace(/^>\s?/, ''));
  }
  flush();
  return out;
}

const CONTENT_TYPES = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/><Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/><Override PartName="/docProps/core.xml" ContentType="application/vnd.openxmlformats-package.core-properties+xml"/></Types>`;

const ROOT_RELS = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties" Target="docProps/core.xml"/></Relationships>`;

const DOC_RELS = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>`;

const style = (id: string, name: string, run: string, para = '') =>
  `<w:style w:type="paragraph" w:styleId="${id}"><w:name w:val="${name}"/><w:basedOn w:val="Normal"/><w:next w:val="Normal"/><w:qFormat/>${para ? `<w:pPr>${para}</w:pPr>` : ''}<w:rPr>${run}</w:rPr></w:style>`;

const STYLES = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="Calibri" w:hAnsi="Calibri" w:cs="Calibri"/><w:sz w:val="21"/></w:rPr></w:rPrDefault><w:pPrDefault><w:pPr><w:spacing w:after="80" w:line="264" w:lineRule="auto"/></w:pPr></w:pPrDefault></w:docDefaults><w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/><w:qFormat/></w:style>${style('Title', 'Title', '<w:b/><w:sz w:val="36"/>', '<w:spacing w:after="160"/>')}${style('Heading1', 'heading 1', '<w:b/><w:sz w:val="30"/>', '<w:keepNext/><w:spacing w:before="240" w:after="80"/><w:outlineLvl w:val="0"/>')}${style('Heading2', 'heading 2', '<w:b/><w:sz w:val="25"/>', '<w:keepNext/><w:spacing w:before="200" w:after="60"/><w:outlineLvl w:val="1"/>')}${style('Heading3', 'heading 3', '<w:b/><w:sz w:val="22"/>', '<w:keepNext/><w:spacing w:before="160" w:after="40"/><w:outlineLvl w:val="2"/>')}${style('ListParagraph', 'List Paragraph', '', '<w:spacing w:after="20"/>')}${style('Code', 'Code', '<w:rFonts w:ascii="Consolas" w:hAnsi="Consolas" w:cs="Consolas"/><w:sz w:val="19"/>', '<w:spacing w:after="0"/>')}</w:styles>`;

const core = (title: string, now: Date) => `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:dcterms="http://purl.org/dc/terms/" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance"><dc:title>${esc(title)}</dc:title><dc:creator>Brain</dc:creator><dcterms:created xsi:type="dcterms:W3CDTF">${now.toISOString().replace(/\.\d+Z$/, 'Z')}</dcterms:created></cp:coreProperties>`;

/** A `.docx` file (a zip of WordprocessingML parts) with the title as its first line. */
export function markdownToDocx(title: string, markdown: string, now = new Date()): Uint8Array {
  const body = [title.trim() ? paragraph([{ text: title.trim() }], 'Title') : '', ...markdownParagraphs(markdown)].join('');
  const document = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${body}<w:sectPr><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1000" w:right="1000" w:bottom="1000" w:left="1000" w:header="600" w:footer="600" w:gutter="0"/></w:sectPr></w:body></w:document>`;
  return zipSync({
    '[Content_Types].xml': strToU8(CONTENT_TYPES),
    '_rels/.rels': strToU8(ROOT_RELS),
    'docProps/core.xml': strToU8(core(title, now)),
    'word/document.xml': strToU8(document),
    'word/_rels/document.xml.rels': strToU8(DOC_RELS),
    'word/styles.xml': strToU8(STYLES),
  });
}
