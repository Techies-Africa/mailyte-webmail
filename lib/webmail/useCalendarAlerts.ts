'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import { usePathname, useRouter } from 'next/navigation';
import { useQueries, useQuery } from '@tanstack/react-query';
import { useToast } from '@/components/ui/Toast';
import { format } from 'date-fns';
import { listInvitations, type CalendarEvent, type Invitation } from './calendar';
import {
  claimInvitations,
  claimReminders,
  dueReminders,
  invitationKey,
  remindersOn,
  startsIn,
  type DueReminder,
} from './calendarAlerts';
import { playChime } from './chime';
import { notificationsSupported, soundOn } from './newMail';
import { calendarKeys, eventsQuery, useCalendars } from './query/calendarQueries';
import { unwrap } from './query/errors';
import { useUnauthorizedHandler } from './query/session';

/** How often due reminders are looked for. Hidden tabs are slowed to ~1/min by the browser. */
const CHECK_MS = 20_000;
/** Events and invitations are asked for again this often, in the background too. */
const EVENTS_REFRESH_MS = 5 * 60_000;
const INVITATIONS_REFRESH_MS = 2 * 60_000;
const HOUR = 60 * 60_000;
/** Far enough ahead for a "1 day before" reminder, with an hour to spare. */
const AHEAD = 26 * HOUR;

const NO_INVITATIONS: Invitation[] = [];

/**
 * Tells the person about their calendar while Mailyte is open in a tab
 * (owner, 2026-11-30):
 *
 * - **Reminders.** When an event's reminder is due -- the reminder the event
 *   itself carries, as set in the event or by the organiser -- a message on
 *   screen, and a desktop notification when the tab is in the background.
 * - **Invitations.** A new one is announced the same way, once, and its
 *   count is returned for the Calendar row in the sidebar.
 *
 * Every tab and screen shares one record of what was shown, so two open tabs
 * say it once. Nothing reaches a closed browser.
 */
export function useCalendarAlerts({ enabled, email }: { enabled: boolean; email: string }) {
  const router = useRouter();
  const pathname = usePathname();
  const { toast } = useToast();
  const onUnauthorized = useUnauthorizedHandler();
  const on = enabled && email !== '';

  const invitations =
    useQuery({
      queryKey: calendarKeys.invitations,
      queryFn: async () => unwrap(await listInvitations(onUnauthorized)) ?? [],
      staleTime: 60_000,
      refetchInterval: INVITATIONS_REFRESH_MS,
      refetchIntervalInBackground: true,
      retry: false,
      enabled: on,
    }).data ?? NO_INVITATIONS;

  // The window moves on the hour, so its query keys stay put in between.
  const [hour, setHour] = useState(() => Math.floor(Date.now() / HOUR) * HOUR);
  const windowStart = useMemo(() => new Date(hour - HOUR), [hour]);
  const windowEnd = useMemo(() => new Date(hour + AHEAD), [hour]);

  // Own calendars only: a colleague's calendar shared read-only is theirs to be reminded of.
  const calendars = (useCalendars(on).data ?? []).filter((c) => !c.read_only);
  const eventResults = useQueries({
    queries: calendars.map((c) => ({
      ...eventsQuery(c.uri, windowStart, windowEnd, onUnauthorized),
      refetchInterval: EVENTS_REFRESH_MS,
      refetchIntervalInBackground: true,
      enabled: on,
    })),
  });
  const events = useMemo(
    () => eventResults.flatMap((r) => (r.data as CalendarEvent[] | undefined) ?? []),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [eventResults.map((r) => r.dataUpdatedAt).join(',')],
  );

  const latest = useRef({ events, email, toast, router, pathname });
  useEffect(() => {
    latest.current = { events, email, toast, router, pathname };
  });

  // Reminders: a steady tick, not a timer per event, so a sleeping laptop
  // that wakes after the moment still shows what it missed.
  useEffect(() => {
    if (!on) return;
    const check = () => {
      const now = Date.now();
      const nextHour = Math.floor(now / HOUR) * HOUR;
      setHour((h) => (h === nextHour ? h : nextHour));
      if (!remindersOn()) return;
      const { events: list, email: me } = latest.current;
      const due = dueReminders(list, me, now);
      if (due.length === 0) return;
      const fresh = new Set(claimReminders(me, due.map((d) => d.key)));
      for (const item of due) {
        if (fresh.has(item.key)) remind(item, now, latest.current);
      }
    };
    check();
    const timer = window.setInterval(check, CHECK_MS);
    return () => window.clearInterval(timer);
  }, [on]);

  // A run of events coming back after the window moved is checked at once.
  useEffect(() => {
    if (!on || events.length === 0 || !remindersOn()) return;
    const now = Date.now();
    const due = dueReminders(events, email, now);
    const fresh = new Set(claimReminders(email, due.map((d) => d.key)));
    for (const item of due) {
      if (fresh.has(item.key)) remind(item, now, latest.current);
    }
  }, [on, events, email]);

  // New invitations: told once, wherever you are in Mailyte.
  useEffect(() => {
    if (!on || invitations.length === 0) return;
    const byKey = new Map(invitations.map((i) => [invitationKey(i), i]));
    const fresh = claimInvitations(email, [...byKey.keys()]).map((k) => byKey.get(k)!).filter(Boolean);
    // On the calendar the panel already shows them; turned off, only the count shows.
    if (fresh.length === 0 || latest.current.pathname?.startsWith('/calendar') || !remindersOn()) return;
    announceInvitations(fresh, latest.current);
  }, [on, invitations, email]);

  return { waitingInvitations: on ? invitations.length : 0 };
}

