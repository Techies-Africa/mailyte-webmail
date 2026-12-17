/**
 * Checks the email download's page breaks and PDF writer (lib/webmail/imagePdf.ts).
 *
 * Run: npm run check:pdf
 */
import assert from 'node:assert/strict';
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';
import { A4, buildImagePdf, pageBreaks } from '../lib/webmail/imagePdf.ts';

// Nothing in the way: plain page-sized cuts, and one page when it all fits.
assert.deepEqual(pageBreaks(800, 1000, []), [0, 800]);
assert.deepEqual(pageBreaks(2500, 1000, []), [0, 1000, 2000, 2500]);
// A line across the cut moves the cut above it, and above whatever that then slices.
assert.deepEqual(pageBreaks(1500, 1000, [[990, 1010]]), [0, 990, 1500]);
assert.deepEqual(pageBreaks(1500, 1000, [[990, 1010], [970, 995]]), [0, 970, 1500]);
// An image taller than half a page is cut through rather than leaving the page mostly empty.
assert.deepEqual(pageBreaks(1500, 1000, [[100, 1400]]), [0, 1000, 1500]);

const jpeg = new Uint8Array([0xff, 0xd8, 0xff, 0xd9]);
const blob = buildImagePdf([
  { jpeg, width: 1520, height: 2000 },
  { jpeg, width: 1520, height: 300 },
]);
const bytes = Buffer.from(await blob.arrayBuffer());

// Every cross-reference offset lands on its object (readers forgive this; strict ones do not).
const text = bytes.toString('latin1');
const xref = Number(/startxref\n(\d+)/.exec(text)[1]);
assert.ok(text.startsWith('xref\n', xref));
const offsets = text.slice(xref).match(/\d{10} 00000 n /g);
assert.equal(offsets.length, 8);
offsets.forEach((line, i) => assert.ok(text.startsWith(`${i + 1} 0 obj`, Number(line.slice(0, 10))), `object ${i + 1}`));

const pdf = await getDocument({ data: new Uint8Array(bytes) }).promise;
assert.equal(pdf.numPages, 2);
const [, , width, height] = (await pdf.getPage(2)).view;
assert.deepEqual([width, height], [A4.width, A4.height]);

console.log('page breaks and PDF writer: all good');
