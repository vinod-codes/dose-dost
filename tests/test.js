// dose-dost tests — run with: node --test tests/test.js
// (Node 24: `node --test tests/` fails, so use the explicit file path.)
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { timeToMinutes, isScheduledToday, isMissed, isMissedOn, doseDeadline, doseState, validateSchedule, dateKey } = require('../lib');
const { createServer, refreshToday } = require('../server');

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

test('isMissedOn handles late-night doses across midnight and past days', () => {
  // 23:50 dose with 30 min grace: deadline is 00:20 the next day.
  assert.equal(isMissedOn('2026-12-03', '23:50', 30, 'pending', new Date(2026, 11, 4, 0, 10)), false); // within grace
  assert.equal(isMissedOn('2026-12-03', '23:50', 30, 'pending', new Date(2026, 11, 4, 0, 21)), true); // just past deadline
  assert.equal(isMissedOn('2026-12-03', '23:50', 30, 'pending', new Date(2026, 11, 4, 7, 0)), true); // next morning
  assert.equal(isMissedOn('2026-12-01', '08:00', 30, 'pending', new Date(2026, 11, 4, 7, 0)), true); // past day
  assert.equal(isMissedOn('2026-12-04', '08:00', 30, 'pending', new Date(2026, 11, 4, 8, 15)), false); // within grace today
  assert.equal(isMissedOn('2026-12-03', '23:50', 30, 'taken', new Date(2026, 11, 4, 7, 0)), false); // taken never misses
});

test('doseDeadline rejects impossible calendar dates instead of rolling over', () => {
  // Date would silently turn these into 3 Mar 2026 / 1 Jan 2027.
  assert.equal(doseDeadline('2026-02-31', '08:00', 30), null);
  assert.equal(doseDeadline('2026-13-01', '08:00', 30), null);
  assert.equal(doseDeadline('2026-04-31', '08:00', 30), null);
  // A dose on a non-existent day is never reported missed.
  assert.equal(isMissedOn('2026-02-31', '08:00', 30, 'pending', new Date(2026, 2, 10)), false);
  // Real dates still work, including a leap day and a grace window
  // that pushes the deadline past midnight.
  assert.equal(doseDeadline('2028-02-29', '08:00', 30).getDate(), 29);
  const late = doseDeadline('2026-12-03', '23:50', 30);
  assert.equal(late.getDate(), 4);
  assert.equal(late.getHours(), 0);
  assert.equal(late.getMinutes(), 20);
});

