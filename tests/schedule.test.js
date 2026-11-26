#!/usr/bin/env node
/* Lector — schedule.test.js
 * Stdlib-only tests for the pure core of js/schedule.js:
 *   1. effectiveCfg: master switch, global default, per-group override, "off"
 *   2. inWindow: weekday mask, plain window, window wrapping past midnight
 *   3. nextRunAt: interval math, catch-up collapse, quiet-hours push-out
 *   4. dueTargets: enabled-source gating, ordering, ungrouped bucket
 *
 * Run: node tests/schedule.test.js
 */
'use strict';

const fs = require('fs');
const path = require('path');

let failures = 0;
function assert(cond, msg) {
  if (cond) console.log('ok   ' + msg);
  else { failures++; console.error('FAIL: ' + msg); }
}

/* Minimal globals — the tested functions never touch the DOM. */
let stored = null;
global.window = global;
global.document = {
  createElement() { throw new Error('document not available in tests'); },
  getElementById() { return null; },
  querySelectorAll() { return []; },
  addEventListener() {}, removeEventListener() {}
};
global.localStorage = {
  getItem() { return stored; },
  setItem(k, v) { stored = v; },
  removeItem() { stored = null; }
};

const ROOT = path.join(__dirname, '..');
['js/util.js', 'js/strings.js', 'js/settings.js', 'js/schedule.js'].forEach(f => {
  (0, eval)(fs.readFileSync(path.join(ROOT, f), 'utf8'));
});
const S = global.L.schedule;

/* Local-time helper: months are 0-based, so (2026, 7, 24) is Mon 24 Aug 2026. */
function at(y, mo, d, h, mi) { return new Date(y, mo, d, h, mi, 0, 0); }
const MON = at(2026, 7, 24, 10, 0);   // Monday 10:00
const SUN = at(2026, 7, 23, 10, 0);   // Sunday 10:00
const ALL = [0, 1, 2, 3, 4, 5, 6];

/* ------------------------------------------------------------------ */
/* 1. effectiveCfg */

const base = {
  schedule: { enabled: true, everyMin: 30, activeFrom: '', activeTo: '', days: ALL },
  sourceGroups: [{ id: 'g1', name: 'A', color: '#000' }],
  sources: []
};

assert(S.effectiveCfg(base, 'g1').everyMin === 30, 'group with no override inherits the global interval');
assert(S.effectiveCfg(base, S.UNGROUPED).everyMin === 30, 'ungrouped inherits the global interval too');

const off = JSON.parse(JSON.stringify(base));
off.schedule.enabled = false;
assert(S.effectiveCfg(off, 'g1') === null, 'master switch off yields no schedule');

const noInterval = JSON.parse(JSON.stringify(base));
noInterval.schedule.everyMin = 0;
assert(S.effectiveCfg(noInterval, 'g1') === null, 'global interval 0 yields no schedule');

const overridden = JSON.parse(JSON.stringify(base));
overridden.sourceGroups[0].schedule = { everyMin: 120, activeFrom: '', activeTo: '', days: ALL };
assert(S.effectiveCfg(overridden, 'g1').everyMin === 120, 'group override beats the global default');

const groupOff = JSON.parse(JSON.stringify(base));
groupOff.sourceGroups[0].schedule = { everyMin: 0, days: ALL };
assert(S.effectiveCfg(groupOff, 'g1') === null, 'group override of 0 turns that group off');
assert(S.effectiveCfg(groupOff, S.UNGROUPED).everyMin === 30, '…without affecting other targets');

const inherit = JSON.parse(JSON.stringify(base));
inherit.sourceGroups[0].schedule = { everyMin: null, days: ALL };
assert(S.hasOverride(inherit, 'g1') === false, 'everyMin null reads as "inherit", not "off"');
assert(S.effectiveCfg(inherit, 'g1').everyMin === 30, 'inherit-by-null falls back to the global interval');

/* ------------------------------------------------------------------ */
/* 2. inWindow */

const anyHour = { everyMin: 30, activeFrom: '', activeTo: '', days: ALL };
assert(S.inWindow(anyHour, MON) === true, 'no window set: always open');

const weekdays = { everyMin: 30, activeFrom: '', activeTo: '', days: [1, 2, 3, 4, 5] };
assert(S.inWindow(weekdays, MON) === true, 'weekday mask admits Monday');
assert(S.inWindow(weekdays, SUN) === false, 'weekday mask excludes Sunday');

const day = { everyMin: 30, activeFrom: '09:00', activeTo: '17:00', days: ALL };
assert(S.inWindow(day, at(2026, 7, 24, 9, 0)) === true, 'plain window: open at its start');
assert(S.inWindow(day, at(2026, 7, 24, 8, 59)) === false, 'plain window: closed a minute early');
assert(S.inWindow(day, at(2026, 7, 24, 17, 0)) === false, 'plain window: end is exclusive');

const night = { everyMin: 30, activeFrom: '22:00', activeTo: '06:00', days: ALL };
assert(S.inWindow(night, at(2026, 7, 24, 23, 30)) === true, 'wrapping window: open at 23:30');
assert(S.inWindow(night, at(2026, 7, 25, 5, 30)) === true, 'wrapping window: still open at 05:30 next day');
assert(S.inWindow(night, at(2026, 7, 25, 7, 0)) === false, 'wrapping window: closed at 07:00');

/* A wrapping window belongs to the day it opened on: Monday-only 22:00→06:00
 * must cover early Tuesday, and must NOT cover early Monday. */
