const KEYWORDS =
  'import|export|const|let|var|function|return|if|else|elif|for|while|new|class|interface|extends|implements|from|as|async|await|try|except|finally|catch|throw|raise|typeof|in|of|void|this|self|public|private|protected|readonly|static|yield|def|with|lambda|and|or|not|pass|break|continue';
const TYPES = 'string|number|boolean|any|unknown|null|undefined|true|false|None|True|False';
const STRINGS = `"(?:\\\\.|[^"\\\\])*"|'(?:\\\\.|[^'\\\\])*'|\`(?:\\\\.|[^\`\\\\])*\``;

const HASH_COMMENTS = /\.(py|ipynb|rb|sh|bash|ya?ml)$/i;
const NO_COLOURS = /\.(md|markdown|txt)$/i;

const escapeHtml = (s: string) =>
  s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/**
 * Colours code line by line and returns safe HTML. Each piece of text is
 * matched once, so the added <span> tags are never coloured themselves.
 */
export function highlightLines(code: string, path: string): string[] {
  const lines = code.split('\n');
  if (NO_COLOURS.test(path)) return lines.map((line) => escapeHtml(line) || '&nbsp;');

  const comment = HASH_COMMENTS.test(path) ? '#.*$' : '(?<!:)//.*$';
  const token = new RegExp(`(${STRINGS})|(${comment})|\\b(${KEYWORDS})\\b|\\b(${TYPES})\\b`, 'g');
  const names = ['tok-string', 'tok-comment', 'tok-keyword', 'tok-type'];

  return lines.map((line) => {
    let html = '';
    let last = 0;
    for (const match of line.matchAll(token)) {
      const name = names[match.slice(1).findIndex((group) => group !== undefined)];
      html += escapeHtml(line.slice(last, match.index));
      html += `<span class="${name}">${escapeHtml(match[0])}</span>`;
      last = match.index + match[0].length;
    }
    return html + escapeHtml(line.slice(last)) || '&nbsp;';
  });
}
