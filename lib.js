// dose-dost — pure scheduling helpers (no I/O, fully unit-testable).
// All times are local "HH:MM" 24-hour strings. No medical advice anywhere:
// these functions only compare clock times against a caregiver-set schedule.

/**
 * "08:30" -> minutes since midnight. Returns null for malformed input.
 */
function timeToMinutes(t) {
  if (typeof t !== 'string') return null;
  const m = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(t.trim());
  if (!m) return null;
  return Number(m[1]) * 60 + Number(m[2]);
}

/**
 * Minutes since midnight for a Date (local time).
 */
function nowMinutes(date = new Date()) {
  return date.getHours() * 60 + date.getMinutes();
}

/**
 * Is a schedule active on this date? `days` is an array of weekday numbers
 * (0 = Sunday .. 6 = Saturday). An empty array means "every day".
 */
function isScheduledToday(days, date = new Date()) {
  if (!Array.isArray(days) || days.length === 0) return true;
  return days.includes(date.getDay());
}

/**
 * Is a dose missed? A dose is missed when the current time is past
 * scheduled time + grace window and it is still unmarked.
 * `status` must be 'pending' for a miss to apply.
 */
function isMissed(scheduledTime, graceMinutes, status, date = new Date()) {
  if (status !== 'pending') return false;
  const sched = timeToMinutes(scheduledTime);
  if (sched === null) return false;
  const grace = Number.isFinite(graceMinutes) && graceMinutes >= 0 ? graceMinutes : 30;
  return nowMinutes(date) > sched + grace;
}

/**
 * Absolute deadline (Date) for a dose on a given YYYY-MM-DD date:
 * scheduled time + grace window. Returns null for malformed input.
 * Unlike the same-day clock comparison in isMissed, this stays correct
 * for late-night doses whose grace window ends after midnight.
 */
function doseDeadline(dateStr, scheduledTime, graceMinutes) {
  const sched = timeToMinutes(scheduledTime);
  if (sched === null || typeof dateStr !== 'string') return null;
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dateStr);
  if (!m) return null;
  const grace = Number.isFinite(graceMinutes) && graceMinutes >= 0 ? graceMinutes : 30;
  const deadline = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]), 0, sched + grace);
  // Date silently rolls impossible dates over (2026-02-31 becomes 3 Mar,
  // 2026-13-01 becomes 1 Jan next year), which would mark a dose missed
  // against a day that never existed. Reject anything whose calendar
  // date does not round-trip; the grace window may still push the
  // deadline itself past midnight, so compare against the dose date.
  const doseDate = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  if (doseDate.getFullYear() !== Number(m[1])
      || doseDate.getMonth() !== Number(m[2]) - 1
      || doseDate.getDate() !== Number(m[3])) {
    return null;
  }
  return deadline;
}

/**
 * Is a dose missed, comparing full datetimes? Use this for the
 * missed-dose sweep: it catches late-night doses checked the next
 * morning and pending doses from previous days.
 * `status` must be 'pending' for a miss to apply.
 */
function isMissedOn(dateStr, scheduledTime, graceMinutes, status, now = new Date()) {
  if (status !== 'pending') return false;
  const deadline = doseDeadline(dateStr, scheduledTime, graceMinutes);
  if (!deadline) return false;
  return now.getTime() > deadline.getTime();
}

/**
 * Human label for how a dose sits relative to now:
 * 'upcoming' | 'due' (within grace window) | 'overdue' (past grace).
 */
function doseState(scheduledTime, graceMinutes, status, date = new Date()) {
  if (status === 'taken') return 'taken';
  if (status === 'missed') return 'missed';
  if (status === 'skipped') return 'skipped';
  const sched = timeToMinutes(scheduledTime);
  if (sched === null) return 'upcoming';
  const grace = Number.isFinite(graceMinutes) && graceMinutes >= 0 ? graceMinutes : 30;
  const now = nowMinutes(date);
  if (now > sched + grace) return 'overdue';
  if (now >= sched) return 'due';
  return 'upcoming';
}

/**
 * Validate a schedule payload from the caregiver form.
 * Returns an array of error strings (empty = valid).
 */
function validateSchedule(s) {
  const errors = [];
  if (!s || typeof s !== 'object') return ['Schedule is missing.'];
  // These must be real strings: String({}) is "[object Object]", which
  // would otherwise pass a truthiness check and be stored as the name.
  if (typeof s.patient_name !== 'string' || !s.patient_name.trim()) errors.push('Patient name is required.');
  else if (s.patient_name.trim().length > 80) errors.push('Patient name must be at most 80 characters.');
  if (typeof s.medicine_name !== 'string' || !s.medicine_name.trim()) errors.push('Medicine name is required.');
  else if (s.medicine_name.trim().length > 80) errors.push('Medicine name must be at most 80 characters.');
  if (typeof s.dose !== 'string' || !s.dose.trim()) errors.push('Dose is required (for example, "1 tablet").');
  // Names and dose are shown on the big-button screen and in missed-dose
  // alerts; cap them so a pasted paragraph cannot crowd out the dose.
  else if (s.dose.trim().length > 40) errors.push('Dose must be at most 40 characters.');
  if (!Array.isArray(s.times) || s.times.length === 0) {
    errors.push('At least one time of day is required.');
  } else {
    for (const t of s.times) {
      if (timeToMinutes(t) === null) errors.push(`Time "${t}" is not a valid HH:MM time.`);
    }
    // The same dose time twice (including a padded copy like " 08:00 ",
    // which timeToMinutes accepts) would create two dose rows for one
    // dose, because the stored strings differ. Reject duplicates.
    const seenTimes = new Set(s.times.map((t) => String(t).trim()));
    if (seenTimes.size !== s.times.length) {
      errors.push('Each dose time can be listed only once.');
    }
  }
  if (s.days !== undefined && s.days !== null) {
    if (!Array.isArray(s.days) || s.days.some((d) => !Number.isInteger(d) || d < 0 || d > 6)) {
      errors.push('Days must be weekday numbers 0 (Sunday) to 6 (Saturday).');
    } else if (new Set(s.days).size !== s.days.length) {
      // A weekday listed twice is a form mistake, not two schedules;
      // reject it like duplicate dose times instead of storing it.
      errors.push('Each weekday can be listed only once.');
    }
  }
  // Caregiver name and notes are optional, but when given they must be
  // text: the server stores String(value), so an object would be saved
  // as "[object Object]" and shown on the dashboard. Cap them like the
  // other fields so a pasted paragraph cannot crowd out the dose.
  if (s.caregiver_name !== undefined && s.caregiver_name !== null) {
    if (typeof s.caregiver_name !== 'string') errors.push('Caregiver name must be text.');
    else if (s.caregiver_name.trim().length > 80) errors.push('Caregiver name must be at most 80 characters.');
  }
  if (s.notes !== undefined && s.notes !== null) {
    if (typeof s.notes !== 'string') errors.push('Notes must be text.');
    else if (s.notes.trim().length > 500) errors.push('Notes must be at most 500 characters.');
  }
  if (s.grace_minutes !== undefined && s.grace_minutes !== null) {
    if (!Number.isInteger(s.grace_minutes) || s.grace_minutes < 0 || s.grace_minutes > 240) {
      errors.push('Grace window must be 0 to 240 minutes.');
    }
  }
  return errors;
}

/** YYYY-MM-DD for a Date (local time). */
function dateKey(date = new Date()) {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

module.exports = { timeToMinutes, nowMinutes, isScheduledToday, isMissed, doseDeadline, isMissedOn, doseState, validateSchedule, dateKey };
