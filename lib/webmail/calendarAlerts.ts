// Calendar alerts: the pure half of useCalendarAlerts.
//
// Owner, 2026-11-30: "I have events in my calendar but I didn't receive any
// notification" and "I should have been told to accept the event". Every
// event carried a reminder (the organiser's VALARM) and nothing ever fired
// it; an invitation only showed if you happened to open the calendar.

import type { CalendarEvent, Invitation } from './calendar';

const REMINDERS_KEY = 'mailyte.calendar.reminders';
const FIRED_KEY = 'mailyte.calendar.fired';
const SEEN_KEY = 'mailyte.calendar.invitations-seen';
const MAX_KEPT = 300;

/** Per device, like the new-mail notice. On unless turned off here. */
export function remindersOn(): boolean {
  try {
    return window.localStorage.getItem(REMINDERS_KEY) !== 'off';
  } catch {
    return true;
  }
}

export function storeReminders(on: boolean): void {
  try {
    window.localStorage.setItem(REMINDERS_KEY, on ? 'on' : 'off');
  } catch {
    // Private mode: the switch still works for this visit.
  }
}

/** When an event starts, in ms. An all-day event starts at local midnight. */
export function startOf(event: Pick<CalendarEvent, 'start' | 'all_day'>): number {
  if (event.all_day || /^\d{4}-\d{2}-\d{2}$/.test(event.start)) {
    const [y, m, d] = event.start.slice(0, 10).split('-').map(Number);
    return new Date(y, m - 1, d).getTime();
  }
  return Date.parse(event.start);
}

export type DueReminder = { key: string; event: CalendarEvent; start: number; minutes: number };

/**
 * Reminders whose time has come and whose event has not started yet. Opening
 * Mailyte ten minutes after a 30-minute reminder still shows it, once; an
 * event already under way shows nothing. Cancelled events and ones this
 * person declined are left alone.
 */
export function dueReminders(events: CalendarEvent[], me: string, now: number): DueReminder[] {
  const due: DueReminder[] = [];
  const self = me.toLowerCase();
  for (const event of events) {
    if ((event.status ?? '').toUpperCase() === 'CANCELLED') continue;
    const mine = event.attendees?.find((a) => a.email?.toLowerCase() === self);
    if (mine && mine.status?.toUpperCase() === 'DECLINED') continue;
    const start = startOf(event);
    if (!Number.isFinite(start) || start <= now) continue;
    // The nearest reminder only: three due at once (a day, an hour, ten
    // minutes, all past on opening) is one notice, not three.
    const passed = (event.reminders ?? []).filter((m) => start - m * 60_000 <= now);
    if (passed.length === 0) continue;
    const minutes = Math.min(...passed);
    due.push({ key: `${event.calendar}|${event.uid}|${event.start}|${minutes}`, event, start, minutes });
  }
  return due;
}

/** "in 30 minutes", "in 1 hour", "tomorrow at 09:00". */
export function startsIn(start: number, now: number): string {
  const minutes = Math.max(1, Math.round((start - now) / 60_000));
  if (minutes < 60) return `in ${minutes} minute${minutes === 1 ? '' : 's'}`;
  const hours = Math.round(minutes / 60);
  if (hours < 12) return `in ${hours} hour${hours === 1 ? '' : 's'}`;
  const at = new Date(start);
  const time = at.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  const tomorrow = new Date(now);
  tomorrow.setDate(tomorrow.getDate() + 1);
  return at.toDateString() === tomorrow.toDateString() ? `tomorrow at ${time}` : `on ${at.toDateString()} at ${time}`;
}

/** An invitation's identity: a new SEQUENCE (the organiser changed it) is news again. */
export function invitationKey(invitation: Invitation): string {
  return `${invitation.uid}|${invitation.sequence ?? 0}`;
}

function readSet(key: string): string[] {
  try {
    const raw = window.localStorage.getItem(key);
    const list = raw ? JSON.parse(raw) : [];
    return Array.isArray(list) ? list.filter((v) => typeof v === 'string') : [];
  } catch {
    return [];
  }
}

function writeSet(key: string, values: string[]): void {
  try {
    window.localStorage.setItem(key, JSON.stringify(values.slice(-MAX_KEPT)));
  } catch {
    // Storage full or blocked: at worst a reminder shows twice.
  }
}

/**
 * Take these keys for this browser: the ones no tab has shown yet. Shared by
 * every Mailyte tab and screen, so two open tabs remind once, not twice.
 */
function claim(storageKey: string, account: string, keys: string[]): string[] {
  const held = readSet(storageKey);
  const scoped = keys.map((k) => `${account}|${k}`);
  const fresh = scoped.filter((k) => !held.includes(k));
  if (fresh.length > 0) writeSet(storageKey, [...held, ...fresh]);
  return fresh.map((k) => k.slice(account.length + 1));
}

export function claimReminders(account: string, keys: string[]): string[] {
  return claim(FIRED_KEY, account.toLowerCase(), keys);
}

export function claimInvitations(account: string, keys: string[]): string[] {
  return claim(SEEN_KEY, account.toLowerCase(), keys);
}
