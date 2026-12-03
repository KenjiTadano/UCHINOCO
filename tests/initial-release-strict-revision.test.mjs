import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
const base = new URL('../supabase/migrations/', import.meta.url);
const filename = '20261203120000_initial_release_strict_draft_revision.sql';
const sql = readFileSync(new URL(filename, base), 'utf8');
const definitions = text => [...text.matchAll(/create or replace function public\.(\w+)\([\s\S]*?\$\$;/gi)];
const historical = new Map();
for (const name of readdirSync(base).filter(n => n.endsWith('.sql') && n < filename).sort()) {
  for (const match of definitions(readFileSync(new URL(name, base), 'utf8'))) historical.set(match[1], match[0]);
}
test('strict revision migration changes only seven existing CAS predicates, preserving authority and validation', () => {
  const changed = definitions(sql);
  assert.equal(changed.length, 7);
  assert.doesNotMatch(sql, /\b(?:grant|revoke|alter\s+table|create\s+role|drop)\b/i);
  for (const match of changed) {
    const previous = historical.get(match[1]);
    assert.ok(previous);
    const expected = previous
      .replace(/client_seq < p_client_seq\s+or \(client_seq = p_client_seq and revision = p_expected_revision\)/, 'revision = p_expected_revision and client_seq <= p_client_seq')
      .replace('v_row.client_seq = p_client_seq and v_row.revision <> p_expected_revision', 'v_row.revision <> p_expected_revision');
    assert.notEqual(expected, previous);
    assert.equal(match[0], expected, match[1]);
  }
});
test('higher client sequence cannot bypass stale expected revision', () => {
  assert.doesNotMatch(sql, /client_seq < p_client_seq\s+or/);
  assert.doesNotMatch(sql, /v_row.client_seq = p_client_seq and v_row.revision/);
  assert.equal((sql.match(/revision = p_expected_revision and client_seq <= p_client_seq/g) ?? []).length, 5);
  assert.equal((sql.match(/if v_row.revision <> p_expected_revision then/g) ?? []).length, 2);
});
