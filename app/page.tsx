'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { AlertOctagon, Archive, Trash2 } from 'lucide-react';
import Sidebar from '@/components/webmail/shell/Sidebar';
import FolderNav from '@/components/webmail/shell/FolderNav';
import { useSidebarCollapsed } from '@/components/webmail/shell/useSidebarCollapsed';
import MessageListPane from '@/components/webmail/shell/MessageListPane';
import PaneResizeHandle from '@/components/webmail/shell/PaneResizeHandle';
import ReadingPane, { type QuickReplyMode } from '@/components/webmail/shell/ReadingPane';
import type { QuickReplyDraft } from '@/components/webmail/shell/QuickReply';
import CalendarPanel from '@/components/webmail/shell/CalendarPanel';
import ContactsPanel from '@/components/webmail/shell/ContactsPanel';
import ComposeDock from '@/components/webmail/compose/ComposeDock';
import WebmailSkeleton from '@/components/webmail/WebmailSkeleton';
import WebmailShortcutHelp from '@/components/webmail/WebmailShortcutHelp';
import ConfirmModal from '@/components/webmail/modals/ConfirmModal';
import MoveEmailModal from '@/components/webmail/modals/MoveEmailModal';
import LabelPickerDialog from '@/components/webmail/modals/LabelPickerDialog';
import type { ComposeMode, WebmailListItem } from '@/components/webmail/types';
import type { ComposePayload } from '@/components/webmail/compose/types';
import { useMailbox, type Mailbox, type SendContext } from '@/lib/webmail/useMailbox';
import { useOutbox } from '@/components/providers/OutboxProvider';
import { useComposeWindows } from '@/lib/webmail/useComposeWindows';
import { adoptOrphans } from '@/lib/webmail/composeRecovery';
import { useToast } from '@/components/ui/Toast';
import { useKeyboardShortcuts, useUnreadTitle } from '@/lib/webmail/useKeyboardShortcuts';
import { useNewMailNotifier } from '@/lib/webmail/useNewMailNotifier';
import { useCalendarAlerts } from '@/lib/webmail/useCalendarAlerts';
import { toListItem } from '@/lib/webmail/adapters';
import { replySubject, withConversationSubject } from '@/components/webmail/composeQuoting';
import { useIsMobile } from '@/lib/webmail/useIsMobile';
import { LIST_PANE_ID } from '@/lib/webmail/paneLayout';
import { sendAsFor } from '@/lib/webmail/sharedMailbox';

/** Archive, delete or spam, waiting for a yes (feedback 2026-10-07). */
type PendingAsk = { kind: 'archive' | 'trash' | 'spam'; ids: string[] };

/** What the ask-first dialog says. The 6-second Undo still follows a yes. */
function askCopy({ kind, ids }: PendingAsk) {
  const one = ids.length === 1;
  const what = one ? 'this message' : `${ids.length} messages`;
  const goes = one ? 'It goes' : 'They go';
  const it = one ? 'it' : 'them';
  if (kind === 'archive') {
    return {
      icon: <Archive size={18} />,
      tone: 'neutral' as const,
      title: `Archive ${what}`,
      body: `${goes} to Archive. Nothing is deleted, and search still finds ${it}.`,
      confirmLabel: 'Archive',
    };
  }
  if (kind === 'trash') {
    return {
      icon: <Trash2 size={18} />,
      tone: 'danger' as const,
      title: `Delete ${what}`,
      body: `${goes} to Trash, where you can still restore ${it}.`,
      confirmLabel: 'Delete',
    };
  }
  return {
    icon: <AlertOctagon size={18} />,
    tone: 'danger' as const,
    title: `Mark ${what} as spam`,
    body: `${goes} to Junk. Nothing is deleted, and Not spam brings ${it} back.`,
    confirmLabel: 'Mark as spam',
  };
}

/**
 * The mailbox screen: the rail, the message list, the reading pane, and the
 * compose dock over the top. State lives in useMailbox and useComposeWindows;
 * this file is the wiring between them and the panes.
 */
