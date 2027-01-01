# Dose Dost — ಡೋಸ್ ದೋಸ್ತ್

**A medicine-dose companion for elderly parents, with a caregiver loop — in Kannada and English.**

"Dost" means friend. Dose Dost is the friend who remembers the medicines so your parents don't have to.

[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](https://opensource.org/licenses/MIT)
[![Node.js 24](https://img.shields.io/badge/Node.js-24-339933.svg)](https://nodejs.org/)
[![Tests: 23 passing](https://img.shields.io/badge/tests-23%20passing-brightgreen.svg)](#testing)

```
$ node server.js
$ curl -s http://localhost:8103/api/today
{"date":"2026-12-03","newlyMissed":0,
 "counts":{"total":3,"taken":0,"missed":0,"pending":3},
 "doses":[{"time":"08:00","status":"pending","patient_name":"Kamala Amma (demo)",
  "medicine_name":"Metformin","dose":"1 tablet","grace_minutes":30,
  "state":"upcoming"}, ...]}
```

## What it is

Pill-reminder apps assume the person taking the medicine is young, English-speaking and glued to a smartphone. In most Indian families the reality is the opposite: the parent who needs the medicine is elderly, may not read English, and may not own a smartphone — while the son or daughter managing the schedule lives in another city. A missed dose is discovered hours later, if at all, and usually by accident.

Dose Dost splits the job. The caregiver sets the schedule once — medicine, dose, times, days of the week, and a grace window (how long after the scheduled time a dose can still count as taken). The parent sees one big, simple screen — today's doses in large type, with one huge button per dose: **"✓ I took it" / "✓ ತೆಗೆದುಕೊಂಡೆ"**. No menus, no login. A dose unmarked past its grace window is flagged on the dashboard and written to a family alert log the caregiver can check. One button toggles the whole interface between Kannada and English.

Scheduling only: Dose Dost never suggests a medicine, dose, or time — the caregiver enters exactly what the doctor prescribed.

## Quick start

```bash
node server.js        # or: npm start
# open http://localhost:8103
```

No dependencies — Node.js stdlib only (`http` + `node:sqlite`). On first start it seeds fictional demo data: three schedules for "Kamala Amma (demo)" (Metformin 08:00 + 20:00, Amlodipine 09:00, Vitamin D3 Mon/Wed/Fri 13:00) and two demo contacts. The database is `dose-dost.sqlite`; delete it to reset.

**Try it in 60 seconds:** add a schedule with a time 2 hours ago and a 30-minute grace window, then reload — the dose shows as missed and an alert appears in the log.

## Features

| Feature | What it does |
|---|---|
| Caregiver schedules | Medicine, dose, times, weekdays, grace window and notes |
| Today's dashboard | Doses auto-generated daily, labelled upcoming / due / overdue / taken / missed |
| One-tap confirmation | Mark a dose taken; a second tap is rejected (HTTP 409) |
| Missed-dose alerts | Past the grace window, the dose is missed and an alert goes to the family log |
| Kannada + English | One button switches the whole interface |
| Emergency contacts | Add/delete contacts, print-friendly |
| Elderly-first design | 22px+ type, 30px medicine names, big touch targets |

## Example output

Verified live 3 Dec 2026 on a temporary database:

- Seeded demo: **3 doses, 0 taken, 0 missed, 3 pending**.
- A schedule "LiveMed" with a dose time 2 hours past and a 30-minute grace window → `newlyMissed: 1`, the dose showed `status: "missed"`, and the alert log read: *"Missed dose: LiveMed (1 tablet) for Live Test Amma on 2026-12-03 at 02:16 — grace window of 30 min passed with no confirmation."*
- Marked a demo Metformin dose taken → `status: "taken"`; tapping it again returned **HTTP 409**.

## Tech stack

| Layer | Technology | Why |
|---|---|---|
| Language | Node.js 24 | Built-in `http` and `node:sqlite` — no dependencies |
| Storage | SQLite | Schedules, doses, alerts and contacts in one local file |
| Frontend | Plain HTML + JS | One big-button dashboard, no framework |
| Language | Kannada + English toggle | Whichever language the parent reads |

## Project structure

| File | What it is |
|---|---|
| `server.js` | HTTP server + SQLite storage + all API routes |
| `lib.js` | Pure scheduling helpers (time, grace window, validation) |
| `public/index.html` | The whole UI: dashboard, schedule form, alerts, contacts, EN/KN toggle |
| `tests/test.js` | 23 tests: unit + live HTTP end-to-end |
| `package.json` | No dependencies; `npm start` / `npm test` |
| `dose-dost.sqlite` | Created on first run (demo-seeded); delete to reset |

## API

`GET /health` · `GET /` (the UI) · `GET/POST /api/schedules` · `DELETE /api/schedules/:id` · `GET /api/today` (runs the missed-dose check) · `POST /api/doses/:id/taken` · `POST /api/doses/:id/skipped` · `GET /api/alerts` · `GET/POST /api/contacts` · `DELETE /api/contacts/:id`

## Testing

```bash
npm test
```

23 tests, all passing, verified 1 Jan 2027 — time parsing, weekday matching, grace-window logic, dose states, validation, three live HTTP end-to-end tests (double-mark rejected; missed dose → alert logged once; invalid schedule rejected + contacts CRUD), plus regression tests for every-day schedules producing doses on every weekday, the missed-dose sweep across midnight and past days, impossible calendar dates (31 Feb) being rejected instead of rolling over, duplicate dose times being rejected, non-string patient/medicine/dose values being rejected, duplicate weekdays being rejected, patient/medicine/dose length caps, padded dose times being stored trimmed, non-string or over-long caregiver name and notes being rejected, non-string or over-long emergency-contact fields being rejected, an emergency-contact phone with letters or too few digits being rejected instead of saved, and 404/413 error handling.

## Limits

- **Reminders and alerts are in-app only — there is no SMS.** No SMS gateway is wired in; one (e.g. Twilio/MSG91) would plug in where alerts are created in `server.js` (`refreshToday` → `logAlert`), but it is not implemented and no SMS is sent.
- **This is not a medical device and gives no medical advice.** It does not recommend medicines, doses, or schedules, and must never be used to decide what medicine to take or when. All schedules come from the caregiver, based on a doctor's prescription.
- **Demo data is fictional.** The seeded patient, medicines, and phone numbers (+91 90000 00000, +91 91111 11111) are invented for the demo and must be replaced with real data before any real use.
- **Single household, single device.** No accounts, no login, no sync between devices; the SQLite file lives on the machine running the server, and the alert log is only visible to someone who opens the dashboard.
- **No offline or background reminders.** The missed-dose check runs when the dashboard loads (and every minute while it is open); it does not push notifications or run when the server is off.
- **Runs locally only.** Not deployed anywhere. The server binds to `127.0.0.1` by default because there is no login yet; set `HOST=0.0.0.0` only behind a login or a trusted reverse proxy.

## Contributing

Personal project by Vinod Guruswamy — issues and suggestions welcome.

## License

MIT — see [LICENSE](LICENSE).
