// Maps the mail server's wire shape (snake_case JSON) onto the view models
// the components consume (components/webmail/types.ts).
//
// One boundary, in one file: the components never see wire field names, and
// the API never has to match a UI shape. Fields the backend has not started
// sending yet degrade to empty rather than to a fabricated placeholder --
// an absent preview renders as no preview, never as invented text.

import type {
  DeliveryStatus,
  SpamReason,
  SpamVerdict,
  WebmailAttachment,
  WebmailContact,
  WebmailDelivery,
  WebmailEngagement,
  WebmailFolder,
  WebmailSettings,
  WebmailListItem,
  WebmailMessage,
  WebmailParticipant,
} from '@/components/webmail/types';
import type { FileLinkRef } from '@/components/webmail/compose/fileLinks';
import type { ApiFileLink } from './client';

export interface ApiParticipant {
  name: string | null;
  email: string;
}

export interface ApiMessageSummary {
  id: string;
  folder: string;
  subject: string;
  from: ApiParticipant[];
  to: ApiParticipant[];
  cc?: ApiParticipant[];
  bcc?: ApiParticipant[];
  reply_to?: ApiParticipant[];
  received_at: string | null;
  size: number;
  has_attachment: boolean;
  /** Set at delivery when this mailbox was @mentioned. */
  mentioned?: boolean;
  is_read: boolean;
  is_starred: boolean;
  is_answered?: boolean;
  is_draft?: boolean;
  /** Labels (IMAP keywords) on the message, as lowercase slugs. */
  keywords?: string[];
  preview?: string | null;
  thread_id?: string | null;
  message_id?: string | null;
  in_reply_to?: string | null;
  references?: string | null;
}

export interface ApiAttachment {
  index: number;
  name: string;
  type: string;
  size: number;
  is_inline: boolean;
  content_id: string | null;
}

export interface ApiMessageDetail extends ApiMessageSummary {
  body_text: string | null;
  body_html: string | null;
  message_id: string | null;
  references: string | null;
  attachments?: ApiAttachment[];
  /** {uid, method} when the email carries a meeting invitation; null or absent otherwise. */
  calendar?: { uid: string; method: string | null } | null;
  /**
   * Provenance, read off the header block (message_provenance on the mail
   * server). Every key is present and null when the header is absent.
   */
  mailed_by?: string | null;
  signed_by?: string | null;
  /** "tls" or "none" for the last hop, null when unknowable. */
  security?: string | null;
  list_unsubscribe?: { mailto: string | null; url: string | null; one_click: boolean } | null;
  authentication?: { spf: string | null; dkim: string | null; dmarc: string | null } | null;
  /** On a draft that names files sent as download links: those files, as they are now. */
  file_links?: ApiFileLink[];
}

export interface ApiContact {
  name: string | null;
  email: string;
  count: number;
}

export interface ApiSettings {
  email_address: string;
  name: string | null;
  signature_html: string;
  signature_on_reply: boolean;
  display_density: 'comfortable' | 'compact';
  undo_send_enabled: boolean;
  undo_send_seconds: number;
  /** Sent only by a server that offers per-mailbox tracking (and has it switched on). */
  track_opens?: boolean;
  track_clicks?: boolean;
  storage: { used_mb: number; quota_mb: number; percentage: number | null };
  support_session?: { access_id: string; ends_at: string } | null;
}

export interface ApiFolder {
  id: string;
  name: string;
  role: string | null;
  total: number;
  unread: number;
  /**
   * IMAP's own change tokens. uid_next moving means mail arrived;
   * uid_validity moving means anything cached about this folder is stale.
   * Polling these is the webmail's delta sync (PRD P4).
   */
  uid_next: number;
  uid_validity: number;
}

function participants(list: ApiParticipant[] | undefined | null): WebmailParticipant[] {
  return (list ?? []).filter((p) => !!p?.email);
}

function displayName(p: WebmailParticipant | undefined): string {
  if (!p) return 'Unknown sender';
  return p.name || p.email || 'Unknown sender';
}

