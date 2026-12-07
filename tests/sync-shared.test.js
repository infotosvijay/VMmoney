import test from 'node:test';
import assert from 'node:assert/strict';
import * as db from '../js/db.js';
import * as sync from '../js/sync.js';
import { base } from '../js/models.js';
import { freshDb } from './helpers.js';

const budget = (over) => ({ ...base('member-vj'), scope: 'family', memberId: null, categoryId: 'c-food', subcategoryId: null, period: 'monthly', limit: 1000, ...over });
const goal = (over) => ({ ...base('member-vj'), kind: 'goal', name: 'Trip', target: 5000, saved: 0, targetDate: '', categoryId: '', subcategoryId: '', startDate: '', ...over });

test('two copies of the same budget: the most recently changed one stays', async () => {
  await freshDb();
  await db.put('budgets', budget({ id: 'b-old', limit: 1000, updatedAt: '2026-12-01T10:00:00.000Z' }));
  await db.put('budgets', budget({ id: 'b-new', limit: 1500, updatedAt: '2026-12-05T10:00:00.000Z' }));
  await db.put('budgets', budget({ id: 'b-mm', scope: 'member', memberId: 'member-mm', limit: 300 })); // a different budget
  assert.equal(await sync.settleDuplicates(), 1);
  assert.deepEqual(db.live('budgets').map((b) => b.id).sort(), ['b-mm', 'b-new']);
  assert.equal(db.get('budgets', 'b-old').deleted, true);
  assert.equal(await sync.settleDuplicates(), 0); // settled: nothing more to do
});

test('two goals with the same name: the most recently changed one stays', async () => {
  await freshDb();
  await db.put('holdings', goal({ id: 'g1', name: 'Trip', saved: 100, updatedAt: '2026-12-06T08:00:00.000Z' }));
  await db.put('holdings', goal({ id: 'g2', name: ' trip ', saved: 900, updatedAt: '2026-12-02T08:00:00.000Z' }));
  await sync.settleDuplicates();
  const left = db.live('holdings').filter((h) => h.kind === 'goal');
  assert.deepEqual(left.map((g) => [g.id, g.saved]), [['g1', 100]]);
});

test('a budget changed on a phone reaches the laptop, and the newer value wins', async () => {
  await freshDb();
  const b = budget({ id: 'b1', limit: 2000, updatedAt: '2026-12-07T09:00:00.000Z' });
  await db.put('budgets', b);
  const { pkg } = await sync.buildMemberPackage({ full: true });
  assert.equal(pkg.records.budgets.length, 1);
  // the laptop holds an older value of the same budget
  await freshDb();
  db.cfg.mode = 'hub';
  await db.put('budgets', { ...b, limit: 1200, updatedAt: '2026-12-03T09:00:00.000Z' });
  await sync.applyMemberPackage(sync.previewMemberPackage(pkg));
  assert.equal(db.get('budgets', 'b1').limit, 2000);
  // an older copy from a phone does not undo a newer laptop edit
  await db.put('budgets', { ...b, limit: 2500, updatedAt: '2026-12-08T09:00:00.000Z' });
  await sync.applyMemberPackage(sync.previewMemberPackage(pkg));
  assert.equal(db.get('budgets', 'b1').limit, 2500);
});
