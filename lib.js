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
  if (!s.patient_name || !String(s.patient_name).trim()) errors.push('Patient name is required.');
  if (!s.medicine_name || !String(s.medicine_name).trim()) errors.push('Medicine name is required.');
  if (!s.dose || !String(s.dose).trim()) errors.push('Dose is required (for example, "1 tablet").');
  if (!Array.isArray(s.times) || s.times.length === 0) {
    errors.push('At least one time of day is required.');
  } else {
    for (const t of s.times) {
      if (timeToMinutes(t) === null) errors.push(`Time "${t}" is not a valid HH:MM time.`);
    }
  }
  if (s.days !== undefined && s.days !== null) {
    if (!Array.isArray(s.days) || s.days.some((d) => !Number.isInteger(d) || d < 0 || d > 6)) {
      errors.push('Days must be weekday numbers 0 (Sunday) to 6 (Saturday).');
    }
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

module.exports = { timeToMinutes, nowMinutes, isScheduledToday, isMissed, doseState, validateSchedule, dateKey };