export default function WebmailInboxPage() {
  const router = useRouter();
  const mailbox = useMailbox();
  const compose = useComposeWindows();
  const [collapsed, toggleCollapsed] = useSidebarCollapsed();

  const isMobile = useIsMobile();
  const [menuOpen, setMenuOpen] = useState(false);
  const closeMenu = useCallback(() => setMenuOpen(false), []);
  const [panel, setPanel] = useState<'calendar' | 'contacts' | null>(null);
  const [quickReply, setQuickReply] = useState<QuickReplyMode>(null);
  const [showBulkMove, setShowBulkMove] = useState(false);
  const [showBulkLabel, setShowBulkLabel] = useState(false);
  const [pendingDeleteForever, setPendingDeleteForever] = useState<{ ids: string[]; label: string } | null>(null);
  const [pendingAsk, setPendingAsk] = useState<PendingAsk | null>(null);

  const { toast } = useToast();

  const {
    sessionChecked,
    displayEmail,
    accountEmail,
    settings,
    folders,
    activeFolder,
    openMessage,
    thread,
    messages,
    selectedIds,
    unreadCount,
    inTrash,
    signatureSeed,
    sharedMailboxes,
  } = mailbox;

  // Archive, delete and spam ask first (feedback 2026-10-07). Every path to
  // them -- toolbar, row hover, bulk bar, menus -- calls these three on the
  // mailbox it is handed, so the panes get this copy, whose three only ask;
  // the dialog at the end runs the real ones on a yes. The e and # keys and
  // a row's bin set the question directly. useMailbox returns a fresh object
  // every render anyway, so building this one per render adds nothing.
  const askFirst: Mailbox = {
    ...mailbox,
    archive: async (ids: string[]) => setPendingAsk({ kind: 'archive', ids }),
    trash: async (ids: string[]) => setPendingAsk({ kind: 'trash', ids }),
    markSpam: async (ids: string[]) => setPendingAsk({ kind: 'spam', ids }),
  };

  // A different message means a fresh reply box.
  useEffect(() => {
    setQuickReply(null);
  }, [openMessage?.id]);

  // --- Compose entry points ------------------------------------------------------

  const openNewMessage = useCallback(
    (to?: string, body?: string) => {
      compose.openCompose({
        mode: 'compose',
        initialBody: (body ?? '') + signatureSeed('compose'),
        resumed: to ? { to, cc: '', bcc: '', subject: '' } : undefined,
        // Looking at a shared mailbox, a new message is written as it.
        from: sendAsFor(activeFolder, sharedMailboxes) ?? undefined,
      });
    },
    [compose, signatureSeed, activeFolder, sharedMailboxes],
  );

  /**
   * `/?compose=<address>` opens a new message to that person (the address
   * book's write button); `/?compose=new` opens an empty one (the Compose
   * button on the settings and calendar screens).
   */
  useEffect(() => {
    const to = new URLSearchParams(window.location.search).get('compose');
    if (!to) return;
    openNewMessage(to === 'new' ? undefined : to);
    window.history.replaceState({}, '', window.location.pathname);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const handleOpen = useCallback(
    async (item: WebmailListItem) => {
      const result = await mailbox.open(item);
      if (result.kind === 'draft') {
        // Opening a draft resumes writing it: there is nothing to read (F6).
        const message = result.message;
        compose.openCompose({
          mode: 'compose',
          initialBody: message.body,
          draftId: item.id,
          // Its files sent as download links come back with it.
          fileLinks: message.fileLinks,
          resumed: {
            to: message.to.map((p) => p.email).join(', '),
            cc: message.cc.map((p) => p.email).join(', '),
            bcc: message.bcc.map((p) => p.email).join(', '),
            subject: message.subject === '(no subject)' ? '' : message.subject,
          },
          // A reply saved as a draft stays in the conversation it answers.
          threading: {
            inReplyTo: message.inReplyTo ?? undefined,
            references: message.references ?? undefined,
          },
        });
      }
      if (isMobile) setMenuOpen(false);
    },
    [mailbox, compose, isMobile],
  );

  const openReplyInComposer = useCallback(
    (mode: ComposeMode, draft?: QuickReplyDraft) => {
      if (!openMessage) return;
      // A reply keeps its conversation's subject when this message has none (composeQuoting).
      const replyTo = mode === 'forward' ? openMessage : withConversationSubject(openMessage, thread);
      compose.openCompose({
        mode,
        replyTo,
        initialBody: draft?.body ?? signatureSeed(mode) ?? undefined,
        // Files attached in the inline reply travel with it,
        attachments: draft?.attachments.length ? draft.attachments : undefined,
        fileLinks: draft?.fileLinks?.length ? draft.fileLinks : undefined,
        // and so do its To, Cc and Bcc, edited there or not.
        resumed: draft
          ? { to: draft.to, cc: draft.cc, bcc: draft.bcc, subject: replySubject(replyTo.subject) }
          : undefined,
        // Answering something in a shared mailbox, as that mailbox.
        from: sendAsFor(openMessage.id, sharedMailboxes) ?? undefined,
      });
      setQuickReply(null);
    },
    [openMessage, thread, compose, signatureSeed, sharedMailboxes],
  );

  const [replySignal, setReplySignal] = useState(0);

  /**
   * Open the inline reply, or bring it back into view when it is already
   * open. The counter is what makes a second Reply do something: the mode
   * alone would not change, and React skips a render for a value it has.
   */
  const startReply = useCallback((mode: 'reply' | 'replyAll') => {
    setQuickReply(mode);
    setReplySignal((n) => n + 1);
  }, []);

  // Stable, so the reading pane's Escape listener is not re-attached on
  // every render of this page.
  const changeQuickReply = useCallback(
    (mode: QuickReplyMode) => {
      if (mode) startReply(mode);
      else setQuickReply(null);
    },
    [startReply],
  );

  const send = useCallback(
    (payload: ComposePayload, context: SendContext) => mailbox.send(payload, context),
    [mailbox],
  );

  // Undo, or Reopen after a failed send -- from this page or any other --
  // puts the message back in a compose window exactly as it was: its text
  // (quote included, so it is not quoted twice), attachments and From, and
  // marked as edited, so closing it saves what is there.
  const { openCompose } = compose;
  const { registerComposeOpener } = useOutbox();
  useEffect(
    () =>
      registerComposeOpener(({ payload, context }) =>
        openCompose({
          mode: context.mode,
          replyTo: context.replyTo,
          initialBody: payload.body,
          draftId: payload.draftId ?? context.draftId,
          resumed: { to: payload.to, cc: payload.cc, bcc: payload.bcc, subject: payload.subject },
          attachments: payload.attachments,
          fileLinks: payload.fileLinks,
          from: payload.from,
          quoteIncluded: true,
          restored: true,
        }),
      ),
    [registerComposeOpener, openCompose],
  );

  // A tab or a browser closed on a half-written message: the windows it had
  // open come back, as they were (composeRecovery). Once per visit to the
  // inbox, and only when the server has said whose mailbox this is -- the
  // cached placeholder could be another account's. They open as plain
  // compose windows, the shape a saved draft resumes in, and count as edited,
  // so closing one saves it.
  const restoredOnce = useRef(false);
  useEffect(() => {
    if (!sessionChecked || !accountEmail || restoredOnce.current) return;
    restoredOnce.current = true;
    let count = 0;
    void adoptOrphans(accountEmail, (snapshot) => {
      count += 1;
      openCompose({
        mode: 'compose',
        initialBody: snapshot.body,
        draftId: snapshot.draftId,
        resumed: { to: snapshot.to, cc: snapshot.cc, bcc: snapshot.bcc, subject: snapshot.subject },
        from: snapshot.from,
        threading: snapshot.threading,
        fileLinks: Array.isArray(snapshot.fileLinks) ? snapshot.fileLinks : undefined,
        quoteIncluded: true,
        restored: true,
      });
    }).then(() => {
      if (count > 0) toast(count === 1 ? 'Restored your unsent message' : `Restored ${count} unsent messages`);
    });
  }, [sessionChecked, accountEmail, openCompose, toast]);

  // Leaving the inbox keeps what is being written -- it is saved to Drafts --
  // but not its attachments. Ask first, only when there are some.
  const { hasAttachments } = compose;
  const confirmLeave = useCallback(
    () =>
      !hasAttachments() ||
      window.confirm('Leave the inbox? The message you are writing is saved to Drafts, but its attachments are not kept.'),
    [hasAttachments],
  );

  const fromOptions = useMemo(
    () =>
      sharedMailboxes
        .filter((m) => m.can_send)
        .map((m) => ({ address: m.address, name: m.name || null })),
    [sharedMailboxes],
  );

  // --- Trash rules -----------------------------------------------------------------

  const trashRow = useCallback(
    (item: WebmailListItem) => {
      if (!inTrash) {
        setPendingAsk({ kind: 'trash', ids: [item.id] });
        return;
      }
      setPendingDeleteForever({ ids: [item.id], label: item.subject });
    },
    [inTrash],
  );

  // --- Keyboard ------------------------------------------------------------------------

  useUnreadTitle(unreadCount);

  // --- New mail, in this mailbox and every other one signed in here ------------------

  const { unreadByAccount } = useNewMailNotifier({
    currentEmail: displayEmail,
    onOpenHere: (message) => {
      setPanel(null);
      if (!message || activeFolder !== message.folder) mailbox.setFolder(message?.folder ?? 'INBOX');
      if (message) void handleOpen(toListItem(message));
    },
  });

  // --- Calendar: reminders that come due, invitations that arrive --------------------

  const { waitingInvitations } = useCalendarAlerts({ enabled: mailbox.calendarAvailable, email: displayEmail });

  const selectedIndex = openMessage ? messages.findIndex((m) => m.id === openMessage.id) : -1;
  const step = useCallback(
    (delta: number) => {
      if (messages.length === 0) return;
      const next = selectedIndex === -1 ? 0 : selectedIndex + delta;
      const target = messages[Math.max(0, Math.min(messages.length - 1, next))];
      if (target) void handleOpen(target);
    },
    [messages, selectedIndex, handleOpen],
  );

  const [searchSignal, setSearchSignal] = useState(0);
  const anyComposeOpen = compose.windows.some((w) => w.layout !== 'minimized');

  const { helpOpen, setHelpOpen } = useKeyboardShortcuts(
    {
      compose: () => openNewMessage(),
      reply: openMessage ? () => startReply('reply') : undefined,
      replyAll: openMessage ? () => startReply('replyAll') : undefined,
      forward: openMessage ? () => openReplyInComposer('forward') : undefined,
      next: () => step(1),
      previous: () => step(-1),
      open: messages.length > 0 && !openMessage ? () => step(0) : undefined,
      archive: openMessage && !inTrash ? () => setPendingAsk({ kind: 'archive', ids: [openMessage.id] }) : undefined,
      trash: openMessage && !inTrash ? () => setPendingAsk({ kind: 'trash', ids: [openMessage.id] }) : undefined,
      toggleStar: openMessage ? () => void mailbox.toggleStar(openMessage.id) : undefined,
      markUnread: openMessage
        ? () => {
            void mailbox.setRead([openMessage.id], false);
            mailbox.close();
          }
        : undefined,
      refresh: mailbox.refreshAll,
      search: () => setSearchSignal((n) => n + 1),
      close: () => {
        if (panel) {
          setPanel(null);
          return;
        }
        if (quickReply) {
          setQuickReply(null);
          return;
        }
        if (openMessage) mailbox.close();
      },
    },
    !anyComposeOpen,
  );

  if (!sessionChecked) {
    return <WebmailSkeleton />;
  }

  return (
    // h-dvh: 100vh on iOS is taller than what is visible, which hid the
    // list's pager and the rail's account chip behind the browser's toolbar.
    <div className="relative flex h-dvh overflow-hidden bg-pane">
      <Sidebar
        collapsed={collapsed}
        onToggleCollapsed={toggleCollapsed}
        onCompose={() => {
          openNewMessage();
          setMenuOpen(false);
        }}
        email={displayEmail}
        name={settings?.name ?? null}
        unreadCount={unreadCount}
        unreadByAccount={unreadByAccount}
        onOpenSettings={() => confirmLeave() && router.push('/settings')}
        onOpenSecurity={() => confirmLeave() && router.push('/settings/security')}
        onShowShortcuts={() => setHelpOpen(true)}
        onHome={() => {
          mailbox.setFolder('INBOX');
          setMenuOpen(false);
        }}
        onLeave={confirmLeave}
        mobileOpen={menuOpen}
        onCloseMobile={closeMenu}
      >
        <FolderNav
          folders={folders}
          activeFolder={activeFolder}
          collapsed={collapsed}
          onFolderChange={(folder) => {
            mailbox.setFolder(folder);
            setMenuOpen(false);
          }}
          onCreateFolder={mailbox.createFolder}
          onRenameFolder={mailbox.renameFolder}
          onDeleteFolder={mailbox.deleteFolder}
          labels={mailbox.labels}
          calendar={
            mailbox.calendarAvailable
              ? {
                  active: panel === 'calendar',
                  waiting: waitingInvitations,
                  // On a phone the panel opens over the page, so the drawer goes.
                  onToggle: () => {
                    setPanel((p) => (p === 'calendar' ? null : 'calendar'));
                    setMenuOpen(false);
                  },
                }
              : undefined
          }
          contacts={
            mailbox.contactsAvailable
              ? {
                  active: panel === 'contacts',
                  onToggle: () => {
                    setPanel((p) => (p === 'contacts' ? null : 'contacts'));
                    setMenuOpen(false);
                  },
                }
              : undefined
          }
        />
      </Sidebar>

      <div className="relative flex min-w-0 flex-1">
        {/* Always mounted. On a phone an open message covers it (the reading
            pane is absolute over it) and it is only hidden, so Back returns to
            the same place in the list rather than to the top. */}
        <MessageListPane
          mailbox={askFirst}
          menuOpen={menuOpen}
          covered={isMobile && (!!openMessage || mailbox.loadingMessage)}
          onOpen={(item) => void handleOpen(item)}
          onTrashRow={trashRow}
          onBulkMove={() => setShowBulkMove(true)}
          onBulkLabel={() => setShowBulkLabel(true)}
          onBulkDeleteForever={() =>
            setPendingDeleteForever({
              ids: selectedIds,
              label: `${selectedIds.length} message${selectedIds.length === 1 ? '' : 's'}`,
            })
          }
          onOpenMenu={() => setMenuOpen(true)}
          searchSignal={searchSignal}
        />

        {!isMobile && (
          // No width of its own; the handle hangs off it over the list's border.
          <div className="relative hidden w-0 shrink-0 md:block">
            <PaneResizeHandle pane="list" controls={LIST_PANE_ID} label="Resize message list" className="left-0" />
          </div>
        )}

        <ReadingPane
          mailbox={askFirst}
          isMobile={isMobile}
          quickReply={quickReply}
          onQuickReplyChange={changeQuickReply}
          replySignal={replySignal}
          onForward={() => openReplyInComposer('forward')}
          onOpenInComposer={(mode, draft) => openReplyInComposer(mode, draft)}
          onQuickReplySend={(payload, mode) =>
            send(payload, { mode, replyTo: openMessage ?? undefined })
          }
          onComposeWithBody={(body) => openNewMessage(undefined, body)}
          onDeleteForever={() => {
            if (openMessage) setPendingDeleteForever({ ids: [openMessage.id], label: openMessage.subject });
          }}
        />
      </div>

      {mailbox.calendarAvailable && (
        <CalendarPanel
          open={panel === 'calendar'}
          onClose={() => setPanel(null)}
          onUnauthorized={mailbox.handleUnauthorized}
          onLeave={confirmLeave}
        />
      )}
      {mailbox.contactsAvailable && (
        <ContactsPanel
          open={panel === 'contacts'}
          onClose={() => setPanel(null)}
          onLeave={confirmLeave}
          contacts={mailbox.contacts}
          onWriteTo={(email, name) => {
            setPanel(null);
            openNewMessage(name ? `${name} <${email}>` : email);
          }}
        />
      )}

      <ComposeDock
        compose={compose}
        isMobile={isMobile}
        selfAddress={displayEmail}
        accountEmail={accountEmail}
        selfName={settings?.name ?? null}
        fromOptions={fromOptions}
        contacts={mailbox.contacts}
        canSchedule={mailbox.scheduleAvailable}
        onAiWrite={mailbox.aiAvailable ? mailbox.aiWrite : undefined}
        onSend={send}
        onSaveDraft={mailbox.saveDraft}
        onDiscardDraft={mailbox.discardDraft}
      />

      <ConfirmModal
        isOpen={!!pendingDeleteForever}
        onClose={() => setPendingDeleteForever(null)}
        onConfirm={() => {
          if (pendingDeleteForever) void mailbox.deleteForever(pendingDeleteForever.ids);
        }}
        icon={<Trash2 size={18} />}
        tone="danger"
        title="Delete forever"
        body={
          <>
            <span className="font-semibold text-foreground">&ldquo;{pendingDeleteForever?.label}&rdquo;</span> will be
            erased from the mail server. This cannot be undone.
          </>
        }
        confirmLabel="Delete forever"
        typedConfirmation="DELETE"
      />

      {pendingAsk && (
        <ConfirmModal
          isOpen
          onClose={() => setPendingAsk(null)}
          onConfirm={() => {
            const { kind, ids } = pendingAsk;
            if (kind === 'archive') void mailbox.archive(ids);
            else if (kind === 'trash') void mailbox.trash(ids);
            else void mailbox.markSpam(ids);
          }}
          {...askCopy(pendingAsk)}
        />
      )}

      <MoveEmailModal
        isOpen={showBulkMove}
        onClose={() => setShowBulkMove(false)}
        onMove={(folder) => void mailbox.move(selectedIds, folder)}
        label={`${selectedIds.length} message${selectedIds.length === 1 ? '' : 's'}`}
        currentFolder={activeFolder}
        folders={folders}
      />

      <LabelPickerDialog
        isOpen={showBulkLabel}
        onClose={() => setShowBulkLabel(false)}
        known={mailbox.labels}
        current={messages.filter((m) => selectedIds.includes(m.id)).map((m) => m.labels)}
        what={`${selectedIds.length} message${selectedIds.length === 1 ? '' : 's'}`}
        onApply={(add, remove) => void mailbox.applyLabels(selectedIds, add, remove)}
      />

      {helpOpen && <WebmailShortcutHelp onClose={() => setHelpOpen(false)} />}

    </div>
  );
}
