// dose-dost — medicine-dose companion for elderly parents.
// Node.js stdlib only: built-in http + node:sqlite. No npm dependencies.
// Alerts are IN-APP ONLY (no SMS gateway). This is not a medical device and
// gives no medical advice: caregivers enter schedules, the app only tracks
// whether each scheduled dose was marked taken in time.

const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const { dateKey, isScheduledToday, isMissedOn, doseState, validateSchedule } = require('./lib');

const PORT = Number(process.env.PORT || 8103);
// Health data with no authentication yet: listen on localhost only by
// default. Set HOST=0.0.0.0 only behind a login or a trusted reverse proxy.
const HOST = process.env.HOST || '127.0.0.1';
const DB_PATH = process.env.DOSE_DOST_DB || path.join(__dirname, 'dose-dost.sqlite');

function openDb(dbPath) {
  const db = new DatabaseSync(dbPath);
  db.exec(`
    CREATE TABLE IF NOT EXISTS schedules (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      patient_name TEXT NOT NULL,
      medicine_name TEXT NOT NULL,
      dose TEXT NOT NULL,
      times TEXT NOT NULL,          -- JSON array of "HH:MM"
      days TEXT NOT NULL DEFAULT '[]', -- JSON array of weekday numbers; [] = every day
      grace_minutes INTEGER NOT NULL DEFAULT 30,
      caregiver_name TEXT NOT NULL DEFAULT '',
      notes TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS dose_events (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      schedule_id INTEGER NOT NULL REFERENCES schedules(id) ON DELETE CASCADE,
      date TEXT NOT NULL,
      time TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'pending', -- pending | taken | missed | skipped
      marked_at TEXT,
      UNIQUE(schedule_id, date, time)
    );
    CREATE TABLE IF NOT EXISTS alerts (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      schedule_id INTEGER NOT NULL,
      date TEXT NOT NULL,
      time TEXT NOT NULL,
      message TEXT NOT NULL,
      created_at TEXT NOT NULL,
      UNIQUE(schedule_id, date, time)
    );
    CREATE TABLE IF NOT EXISTS contacts (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL,
      relation TEXT NOT NULL DEFAULT '',
      phone TEXT NOT NULL,
      created_at TEXT NOT NULL
    );
  `);
  return db;
}

function seedDemo(db) {
  const count = db.prepare('SELECT COUNT(*) AS n FROM schedules').get().n;
  if (count > 0) return;
  const now = new Date().toISOString();
  // Fictional demo data. Times are spread across the day so the demo
  // dashboard always shows upcoming, due and (if opened late) missed doses.
  const demo = [
    { patient: 'Kamala Amma (demo)', medicine: 'Metformin', dose: '1 tablet', times: ['08:00', '20:00'], days: [], grace: 30, caregiver: 'Vinod (demo son)', notes: 'With breakfast and dinner' },
    { patient: 'Kamala Amma (demo)', medicine: 'Amlodipine', dose: '1 tablet', times: ['09:00'], days: [], grace: 30, caregiver: 'Vinod (demo son)', notes: 'Morning, after food' },
    { patient: 'Kamala Amma (demo)', medicine: 'Vitamin D3', dose: '1 capsule', times: ['13:00'], days: [1, 3, 5], grace: 60, caregiver: 'Vinod (demo son)', notes: 'Monday, Wednesday, Friday only' },
  ];
  const ins = db.prepare(
    'INSERT INTO schedules (patient_name, medicine_name, dose, times, days, grace_minutes, caregiver_name, notes, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)');
  for (const d of demo) {
    ins.run(d.patient, d.medicine, d.dose, JSON.stringify(d.times), JSON.stringify(d.days), d.grace, d.caregiver, d.notes, now);
  }
  const cIns = db.prepare('INSERT INTO contacts (name, relation, phone, created_at) VALUES (?, ?, ?, ?)');
  cIns.run('Vinod (demo son)', 'Son / caregiver', '+91 90000 00000', now);
  cIns.run('Family Doctor (demo)', 'Doctor', '+91 91111 11111', now);
}

