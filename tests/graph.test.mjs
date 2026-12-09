import {test} from 'node:test';
import assert from 'node:assert/strict';
import {fixture, readPoints} from '../app/graph/dataset.ts';

test('demo has nine unique notes and finite consistently shaped vectors', () => {
  assert.equal(fixture.length, 9);
  assert.equal(new Set(fixture.map(p => p.id)).size, 9);
  assert.deepEqual(readPoints(fixture, 3), fixture);
});
test('live rows accept vector arrays and JSON-encoded pgvector', () => {
  const values = Array(384).fill(0.2);
  const rows = [values, JSON.stringify(values)].map((embedding,id) => ({id, content:'fixture', embedding}));
  assert.deepEqual(readPoints(rows).map(p => p.embedding), [values, values]);
});
test('invalid, empty, zero and wrong-sized vectors cannot reach UMAP', () => {
  const rows = [null, false, 'broken', 'null', [], [1,2], [0,0,0], [0,1,NaN], [1,'2',3]]
    .map((embedding,id) => ({id, content:'fixture', embedding}));
  assert.deepEqual(readPoints(rows, 3), []);
});
