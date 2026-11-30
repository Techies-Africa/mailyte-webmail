'use client';

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { AtSign, Maximize2, Minus, Send, Sparkles, Square, Trash2, X } from 'lucide-react';
import type { ComposeDraft, ComposeMode, SendResult, WebmailContact } from '../types';
import type { ComposePayload, ComposeWindow as ComposeWindowModel, FromOption } from './types';
import WebmailEditor from '../WebmailEditor';
import WebmailRecipientInput, { CcBccToggles, useRecipientDnd } from '../WebmailRecipientInput';
import { moveBetween, primaryRecipient } from '../recipients';
import ScheduleSendMenu from '../ScheduleSendMenu';
import AiWriterModal from '../modals/AiWriterModal';
import ConfirmModal from '../modals/ConfirmModal';
import {
  ccWithMention,
  mentionCandidates,
  mentionEntry,
  mentionTransitions,
  mentionedOnBcc,
  withoutRecipients,
} from '../mentions';
import Avatar from '@/components/ui/Avatar';
import Button from '@/components/ui/Button';
import IconButton from '@/components/ui/IconButton';
import { useToast } from '@/components/ui/Toast';
import { formatTime } from '@/lib/webmail/dates';
import { forwardSubject, quotedBody, replyAllRecipients, replyRecipients, replySubject } from '../composeQuoting';
import { useDockDrag, type DockDragCallbacks } from './useDockDrag';
import { useVisualViewport } from '@/lib/webmail/useVisualViewport';
import { addBeforeSessionChange } from '@/lib/webmail/query/session';
import { forgetSnapshot, useSnapshotWriter } from '@/lib/webmail/composeRecovery';
import { AttachButton, AttachmentChips, DropOverlay, useAttachments } from './attachments';
import { FileLinkChips } from './fileLinks';


/** PRD F6: autosave every 30s + on close. */
const AUTOSAVE_MS = 30_000;

/** What a save came to: stored, nothing there worth storing, or refused (offline, 5xx, signed out). */
type SaveOutcome = 'saved' | 'nothing' | 'failed';

/** Anything in the message beyond an empty shell: someone on any line, a subject, words or a picture. */
function hasContent(d: ComposeDraft): boolean {
  const words = d.body.replace(/<[^>]*>/g, '').trim();
  return !!(d.to.trim() || d.cc.trim() || d.bcc.trim() || d.subject.trim() || words || /<img\b/i.test(d.body));
}


const MODE_TITLE: Record<ComposeMode, string> = {
  compose: 'New message',
  reply: 'Reply',
  replyAll: 'Reply all',
  forward: 'Forward',
};

function initialDraft(
  mode: ComposeMode,
  replyTo: ComposeWindowModel['replyTo'],
  selfAddress: string,
  resumed: ComposeWindowModel['resumed'],
): ComposeDraft {
  const base: ComposeDraft = { to: '', cc: '', bcc: '', subject: '', body: '' };

  if (replyTo && (mode === 'reply' || mode === 'replyAll')) {
    base.subject = replySubject(replyTo.subject);
    if (mode === 'replyAll') {
      const { to, cc } = replyAllRecipients(replyTo, selfAddress);
      base.to = to;
      base.cc = cc;
    } else {
      base.to = replyRecipients(replyTo, selfAddress);
    }
  } else if (replyTo && mode === 'forward') {
    base.subject = forwardSubject(replyTo.subject);
  }

  return { ...base, ...resumed };
}

type ComposeWindowProps = {
  window: ComposeWindowModel;
  /** A minimized window's tab is drawn by the dock, in this window's slot; this window is then `hidden`. */
  layout: 'open' | 'fullscreen';
  /** Minimized, or on a phone not the window in front: kept mounted, not shown. */
  hidden?: boolean;
  /** Its slot's distance from the right edge of the screen, px (dockLayout). Ignored in full screen. */
  right: number;
  /** Its slot's width, px. */
  width: number;
  /** Above the windows used less recently than this one. */
  zIndex: number;
  /** Whether the title bar drags the window along the row, and Alt+Shift+Arrow moves it. */
  canReorder: boolean;
  /** Focused or pressed: raise it to the top of the stack, without moving it. */
  onActivate: () => void;
  /** A drag of the title bar, reported to the dock, which reorders the row. */
  drag: DockDragCallbacks;
  /** Alt+Shift+Arrow: one slot further from the right edge (+1) or nearer it (-1). */
  onMoveBy: (delta: 1 | -1) => void;
  isMobile: boolean;
  selfAddress: string;
  /** The mailbox the server says this session is (not the cached placeholder); null until it has said. */
  accountEmail: string | null;
  selfName: string | null;
  /** Shared mailboxes this session may send as. Empty = no From picker. */
  fromOptions: FromOption[];
  contacts: WebmailContact[];
  canSchedule: boolean;
  onAiWrite?: (instruction: string, existingBody: string) => Promise<string>;
  /** Hands the dock this window's save-then-close, for the minimized tab's X. Null on unmount. */
  registerClose?: (id: string, close: (() => void) | null) => void;
  onClose: () => void;
  onMinimize: () => void;
  onFullscreen: () => void;
  onRestore: () => void;
  onLabelChange: (label: string) => void;
  /** The To line changed: the dock's minimized tab names who the message is for. */
  onToChange: (to: string) => void;
  onDraftId: (draftId: string) => void;
  /** How many files are attached, so the page can warn before they are lost. */
  onAttachmentsChange?: (count: number) => void;
  onSend: (payload: ComposePayload) => Promise<SendResult>;
  onSaveDraft: (payload: ComposePayload, replaceId?: string) => Promise<string | null>;
  onDiscardDraft: (id: string) => Promise<void>;
};

