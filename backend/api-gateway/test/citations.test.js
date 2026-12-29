const test = require('node:test');
const assert = require('node:assert/strict');
const { checkCitations } = require('../src/utils/citations');

const chunks = [
  { path: 'a.js', start_line: 1, end_line: 10 },
  { path: 'a.js', start_line: 11, end_line: 20 },
  { path: 'a.js', start_line: 30, end_line: 40 }
];
const verified = (file, startLine, endLine) =>
  checkCitations([{ file, startLine, endLine }], chunks)[0].verified;

test('lines inside one chunk are verified', () => assert.equal(verified('a.js', 2, 9), true));
test('lines across two touching chunks are verified', () => assert.equal(verified('a.js', 5, 15), true));
test('lines with a gap the AI never saw are not verified', () => assert.equal(verified('a.js', 15, 35), false));
test('a file the AI never saw is not verified', () => assert.equal(verified('b.js', 1, 2), false));
test('a backwards range is not verified', () => assert.equal(verified('a.js', 9, 2), false));