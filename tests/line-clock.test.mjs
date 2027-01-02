import test from 'node:test';
import assert from 'node:assert/strict';
import { lineClock } from '../ui/line-clock.ts';

test('the day and 24-hour clock roll over together at local midnight', () => {
  const clock = (day, h, m, s) => lineClock({ createdAt: new Date(2026, 10, day, h, m, s).toISOString() }, new Date(2026, 10, 25, 1));
  assert.deepEqual(clock(24, 19, 2, 40), { day: 'nov 24, 2026', time: '19:02:40' });
  assert.deepEqual(clock(25, 0, 0, 1), { day: 'nov 25, 2026', time: '00:00:01' });
});

test('dated source notes provide a calendar day but never a made-up clock', () => {
  assert.deepEqual(lineClock({ createdAt: null, source: { path: '<3/stream/notes/_nov-12-2026.md' } }), { day: 'nov 12, 2026', time: '' });
  assert.deepEqual(lineClock({ createdAt: null, completedAt: '2026-11-25T03:00:00Z' }), { day: '', time: '' });
});

test('elapsed twelve hours takes precedence over the local year boundary', () => {
  const start = new Date(2026, 11, 31, 20, 50, 31);
  const row = { createdAt: start.toISOString() };
  const boundary = start.getTime() + 12 * 3600000;
  assert.equal(lineClock(row, new Date(boundary - 1)).time, '20:50:31');
  assert.equal(lineClock(row, new Date(boundary)).time, 'dec 31, 2026 | 20:50:31');
  const older = { createdAt: new Date(2026, 11, 31, 8, 50, 31).toISOString() };
  assert.equal(lineClock(older, new Date(2026, 11, 31, 23, 59, 59)).time, 'dec 31 | 08:50:31');
  assert.equal(lineClock(older, new Date(2027, 0, 1)).time, 'dec 31, 2026 | 08:50:31');
  const jan = { createdAt: new Date(2027, 0, 2, 8, 50, 31).toISOString() };
  assert.equal(lineClock(jan, new Date(2027, 0, 2, 20, 50, 31)).time, 'jan 2 | 08:50:31');
});
