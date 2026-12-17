import test from 'node:test';
import assert from 'node:assert/strict';
import { formatClassLabel } from './formatClassLabel.ts';

test('formats class names without repeating a class or grade prefix', () => {
  assert.equal(formatClassLabel('Class 7', 'A'), 'Class 7 (A)');
  assert.equal(formatClassLabel('Grade 8', 'B'), 'Grade 8 (B)');
  assert.equal(formatClassLabel('7', 'A'), 'Class 7 (A)');
  assert.equal(formatClassLabel(null, 'A'), '(A)');
});