// Ensure dose rows exist for every active schedule, and flip any pending
// dose past its grace window to missed + log one family alert.
// Rows are backfilled from each schedule's creation date (at most 31 days
// back) through today, so doses from days when the app was never opened
// still get rows. The sweep then compares full datetimes across all
// pending rows, so a 23:50 dose checked the next morning — and pending
// doses from previous days — are correctly marked missed.
function refreshToday(db, date = new Date()) {
  const key = dateKey(date);
  const schedules = db.prepare('SELECT * FROM schedules').all();
  const ensure = db.prepare(
    'INSERT OR IGNORE INTO dose_events (schedule_id, date, time, status) VALUES (?, ?, ?, ?)');
  const markMissed = db.prepare("UPDATE dose_events SET status = 'missed' WHERE id = ?");
  const logAlert = db.prepare(
    'INSERT OR IGNORE INTO alerts (schedule_id, date, time, message, created_at) VALUES (?, ?, ?, ?, ?)');
  const windowStart = new Date(date.getFullYear(), date.getMonth(), date.getDate() - 31);
  for (const s of schedules) {
    let days = [];
    let times = [];
    try { days = JSON.parse(s.days); } catch { days = []; }
    try { times = JSON.parse(s.times); } catch { times = []; }
    if (!times.length) continue;
    const created = new Date(s.created_at);
    let start = Number.isNaN(created.getTime())
      ? new Date(date.getFullYear(), date.getMonth(), date.getDate())
      : new Date(created.getFullYear(), created.getMonth(), created.getDate());
    if (start < windowStart) start = windowStart;
    for (let d = new Date(start); d <= date; d.setDate(d.getDate() + 1)) {
      if (!isScheduledToday(days, d)) continue;
      const k = dateKey(d);
      for (const t of times) ensure.run(s.id, k, t, 'pending');
    }
  }
  const pending = db.prepare(
    "SELECT de.*, s.medicine_name, s.dose, s.patient_name, s.grace_minutes FROM dose_events de JOIN schedules s ON s.id = de.schedule_id WHERE de.status = 'pending' AND de.date <= ?").all(key);
  let newlyMissed = 0;
  for (const d of pending) {
    if (isMissedOn(d.date, d.time, d.grace_minutes, 'pending', date)) {
      markMissed.run(d.id);
      const msg = `Missed dose: ${d.medicine_name} (${d.dose}) for ${d.patient_name} on ${d.date} at ${d.time} — grace window of ${d.grace_minutes} min passed with no confirmation.`;
      logAlert.run(d.schedule_id, d.date, d.time, msg, new Date().toISOString());
      newlyMissed += 1;
    }
  }
  return newlyMissed;
}

function rowSchedule(s) {
  return { ...s, times: JSON.parse(s.times), days: JSON.parse(s.days) };
}