const monNight = { everyMin: 30, activeFrom: '22:00', activeTo: '06:00', days: [1] };
assert(S.inWindow(monNight, at(2026, 7, 24, 23, 0)) === true, 'Monday-only night window: open Monday 23:00');
assert(S.inWindow(monNight, at(2026, 7, 25, 2, 0)) === true, '…and its tail on Tuesday 02:00');
assert(S.inWindow(monNight, at(2026, 7, 24, 2, 0)) === false, '…but not Monday 02:00 (Sunday\'s tail)');

/* ------------------------------------------------------------------ */
/* 3. nextRunAt */

assert(S.nextRunAt(anyHour, null, MON).getTime() === MON.getTime(),
  'no lastRun: due immediately');

const halfHourAgo = at(2026, 7, 24, 9, 45).toISOString();
assert(S.nextRunAt(anyHour, halfHourAgo, MON).getTime() === at(2026, 7, 24, 10, 15).getTime(),
  'lastRun + interval when that is still in the future');

const longAgo = at(2026, 7, 20, 3, 0).toISOString();
assert(S.nextRunAt(anyHour, longAgo, MON).getTime() === MON.getTime(),
  'a long gap collapses to a single catch-up run at now, not one per missed slot');

/* Quiet hours: overdue, but outside the window -> pushed to the next opening. */
const nextOpen = S.nextRunAt(day, longAgo, at(2026, 7, 24, 7, 0));
assert(nextOpen.getTime() === at(2026, 7, 24, 9, 0).getTime(),
  'overdue inside quiet hours waits for the window to open');

/* A due time landing in quiet hours is pushed forward, not fired early. */
const lateEvening = at(2026, 7, 24, 16, 50).toISOString();
const pushed = S.nextRunAt(day, lateEvening, at(2026, 7, 24, 16, 55));
assert(pushed.getTime() === at(2026, 7, 25, 9, 0).getTime(),
  'due at 17:20 (past the 17:00 close) waits for the next day\'s opening');

/* Weekday mask pushes across the weekend. */
const friday = { everyMin: 60, activeFrom: '09:00', activeTo: '17:00', days: [1, 2, 3, 4, 5] };
const weekend = S.nextRunAt(friday, at(2026, 7, 21, 16, 30).toISOString(), at(2026, 7, 22, 12, 0));
assert(weekend.getTime() === at(2026, 7, 24, 9, 0).getTime(),
  'a Saturday tick waits for Monday 09:00');

assert(S.nextRunAt(null, null, MON) === null, 'no cfg: no next run');

/* ------------------------------------------------------------------ */
/* 4. dueTargets */

function settingsWith(groups, sources, sched) {
  return {
    schedule: Object.assign({ enabled: true, everyMin: 30, activeFrom: '', activeTo: '', days: ALL }, sched || {}),
    sourceGroups: groups,
    sources: sources
  };
}

const twoGroups = settingsWith(
  [{ id: 'g1', name: 'A', color: '#000' }, { id: 'g2', name: 'B', color: '#111' }],
  [
    { id: 's1', enabled: true, groupId: 'g1' },
    { id: 's2', enabled: true, groupId: 'g2' },
    { id: 's3', enabled: true, groupId: null }
  ]
);

let due = S.dueTargets(twoGroups, {}, MON);
assert(due.length === 3, 'never-run targets are all due (two groups + ungrouped)');

due = S.dueTargets(twoGroups, {
  g1: at(2026, 7, 24, 9, 0).toISOString(),   // 60 min ago -> overdue
  g2: at(2026, 7, 24, 9, 55).toISOString(),  // 5 min ago  -> not yet
  [S.UNGROUPED]: at(2026, 7, 24, 8, 0).toISOString() // 120 min ago -> most overdue
}, MON);
assert(due.length === 2, 'targets inside their interval are skipped');
assert(due[0].key === S.UNGROUPED && due[1].key === 'g1', 'due targets come back oldest-due first');

const emptyGroup = settingsWith(
  [{ id: 'g1', name: 'A', color: '#000' }],
  [{ id: 's1', enabled: true, groupId: null }]
);
due = S.dueTargets(emptyGroup, {}, MON);
assert(due.length === 1 && due[0].key === S.UNGROUPED,
  'a group with no enabled sources is not scheduled (its lastRun must not churn)');

const allDisabled = settingsWith(
  [{ id: 'g1', name: 'A', color: '#000' }],
  [{ id: 's1', enabled: false, groupId: 'g1' }]
);
assert(S.dueTargets(allDisabled, {}, MON).length === 0,
  'disabled sources do not make their group due');

assert(S.dueTargets(settingsWith([], [{ id: 's1', enabled: true, groupId: null }], { enabled: false }), {}, MON).length === 0,
  'master switch off: nothing is ever due');

/* Quiet hours keep a due target out of the queue entirely. */
const quiet = settingsWith(
  [],
  [{ id: 's1', enabled: true, groupId: null }],
  { activeFrom: '09:00', activeTo: '17:00' }
);
assert(S.dueTargets(quiet, {}, at(2026, 7, 24, 7, 0)).length === 0,
  'nothing is due while the window is closed');
assert(S.dueTargets(quiet, {}, at(2026, 7, 24, 10, 0)).length === 1,
  '…and it becomes due once the window opens');

/* ------------------------------------------------------------------ */

console.log('');
if (failures) {
  console.error(failures + ' failure(s).');
  process.exit(1);
}
console.log('All schedule checks passed.');