export function escapeHtml(text: string): string {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

/** Plain-text bodies have to become HTML for the reading pane's iframe. */
export function textToSafeHtml(text: string): string {
  return `<p>${escapeHtml(text).replace(/\n/g, '<br/>')}</p>`;
}

/** What a message with no Subject header shows as. A reply must not send it on (composeQuoting). */
export const NO_SUBJECT = '(no subject)';

export function toListItem(m: ApiMessageSummary): WebmailListItem {
  const from = participants(m.from);
  return {
    id: m.id,
    threadId: m.thread_id ?? null,
    from: displayName(from[0]),
    fromEmail: from[0]?.email ?? '',
    to: participants(m.to),
    cc: participants(m.cc),
    subject: m.subject || NO_SUBJECT,
    preview: (m.preview ?? '').trim(),
    isRead: m.is_read,
    isStarred: m.is_starred,
    isAnswered: m.is_answered ?? false,
    isDraft: m.is_draft ?? false,
    labels: Array.isArray(m.keywords) ? m.keywords : [],
    hasAttachment: m.has_attachment,
    mentioned: m.mentioned === true,
    timestamp: m.received_at ? new Date(m.received_at) : new Date(),
    // The real header date, kept separate from `timestamp` because the two
    // answer different questions: `timestamp` is "what do I print", and falls
    // back to now so every row has something to show; this one is "when was
    // this actually sent", and says null rather than guessing.
    //
    // Sorting needs the second. Sorting on `timestamp` would read an undated
    // message as having arrived this instant and float it to the top of a
    // newest-first list as the latest word in the conversation -- on the
    // strength of a missing header. The mobile client has always kept this
    // distinction (message_detail_state.dart); webmail threw it away here.
    receivedAt: m.received_at ? new Date(m.received_at) : null,
    folder: m.folder,
  };
}

/** A file sent as a download link, as a compose window carries it. */
export function toFileLinkRef(link: ApiFileLink): FileLinkRef {
  return {
    id: link.id,
    name: link.name,
    size: link.size,
    status: link.status,
    url: link.url,
    sentAt: link.sent_at,
    expiresAt: link.expires_at,
  };
}

export function toMessage(m: ApiMessageDetail): WebmailMessage {
  const body =
    m.body_html || (m.body_text ? textToSafeHtml(m.body_text) : '<p><em>(no content)</em></p>');

  return {
    ...toListItem(m),
    body,
    bodyIsHtml: !!m.body_html,
    replyTo: participants(m.reply_to),
    bcc: participants(m.bcc),
    messageIdHeader: m.message_id ?? null,
    inReplyTo: m.in_reply_to ?? null,
    references: m.references ?? null,
    attachments: (m.attachments ?? []).map(toAttachment),
    calendar: m.calendar?.uid ? { uid: m.calendar.uid, method: m.calendar.method ?? null } : null,
    fileLinks: Array.isArray(m.file_links) ? m.file_links.map(toFileLinkRef) : undefined,
    provenance: {
      mailedBy: m.mailed_by ?? null,
      signedBy: m.signed_by ?? null,
      security: m.security ?? null,
      listUnsubscribe: m.list_unsubscribe ?? null,
      authentication: {
        spf: m.authentication?.spf ?? null,
        dkim: m.authentication?.dkim ?? null,
        dmarc: m.authentication?.dmarc ?? null,
      },
    },
  };
}

export function toAttachment(a: ApiAttachment): WebmailAttachment {
  return {
    index: a.index,
    name: a.name,
    type: a.type,
    size: a.size,
    contentId: a.content_id ?? null,
    isInline: a.is_inline,
  };
}

/**
 * The attachments worth listing as files. An inline image the message actually
 * shows (a signature logo, a pasted screenshot) is already on screen. Anything
 * else marked inline is still a file: Apple Mail marks some PDFs that way, and
 * a photo can carry a content id that nothing in the text refers to.
 */
export function listedAttachments({
  attachments,
  body,
  bodyIsHtml,
}: Pick<WebmailMessage, 'attachments' | 'body' | 'bodyIsHtml'>): WebmailAttachment[] {
  const html = bodyIsHtml ? body.toLowerCase() : '';
  return attachments.filter((a) => {
    const cid = a.contentId?.replace(/^<|>$/g, '').toLowerCase();
    return !(a.isInline && cid && a.type.startsWith('image/') && html.includes(`cid:${cid}`));
  });
}

export function toContact(c: ApiContact): WebmailContact {
  return { name: c.name ?? null, email: c.email };
}

export function toSettings(s: ApiSettings): WebmailSettings {
  return {
    emailAddress: s.email_address,
    name: s.name ?? null,
    signatureHtml: s.signature_html ?? '',
    signatureOnReply: s.signature_on_reply ?? true,
    displayDensity: s.display_density ?? 'comfortable',
    // Off unless the holder turned it on -- the delay is paid on every send.
    undoSendEnabled: s.undo_send_enabled ?? false,
    undoSendSeconds: s.undo_send_seconds ?? 5,
    // Left out entirely (not false) when the server does not send them: that
    // is how the settings page knows not to offer switches nothing would honour.
    ...(typeof s.track_opens === 'boolean'
      ? { trackOpens: s.track_opens, trackClicks: s.track_clicks === true }
      : {}),
    storage: {
      usedMb: s.storage?.used_mb ?? 0,
      quotaMb: s.storage?.quota_mb ?? 0,
      percentage: s.storage?.percentage ?? null,
    },
    supportSession: s.support_session ? { endsAt: s.support_session.ends_at } : null,
  };
}

/** `GET /mailbox/messages/{id}/delivery`. Every field optional: a field this build does not know is ignored. */
export interface ApiDelivery {
  tracked?: { opens?: boolean; clicks?: boolean } | null;
  /** True from 2026-12-01: an email to several people went one copy per person. */
  per_person?: boolean;
  recipients?: { email?: string; status?: string }[] | null;
  /** How many recipients the message had; more than `recipients` when the list was cut. */
  recipients_total?: number;
  opens?: ApiEngagement | null;
  clicks?: (ApiEngagement & { links?: string[] | null }) | null;
  spam?: {
    score?: number;
    verdict?: string;
    reasons?: { rule?: string; kind?: string; plain?: string; fix?: string }[] | null;
  } | null;
}

interface ApiEngagement {
  count?: number;
  first_at?: string | null;
  last_at?: string | null;
}

const DELIVERY_STATUSES: readonly DeliveryStatus[] = [
  'bounced',
  'rejected',
  'complained',
  'clicked',
  'opened',
  'delivered',
  'deferred',
  'pending',
];
const SPAM_VERDICTS: readonly SpamVerdict[] = ['good', 'fair', 'poor'];
const SPAM_KINDS: readonly SpamReason['kind'][] = ['content', 'setup', 'sender'];

function toDate(value: string | null | undefined): Date | null {
  if (!value) return null;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
}

function toEngagement(e: ApiEngagement | null | undefined): WebmailEngagement | null {
  if (!e || typeof e.count !== 'number' || e.count < 1) return null;
  return { count: e.count, firstAt: toDate(e.first_at), lastAt: toDate(e.last_at) };
}

export function toDelivery(d: ApiDelivery): WebmailDelivery {
  const clicks = toEngagement(d.clicks);
  const score = d.spam?.score;
  const verdict = SPAM_VERDICTS.find((v) => v === d.spam?.verdict);
  const recipients = (d.recipients ?? [])
    .filter((r) => typeof r.email === 'string' && r.email !== '')
    .map((r) => ({
      email: r.email as string,
      // An unknown word from a newer server reads as "pending", never as a made-up state.
      status: DELIVERY_STATUSES.find((s) => s === r.status) ?? 'pending',
    }));

  return {
    trackedOpens: d.tracked?.opens === true,
    trackedClicks: d.tracked?.clicks === true,
    perPerson: d.per_person === true,
    recipients,
    recipientsTotal:
      typeof d.recipients_total === 'number' && d.recipients_total > recipients.length
        ? d.recipients_total
        : recipients.length,
    opens: toEngagement(d.opens),
    clicks: clicks ? { ...clicks, links: (d.clicks?.links ?? []).filter((l) => typeof l === 'string') } : null,
    // No score, or a verdict we cannot place: show no spam line at all.
    spam:
      typeof score === 'number' && Number.isFinite(score) && verdict
        ? {
            score,
            verdict,
            reasons: (d.spam?.reasons ?? [])
              .filter((r) => typeof r.plain === 'string' && r.plain !== '')
              .map((r) => ({
                rule: r.rule ?? '',
                kind: SPAM_KINDS.find((k) => k === r.kind) ?? 'content',
                plain: r.plain as string,
                fix: r.fix ?? '',
              })),
          }
        : null,
  };
}

export function toFolder(f: ApiFolder): WebmailFolder {
  return {
    id: f.id,
    name: f.name,
    role: f.role ?? null,
    totalEmails: f.total ?? 0,
    unreadEmails: f.unread ?? 0,
    uidNext: f.uid_next ?? 0,
    uidValidity: f.uid_validity ?? 0,
  };
}

/**
 * A single string summarising every folder's change tokens. Two of these
 * being equal means nothing has arrived, moved or been deleted anywhere in
 * the mailbox since the last poll -- which is the whole delta check (P4),
 * for the cost of one request that transfers no messages.
 */
export function foldersFingerprint(folders: WebmailFolder[]): string {
  return folders
    .map((f) => `${f.name}:${f.uidNext}:${f.uidValidity}:${f.totalEmails}:${f.unreadEmails}`)
    .sort()
    .join('|');
}

/**
 * Until the folders endpoint answers (first paint, or a deployment whose mail
 * server predates it), the sidebar still needs something to render. These are
 * the six folders Dovecot provisions for every mailbox in this stack, with no
 * counts claimed -- a real fallback, not invented data.
 */
export const FALLBACK_FOLDERS: WebmailFolder[] = (
  [
    ['INBOX', 'inbox'],
    ['Drafts', 'drafts'],
    ['Sent', 'sent'],
    ['Archive', 'archive'],
    ['Junk', 'junk'],
    ['Trash', 'trash'],
  ] as const
).map(([name, role]) => ({
  id: name,
  name,
  role,
  totalEmails: 0,
  unreadEmails: 0,
  uidNext: 0,
  uidValidity: 0,
}));
