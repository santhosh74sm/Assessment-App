import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

const source = readFileSync(new URL('./StudentOnboarding.tsx', import.meta.url), 'utf8');
const css = readFileSync(new URL('./StudentOnboarding.css', import.meta.url), 'utf8');

test('Birthday uses three labeled selection-only fields and preserves navigation', () => {
  for (const part of ['day', 'month', 'year']) {
    assert.match(source, new RegExp(`<label htmlFor="student-birthday-${part}">${part[0].toUpperCase()}${part.slice(1)}`));
    assert.match(source, new RegExp(`<select id="student-birthday-${part}"`));
  }
  assert.doesNotMatch(source, /type="date"/);
  assert.match(source, /<select id="student-birthday-day" value=\{birthdayParts\.day\} disabled=\{busy\}/);
  assert.match(source, /if \(completed\) setDateOfBirth\(completed\)/);
  assert.match(source, /step === 2 && !selectedBirthday/);
  assert.match(source, /onClick=\{\(\) => void go\(3, '', 'skip'\)\}/);
  assert.match(source, /setBirthdayParts\(emptyBirthdayParts\(\)\)/);
  assert.match(source, /onClick=\{\(\) => void go\(step - 1, dateOfBirth, 'back'\)\}/);
});

test('Birthday select row can shrink on mobile without horizontal overflow', () => {
  assert.match(css, /\.student-onboarding-birthday-selects \{[^}]*grid-template-columns: minmax\(0, \.8fr\) minmax\(0, 1\.3fr\) minmax\(0, 1fr\)/);
  assert.match(css, /\.student-onboarding-birthday-selects select \{[^}]*width: 100%; min-width: 0/);
  assert.match(css, /@media \(max-width: 520px\)[\s\S]*\.student-onboarding-birthday-selects \{ gap: \.35rem; \}/);
});
