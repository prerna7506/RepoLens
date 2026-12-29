const test = require('node:test');
const assert = require('node:assert/strict');
const { isCodeFile } = require('../src/services/repoSize');

test('code files are counted', () => {
  for (const path of ['src/app.ts', 'main.py', 'docs/README.md']) assert.equal(isCodeFile(path), true, path);
});
test('files that are never indexed are not counted', () => {
  for (const path of ['node_modules/x/index.js', 'package-lock.json', 'app.min.js', 'a.test.ts', 'logo.png']) {
    assert.equal(isCodeFile(path), false, path);
  }
});