/**
 * One compose window, in the redesign's two shapes: a 560px sheet rising
 * from the bottom edge with a dark title bar, or a full-screen page with a
 * dark top bar and an 800px column. Both wrap the same form.
 *
 * Docked, it sits in one slot of the dock's single ordered row, at the
 * `right` the dock hands down, and glides when a neighbour's slot changes.
 * It never picks its own place: minimizing hides it and the dock draws a tab
 * in the same slot, and a new window opens at the left end of the row, so
 * this one stays put. Its title bar drags it along the row, and
 * Alt+Shift+Arrow on a title-bar control moves it one slot. Focusing or
 * pressing anywhere in it raises it above its neighbours without moving it.
 */
export default function ComposeWindow({
  window: model,
  layout,
  hidden = false,
  right,
  width,
  zIndex,
  canReorder,
  onActivate,
  drag: dragCallbacks,
  onMoveBy,
  isMobile,
  selfAddress,
  accountEmail,
  selfName,
  fromOptions,
  contacts,
  canSchedule,
  onAiWrite,
  registerClose,
  onClose,
  onMinimize,
  onFullscreen,
  onRestore,
  onLabelChange,
  onToChange,
  onDraftId,
  onAttachmentsChange,
  onSend,
  onSaveDraft,
  onDiscardDraft,
}: ComposeWindowProps) {
  const { mode, replyTo, resumed, initialBody, draftId: existingDraftId } = model;
  // A message put back by Undo or Reopen keeps the address it was going from,
  // if this session may still send as it.
  const restoredFrom =
    model.from && fromOptions.some((option) => option.address === model.from) ? model.from : selfAddress;
  const fullscreen = layout === 'fullscreen' || isMobile;
  // On a phone, the part of the screen the keyboard leaves (iOS lays it over
  // the page): the window is sized to it so Send stays above the keyboard.
  // Only for the window in front -- a hidden one has nothing to keep visible.
  const visible = useVisualViewport(fullscreen && isMobile && !hidden);

  const { toast } = useToast();

  // Whoever the message is written as is "us" when a reply drops our own address from the
  // recipients: a reply from a shared mailbox must not put that mailbox on its own Cc.
  const [draft, setDraft] = useState<ComposeDraft>(() => initialDraft(mode, replyTo, restoredFrom, resumed));
  const [showCc, setShowCc] = useState(!!resumed?.cc);
  const [showBcc, setShowBcc] = useState(!!resumed?.bcc);
  const [from, setFrom] = useState(restoredFrom);
  const [isSending, setIsSending] = useState(false);
  const [scheduling, setScheduling] = useState(false);
  const [sendError, setSendError] = useState<string | null>(null);
  // Picker, limits and chips shared with the inline reply (compose/attachments).
  const { attachments, attachedBytes, addFiles, removeAt, dragging, dropProps, links, linkTtlDays } = useAttachments(
    model.attachments ?? [],
    setSendError,
    model.fileLinks,
  );
  // Read by the autosave, the snapshot and the unload guard, which must see
  // the links as they are now without re-subscribing on every progress tick.
  const linksRef = useRef(links);
  useEffect(() => {
    linksRef.current = links;
  });
  const storedLinkIds = links.stored.map((l) => l.id).join(',');
  const [showAi, setShowAi] = useState(false);
  const [confirmDiscard, setConfirmDiscard] = useState(false);
  // D1: a mention names the person to everyone, so mentioning someone who is
  // on Bcc gets a warning before it goes. Holds the send time (undefined =
  // now) while the warning is open.
  const [bccWarning, setBccWarning] = useState<{ people: string[]; sendAt?: Date } | null>(null);
  // People a mention ADDED to Cc (email -> the Cc entry written), and the
  // mentions last seen in the body. Deleting a pill takes its person off Cc
  // again; Undo that restores the pill puts them back. People who were
  // already recipients are never in this map, so their pills never touch Cc.
  const mentionAddedRef = useRef(new Map<string, string>());
  const mentionsSeenRef = useRef(new Set<string>());

  // The whole window moves with a drag of its title bar. Never in full
  // screen: it covers the row, and its slot waits for it underneath.
  const rootRef = useRef<HTMLDivElement>(null);
  const drag = useDockDrag({
    enabled: canReorder && !fullscreen,
    rootRef,
    right,
    callbacks: dragCallbacks,
  });

  // Leaving full screen lands the window in its slot at once. Full screen
  // sits at right: 0, so the slot's `right` transition would otherwise slide
  // it in from the corner. The style is flushed with the transition off,
  // then the transition is handed back for the neighbours' next move.
  const wasFullscreenRef = useRef(fullscreen);
  useLayoutEffect(() => {
    const was = wasFullscreenRef.current;
    wasFullscreenRef.current = fullscreen;
    const el = rootRef.current;
    if (!was || fullscreen || !el) return;
    el.style.transition = 'none';
    el.getBoundingClientRect();
    el.style.transition = '';
  }, [fullscreen]);

  const [draftId, setDraftId] = useState<string | undefined>(existingDraftId);
  const [draftSavedAt, setDraftSavedAt] = useState<Date | null>(null);
  const [savingDraft, setSavingDraft] = useState(false);
  // Refs, not state: the autosave timer and the unload guard need the CURRENT
  // draft without re-subscribing on every keystroke.
  const draftRef = useRef<ComposeDraft>(draft);
  const draftIdRef = useRef<string | undefined>(existingDraftId);
  // A restored message counts as edited: it exists nowhere else as it is now.
  // `dirty` is what the server does not have yet (a save clears it); `edited`
  // is touched-since-it-opened, for good -- why a snapshot of it exists.
  const dirtyRef = useRef(!!model.restored);
  const editedRef = useRef(!!model.restored);
  // Counts edits. draftRef trails the state by a render, so a save cannot tell
  // from it alone whether something was typed while it was on its way.
  const editRev = useRef(0);
  const markDirty = () => {
    dirtyRef.current = true;
    editedRef.current = true;
    editRev.current += 1;
  };
  const sentRef = useRef(false);
  const attachmentCountRef = useRef(model.attachments?.length ?? 0);

  useEffect(() => {
    draftRef.current = draft;
  }, [draft]);

  useEffect(() => {
    draftIdRef.current = draftId;
  }, [draftId]);

  // The dock tab and the title bar follow the subject. The callback is read
  // through a ref so the effect runs when the SUBJECT changes, not whenever
  // the parent hands down a fresh arrow function.
  const onLabelChangeRef = useRef(onLabelChange);
  useEffect(() => {
    onLabelChangeRef.current = onLabelChange;
  }, [onLabelChange]);
  useEffect(() => {
    onLabelChangeRef.current(draft.subject.trim() || MODE_TITLE[mode]);
  }, [draft.subject, mode]);

  // The same for the To line, which the minimized tab reads for the
  // recipient's name and avatar. Through a ref for the same reason.
  const onToChangeRef = useRef(onToChange);
  useEffect(() => {
    onToChangeRef.current = onToChange;
  }, [onToChange]);
  useEffect(() => {
    onToChangeRef.current(draft.to);
  }, [draft.to]);

  // A restored message already carries its quotation in initialBody.
  const quoted = useMemo(
    () => (replyTo && !model.quoteIncluded ? quotedBody(mode, replyTo) : ''),
    [mode, replyTo, model.quoteIncluded],
  );

  /**
   * What the editor starts with: whatever was passed in followed by the
   * quotation for a reply or forward. TipTap owns its document from here.
   * `editorSeed` remounts it when the AI writer replaces the whole body.
   */
  const initialEditorHtml = useMemo(
    () => (initialBody ?? '') + quoted,
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [],
  );
  const [editorSeed, setEditorSeed] = useState(0);
  const [seededHtml, setSeededHtml] = useState<string | null>(null);

  /**
   * What the editor is handed as its starting HTML, fixed per mount.
   *
   * MUST be stable between renders: TipTap re-applies a changed `content`
   * option, which fires onUpdate, which sets the draft, which changes the
   * prop again -- "Maximum update depth exceeded" on the first keystroke.
   * So it is recomputed only when the editor is deliberately remounted
   * (editorSeed), and at that moment it takes the CURRENT body, so an AI
   * replacement or a remount never loses what was typed.
   */
  const editorInitialHtml = useMemo(
    () => seededHtml ?? (draftRef.current.body || initialEditorHtml),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [editorSeed],
  );

  // Seed the draft body with the starting content, so a reply that is sent
  // untouched still carries its quotation.
  useEffect(() => {
    if (initialEditorHtml) {
      // eslint-disable-next-line react-hooks/set-state-in-effect
      setDraft((prev) => ({ ...prev, body: initialEditorHtml }));
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  /**
   * Is there anything here worth saving? A reply opens pre-filled with a
   * subject, recipients and a quotation, none of which the user typed --
   * autosaving that immediately would litter Drafts.
   */
  const worthSaving = useCallback(() => {
    if (!dirtyRef.current || sentRef.current) return false;
    return hasContent(draftRef.current);
  }, []);

  // The reply headers this message carries: a live reply's, or a resumed one's.
  const threadingHeaders = useCallback(() => {
    const isReply = (mode === 'reply' || mode === 'replyAll') && !!replyTo;
    return {
      inReplyTo: isReply ? (replyTo?.messageIdHeader ?? undefined) : model.threading?.inReplyTo,
      references: isReply ? (replyTo?.references ?? undefined) : model.threading?.references,
    };
  }, [mode, replyTo, model.threading]);

  // One save at a time. An autosave tick and a Close that overlapped both named
  // the same draft to replace (or none yet), and the server kept both copies.
  const saveChain = useRef<Promise<unknown>>(Promise.resolve());

  const savePass = useCallback(async (): Promise<SaveOutcome> => {
    if (!worthSaving()) return 'nothing';
    setSavingDraft(true);
    try {
      const sent = draftRef.current;
      const rev = editRev.current;
      const saved = await onSaveDraft(
        { ...sent, ...threadingHeaders(), fileLinks: linksRef.current.stored },
        draftIdRef.current,
      );
      // null = refused. An empty id is a draft the server stored without naming it.
      if (saved === null) return 'failed';
      if (saved) {
        setDraftId(saved);
        draftIdRef.current = saved;
        onDraftId(saved);
      }
      setDraftSavedAt(new Date());
      // Whatever was typed while this was in flight is not in it, and stays unsaved.
      if (draftRef.current === sent && editRev.current === rev) dirtyRef.current = false;
      return 'saved';
    } catch {
      return 'failed';
    } finally {
      setSavingDraft(false);
    }
  }, [worthSaving, threadingHeaders, onSaveDraft, onDraftId]);

  const persistDraft = useCallback((): Promise<SaveOutcome> => {
    const run = saveChain.current.then(savePass);
    saveChain.current = run;
    return run;
  }, [savePass]);

  // Autosave on a fixed timer (F6), so a long uninterrupted paragraph is
  // still saved.
  useEffect(() => {
    const interval = setInterval(() => void persistDraft(), AUTOSAVE_MS);
    return () => clearInterval(interval);
  }, [persistDraft]);

  const onAttachmentsChangeRef = useRef(onAttachmentsChange);
  useEffect(() => {
    onAttachmentsChangeRef.current = onAttachmentsChange;
  }, [onAttachmentsChange]);
  // A link still uploading is lost like an attachment if the page goes, so
  // it counts as one for every "are you sure" (a finished link is kept).
  const unsavedFiles = attachments.length + links.uploading;
  useEffect(() => {
    attachmentCountRef.current = unsavedFiles;
    onAttachmentsChangeRef.current?.(sentRef.current ? 0 : unsavedFiles);
  }, [unsavedFiles]);

  // A link that is added, finishes or is removed changes what the draft
  // should name: count it as an edit, so the next autosave carries it.
  const linksSeenRef = useRef(storedLinkIds);
  useEffect(() => {
    if (linksSeenRef.current === storedLinkIds) return;
    linksSeenRef.current = storedLinkIds;
    markDirty();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [storedLinkIds]);
  // Gone from the screen, the files are gone too; nothing left to warn about.
  useEffect(() => () => onAttachmentsChangeRef.current?.(0), []);

  const persistDraftRef = useRef(persistDraft);
  useEffect(() => {
    persistDraftRef.current = persistDraft;
  }, [persistDraft]);

  // Gone from the screen for good -- Close, a send, a discard, or a move to
  // Calendar, Contacts or Settings (a client-side navigation: no beforeunload).
  // Save what was written, so it is waiting in Drafts, and once the server has
  // it (or it was sent, or discarded) let go of the local copy. A save that
  // failed keeps the copy for the next visit.
  const mountedRef = useRef(false);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      void persistDraftRef.current().then((outcome) => {
        // In development React unmounts a window once as it opens and mounts it again; that one is still here.
        if (outcome !== 'failed' && !mountedRef.current) forgetSnapshot(model.id);
      });
    };
  }, [model.id]);
  // Minimizing saves too, as it did when a minimized window was unmounted:
  // what is in Drafts matches what was on screen when it went away.
  useEffect(() => {
    if (hidden) void persistDraftRef.current();
  }, [hidden]);
  // An account switch or a sign-out ends this session: the draft goes to the
  // server first, while it is still this mailbox's to write to.
  useEffect(
    () =>
      addBeforeSessionChange(async () => {
        await persistDraftRef.current();
      }),
    [],
  );

  // The mailbox this window's text belongs to, fixed at the first answer. The
  // server can name another mailbox while the window is open (the session was
  // switched elsewhere); the page then starts over, but for a moment this
  // window is still on screen, and text written under the new name would be
  // restored into -- and sendable from -- the wrong account.
  const ownerRef = useRef<string | null>(null);
  useEffect(() => {
    if (accountEmail && !ownerRef.current) ownerRef.current = accountEmail;
  }, [accountEmail]);

  // What the browser keeps for this window if the page goes away (composeRecovery).
  const buildSnapshot = () => {
    const d = draftRef.current;
    const account = ownerRef.current ?? accountEmail;
    if (!account || !editedRef.current || sentRef.current || !hasContent(d)) return null;
    return {
      account,
      to: d.to,
      cc: d.cc,
      bcc: d.bcc,
      subject: d.subject,
      body: d.body,
      draftId: draftIdRef.current,
      from: from !== selfAddress ? from : undefined,
      threading: threadingHeaders(),
      fileLinks: linksRef.current.stored.length ? linksRef.current.stored : undefined,
    };
  };
  const flushSnapshot = useSnapshotWriter(model.id, buildSnapshot, [
    draft,
    from,
    draftId,
    accountEmail,
    storedLinkIds,
  ]);

  // Leaving the page (F6). Nothing is lost when there is no text worth keeping,
  // when the server has it, or when it is kept in this browser under a mailbox
  // and comes back; what cannot come back still asks: attached files, text the
  // browser would not keep (too big, storage off, no Web Locks, a sign-out
  // wiped it), and any text before the server has said whose mailbox this is.
  // (Before this, every unsaved message asked.)
  useEffect(() => {
    const onBeforeUnload = (e: BeforeUnloadEvent) => {
      if (sentRef.current) return;
      const attached = attachmentCountRef.current > 0;
      if (!attached && !worthSaving()) return;
      if (!attached && ownerRef.current && flushSnapshot()) return;
      e.preventDefault();
      e.returnValue = '';
    };
    window.addEventListener('beforeunload', onBeforeUnload);
    return () => window.removeEventListener('beforeunload', onBeforeUnload);
  }, [flushSnapshot, worthSaving]);

  // Close: save, then go. Never go on a save that failed -- the message would
  // be thrown away while the window says it was kept.
  const closingRef = useRef(false);
  const closeWithSave = async () => {
    if (closingRef.current) return;
    // Closing would cut the uploads off; the draft could not keep them.
    if (linksRef.current.busy) {
      setSendError('Files are still uploading. Wait for them to finish, or remove them, then close.');
      if (hidden) onRestore();
      return;
    }
    closingRef.current = true;
    setSendError(null);
    try {
      let saved = false;
      for (;;) {
        const outcome = await persistDraft();
        if (outcome === 'failed') {
          setSendError("Couldn't save this draft. Check your connection and try Close again, or Discard it.");
          toast("Couldn't save the draft, so it is still open", { tone: 'error' });
          // A minimized window cannot show the bar above: bring it back.
          if (hidden) onRestore();
          return;
        }
        if (outcome === 'saved') saved = true;
        // Words typed while that save was on its way need another pass.
        if (!worthSaving()) break;
      }
      if (saved) toast('Saved to Drafts');
      onClose();
    } finally {
      closingRef.current = false;
    }
  };

  // Registered with the dock, so the minimized tab's X takes the same road.
  const closeRef = useRef(closeWithSave);
  useEffect(() => {
    closeRef.current = closeWithSave;
  });
  useEffect(() => {
    registerClose?.(model.id, () => void closeRef.current());
    return () => registerClose?.(model.id, null);
  }, [registerClose, model.id]);

  const touch = (patch: Partial<ComposeDraft>) => {
    markDirty();
    setDraft((prev) => ({ ...prev, ...patch }));
  };


  // Send waits for the links: the server refuses a message whose file is
  // still uploading or being checked, so the button does not offer it.
  const sendDisabled = isSending || !draft.to.trim() || links.busy;

  const requestSend = (sendAt?: Date) => {
    const exposed = mentionedOnBcc(draft.body, draft.bcc);
    if (exposed.length > 0) {
      setBccWarning({ people: exposed, sendAt });
      return;
    }
    void handleSend(sendAt);
  };

  const handleSend = async (sendAt?: Date) => {
    // A link that failed would silently not be in the email: say so instead.
    if (links.failed) {
      setSendError("Some files didn't upload. Retry them or remove them, then send.");
      return;
    }
    setSendError(null);
    setScheduling(!!sendAt);
    setIsSending(true);
    try {
      const isReply = (mode === 'reply' || mode === 'replyAll') && !!replyTo;
      const result = await onSend({
        ...draft,
        // A resumed reply draft has no replyTo, but keeps the thread it was saved in.
        inReplyTo: isReply ? (replyTo?.messageIdHeader ?? undefined) : model.threading?.inReplyTo,
        references: isReply ? (replyTo?.references ?? undefined) : model.threading?.references,
        attachments,
        fileLinks: links.ready.length ? links.ready : undefined,
        sendAt: sendAt?.toISOString(),
        from: from !== selfAddress ? from : undefined,
        draftId: draftIdRef.current,
      });
      if (!result.success) {
        setSendError(result.message ?? 'Could not send this message');
        return;
      }
      // Handed over. Its draft stays in Drafts until the message has really
      // gone (useMailbox removes it then), so an undone or failed send loses
      // nothing. Clear the dirty flag first so the unload guard stays quiet.
      sentRef.current = true;
      dirtyRef.current = false;
      onClose();
    } finally {
      setIsSending(false);
      setScheduling(false);
    }
  };

  const discard = () => {
    // Discard means discard: an autosaved revision left in Drafts after
    // "discard" is the message they just asked to be rid of.
    dirtyRef.current = false;
    sentRef.current = true;
    const saved = draftIdRef.current;
    if (saved) void onDiscardDraft(saved);
    onClose();
  };

  const title = draft.subject.trim() || MODE_TITLE[mode];

  // Who this is addressed to, if anyone -- the exact computation the
  // minimized tab uses (primaryRecipient), so the two can never show a
  // different person for the same window. Null while To is empty, so a
  // blank compose window still shows you, as it always has.
  const person = useMemo(() => primaryRecipient(draft.to, contacts, replyTo), [draft.to, contacts, replyTo]);

  // The keyboard's way to reorder: from any control in the title bar. The
  // row's slots count from the right edge, so ArrowLeft is +1.
  const onTitleKeyDown = (event: React.KeyboardEvent) => {
    if (!canReorder || fullscreen || !event.altKey || !event.shiftKey || event.ctrlKey || event.metaKey) return;
    if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
    event.preventDefault();
    onMoveBy(event.key === 'ArrowLeft' ? 1 : -1);
  };

  const titleBar = (
    <div
      className={[
        'flex shrink-0 select-none items-center justify-between bg-sidebar text-white',
        fullscreen
          ? 'px-4 py-3 sm:px-6'
          : `rounded-t-2xl px-4 pb-2.5 pt-3 ${canReorder ? 'cursor-grab touch-none active:cursor-grabbing' : 'cursor-default'}`,
      ].join(' ')}
      {...(fullscreen ? {} : drag.handleProps)}
      onKeyDown={onTitleKeyDown}
      onDoubleClick={() => {
        // The two clicks of a drop are not a request for full screen.
        if (drag.justDropped()) return;
        if (fullscreen) onRestore();
        else onFullscreen();
      }}
    >
      <div className="flex min-w-0 items-center gap-2.5">
        {/* Once someone is in To, this and the minimized tab (ComposeDock's
            DockTab) show THAT person -- never "you" in one and "them" in the
            other. Blank, it falls back to you, exactly as before. */}
        <Avatar
          name={person?.name ?? (selfName ?? selfAddress)}
          email={person?.email ?? selfAddress}
          size={fullscreen ? 34 : 30}
          onDark
          className={person ? undefined : '!bg-primary !text-primary-foreground'}
        />
        <div className="min-w-0">
          <div className="flex max-w-[280px] items-baseline gap-1 text-[12.5px] font-semibold">
            <span className="min-w-0 truncate">{person ? person.name : fullscreen ? from : title}</span>
            {person && person.others > 0 && (
              <span className="shrink-0 text-[11px] font-medium text-white/55">+{person.others}</span>
            )}
          </div>
          <div className="truncate text-[10.5px] text-white/45">{person ? title : fullscreen ? title : from}</div>
        </div>
      </div>
      <div className="flex shrink-0 items-center gap-0.5">
        {!isMobile && (
          <IconButton label="Minimize" tone="onDark" size="sm" onClick={onMinimize}>
            <Minus size={12} strokeWidth={2.4} />
          </IconButton>
        )}
        {!isMobile &&
          (fullscreen ? (
            <IconButton label="Exit full screen" tone="onDark" size="sm" onClick={onRestore}>
              <Square size={11} />
            </IconButton>
          ) : (
            <IconButton label="Full screen" tone="onDark" size="sm" onClick={onFullscreen}>
              <Maximize2 size={12} />
            </IconButton>
          ))}
        <IconButton label="Close" tone="onDark" size="sm" onClick={() => void closeWithSave()}>
          <X size={12} strokeWidth={2.6} />
        </IconButton>
      </div>
    </div>
  );

  // A chip dragged to another line, or moved there from its menu. All three
  // lines change in one update, so the move cannot be seen half done.
  const recipientDnd = useRecipientDnd(
    (entry, fromLine, toLine) => {
      markDirty();
      setDraft((prev) => ({ ...prev, ...moveBetween(prev, entry, fromLine, toLine) }));
      if (toLine === 'cc') setShowCc(true);
      if (toLine === 'bcc') setShowBcc(true);
    },
    () => {
      setShowCc(true);
      setShowBcc(true);
    },
  );

  const ccBccToggles = (
    <CcBccToggles
      showCc={showCc}
      showBcc={showBcc}
      onToggleCc={() => setShowCc((v) => !v)}
      onToggleBcc={() => setShowBcc((v) => !v)}
    />
  );

  const form = (
    <>
      {sendError && (
        <div className="shrink-0 border-b border-border bg-destructive/10 px-4 py-2 text-[12.5px] text-destructive">
          {sendError}
        </div>
      )}

      <div className="shrink-0">
        {fromOptions.length > 0 && (
          <div className="flex items-center gap-2 border-b border-border px-4 py-1.5">
            <span className="shrink-0 font-mono text-[11px] font-medium uppercase tracking-wide text-muted-foreground">From</span>
            <select
              value={from}
              onChange={(e) => setFrom(e.target.value)}
              aria-label="Send as"
              className="h-8 min-w-0 flex-1 bg-transparent text-[13px] text-foreground outline-none"
            >
              <option value={selfAddress}>
                {selfName ? `${selfName} <${selfAddress}>` : selfAddress}
              </option>
              {fromOptions.map((option) => (
                <option key={option.address} value={option.address}>
                  {option.name ? `${option.name} <${option.address}>` : option.address}
                </option>
              ))}
            </select>
          </div>
        )}

        <WebmailRecipientInput
          label="To"
          value={draft.to}
          onChange={(value) => touch({ to: value })}
          contacts={contacts}
          autoFocus={mode === 'compose' && !resumed?.to}
          placeholder="recipient@domain.com"
          trailing={ccBccToggles}
          dnd={recipientDnd('to')}
        />
        {showCc && (
          <WebmailRecipientInput
            label="Cc"
            value={draft.cc}
            onChange={(value) => touch({ cc: value })}
            contacts={contacts}
            placeholder="cc@domain.com"
            dnd={recipientDnd('cc')}
          />
        )}
        {showBcc && (
          <WebmailRecipientInput
            label="Bcc"
            value={draft.bcc}
            onChange={(value) => touch({ bcc: value })}
            contacts={contacts}
            placeholder="bcc@domain.com"
            dnd={recipientDnd('bcc')}
          />
        )}
        <div className="flex items-center gap-2 border-b border-border px-4 py-1.5">
          <span className="shrink-0 font-mono text-[11px] font-medium uppercase tracking-wide text-muted-foreground">Subj</span>
          <input
            type="text"
            value={draft.subject}
            onChange={(e) => touch({ subject: e.target.value })}
            placeholder="Subject"
            aria-label="Subject"
            className="h-8 min-w-0 flex-1 bg-transparent text-[13px] font-semibold text-foreground outline-none placeholder:font-medium placeholder:text-muted-foreground/60"
          />
        </div>
      </div>

      <WebmailEditor
        key={editorSeed}
        initialHtml={editorInitialHtml}
        toolbarPosition="bottom"
        autoFocus={mode !== 'compose' || !!resumed?.to}
        minHeightClass={fullscreen ? 'min-h-[40dvh]' : 'min-h-[180px]'}
        onChange={(html) => {
          touch({ body: html });
          const { present, removed, restored } = mentionTransitions(mentionsSeenRef.current, html);
          mentionsSeenRef.current = present;
          const added = mentionAddedRef.current;
          const drop = new Set(removed.filter((email) => added.has(email)));
          const back = restored.filter((email) => added.has(email));
          if (drop.size === 0 && back.length === 0) return;
          setDraft((prev) => {
            let cc = drop.size ? withoutRecipients(prev.cc, drop) : prev.cc;
            for (const email of back) {
              const next = ccWithMention({ ...prev, cc }, { name: null, email });
              if (next !== null) cc = cc ? `${cc}, ${added.get(email)}` : (added.get(email) ?? email);
            }
            return { ...prev, cc };
          });
        }}
        mentions={{
          contacts: mentionCandidates({ message: replyTo, recipients: draft, selfAddress, contacts }),
          // D2/D5: onto Cc unless already on To, Cc or Bcc.
          // Shown, not tucked away: someone added behind a collapsed Cc row
          // is a recipient the sender never saw added.
          onMention: (contact) => {
            const email = contact.email.toLowerCase();
            // Already a recipient in their own right: the pill never owns them.
            if (!mentionAddedRef.current.has(email) && ccWithMention(draft, contact) === null) return;
            mentionAddedRef.current.set(email, mentionEntry(contact));
            markDirty();
            // Decided against the LATEST Cc, inside the update: the restore in
            // onChange above may have just put them back, and `draft` here is
            // one render behind -- deciding outside added them twice.
            setDraft((prev) => {
              const cc = ccWithMention(prev, contact);
              return cc === null ? prev : { ...prev, cc };
            });
            setShowCc(true);
          },
        }}
        toolbarExtra={
          onAiWrite ? (
            <Button variant="ghost" size="xs" icon={<Sparkles size={12} />} onClick={() => setShowAi(true)}>
              Write with AI
            </Button>
          ) : undefined
        }
      />

      <AttachmentChips files={attachments} totalBytes={attachedBytes} onRemove={removeAt} />
      <FileLinkChips items={links.items} ttlDays={linkTtlDays} onRemove={links.remove} onRetry={links.retry} />

      <div className="flex shrink-0 items-center gap-2 border-t border-border bg-pane px-3 py-2.5">
        {/* One surface, two halves: the colour and rounding live on the
            wrapper so it reads as a single button with a divider. */}
        <div
          className={`flex items-stretch rounded-lg bg-primary text-primary-foreground shadow-compose ${
            sendDisabled ? 'pointer-events-none opacity-50' : ''
          }`}
        >
          <button
            type="button"
            onClick={() => requestSend()}
            disabled={sendDisabled}
            className={`flex items-center gap-1.5 px-4 py-2 text-[13px] font-semibold transition-colors hover:bg-black/10 disabled:cursor-not-allowed ${
              canSchedule ? 'rounded-l-lg' : 'rounded-lg'
            }`}
          >
            {isSending ? (
              <span className="h-3.5 w-3.5 animate-spin rounded-full border-2 border-current border-t-transparent" />
            ) : (
              <Send size={13} strokeWidth={2.4} />
            )}
            {isSending ? (scheduling ? 'Scheduling…' : 'Sending…') : links.busy ? 'Uploading…' : 'Send'}
          </button>
          {canSchedule && (
            <ScheduleSendMenu
              disabled={sendDisabled}
              onSchedule={(at) => requestSend(at)}
              fromOptions={fromOptions}
              selfAddress={selfAddress}
              selfName={selfName}
              from={from}
              onFromChange={setFrom}
            />
          )}
        </div>

        <AttachButton onFiles={addFiles} />

        <span className="min-w-0 flex-1 truncate text-[11px] text-muted-foreground">
          {savingDraft ? 'Saving…' : draftSavedAt ? `Draft saved ${formatTime(draftSavedAt)}` : ''}
        </span>

        <IconButton label="Discard" size="md" tone="danger" onClick={() => setConfirmDiscard(true)}>
          <Trash2 size={13} />
        </IconButton>
      </div>
    </>
  );

  const dialogs = (
    <>
      {onAiWrite && (
        <AiWriterModal
          isOpen={showAi}
          onClose={() => setShowAi(false)}
          onGenerate={(prompt) => onAiWrite(prompt, draft.body)}
          onApply={(generated) => {
            // Remount the editor around the generated body: the AI writer
            // replaces the whole document, the one case where reaching past
            // TipTap's own state is right.
            markDirty();
            setSeededHtml(generated + quoted);
            setDraft((prev) => ({ ...prev, body: generated + quoted }));
            setEditorSeed((n) => n + 1);
          }}
        />
      )}
      <ConfirmModal
        isOpen={!!bccWarning}
        onClose={() => setBccWarning(null)}
        onConfirm={() => {
          const sendAt = bccWarning?.sendAt;
          setBccWarning(null);
          void handleSend(sendAt);
        }}
        icon={<AtSign size={18} />}
        title="You mentioned someone on Bcc"
        body={`${bccWarning?.people.join(', ') ?? ''} ${
          (bccWarning?.people.length ?? 0) === 1 ? 'is' : 'are'
        } on Bcc but mentioned in the message, so everyone who receives it will see they were included.`}
        confirmLabel="Send anyway"
      />
      <ConfirmModal
        isOpen={confirmDiscard}
        onClose={() => setConfirmDiscard(false)}
        onConfirm={discard}
        icon={<Trash2 size={18} />}
        tone="danger"
        title="Discard this message"
        body="What you have written here will be thrown away, along with any saved draft of it."
        confirmLabel="Discard"
      />
    </>
  );

  // ONE tree for every shape. The fullscreen, windowed and hidden containers
  // differ only in classes and inline style, never in nesting: a different
  // nesting would make React remount the form -- and the editor inside it --
  // on every switch between them, throwing away whatever was being typed.
  // Minimized is `hidden` here (the dock draws the tab), not unmounted.
  return (
    <div
      ref={rootRef}
      data-shortcuts="off"
      // The dock finds the editor through this to hand focus back on restore.
      data-compose-id={model.id}
      role="dialog"
      aria-label={title}
      onFocusCapture={onActivate}
      onPointerDownCapture={onActivate}
      // Files dragged in from the desktop attach (compose/attachments.tsx).
      {...dropProps}
      style={
        fullscreen
          ? visible
            ? // Longhands beat inset-0's top and bottom.
              { top: visible.top, height: visible.height, bottom: 'auto' }
            : undefined
          : { right, width, zIndex }
      }
      className={
        hidden
          ? 'hidden'
          : fullscreen
            ? 'fixed inset-0 z-[200] flex animate-fade-in flex-col bg-card'
            : 'fixed bottom-0 flex max-h-[82dvh] animate-rise flex-col overflow-hidden rounded-t-2xl bg-card shadow-window transition-[right] duration-200 ease-out'
      }
    >
      {titleBar}
      <div className={`flex min-h-0 flex-1 flex-col ${fullscreen ? 'mx-auto w-full max-w-[860px] overflow-hidden sm:px-6' : ''}`}>
        {form}
      </div>
      {dialogs}
      {dragging && <DropOverlay />}
    </div>
  );
}