function createServer(dbPath = DB_PATH, { seed = true } = {}) {
  const db = openDb(dbPath);
  if (seed) seedDemo(db);

  const server = http.createServer((req, res) => {
    const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
    const send = (code, obj) => {
      const body = JSON.stringify(obj);
      res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(body);
    };
    const sendText = (code, body, type = 'text/html; charset=utf-8') => {
      res.writeHead(code, { 'Content-Type': type });
      res.end(body);
    };
    const readBody = () => new Promise((resolve, reject) => {
      let data = '';
      let tooLarge = false;
      req.on('data', (c) => {
        if (tooLarge) return; // keep draining so the 413 response stays clean
        data += c;
        if (data.length > 1e6) { tooLarge = true; data = ''; }
      });
      req.on('end', () => {
        if (tooLarge) {
          const err = new Error('Request body too large.');
          err.status = 413;
          return reject(err);
        }
        if (!data) return resolve({});
        try { resolve(JSON.parse(data)); } catch {
          const err = new Error('Invalid JSON');
          err.status = 400;
          reject(err);
        }
      });
      req.on('error', reject);
    });

    (async () => {
      try {
        // --- Static UI ---
        if (req.method === 'GET' && url.pathname === '/') {
          return sendText(200, fs.readFileSync(path.join(__dirname, 'public', 'index.html'), 'utf8'));
        }
        if (req.method === 'GET' && url.pathname === '/health') {
          return send(200, { ok: true, app: 'dose-dost', time: new Date().toISOString() });
        }

        // --- Schedules ---
        if (req.method === 'GET' && url.pathname === '/api/schedules') {
          return send(200, db.prepare('SELECT * FROM schedules ORDER BY id').all().map(rowSchedule));
        }
        if (req.method === 'POST' && url.pathname === '/api/schedules') {
          const body = await readBody();
          const errors = validateSchedule(body);
          if (errors.length) return send(400, { errors });
          const r = db.prepare(
            'INSERT INTO schedules (patient_name, medicine_name, dose, times, days, grace_minutes, caregiver_name, notes, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)'
          ).run(
            String(body.patient_name).trim(), String(body.medicine_name).trim(), String(body.dose).trim(),
            // Store dose times trimmed: validation accepts a pasted
            // " 08:00 ", and the padded string would otherwise be what
            // dose rows, alerts and the big-button screen display.
            JSON.stringify(body.times.map((t) => t.trim())), JSON.stringify(body.days || []),
            body.grace_minutes ?? 30, String(body.caregiver_name || '').trim(),
            String(body.notes || '').trim(), new Date().toISOString());
          return send(201, rowSchedule(db.prepare('SELECT * FROM schedules WHERE id = ?').get(r.lastInsertRowid)));
        }
        const schedDel = url.pathname.match(/^\/api\/schedules\/(\d+)$/);
        if (req.method === 'DELETE' && schedDel) {
          const r = db.prepare('DELETE FROM schedules WHERE id = ?').run(schedDel[1]);
          if (!r.changes) return send(404, { error: 'Schedule not found.' });
          db.prepare('DELETE FROM dose_events WHERE schedule_id = ?').run(schedDel[1]);
          db.prepare('DELETE FROM alerts WHERE schedule_id = ?').run(schedDel[1]);
          return send(200, { deleted: Number(schedDel[1]) });
        }

        // --- Today's doses (also runs the missed-dose check) ---
        if (req.method === 'GET' && url.pathname === '/api/today') {
          const newlyMissed = refreshToday(db);
          const key = dateKey();
          const rows = db.prepare(`
            SELECT de.id, de.schedule_id, de.date, de.time, de.status, de.marked_at,
                   s.patient_name, s.medicine_name, s.dose, s.grace_minutes, s.caregiver_name, s.notes
            FROM dose_events de JOIN schedules s ON s.id = de.schedule_id
            WHERE de.date = ? ORDER BY de.time, de.id`).all(key);
          const now = new Date();
          const doses = rows.map((d) => ({ ...d, state: doseState(d.time, d.grace_minutes, d.status, now) }));
          const counts = { total: doses.length, taken: 0, missed: 0, pending: 0 };
          for (const d of doses) {
            if (d.status === 'taken') counts.taken += 1;
            else if (d.status === 'missed') counts.missed += 1;
            else counts.pending += 1;
          }
          return send(200, { date: key, newlyMissed, counts, doses });
        }

        // --- Mark a dose taken / skipped ---
        const doseAction = url.pathname.match(/^\/api\/doses\/(\d+)\/(taken|skipped)$/);
        if (req.method === 'POST' && doseAction) {
          const [, id, action] = doseAction;
          const row = db.prepare('SELECT * FROM dose_events WHERE id = ?').get(id);
          if (!row) return send(404, { error: 'Dose not found.' });
          if (row.status !== 'pending') return send(409, { error: `Dose is already ${row.status}.` });
          db.prepare("UPDATE dose_events SET status = ?, marked_at = ? WHERE id = ?")
            .run(action, new Date().toISOString(), id);
          return send(200, db.prepare('SELECT * FROM dose_events WHERE id = ?').get(id));
        }

        // --- Alerts ---
        if (req.method === 'GET' && url.pathname === '/api/alerts') {
          refreshToday(db);
          const rows = db.prepare(`
            SELECT a.*, s.patient_name, s.medicine_name FROM alerts a
            JOIN schedules s ON s.id = a.schedule_id
            ORDER BY a.created_at DESC LIMIT 100`).all();
          return send(200, rows);
        }

        // --- Emergency contacts ---
        if (req.method === 'GET' && url.pathname === '/api/contacts') {
          return send(200, db.prepare('SELECT * FROM contacts ORDER BY id').all());
        }
        if (req.method === 'POST' && url.pathname === '/api/contacts') {
          const body = await readBody();
          // Contact fields must be real text within sane caps: String({})
          // is "[object Object]", which would otherwise be saved as the
          // emergency contact's name or phone number.
          if (typeof body.name !== 'string' || !body.name.trim()
              || typeof body.phone !== 'string' || !body.phone.trim()) {
            return send(400, { error: 'Name and phone are required.' });
          }
          if (body.name.trim().length > 80 || body.phone.trim().length > 20
              || (body.relation !== undefined && body.relation !== null
                  && (typeof body.relation !== 'string' || body.relation.trim().length > 40))) {
            return send(400, { error: 'Contact name, relation or phone is too long.' });
          }
          // The phone is what the family actually dials in an emergency:
          // reject letters and other non-phone characters, and numbers
          // with too few (or implausibly many) digits, instead of saving
          // "call-me-maybe" as an emergency contact.
          const phoneDigits = body.phone.replace(/\D/g, '');
          if (!/^\+?[0-9\s()-]+$/.test(body.phone.trim())
              || phoneDigits.length < 7 || phoneDigits.length > 15) {
            return send(400, { error: 'Phone must be a valid phone number.' });
          }
          const r = db.prepare('INSERT INTO contacts (name, relation, phone, created_at) VALUES (?, ?, ?, ?)')
            .run(String(body.name).trim(), String(body.relation || '').trim(), String(body.phone).trim(), new Date().toISOString());
          return send(201, db.prepare('SELECT * FROM contacts WHERE id = ?').get(r.lastInsertRowid));
        }
        const contactDel = url.pathname.match(/^\/api\/contacts\/(\d+)$/);
        if (req.method === 'DELETE' && contactDel) {
          const r = db.prepare('DELETE FROM contacts WHERE id = ?').run(contactDel[1]);
          if (!r.changes) return send(404, { error: 'Contact not found.' });
          return send(200, { deleted: Number(contactDel[1]) });
        }

        return send(404, { error: 'Not found.' });
      } catch (err) {
        return send(err.status || 500, { error: err.message });
      }
    })();
  });

  return { server, db };
}

if (require.main === module) {
  const { server } = createServer();
  server.listen(PORT, HOST, () => {
    console.log(`dose-dost running at http://${HOST}:${PORT}`);
    console.log('Demo data seeded (fictional). Alerts are in-app only — no SMS.');
  });
}

module.exports = { createServer, refreshToday };
