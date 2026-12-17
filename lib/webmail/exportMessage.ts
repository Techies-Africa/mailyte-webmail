// Download one email as it looks: a PNG, or a PDF made of page-sized pictures
// (so its text cannot be selected and its links do not work -- the price of a
// file that downloads in one click).
//
// The message is drawn a second time, off screen, rather than photographing the
// reading pane: the export is always light, shows the quoted history, and is not
// shrunk to the pane's width. It goes through the same sanitiser, under the same
// remote-image choice, into the same kind of script-less frame.

import type { WebmailMessage, WebmailParticipant } from '@/components/webmail/types';
import { escapeHtml, listedAttachments } from './adapters';
import { attachmentUrl } from './client';
import { formatDateTime, formatFileDate } from './dates';
import { A4, MARGIN, buildImagePdf, pageBreaks, type PdfPage } from './imagePdf';
import { sanitizeEmailHtml } from './sanitize';
import { frameStackFor, typographyFromRoot } from './typography';

export type ExportFormat = 'pdf' | 'png';

const WIDTH = 760;
/** A wider email is drawn at its own width, so nothing is cut off; this only stops a runaway one. */
const MAX_WIDTH = 4000;
/** iOS Safari hands back a blank canvas past about this many pixels... */
const MAX_PIXELS = 16_000_000;
/** ...and no browser draws a side much longer than this. */
const MAX_SIDE = 32_000;
/** The exported page is a document of its own, so it cannot read the app's colour tokens. */
const INK = '#111827';
const MUTED = '#6b7280';
const LINE = '#e5e7eb';

function address({ name, email }: WebmailParticipant): string {
  return name && name !== email ? `${name} <${email}>` : email;
}

/**
 * The parts of the exported page, top to bottom: who sent it, the message, its
 * files. Each is a document of its own, so nothing in a sender's stylesheet can
 * restyle, cover or add to the lines that say who the message is from.
 */
function exportDocuments(message: WebmailMessage, allowRemoteImages: boolean): string[] {
  const { html } = sanitizeEmailHtml(message.body, {
    attachments: message.attachments,
    attachmentHref: (index) => attachmentUrl(message.id, index),
    allowRemoteImages,
  });
  const font = frameStackFor(typographyFromRoot().font);
  const page = (css: string, body: string) =>
    `<!doctype html><meta charset="utf-8"><style>
  body { margin: 0 !important; }
  html { margin: 0; }
  html, body { background: #fff; color: ${INK}; font-family: ${font}; }
  * { overflow-wrap: anywhere !important; word-break: break-word !important; }
  ${css}
</style><body data-clarity-mask="True">${body}</body>`;

  const ours = (body: string) =>
    page(
      `section { padding: 20px 24px; font-size: 13px; line-height: 1.6; }
  header { border-bottom: 1px solid ${LINE}; }
  footer { border-top: 1px solid ${LINE}; }
  h1 { margin: 0 0 8px; font-size: 19px; }
  b { font-weight: 600; color: ${MUTED}; }`,
      body,
    );
  const row = (label: string, value: string) => (value ? `<div><b>${label}</b> ${escapeHtml(value)}</div>` : '');
  const files = listedAttachments(message);

  return [
    ours(
      `<header><section><h1>${escapeHtml(message.subject)}</h1>` +
        row('From', address({ name: message.from, email: message.fromEmail })) +
        row('To', message.to.map(address).join(', ')) +
        row('Cc', message.cc.map(address).join(', ')) +
        row('Date', message.receivedAt ? formatDateTime(message.receivedAt) : '') +
        '</section></header>',
    ),
    // The reader's own rules for mail (WebmailBodyFrame), less those that only suit a screen.
    page(
      `html, body { height: auto !important; min-height: 0 !important; }
  pre { white-space: pre-wrap !important; }
  blockquote { margin-left: 0.8ex !important; margin-right: 0 !important; padding-left: 1ex !important; }
  img, table { max-width: 100% !important; height: auto !important; }
  img[data-blocked] { min-width: 12px; min-height: 12px; border: 1px dashed ${MUTED}; }
  mailyte-message { display: flow-root; padding: 20px 24px; }`,
      `<mailyte-message>${html}</mailyte-message>`,
    ),
    ...(files.length
      ? [ours(`<footer><section>${row('Attachments', files.map((a) => a.name).join(', '))}</section></footer>`)]
      : []),
  ];
}

/** Every line of text and every image, as [top, bottom] from the top of the page. */
function contentBoxes(doc: Document): [number, number][] {
  const origin = doc.body.getBoundingClientRect().top;
  const rects: DOMRect[] = [];
  const range = doc.createRange();
  const texts = doc.createTreeWalker(doc.body, NodeFilter.SHOW_TEXT);
  for (let node = texts.nextNode(); node; node = texts.nextNode()) {
    if (!node.textContent?.trim()) continue;
    range.selectNodeContents(node);
    rects.push(...Array.from(range.getClientRects()));
  }
  for (const img of Array.from(doc.images)) rects.push(img.getBoundingClientRect());
  return rects.map((r) => [r.top - origin, r.bottom - origin]);
}

