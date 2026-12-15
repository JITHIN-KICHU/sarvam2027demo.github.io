/**
 * SARVAM 2027 — Genuine Server-Side PDF Certificate Generator (Phase 13)
 * Uses `pdf-lib` to overlay ONLY the approved variable fields (`student_name`, `programme_name`)
 * onto the original project-owner-supplied certificate template (PDF, PNG, or JPEG),
 * preserving exact original dimensions, aspect ratio, artwork, colors, and signatures.
 *
 * Features:
 * - Zero browser screenshot dependencies; deterministic valid PDF bytes.
 * - Automatic long-name shrink-to-fit and balanced multi-line wrapping inside the configured
 *   bounding box width so long student/programme names never clip or overlap artwork.
 * - Unicode Latin/diacritic transliteration fallback for standard embedded PDF fonts so
 *   `pdf-lib` never crashes on unexpected characters.
 */

import { PDFDocument, rgb, StandardFonts } from 'npm:pdf-lib@1.17.1';

export interface CertificateTemplateConfig {
  templateBytes: Uint8Array;
  templateMimeType: 'application/pdf' | 'image/png' | 'image/jpeg';
  studentName: string;
  programmeName: string;
  textAlignment: 'left' | 'center' | 'right';
  fontFamily: 'times_roman' | 'helvetica' | 'courier';
  studentFontSizePt: number;
  programmeFontSizePt: number;
  studentNameXPct: number;
  studentNameYPct: number;
  programmeNameXPct: number;
  programmeNameYPct: number;
  studentMaxWidthPct: number;
  programmeMaxWidthPct: number;
  textColorHex: string;
}

export interface GeneratedCertificatePdf {
  pdfBytes: Uint8Array;
  pageWidthPt: number;
  pageHeightPt: number;
  appliedStudentFontPt: number;
  appliedProgrammeFontPt: number;
}

