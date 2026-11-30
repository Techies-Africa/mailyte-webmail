import { NextRequest, NextResponse } from 'next/server';
import { apiBaseUrl, mailboxToken } from '@/lib/webmail/server';

/**
 * Calendars in this mailbox, or in the shared mailbox `owner` names (the server
 * checks the right to). Scheduling inbox/outbox are filtered out server-side.
 */
export async function GET(request: NextRequest) {
  const token = await mailboxToken();
  if (!token) {
    return NextResponse.json({ success: false, message: 'Not logged in' }, { status: 401 });
  }
  const owner = request.nextUrl.searchParams.get('owner');
  const suffix = owner ? `?${new URLSearchParams({ owner })}` : '';
  const res = await fetch(`${apiBaseUrl()}/mailbox/calendars${suffix}`, {
    headers: { Authorization: `Bearer ${token}` },
    cache: 'no-store',
  });
  return NextResponse.json(await res.json().catch(() => ({})), { status: res.status });
}
