const test = require('node:test');
const assert = require('node:assert/strict');
const { reciprocalRankFusion, weightFor } = require('../src/services/retrieval');

const list = (...ids) => ids.map((chunk_id) => ({ chunk_id }));
const ids = (rows) => rows.map((r) => r.chunk_id);

test('a chunk found by both searches comes first', () => {
  assert.equal(ids(reciprocalRankFusion(list('a', 'both'), list('b', 'both')))[0], 'both');
});
test('works when one search finds nothing', () => {
  assert.deepEqual(ids(reciprocalRankFusion(list('a', 'b'), [])), ['a', 'b']);
});
test('returns at most 10 chunks', () => {
  assert.equal(reciprocalRankFusion(list(...'abcdefghijklmno'), []).length, 10);
});
test('tests rank below real code, unless the question is about tests', () => {
  const code = { chunk_id: 'code', path: 'lib/response.js' };
  const spec = { chunk_id: 'spec', path: 'test/res.json.js' };
  const first = (question) => ids(reciprocalRankFusion([spec, code], [], weightFor(question)))[0];
  assert.equal(first('How is JSON sent?'), 'code');
  assert.equal(first('How is JSON tested?'), 'spec');
});
test('a name that only contains "test" is not a test file', () => {
  assert.equal(weightFor('x')({ path: 'src/latest/contest.js' }), 1);
});