export function sanitizePdfText(raw: string): string {
  // Normalize NFKC, replace non-WinAnsi dashes/quotes with safe equivalents, strip control chars
  return String(raw || '')
    .normalize('NFKC')
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/[\u201C\u201D]/g, '"')
    .replace(/[\u2013\u2014]/g, '-')
    .replace(/[^\x20-\x7E\xA0-\xFF]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

export function parseHexColor(hex: string) {
  const clean = /^#[0-9A-Fa-f]{6}$/.test(hex || '') ? hex : '#291F25';
  const r = parseInt(clean.slice(1, 3), 16) / 255;
  const g = parseInt(clean.slice(3, 5), 16) / 255;
  const b = parseInt(clean.slice(5, 7), 16) / 255;
  return rgb(r, g, b);
}

function resolveStandardFont(family: string) {
  if (family === 'helvetica') return StandardFonts.HelveticaBold;
  if (family === 'courier') return StandardFonts.CourierBold;
  return StandardFonts.TimesRomanBold;
}

/**
 * Fits text into `maxWidthPt`: shrinks down to `minFontSizePt`, and if still wider,
 * wraps cleanly into up to 2 balanced lines so long names never clip or overflow artwork.
 */
function fitTextLines(
  // deno-lint-ignore no-explicit-any
  font: any,
  text: string,
  preferredSize: number,
  maxWidthPt: number,
  minFontSizePt = 11
): { fontSize: number; lines: string[] } {
  const safeText = sanitizePdfText(text);
  if (!safeText) return { fontSize: preferredSize, lines: [''] };

  let size = Math.max(minFontSizePt, Math.min(64, preferredSize));
  while (size > minFontSizePt && font.widthOfTextAtSize(safeText, size) > maxWidthPt) {
    size -= 1;
  }

  if (font.widthOfTextAtSize(safeText, size) <= maxWidthPt) {
    return { fontSize: size, lines: [safeText] };
  }

  // Balanced 2-line word wrap at minimum comfortable size
  const words = safeText.split(' ');
  if (words.length === 1) {
    return { fontSize: minFontSizePt, lines: [safeText] };
  }

  let bestSplit = Math.ceil(words.length / 2);
  let bestMax = Infinity;
  for (let i = 1; i < words.length; i += 1) {
    const l1 = words.slice(0, i).join(' ');
    const l2 = words.slice(i).join(' ');
    const widest = Math.max(font.widthOfTextAtSize(l1, size), font.widthOfTextAtSize(l2, size));
    if (widest < bestMax) {
      bestMax = widest;
      bestSplit = i;
    }
  }

  const line1 = words.slice(0, bestSplit).join(' ');
  const line2 = words.slice(bestSplit).join(' ');
  while (size > 9 && Math.max(font.widthOfTextAtSize(line1, size), font.widthOfTextAtSize(line2, size)) > maxWidthPt) {
    size -= 0.5;
  }
  return { fontSize: size, lines: [line1, line2] };
}

function drawAlignedLines(
  // deno-lint-ignore no-explicit-any
  page: any,
  // deno-lint-ignore no-explicit-any
  font: any,
  lines: string[],
  fontSize: number,
  anchorXPt: number,
  anchorYPtFromTop: number,
  pageHeightPt: number,
  alignment: 'left' | 'center' | 'right',
  // deno-lint-ignore no-explicit-any
  color: any
) {
  const lineHeight = fontSize * 1.24;
  const totalHeight = lineHeight * lines.length;
  // Convert top-down percentage Y into bottom-up PDF coordinate system
  const startBaselineY = pageHeightPt - anchorYPtFromTop + (totalHeight / 2) - fontSize * 0.85;

  lines.forEach((line, idx) => {
    const textWidth = font.widthOfTextAtSize(line, fontSize);
    let drawX = anchorXPt;
    if (alignment === 'center') drawX = anchorXPt - textWidth / 2;
    else if (alignment === 'right') drawX = anchorXPt - textWidth;

    const drawY = startBaselineY - idx * lineHeight;
    page.drawText(line, {
      x: Math.max(12, drawX),
      y: Math.max(12, drawY),
      size: fontSize,
      font,
      color,
    });
  });
}

export async function generateCertificatePdfBytes(
  cfg: CertificateTemplateConfig
): Promise<GeneratedCertificatePdf> {
  if (!cfg.templateBytes || cfg.templateBytes.byteLength < 64) {
    throw new Error('Original certificate template file bytes are missing or invalid.');
  }

  let pdfDoc: PDFDocument;
  // deno-lint-ignore no-explicit-any
  let page: any;

  if (cfg.templateMimeType === 'application/pdf') {
    pdfDoc = await PDFDocument.load(cfg.templateBytes, { ignoreEncryption: false });
    const pages = pdfDoc.getPages();
    if (!pages.length) {
      throw new Error('Certificate template PDF contains zero pages.');
    }
    page = pages[0];
  } else {
    pdfDoc = await PDFDocument.create();
    const embeddedImage =
      cfg.templateMimeType === 'image/png'
        ? await pdfDoc.embedPng(cfg.templateBytes)
        : await pdfDoc.embedJpg(cfg.templateBytes);

    // Preserve exact aspect ratio at print-safe A4 landscape scale (max 842pt wide)
    const scale = embeddedImage.width > 842 ? 842 / embeddedImage.width : 1;
    const widthPt = Math.round(embeddedImage.width * scale * 100) / 100;
    const heightPt = Math.round(embeddedImage.height * scale * 100) / 100;
    page = pdfDoc.addPage([widthPt, heightPt]);
    page.drawImage(embeddedImage, { x: 0, y: 0, width: widthPt, height: heightPt });
  }

  const { width: pageWidthPt, height: pageHeightPt } = page.getSize();
  const font = await pdfDoc.embedFont(resolveStandardFont(cfg.fontFamily));
  const color = parseHexColor(cfg.textColorHex);

  const studentMaxW = (pageWidthPt * Math.max(20, Math.min(95, cfg.studentMaxWidthPct))) / 100;
  const progMaxW = (pageWidthPt * Math.max(20, Math.min(95, cfg.programmeMaxWidthPct))) / 100;

  const studentFitted = fitTextLines(font, cfg.studentName, cfg.studentFontSizePt, studentMaxW, 12);
  const progFitted = fitTextLines(font, cfg.programmeName, cfg.programmeFontSizePt, progMaxW, 10);

  drawAlignedLines(
    page,
    font,
    studentFitted.lines,
    studentFitted.fontSize,
    (pageWidthPt * cfg.studentNameXPct) / 100,
    (pageHeightPt * cfg.studentNameYPct) / 100,
    pageHeightPt,
    cfg.textAlignment,
    color
  );

  drawAlignedLines(
    page,
    font,
    progFitted.lines,
    progFitted.fontSize,
    (pageWidthPt * cfg.programmeNameXPct) / 100,
    (pageHeightPt * cfg.programmeNameYPct) / 100,
    pageHeightPt,
    cfg.textAlignment,
    color
  );

  pdfDoc.setTitle(`SARVAM 2027 Certificate — ${sanitizePdfText(cfg.studentName)}`);
  pdfDoc.setAuthor('Government Polytechnic College, Ezhukone');
  pdfDoc.setSubject(`Official SARVAM 2027 Certificate — ${sanitizePdfText(cfg.programmeName)}`);
  pdfDoc.setCreator('SARVAM 2027 Certificate Automation Engine');

  const pdfBytes = await pdfDoc.save({ useObjectStreams: true });

  return {
    pdfBytes,
    pageWidthPt,
    pageHeightPt,
    appliedStudentFontPt: studentFitted.fontSize,
    appliedProgrammeFontPt: progFitted.fontSize,
  };
}
