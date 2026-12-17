// A PDF made of pictures: one JPEG per A4 page. That is all the email download
// needs, so it is written here rather than pulled in as a PDF library.
// No imports: scripts/check-image-pdf.mjs runs this file under plain Node.

export const A4 = { width: 595.28, height: 841.89 };
/** White space around each page, in points. */
export const MARGIN = 20;

/**
 * Where to cut a tall picture into pages. A cut that would slice a line of text
 * or an image (`boxes`, as [top, bottom]) moves up to sit above it -- but never
 * by more than half a page: something taller than that is cut through instead.
 */
export function pageBreaks(height: number, pageHeight: number, boxes: [number, number][]): number[] {
  const cuts = [0];
  let start = 0;
  while (height - start > pageHeight) {
    const earliest = start + pageHeight / 2;
    let cut = start + pageHeight;
    let hit: [number, number] | undefined;
    // Again after moving: the new line may slice something in another column.
    while ((hit = boxes.find(([top, bottom]) => top < cut && bottom > cut && top > earliest))) {
      cut = Math.floor(hit[0]);
    }
    cuts.push(cut);
    start = cut;
  }
  cuts.push(height);
  return cuts;
}

export type PdfPage = { jpeg: Uint8Array<ArrayBuffer>; width: number; height: number };

/** Each picture fills its page's width, from the top. */
export function buildImagePdf(pages: PdfPage[]): Blob {
  const encoder = new TextEncoder();
  const chunks: Uint8Array<ArrayBuffer>[] = [];
  const offsets: number[] = [];
  let length = 0;
  const write = (part: string | Uint8Array<ArrayBuffer>) => {
    const bytes = typeof part === 'string' ? encoder.encode(part) : part;
    chunks.push(bytes);
    length += bytes.length;
  };
  const object = (id: number, dictionary: string, stream?: Uint8Array<ArrayBuffer>) => {
    offsets[id] = length;
    write(`${id} 0 obj\n${dictionary}`);
    if (stream) {
      write('\nstream\n');
      write(stream);
      write('\nendstream');
    }
    write('\nendobj\n');
  };

  // Objects 1 and 2 are the catalogue and page list; then three per page.
  write('%PDF-1.4\n');
  object(1, '<< /Type /Catalog /Pages 2 0 R >>');
  object(2, `<< /Type /Pages /Count ${pages.length} /Kids [${pages.map((_, i) => `${3 + i * 3} 0 R`).join(' ')}] >>`);
  pages.forEach((page, i) => {
    const id = 3 + i * 3;
    const width = A4.width - 2 * MARGIN;
    const height = (page.height * width) / page.width;
    // PDF measures from the bottom of the page.
    const draw = encoder.encode(`q ${width} 0 0 ${height} ${MARGIN} ${A4.height - MARGIN - height} cm /Im0 Do Q`);
    object(
      id,
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${A4.width} ${A4.height}]` +
        ` /Resources << /XObject << /Im0 ${id + 2} 0 R >> >> /Contents ${id + 1} 0 R >>`,
    );
    object(id + 1, `<< /Length ${draw.length} >>`, draw);
    object(
      id + 2,
      `<< /Type /XObject /Subtype /Image /Width ${page.width} /Height ${page.height}` +
        ` /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${page.jpeg.length} >>`,
      page.jpeg,
    );
  });

  const count = 3 + pages.length * 3;
  const xref = length;
  write(`xref\n0 ${count}\n0000000000 65535 f \n`);
  for (let id = 1; id < count; id++) write(`${String(offsets[id]).padStart(10, '0')} 00000 n \n`);
  write(`trailer\n<< /Size ${count} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`);

  return new Blob(chunks, { type: 'application/pdf' });
}
