'use client';

import { useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { format, isSameDay } from 'date-fns';
import { CalendarClock, Check, CircleHelp, X } from 'lucide-react';
import { useQueryClient } from '@tanstack/react-query';
import Button from '@/components/ui/Button';
import { rsvp, type Invitation, type RsvpResponse } from '@/lib/webmail/calendar';
import { useCapabilities } from '@/lib/webmail/query/accountQueries';
import { calendarKeys, useInvitations } from '@/lib/webmail/query/calendarQueries';
import { useUnauthorizedHandler } from '@/lib/webmail/query/session';

const CHOICES: { value: RsvpResponse; label: string; icon: typeof Check; tone: string }[] = [
  { value: 'accepted', label: 'Yes', icon: Check, tone: 'text-success' },
  { value: 'tentative', label: 'Maybe', icon: CircleHelp, tone: 'text-muted-foreground' },
  { value: 'declined', label: 'No', icon: X, tone: 'text-destructive' },
];

const SAID: Record<RsvpResponse, string> = { accepted: 'Yes', tentative: 'Maybe', declined: 'No' };

function when(invitation: Invitation): string {
  const start = new Date(invitation.start);
  if (invitation.all_day) return format(start, 'EEE d MMM');
  const end = invitation.end ? new Date(invitation.end) : null;
  const from = format(start, 'EEE d MMM, HH:mm');
  if (!end) return from;
  return isSameDay(start, end) ? `${from} – ${format(end, 'HH:mm')}` : `${from} – ${format(end, 'EEE d MMM, HH:mm')}`;
}

/**
 * Yes / Maybe / No on the invitation email itself (owner, 2026-11-30: "I
 * should have been told to accept the event"). The answer is the calendar's
 * own: the invitation is found in the scheduling inbox by the email's UID and
 * answered there, so the organiser gets a real reply and the calendar, the
 * email and a phone all agree.
 *
 * Nothing waiting for this UID (answered already, or the meeting is over):
 * one quiet line pointing at the calendar.
 */
export default function InvitationInEmail({ calendar }: { calendar?: { uid: string; method: string | null } | null }) {
  const capable = useCapabilities().data?.capabilities?.calendar === true;
  const method = (calendar?.method ?? 'REQUEST').toUpperCase();
  const relevant = !!calendar && capable && method !== 'REPLY';
  const invitations = useInvitations(relevant);
  const queryClient = useQueryClient();
  const onUnauthorized = useUnauthorizedHandler();
  const [busy, setBusy] = useState<RsvpResponse | null>(null);
  const [answered, setAnswered] = useState<RsvpResponse | null>(null);
  const [error, setError] = useState<string | null>(null);

  const invitation = invitations.data?.find((i) => i.uid === calendar?.uid) ?? null;

  // The list may predate this email: it is kept for a minute and refreshed
  // every two, and a new invitation is opened within seconds of arriving. Not
  // finding it, ask again once before saying there is nothing to answer
  // (owner, 2026-11-30: a fresh invitation read "Nothing left to answer").
  const askedFor = useRef<string | null>(null);
  const { refetch, isFetching } = invitations;
  const missing = relevant && !!invitations.data && !invitation && !answered;
  useEffect(() => {
    if (!missing || !calendar || askedFor.current === calendar.uid) return;
    askedFor.current = calendar.uid;
    void refetch();
  }, [missing, calendar, refetch]);

  if (!relevant || !invitations.data) return null;
  if (missing && (isFetching || askedFor.current !== calendar?.uid)) return null;

  async function answer(target: Invitation, response: RsvpResponse) {
    setBusy(response);
    setError(null);
    const res = await rsvp(target.id, response, onUnauthorized);
    setBusy(null);
    if (!res.success) {
      setError(res.message);
      return;
    }
    setAnswered(response);
    void queryClient.invalidateQueries({ queryKey: calendarKeys.invitations });
    void queryClient.invalidateQueries({ queryKey: calendarKeys.events });
  }

  const shell = 'mb-3 flex flex-wrap items-center gap-x-4 gap-y-2.5 rounded-xl border border-border bg-card px-4 py-3';
  const icon = (
    <span aria-hidden className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-primary/10 text-primary">
      <CalendarClock size={16} />
    </span>
  );

  if (answered) {
    const organizer = invitation?.organizer?.name || invitation?.organizer?.email;
    return (
      <div className={shell} role="status">
        {icon}
        <p className="min-w-0 flex-1 text-[13px] text-foreground">
          {invitation?.method === 'CANCEL' ? (
            'Removed from your calendar.'
          ) : (
            <>
              You said <strong className="font-semibold">{SAID[answered]}</strong>.
              {organizer ? ` ${organizer} has been told.` : ''}
            </>
          )}
        </p>
        <Link href="/calendar" className="text-[12.5px] font-semibold text-primary hover:underline">
          Open calendar
        </Link>
      </div>
    );
  }

  if (!invitation) {
    return (
      <div className={shell}>
        {icon}
        <p className="min-w-0 flex-1 text-[13px] text-muted-foreground">
          {method === 'CANCEL'
            ? 'This meeting was cancelled.'
            : 'Meeting invitation. No answer needed: answered already, or the meeting is over.'}
        </p>
        <Link href="/calendar" className="text-[12.5px] font-semibold text-primary hover:underline">
          Open calendar
        </Link>
      </div>
    );
  }

  const title = invitation.summary?.trim() || 'Untitled event';
  const cancelled = invitation.method === 'CANCEL';

  return (
    <div className={shell}>
      {icon}
      <div className="min-w-0 flex-1 basis-56">
        <p className="truncate text-[13.5px] font-semibold text-foreground" title={title}>
          {cancelled ? <span className="text-destructive">Cancelled: </span> : 'Going? '}
          {!cancelled && <span className="font-normal text-muted-foreground">· </span>}
          {title}
        </p>
        <p className="mt-0.5 text-xs tabular-nums text-muted-foreground">{when(invitation)}</p>
        {error && (
          <p className="mt-1 text-xs text-destructive" role="alert">
            {error}
          </p>
        )}
      </div>

      {cancelled ? (
        <Button size="sm" busy={busy !== null} onClick={() => void answer(invitation, 'declined')}>
          Remove from my calendar
        </Button>
      ) : (
        <div role="group" aria-label={`Reply to ${title}`} className="inline-flex shrink-0 overflow-hidden rounded-lg border border-border bg-background">
          {CHOICES.map(({ value, label, icon: Icon, tone }, index) => (
            <button
              key={value}
              type="button"
              disabled={busy !== null}
              onClick={() => void answer(invitation, value)}
              className={[
                'inline-flex h-8 items-center gap-1.5 px-3 text-[12.5px] font-semibold text-foreground transition-colors hover:bg-muted disabled:opacity-60',
                index > 0 ? 'border-l border-border' : '',
              ].join(' ')}
            >
              {busy === value ? (
                <span aria-hidden className="h-3.5 w-3.5 animate-spin rounded-full border-2 border-current border-t-transparent" />
              ) : (
                <Icon aria-hidden size={13} strokeWidth={2.4} className={tone} />
              )}
              {label}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
