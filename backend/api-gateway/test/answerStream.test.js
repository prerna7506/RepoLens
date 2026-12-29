const test = require('node:test');
const assert = require('node:assert/strict');
const { visiblePart, splitAnswer } = require('../src/utils/answerStream');

const RAW = 'It checks the **password**.\n\n===SOURCES===\nsrc/a.js | 1-6 | Signs in\n- `src/b.js` | 9 | One line';

test('splits the answer from its sources', () => {
  const { answer, citations } = splitAnswer(RAW);
  assert.equal(answer, 'It checks the **password**.');
  assert.deepEqual(citations.map((c) => [c.file, c.startLine, c.endLine]), [['src/a.js', 1, 6], ['src/b.js', 9, 9]]);
});

test('the source list is never shown while streaming', () => {
  for (let i = 1; i <= RAW.length; i++) {
    const shown = visiblePart(RAW.slice(0, i));
    assert.ok(!shown.includes('=') && !shown.includes('SOURCES'), shown);
  }
});

test('an answer without sources still works', () => {
  assert.deepEqual(splitAnswer('I could not find that.'), { answer: 'I could not find that.', citations: [] });
});