interface Ctx {
  toast: ReturnType<typeof useToast>['toast'];
  router: ReturnType<typeof useRouter>;
}

function desktop(title: string, body: string, tag: string, onClick: () => void): boolean {
  if (!notificationsSupported() || Notification.permission !== 'granted' || !document.hidden) return false;
  try {
    const notification = new Notification(title, { body, tag, icon: '/logo-192.png', silent: soundOn() });
    notification.onclick = () => {
      window.focus();
      onClick();
      notification.close();
    };
    return true;
  } catch {
    // Some mobile browsers only notify from a service worker; the on-screen message still shows.
    return false;
  }
}

function remind(item: DueReminder, now: number, ctx: Ctx) {
  const title = item.event.summary?.trim() || 'Untitled event';
  const when = item.event.all_day ? 'today' : format(item.start, 'HH:mm');
  const body = `Starts ${startsIn(item.start, now)}${item.event.all_day ? '' : ` (${when})`}${
    item.event.location ? ` · ${item.event.location}` : ''
  }`;
  const open = () => ctx.router.push('/calendar');
  if (soundOn()) void playChime();
  desktop(title, body, `reminder:${item.key}`, open);
  ctx.toast(`${title} · ${body}`, { tone: 'info', duration: 0, action: { label: 'Open calendar', onClick: open } });
}

function announceInvitations(fresh: Invitation[], ctx: Ctx) {
  const open = () => ctx.router.push('/calendar');
  if (fresh.length === 1) {
    const invitation = fresh[0];
    const title = invitation.summary?.trim() || 'Untitled event';
    const from = invitation.organizer?.name || invitation.organizer?.email;
    const start = new Date(invitation.start);
    const when = invitation.all_day ? format(start, 'EEE d MMM') : format(start, 'EEE d MMM, HH:mm');
    const text =
      invitation.method === 'CANCEL'
        ? `Cancelled: ${title} (${when})`
        : `You're invited: ${title} · ${when}${from ? ` · from ${from}` : ''}`;
    const cancelled = invitation.method === 'CANCEL';
    desktop(cancelled ? 'Meeting cancelled' : 'New invitation', text, `invite:${invitationKey(invitation)}`, open);
    ctx.toast(text, { tone: 'info', duration: 0, action: { label: cancelled ? 'Open calendar' : 'Answer', onClick: open } });
    return;
  }
  const text = `${fresh.length} invitations need an answer`;
  desktop('New invitations', text, 'invite:many', open);
  ctx.toast(text, { tone: 'info', duration: 0, action: { label: 'Answer', onClick: open } });
}