test('UI: "Every day" option parses to an empty days list, not [0] (Sunday only)', () => {
  // Regression guard for the addSchedule() blocker: splitting "" gave
  // [""] -> [0]. The form must keep "" as [] (= every day in lib.js).
  const html = fs.readFileSync(path.join(__dirname, '..', 'public', 'index.html'), 'utf8');
  assert.match(html, /raw === '' \? \[\]/);
  assert.doesNotMatch(html, /String\(f\.get\('days'\) \|\| ''\)\.split/);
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

function insertSchedule(db, { times, days, grace = 30, created }) {
  const r = db.prepare(
    'INSERT INTO schedules (patient_name, medicine_name, dose, times, days, grace_minutes, caregiver_name, notes, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)'
  ).run('Test Amma', 'TestMed', '1 tablet', JSON.stringify(times), JSON.stringify(days), grace, '', '', created.toISOString());
  return r.lastInsertRowid;
}

test('refreshToday: an every-day schedule produces doses on Monday and every weekday', async () => {
  const { server, db, tmp } = await startTestServer();
  try {
    // Created Sunday 6 Dec 2026; days: [] means every day.
    const sid = insertSchedule(db, { times: ['08:00'], days: [], created: new Date(2026, 11, 6, 9, 0) });
    // Monday 7 Dec 2026 at 07:00 — the dose must exist and be pending.
    refreshToday(db, new Date(2026, 11, 7, 7, 0));
    const monday = db.prepare("SELECT * FROM dose_events WHERE schedule_id = ? AND date = '2026-12-07'").all(sid);
    assert.equal(monday.length, 1);
    assert.equal(monday[0].status, 'pending');
    // Each weekday Mon 7 Dec .. Sun 13 Dec gets exactly one dose.
    for (let day = 7; day <= 13; day++) {
      refreshToday(db, new Date(2026, 11, day, 7, 0));
      const key = `2026-12-${String(day).padStart(2, '0')}`;
      const n = db.prepare('SELECT COUNT(*) AS n FROM dose_events WHERE schedule_id = ? AND date = ?').get(sid, key).n;
      assert.equal(n, 1, `expected a dose on ${key}`);
    }
  } finally {
    server.close(); db.close(); fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('refreshToday sweep: 23:50 dose is missed next morning; past-day doses are missed; within-grace stays pending', async () => {
  const { server, db, tmp } = await startTestServer();
  try {
    const sid = insertSchedule(db, { times: ['23:50'], days: [], grace: 30, created: new Date(2026, 11, 1, 9, 0) });
    const statusOn = (date) => db.prepare('SELECT status FROM dose_events WHERE schedule_id = ? AND date = ?').get(sid, date).status;
    const alertCount = () => db.prepare('SELECT COUNT(*) AS n FROM alerts WHERE schedule_id = ?').get(sid).n;

    // App first opened 3 Dec 23:00: doses for 1-2 Dec were never checked
    // on their own days, but the sweep still marks them missed.
    refreshToday(db, new Date(2026, 11, 3, 23, 0));
    assert.equal(statusOn('2026-12-01'), 'missed'); // past day
    assert.equal(statusOn('2026-12-02'), 'missed'); // past day
    assert.equal(statusOn('2026-12-03'), 'pending'); // tonight, deadline 00:20
    assert.equal(alertCount(), 2);

    // Next morning: last night's 23:50 dose is now missed.
    refreshToday(db, new Date(2026, 11, 4, 7, 0));
    assert.equal(statusOn('2026-12-03'), 'missed');
    assert.equal(alertCount(), 3);

    // 4 Dec dose checked at 00:10 on 5 Dec: inside its grace window.
    refreshToday(db, new Date(2026, 11, 5, 0, 10));
    assert.equal(statusOn('2026-12-04'), 'pending');

    // One minute past the 00:20 deadline: missed.
    refreshToday(db, new Date(2026, 11, 5, 0, 21));
    assert.equal(statusOn('2026-12-04'), 'missed');
  } finally {
    server.close(); db.close(); fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('HTTP: DELETE of nonexistent ids returns 404; oversize body returns 413', async () => {
  const { server, db, port, tmp } = await startTestServer();
  try {
    assert.equal((await req(port, '/api/schedules/9999', { method: 'DELETE' })).status, 404);
    assert.equal((await req(port, '/api/contacts/9999', { method: 'DELETE' })).status, 404);

    // Deleting a real schedule still works, and a second delete is a 404.
    const created = await req(port, '/api/schedules', {
      method: 'POST', body: JSON.stringify({
        patient_name: 'Test Amma', medicine_name: 'DelMed', dose: '1 tablet', times: ['08:00'], days: [],
      }),
    });
    assert.equal(created.status, 201);
    assert.equal((await req(port, `/api/schedules/${created.body.id}`, { method: 'DELETE' })).status, 200);
    assert.equal((await req(port, `/api/schedules/${created.body.id}`, { method: 'DELETE' })).status, 404);

    const big = JSON.stringify({ patient_name: 'x'.repeat(1100000), medicine_name: 'M', dose: '1', times: ['08:00'] });
    const r = await req(port, '/api/schedules', { method: 'POST', body: big });
    assert.equal(r.status, 413);
  } finally {
    server.close(); db.close(); fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('validateSchedule rejects the same dose time listed twice', () => {
  const base = { patient_name: 'A', medicine_name: 'B', dose: '1 tablet' };
  assert.ok(validateSchedule({ ...base, times: ['08:00', '08:00'] })
    .some((e) => e.includes('only once')));
  // A padded copy is the same time, not a second dose.
  assert.ok(validateSchedule({ ...base, times: ['08:00', ' 08:00 '] })
    .some((e) => e.includes('only once')));
  assert.deepEqual(validateSchedule({ ...base, times: ['08:00', '20:00'] }), []);
});

test('validateSchedule rejects non-string patient, medicine and dose values', () => {
  const base = { patient_name: 'A', medicine_name: 'B', dose: '1 tablet', times: ['08:00'] };
  // String({}) is "[object Object]" — truthy, so a plain presence check
  // would store that as the patient's name.
  assert.ok(validateSchedule({ ...base, patient_name: {} })
    .some((e) => e.includes('Patient name')));
  assert.ok(validateSchedule({ ...base, medicine_name: ['B'] })
    .some((e) => e.includes('Medicine name')));
  assert.ok(validateSchedule({ ...base, dose: 1 })
    .some((e) => e.includes('Dose is required')));
  assert.deepEqual(validateSchedule(base), []);
});

test('validateSchedule rejects the same weekday listed twice', () => {
  const base = { patient_name: 'A', medicine_name: 'B', dose: '1 tablet', times: ['08:00'] };
  assert.ok(validateSchedule({ ...base, days: [1, 3, 1] })
    .some((e) => e.includes('weekday')));
  assert.deepEqual(validateSchedule({ ...base, days: [1, 3, 5] }), []);
  // An empty days list still means every day, not an error.
  assert.deepEqual(validateSchedule({ ...base, days: [] }), []);
});

test('validateSchedule caps patient, medicine and dose lengths', () => {
  const base = { patient_name: 'A', medicine_name: 'B', dose: '1 tablet', times: ['08:00'] };
  assert.ok(validateSchedule({ ...base, patient_name: 'x'.repeat(81) })
    .some((e) => e.includes('Patient name must be at most 80')));
  assert.ok(validateSchedule({ ...base, medicine_name: 'y'.repeat(81) })
    .some((e) => e.includes('Medicine name must be at most 80')));
  assert.ok(validateSchedule({ ...base, dose: 'z'.repeat(41) })
    .some((e) => e.includes('Dose must be at most 40')));
  // Exactly at the caps is still a valid schedule.
  assert.deepEqual(validateSchedule({
    ...base,
    patient_name: 'x'.repeat(80),
    medicine_name: 'y'.repeat(80),
    dose: 'z'.repeat(40),
  }), []);
});

test('HTTP: padded dose times are stored trimmed', async () => {
  const { server, db, port, tmp } = await startTestServer();
  try {
    const created = await req(port, '/api/schedules', {
      method: 'POST', body: JSON.stringify({
        patient_name: 'Test Amma', medicine_name: 'PadMed', dose: '1 tablet',
        times: [' 23:59 '], days: [],
      }),
    });
    assert.equal(created.status, 201);
    // Validation accepts the pasted padding; storage must not keep it.
    assert.deepEqual(created.body.times, ['23:59']);
    const today = await req(port, '/api/today');
    assert.equal(today.body.doses[0].time, '23:59');
  } finally {
    server.close(); db.close(); fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('validateSchedule rejects non-string or over-long caregiver name and notes', () => {
  const base = { patient_name: 'A', medicine_name: 'B', dose: '1 tablet', times: ['08:00'] };
  // Optional fields, but an object would be stored as "[object Object]".
  assert.ok(validateSchedule({ ...base, caregiver_name: {} })
    .some((e) => e.includes('Caregiver name must be text')));
  assert.ok(validateSchedule({ ...base, notes: ['with food'] })
    .some((e) => e.includes('Notes must be text')));
  assert.ok(validateSchedule({ ...base, caregiver_name: 'x'.repeat(81) })
    .some((e) => e.includes('Caregiver name must be at most 80')));
  assert.ok(validateSchedule({ ...base, notes: 'y'.repeat(501) })
    .some((e) => e.includes('Notes must be at most 500')));
  // Omitted, null and exactly-at-cap values are still valid.
  assert.deepEqual(validateSchedule(base), []);
  assert.deepEqual(validateSchedule({ ...base, caregiver_name: null, notes: null }), []);
  assert.deepEqual(validateSchedule({
    ...base, caregiver_name: 'x'.repeat(80), notes: 'y'.repeat(500),
  }), []);
});

test('HTTP: non-string or over-long contact fields are rejected', async () => {
  const { server, db, port, tmp } = await startTestServer();
  try {
    // An object name/phone would have been stored as "[object Object]".
    for (const body of [
      { name: { first: 'Asha' }, phone: '9000000000' },
      { name: 'Asha', phone: 9000000000 },
      { name: 'x'.repeat(81), phone: '9000000000' },
      { name: 'Asha', phone: '9'.repeat(21) },
      { name: 'Asha', phone: '9000000000', relation: ['daughter'] },
    ]) {
      const res = await req(port, '/api/contacts', { method: 'POST', body: JSON.stringify(body) });
      assert.equal(res.status, 400);
    }
    assert.equal((await req(port, '/api/contacts')).body.length, 0);
    // A normal contact still saves, trimmed.
    const ok = await req(port, '/api/contacts', {
      method: 'POST',
      body: JSON.stringify({ name: '  Asha  ', relation: 'daughter', phone: ' 9000000000 ' }),
    });
    assert.equal(ok.status, 201);
    assert.equal(ok.body.name, 'Asha');
    assert.equal(ok.body.phone, '9000000000');
  } finally {
    server.close(); db.close(); fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('HTTP: contact phone must be a real phone number, not letters', async () => {
  const { server, db, port, tmp } = await startTestServer();
  try {
    // The emergency-contact phone is what the family dials; letters or
    // a handful of digits used to be saved as-is.
    for (const phone of ['call-me-maybe', '12345', '90000abc00', '+91 9000']) {
      const res = await req(port, '/api/contacts', {
        method: 'POST', body: JSON.stringify({ name: 'Asha', phone }),
      });
      assert.equal(res.status, 400, `phone ${phone} should be rejected`);
    }
    assert.equal((await req(port, '/api/contacts')).body.length, 0);
    // Ordinary formats still save: country code, spaces, hyphens.
    for (const phone of ['+91 90000 00001', '080-4115-1234', '9000000000']) {
      const res = await req(port, '/api/contacts', {
        method: 'POST', body: JSON.stringify({ name: 'Asha', phone }),
      });
      assert.equal(res.status, 201, `phone ${phone} should be accepted`);
    }
  } finally {
    server.close(); db.close(); fs.rmSync(tmp, { recursive: true, force: true });
  }
});
