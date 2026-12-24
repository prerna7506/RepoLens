// The model writes the answer, then a line with ===SOURCES===, then one source per line:
// path/to/file.js | 10-25 | what these lines show
const SOURCES = /(^|\n)[ \t*#`]*(={2,}[^\n]*|sources[ \t*#`:=]*)(\n|$)/i;
const SOURCE_LINE = /^[-*\s`]*(.+?)[`\s]*\|\s*(?:lines?\s*)?(\d+)(?:\s*[-–—]\s*(\d+))?\s*(?:\|\s*(.*))?$/i;

// The part that is safe to show while the answer is still being written.
function visiblePart(raw) {
  const marker = raw.search(/(^|\n)[ \t*#`]*==/);
  const shown = marker >= 0 ? raw.slice(0, marker) : raw;
  return shown.replace(/(^|\n)[ \t*#`=\n]*$/, ''); // may be the start of the marker
}

function splitAnswer(raw) {
  const marker = raw.match(SOURCES);
  if (!marker) return { answer: raw.trim(), citations: [] };

  const citations = raw
    .slice(marker.index + marker[0].length)
    .split('\n')
    .map((line) => line.match(SOURCE_LINE))
    .filter(Boolean)
    .map(([, file, start, end, summary]) => ({
      file,
      startLine: Number(start),
      endLine: Number(end || start),
      summary: (summary || '').trim()
    }));
  return { answer: raw.slice(0, marker.index).trim(), citations };
}

module.exports = { visiblePart, splitAnswer };