// dose-dost tests — run with: node --test tests/test.js
// (Node 24: `node --test tests/` fails, so use the explicit file path.)
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { timeToMinutes, isScheduledToday, isMissed, doseState, validateSchedule, dateKey } = require('../lib');
const { createServer } = require('../server');

// ---------- Pure logic ----------

test('timeToMinutes parses valid times and rejects bad ones', () => {
  assert.equal(timeToMinutes('08:30'), 510);
  assert.equal(timeToMinutes('00:00'), 0);
  assert.equal(timeToMinutes('23:59'), 1439);
  assert.equal(timeToMinutes('24:00'), null);
  assert.equal(timeToMinutes('8:30'), null);
  assert.equal(timeToMinutes('nope'), null);
  assert.equal(timeToMinutes(null), null);
});

test('isScheduledToday: empty days means every day; weekday lists filter', () => {
  const monday = new Date(2026, 11, 7); // 7 Dec 2026 is a Monday
  assert.equal(monday.getDay(), 1);
  assert.equal(isScheduledToday([], monday), true);
  assert.equal(isScheduledToday([1, 3, 5], monday), true);
  assert.equal(isScheduledToday([0, 6], monday), false);
});

test('isMissed respects the grace window and only applies to pending doses', () => {
  const at = (hh, mm) => new Date(2026, 11, 3, hh, mm);
  assert.equal(isMissed('08:00', 30, 'pending', at(8, 29)), false);
  assert.equal(isMissed('08:00', 30, 'pending', at(8, 30)), false); // exactly at grace edge: not yet missed
  assert.equal(isMissed('08:00', 30, 'pending', at(8, 31)), true);
  assert.equal(isMissed('08:00', 30, 'taken', at(12, 0)), false); // taken doses never miss
  assert.equal(isMissed('08:00', 0, 'pending', at(8, 1)), true); // zero grace
});

test('doseState labels upcoming / due / overdue / taken', () => {
  const at = (hh, mm) => new Date(2026, 11, 3, hh, mm);
  assert.equal(doseState('10:00', 30, 'pending', at(9, 0)), 'upcoming');
  assert.equal(doseState('10:00', 30, 'pending', at(10, 15)), 'due');
  assert.equal(doseState('10:00', 30, 'pending', at(10, 45)), 'overdue');
  assert.equal(doseState('10:00', 30, 'taken', at(10, 45)), 'taken');
});

test('validateSchedule catches missing fields and bad times', () => {
  assert.deepEqual(validateSchedule({}), [
    'Patient name is required.',
    'Medicine name is required.',
    'Dose is required (for example, "1 tablet").',
    'At least one time of day is required.',
  ]);
  const bad = { patient_name: 'A', medicine_name: 'B', dose: '1', times: ['25:00'] };
  assert.ok(validateSchedule(bad).some((e) => e.includes('25:00')));
  const good = { patient_name: 'A', medicine_name: 'B', dose: '1 tablet', times: ['08:00'], days: [1], grace_minutes: 30 };
  assert.deepEqual(validateSchedule(good), []);
});

test('dateKey formats local YYYY-MM-DD', () => {
  assert.equal(dateKey(new Date(2026, 0, 5, 9, 30)), '2026-01-05');
});

// ---------- Live HTTP end to end ----------

async function startTestServer() {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dose-dost-test-'));
  const dbPath = path.join(tmp, 'test.sqlite');
  const { server, db } = createServer(dbPath, { seed: false });
  await new Promise((resolve) => server.listen(0, resolve));
  const port = server.address().port;
  return { server, db, port, tmp };
}

async function req(port, p, opts = {}) {
  const r = await fetch(`http://127.0.0.1:${port}${p}`, {
    headers: { 'Content-Type': 'application/json' }, ...opts,
  });
  return { status: r.status, body: await r.json().catch(() => ({})) };
}

test('HTTP: create schedule -> today lists it -> mark taken -> second mark is rejected', async () => {
  const { server, db, port, tmp } = await startTestServer();
  try {
    assert.equal((await req(port, '/health')).body.ok, true);

    const created = await req(port, '/api/schedules', {
      method: 'POST', body: JSON.stringify({
        patient_name: 'Test Amma', medicine_name: 'TestMed', dose: '1 tablet',
        times: ['23:59'], days: [], grace_minutes: 30, caregiver_name: 'Tester',
      }),
    });
    assert.equal(created.status, 201);
    assert.equal(created.body.medicine_name, 'TestMed');

    const today = await req(port, '/api/today');
    assert.equal(today.status, 200);
    assert.equal(today.body.counts.total, 1);
    const dose = today.body.doses[0];
    assert.equal(dose.status, 'pending');

    const marked = await req(port, `/api/doses/${dose.id}/taken`, { method: 'POST' });
    assert.equal(marked.status, 200);
    assert.equal(marked.body.status, 'taken');

    const again = await req(port, `/api/doses/${dose.id}/taken`, { method: 'POST' });
    assert.equal(again.status, 409); // already taken

    const after = await req(port, '/api/today');
    assert.equal(after.body.counts.taken, 1);
  } finally {
    server.close(); db.close(); fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('HTTP: a dose past its grace window is marked missed and a family alert is logged', async () => {
  const { server, db, port, tmp } = await startTestServer();
  try {
    // Schedule a dose 2 hours ago with a 30-minute grace window: already missed.
    const now = new Date();
    const past = new Date(now.getTime() - 2 * 60 * 60 * 1000);
    const hhmm = `${String(past.getHours()).padStart(2, '0')}:${String(past.getMinutes()).padStart(2, '0')}`;
    const created = await req(port, '/api/schedules', {
      method: 'POST', body: JSON.stringify({
        patient_name: 'Test Appa', medicine_name: 'LateMed', dose: '1 tablet',
        times: [hhmm], days: [], grace_minutes: 30,
      }),
    });
    assert.equal(created.status, 201);

    const today = await req(port, '/api/today');
    assert.equal(today.body.newlyMissed, 1);
    assert.equal(today.body.doses[0].status, 'missed');

    const alerts = await req(port, '/api/alerts');
    assert.equal(alerts.body.length, 1);
    assert.match(alerts.body[0].message, /Missed dose: LateMed/);
    assert.match(alerts.body[0].message, /Test Appa/);

    // Re-checking must not duplicate the alert.
    await req(port, '/api/today');
    const alerts2 = await req(port, '/api/alerts');
    assert.equal(alerts2.body.length, 1);
  } finally {
    server.close(); db.close(); fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('HTTP: invalid schedule is rejected; contacts CRUD works', async () => {
  const { server, db, port, tmp } = await startTestServer();
  try {
    const bad = await req(port, '/api/schedules', {
      method: 'POST', body: JSON.stringify({ patient_name: 'X', times: ['99:99'] }),
    });
    assert.equal(bad.status, 400);
    assert.ok(Array.isArray(bad.body.errors) && bad.body.errors.length > 0);

    const c = await req(port, '/api/contacts', {
      method: 'POST', body: JSON.stringify({ name: 'Daughter', relation: 'Daughter', phone: '+91 90000 00001' }),
    });
    assert.equal(c.status, 201);
    const list = await req(port, '/api/contacts');
    assert.equal(list.body.length, 1);
    const del = await req(port, `/api/contacts/${c.body.id}`, { method: 'DELETE' });
    assert.equal(del.status, 200);
    assert.equal((await req(port, '/api/contacts')).body.length, 0);
  } finally {
    server.close(); db.close(); fs.rmSync(tmp, { recursive: true, force: true });
  }
});
