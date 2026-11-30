'use client';

import { useEffect, useState } from 'react';
import { BellRing } from 'lucide-react';
import Button from '@/components/ui/Button';
import { Switch } from '@/components/ui/Field';
import { playChime } from '@/lib/webmail/chime';
import { remindersOn, storeReminders } from '@/lib/webmail/calendarAlerts';
import {
  desktopNotificationsOn,
  enableNotifications,
  notificationsSupported,
  soundOn,
  storeNotifyPref,
  storeSound,
} from '@/lib/webmail/newMail';
import type { SettingsSectionProps } from './types';

type Status = 'loading' | 'unsupported' | 'blocked' | 'on' | 'off';

function currentStatus(): Status {
  if (!notificationsSupported()) return 'unsupported';
  if (Notification.permission === 'denied') return 'blocked';
  return desktopNotificationsOn() ? 'on' : 'off';
}

/**
 * Notifications: the desktop notice for new mail.
 *
 * A per-device preference, like Appearance -- a work laptop and a shared
 * family computer want different answers -- so nothing is saved to the
 * server and onDirty/onSaved are never called.
 */
export default function NotificationSettings(_props: SettingsSectionProps) {
  const [status, setStatus] = useState<Status>('loading');
  const [asking, setAsking] = useState(false);
  const [sound, setSound] = useState(true);
  const [reminders, setReminders] = useState(true);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setStatus(currentStatus());
    setSound(soundOn());
    setReminders(remindersOn());
  }, []);

  const turnReminders = (on: boolean) => {
    setReminders(on);
    storeReminders(on);
  };

  const turnSound = (on: boolean) => {
    setSound(on);
    storeSound(on);
    if (on) void playChime();
  };

  const turn = async (on: boolean) => {
    if (!on) {
      storeNotifyPref('off');
      setStatus('off');
      return;
    }
    setAsking(true);
    const result = await enableNotifications();
    setAsking(false);
    setStatus(result === 'granted' ? 'on' : currentStatus());
    if (result === 'granted') sendTest();
  };

  /**
   * What happened to the last test. The browser gives the page no word when
   * the OPERATING SYSTEM hides a notification (macOS with the browser's
   * notifications off, or Focus on) -- so the button always says it sent one
   * and where to look, instead of doing "nothing".
   */
  const [testNote, setTestNote] = useState<{ ok: boolean; text: string } | null>(null);

  const sendTest = async () => {
    // The click is what lets the page make sound, so the chime always plays
    // here; the notification is silent when it did, to avoid a double sound.
    const chimed = sound ? await playChime() : false;
    try {
      // No tag: a fixed one made every click after the first silently
      // replace the earlier test wherever the system had filed it, which
      // looked exactly like a button that does nothing.
      const notification = new Notification('Mailyte', {
        body: 'New mail will show up like this.',
        icon: '/logo-192.png',
        silent: chimed || !sound,
      });
      notification.onerror = () => setTestNote({ ok: false, text: 'Your browser refused to show the test.' });
      setTestNote({ ok: true, text: `Test sent at ${new Date().toLocaleTimeString()}.` });
    } catch (error) {
      // Some mobile browsers only notify from a service worker.
      setTestNote({
        ok: false,
        text: `This browser would not show it${error instanceof Error && error.message ? `: ${error.message}` : '.'}`,
      });
    }
  };

  return (
    <div className="space-y-8">
      <section>
        <h3 className="font-display text-[14px] font-semibold">New mail</h3>
        <p className="mb-3 mt-1 max-w-2xl text-[13px] text-muted-foreground">
          A desktop notification when an email reaches the Inbox of any account signed in on this browser, while
          Mailyte is open in a tab, including a tab in the background. Mail sorted into Promotions, Social, Updates
          or Junk does not notify. While you are looking at your mailbox, new mail shows as a message at the
          bottom of the screen instead. The sound plays either way, once you have clicked anywhere in Mailyte
          (browsers do not let a page make sound before that).
        </p>

        {status === 'unsupported' && (
          <p className="text-[13px] text-muted-foreground">This browser cannot show notifications.</p>
        )}

        {status === 'blocked' && (
          <p className="max-w-2xl rounded-lg border border-border bg-muted/40 p-3 text-[13px]">
            Your browser is blocking notifications from this site. Allow them in the site settings (the icon to the
            left of the address bar), then come back here.
          </p>
        )}

        {(status === 'on' || status === 'off') && (
          <div className="flex flex-wrap items-center gap-4">
            <Switch
              checked={status === 'on'}
              onChange={(next) => void turn(next)}
              disabled={asking}
              label="Notify me about new mail on this device"
            />
            {status === 'on' && (
              <Button variant="secondary" size="sm" icon={<BellRing size={13} />} onClick={() => void sendTest()}>
                Send a test
              </Button>
            )}
          </div>
        )}

        {(status === 'on' || status === 'off' || status === 'blocked') && (
          <div className="mt-4">
            <Switch checked={sound} onChange={turnSound} label="Play a sound when new mail arrives" />
          </div>
        )}

        {status === 'on' && testNote && (
          <div
            role="status"
            className="mt-4 max-w-2xl rounded-lg border border-border bg-muted/40 p-3 text-[13px] leading-relaxed"
          >
            <p className={testNote.ok ? 'font-medium' : 'font-medium text-destructive'}>{testNote.text}</p>
            <p className="mt-1 text-muted-foreground">
              Nothing on screen? Your computer may be hiding this browser&apos;s notifications. On a Mac: System
              Settings → Notifications → your browser (for example Google Chrome) → Allow notifications, and check
              that Focus or Do Not Disturb is off; it may also be waiting in Notification Center (click the clock). On
              Windows: Settings → System → Notifications → your browser.
            </p>
          </div>
        )}
      </section>

      <section>
        <h3 className="font-display text-[14px] font-semibold">Calendar</h3>
        <p className="mb-3 mt-1 max-w-2xl text-[13px] text-muted-foreground">
          When an event&apos;s reminder is due, and when a new invitation arrives: a message on screen, and a desktop
          notification while Mailyte is in a background tab (if notifications are on above). Reminders follow each
          event&apos;s own setting, chosen when it was made or by whoever invited you.
        </p>
        <Switch checked={reminders} onChange={turnReminders} label="Tell me about reminders and new invitations on this device" />
      </section>
    </div>
  );
}
