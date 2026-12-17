import { Download, Paperclip } from 'lucide-react';
import { formatBytes } from '@/components/webmail/compose/attachments';
import type { WebmailAttachment } from '../types';

/**
 * An attachment chip.
 *
 * Clicking the name opens the file in the viewer over the page, as Gmail and
 * Zoho do (components/webmail/files/FilePreview.tsx says how each type is
 * drawn without running what it contains). The small arrow at the end always
 * downloads straight away.
 */
export default function AttachmentChip({
  attachment,
  href,
  onView,
}: {
  attachment: WebmailAttachment;
  href: string;
  /** Opens the file in the viewer over the page. */
  onView: () => void;
}) {
  return (
    <span className="inline-flex max-w-xs items-stretch overflow-hidden rounded-lg border border-border bg-card text-[12.5px]">
      <button
        type="button"
        onClick={onView}
        title={`View ${attachment.name}`}
        className="flex min-w-0 items-center gap-2 px-3 py-2 text-left hover:bg-muted"
      >
        <Paperclip size={14} className="shrink-0 text-muted-foreground" />
        <span className="truncate font-medium">{attachment.name}</span>
        <span className="shrink-0 text-xs text-muted-foreground">{formatBytes(attachment.size)}</span>
      </button>
      <a
        href={href}
        download={attachment.name}
        title={`Download ${attachment.name}`}
        aria-label={`Download ${attachment.name}`}
        className="flex shrink-0 items-center border-l border-border px-2 text-muted-foreground hover:bg-muted hover:text-foreground"
      >
        <Download size={13} />
      </a>
    </span>
  );
}
