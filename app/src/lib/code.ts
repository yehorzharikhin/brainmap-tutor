import hljs from 'highlight.js/lib/core';
import bash from 'highlight.js/lib/languages/bash';
import c from 'highlight.js/lib/languages/c';
import cpp from 'highlight.js/lib/languages/cpp';
import csharp from 'highlight.js/lib/languages/csharp';
import css from 'highlight.js/lib/languages/css';
import go from 'highlight.js/lib/languages/go';
import java from 'highlight.js/lib/languages/java';
import javascript from 'highlight.js/lib/languages/javascript';
import json from 'highlight.js/lib/languages/json';
import kotlin from 'highlight.js/lib/languages/kotlin';
import python from 'highlight.js/lib/languages/python';
import rust from 'highlight.js/lib/languages/rust';
import sql from 'highlight.js/lib/languages/sql';
import typescript from 'highlight.js/lib/languages/typescript';
import xml from 'highlight.js/lib/languages/xml';

/**
 * Code in the tutor's replies and in notes (S-153): highlighted by
 * highlight.js (BSD-3-Clause), with only the languages a learner is likely
 * to meet, so the bundle stays small. Colours come from tokens (learn.css).
 */
const LANGUAGES = { bash, c, cpp, csharp, css, go, java, javascript, json, kotlin, python, rust, sql, typescript, xml };
for (const [name, lang] of Object.entries(LANGUAGES)) hljs.registerLanguage(name, lang);
hljs.registerAliases(['sh', 'shell', 'zsh'], { languageName: 'bash' });
hljs.registerAliases(['c++', 'cc', 'h', 'hpp', 'cxx'], { languageName: 'cpp' });
hljs.registerAliases(['js', 'jsx', 'mjs'], { languageName: 'javascript' });
hljs.registerAliases(['ts', 'tsx'], { languageName: 'typescript' });
hljs.registerAliases(['py', 'python3'], { languageName: 'python' });
hljs.registerAliases(['rs'], { languageName: 'rust' });
hljs.registerAliases(['cs'], { languageName: 'csharp' });
hljs.registerAliases(['html', 'svg'], { languageName: 'xml' });
hljs.registerAliases(['golang'], { languageName: 'go' });
hljs.registerAliases(['kt'], { languageName: 'kotlin' });

const NAMES: Record<string, string> = { cpp: 'C++', c: 'C', csharp: 'C#', javascript: 'JavaScript', typescript: 'TypeScript', python: 'Python', rust: 'Rust', go: 'Go', java: 'Java', kotlin: 'Kotlin', bash: 'Shell', sql: 'SQL', json: 'JSON', xml: 'HTML', css: 'CSS' };

const escape = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/** A fenced block as HTML: the language's name, a Copy button and the highlighted code. */
export function codeBlock(text: string, lang: string | undefined): string {
  const asked = (lang ?? '').trim().toLowerCase().split(/\s+/)[0] ?? '';
  const known = asked && hljs.getLanguage(asked) ? hljs.getLanguage(asked)!.name?.toLowerCase() : null;
  let html = escape(text);
  let name = asked;
  try {
    if (asked && hljs.getLanguage(asked)) {
      const out = hljs.highlight(text, { language: asked, ignoreIllegals: true });
      html = out.value;
      name = out.language ?? asked;
    } else if (!asked && text.length > 24) {
      const out = hljs.highlightAuto(text, ['cpp', 'python', 'javascript', 'java', 'bash', 'sql', 'json']);
      if (out.relevance > 6 && out.language) {
        html = out.value;
        name = out.language;
      }
    }
  } catch {
    // Plain code is still code.
  }
  const label = NAMES[name] ?? NAMES[known ?? ''] ?? name;
  return `<pre class="code"><span class="code-bar"><span class="code-lang">${escape(label)}</span><button type="button" class="code-copy" data-copy>Copy</button></span><code class="hljs">${html}</code></pre>`;
}
