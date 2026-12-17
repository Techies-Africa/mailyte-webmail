'use client';

import { useEffect, useMemo, useState } from 'react';
import { Paperclip } from 'lucide-react';
import Dialog from '@/components/ui/Dialog';
import Button from '@/components/ui/Button';
import { listedAttachments } from '@/lib/webmail/adapters';
import { attachmentUrl, type ApiFile } from '@/lib/webmail/client';
import { formatDateTime } from '@/lib/webmail/dates';
import AttachmentChip from '../files/AttachmentChip';
import { filesOfMessage } from '../files/fileMeta';
import type { WebmailListItem, WebmailMessage } from '../types';

/**
 * The mail server opens an IMAP connection for every message asked for, and
 * allows a mailbox only a few at once.
 */
const AT_ONCE = 4;

/**
 * Every file in the conversation in one place, grouped by the message it came
 * with: in a long thread they are otherwise spread through screens of replies.
 *
 * The conversation list only says THAT a message has attachments, so those
 * messages are fetched when this is opened.
 */
export default function ThreadAttachmentsModal({
  isOpen,
  covered,
  onClose,
  current,
  messages,
  load,
  onView,
}: {
  isOpen: boolean;
  /** A file from the list is open over the page. */
  covered: boolean;
  onClose: () => void;
  /** The message being read, already loaded. */
  current: WebmailMessage;
  /** The whole conversation, the current message included, newest first. */
  messages: WebmailListItem[];
  load: (id: string) => Promise<WebmailMessage | null>;
  /** Open the viewer on `files[index]`: it steps through every file listed here. */
  onView: (files: ApiFile[], index: number) => void;
}) {
  // By message id; null is one that could not be loaded.
  const [loaded, setLoaded] = useState<Record<string, WebmailMessage | null>>({});
  const [attempt, setAttempt] = useState(0);

  const wanted = useMemo(() => messages.filter((m) => m.id !== current.id && m.hasAttachment), [messages, current.id]);

  useEffect(() => {
    if (!isOpen) return;
    let stopped = false;
    void (async () => {
      // `load` answers from the cache for anything already fetched.
      for (let i = 0; i < wanted.length && !stopped; i += AT_ONCE) {
        const batch = wanted.slice(i, i + AT_ONCE);
        const got = await Promise.all(batch.map((m) => load(m.id)));
        if (stopped) return;
        setLoaded((prev) => ({ ...prev, ...Object.fromEntries(batch.map((m, j) => [m.id, got[j]])) }));
      }
    })();
    return () => {
      stopped = true;
    };
  }, [isOpen, wanted, load, attempt]);

  const groups = messages.flatMap((m) => {
    const message = m.id === current.id ? current : loaded[m.id];
    const attachments = message ? listedAttachments(message) : [];
    return message && attachments.length > 0 ? [{ message, attachments }] : [];
  });
  const files = groups.flatMap((g) => filesOfMessage(g.message, g.attachments));
  const pending = wanted.some((m) => loaded[m.id] === undefined);
  const failed = wanted.filter((m) => loaded[m.id] === null).length;

  return (
    <Dialog
      open={isOpen}
      covered={covered}
      onClose={onClose}
      width="lg"
      icon={<Paperclip size={16} />}
      title={pending || files.length === 0 ? 'Attachments' : `Attachments · ${files.length}`}
    >
      <div className="space-y-4">
        {groups.map(({ message, attachments }) => (
          <section key={message.id}>
            <h3 className="mb-1.5 flex items-baseline gap-2 text-[12.5px]">
              <span className="min-w-0 truncate font-semibold">{message.from}</span>
              <span className="shrink-0 text-[11px] text-muted-foreground">{formatDateTime(message.timestamp)}</span>
            </h3>
            <div className="flex flex-wrap gap-2">
              {attachments.map((attachment) => (
                <AttachmentChip
                  key={attachment.index}
                  attachment={attachment}
                  href={attachmentUrl(message.id, attachment.index)}
                  onView={() =>
                    onView(files, files.findIndex((f) => f.id === `${message.id}#${attachment.index}`))
                  }
                />
              ))}
            </div>
          </section>
        ))}

        {pending && (
          <p className="text-[12.5px] text-muted-foreground" role="status">
            Looking through the conversation…
          </p>
        )}
        {!pending && failed > 0 && (
          <div className="flex flex-wrap items-center gap-2 text-[12.5px] text-destructive" role="alert">
            <span>
              {failed} message{failed === 1 ? '' : 's'} could not be loaded.
            </span>
            <Button
              size="xs"
              onClick={() => {
                setLoaded((prev) => Object.fromEntries(Object.entries(prev).filter(([, m]) => m !== null)));
                setAttempt((n) => n + 1);
              }}
            >
              Try again
            </Button>
          </div>
        )}
        {!pending && failed === 0 && files.length === 0 && (
          <p className="text-[12.5px] text-muted-foreground">
            No files in this conversation. Images that are part of a message, such as signature logos, are not listed.
          </p>
        )}
      </div>
    </Dialog>
  );
}