/** Put a document in an off-screen frame and wait for it, images included. */
async function mount(srcdoc: string): Promise<HTMLIFrameElement> {
  const frame = document.createElement('iframe');
  // No allow-scripts, as in the reader: nothing in a message ever runs.
  frame.setAttribute('sandbox', 'allow-same-origin');
  frame.setAttribute('aria-hidden', 'true');
  frame.setAttribute('data-clarity-mask', 'True');
  frame.setAttribute('data-export-frame', '');
  frame.referrerPolicy = 'no-referrer';
  frame.tabIndex = -1;
  frame.style.cssText = `position:fixed;left:-20000px;top:0;width:${WIDTH}px;height:600px;border:0`;
  // A stuck image must not hold the download forever.
  await new Promise<void>((resolve) => {
    frame.onload = () => resolve();
    window.setTimeout(resolve, 15_000);
    frame.srcdoc = srcdoc;
    document.body.appendChild(frame);
  });
  return frame;
}

/** Draw the message off screen and return the picture, with what must not be cut through. */
async function drawMessage(message: WebmailMessage, allowRemoteImages: boolean) {
  const { domToCanvas } = await import('modern-screenshot');
  const frames = await Promise.all(exportDocuments(message, allowRemoteImages).map(mount));
  try {
    const docs = frames.map((frame) => {
      if (!frame.contentDocument?.body) throw new Error('The message could not be drawn');
      return frame.contentDocument;
    });
    const width = Math.min(MAX_WIDTH, Math.max(WIDTH, ...docs.map((doc) => doc.documentElement.scrollWidth)));
    for (const frame of frames) frame.style.width = `${width}px`;
    const heights = docs.map((doc) => Math.max(1, Math.ceil(doc.body.getBoundingClientRect().height)));
    const total = heights.reduce((sum, h) => sum + h, 0);
    // ponytail: a very long email gets softer rather than being drawn in bands.
    const scale = Math.min(2, MAX_SIDE / total, Math.sqrt(MAX_PIXELS / (width * total)));

    const parts: HTMLCanvasElement[] = [];
    for (const [i, doc] of docs.entries()) {
      // margin: without it the library's copy of <body> gets the browser's own
      // 8px, which pushes everything down and cuts it off at two edges.
      const options = { width, height: heights[i], scale, style: { margin: '0' }, timeout: 15_000 };
      parts.push(await domToCanvas(doc.body, options));
    }

    // Stacked onto a canvas of our own: one that belongs to a frame never
    // answers toBlob once the frame has been removed.
    const canvas = document.createElement('canvas');
    canvas.width = parts[0].width;
    canvas.height = parts.reduce((sum, part) => sum + part.height, 0);
    const context = canvas.getContext('2d');
    if (!context) throw new Error('The picture could not be saved');
    context.fillStyle = '#fff';
    context.fillRect(0, 0, canvas.width, canvas.height);

    const boxes: [number, number][] = [];
    let top = 0;
    parts.forEach((part, i) => {
      context.drawImage(part, 0, top);
      const ratio = part.height / heights[i];
      for (const [from, to] of contentBoxes(docs[i])) boxes.push([top + from * ratio, top + to * ratio]);
      top += part.height;
    });
    return { canvas, boxes };
  } finally {
    for (const frame of frames) frame.remove();
  }
}

function toBlob(canvas: HTMLCanvasElement, type: string, quality?: number): Promise<Blob> {
  return new Promise((resolve, reject) => {
    canvas.toBlob((blob) => (blob ? resolve(blob) : reject(new Error('The picture could not be saved'))), type, quality);
  });
}

async function toPdf(canvas: HTMLCanvasElement, boxes: [number, number][]): Promise<Blob> {
  const pageHeight = Math.floor((canvas.width * (A4.height - 2 * MARGIN)) / (A4.width - 2 * MARGIN));
  const cuts = pageBreaks(canvas.height, pageHeight, boxes);
  const pages: PdfPage[] = [];
  const slice = document.createElement('canvas');
  for (let i = 1; i < cuts.length; i++) {
    slice.width = canvas.width;
    slice.height = cuts[i] - cuts[i - 1];
    const context = slice.getContext('2d');
    if (!context) throw new Error('The picture could not be saved');
    context.drawImage(canvas, 0, cuts[i - 1], slice.width, slice.height, 0, 0, slice.width, slice.height);
    const jpeg = await toBlob(slice, 'image/jpeg', 0.92);
    pages.push({ jpeg: new Uint8Array(await jpeg.arrayBuffer()), width: slice.width, height: slice.height });
  }
  return buildImagePdf(pages);
}

/** "Quarterly report - 2026-12-17.pdf", without the characters a file name cannot hold. */
function fileName(message: WebmailMessage, format: ExportFormat): string {
  const subject = message.subject.replace(/[\\/:*?"<>|\u0000-\u001f]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 100);
  const date = message.receivedAt ? ` - ${formatFileDate(message.receivedAt)}` : '';
  return `${subject || 'email'}${date}.${format}`;
}

export async function downloadMessage(
  message: WebmailMessage,
  format: ExportFormat,
  allowRemoteImages: boolean,
): Promise<void> {
  const { canvas, boxes } = await drawMessage(message, allowRemoteImages);
  const blob = format === 'pdf' ? await toPdf(canvas, boxes) : await toBlob(canvas, 'image/png');
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = fileName(message, format);
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 60_000);
}
