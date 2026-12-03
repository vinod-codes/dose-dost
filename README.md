# Dose Dost — ಡೋಸ್ ದೋಸ್ತ್

**A medicine-dose companion for elderly parents, with a caregiver loop — in Kannada and English.**

"Dost" means friend. Dose Dost is the friend who remembers the medicines so your parents don't have to.

[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](https://opensource.org/licenses/MIT)
[![Node.js 24](https://img.shields.io/badge/Node.js-24-339933.svg)](https://nodejs.org/)
[![Tests: 9 passing](https://img.shields.io/badge/tests-9%20passing-brightgreen.svg)](#testing)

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
