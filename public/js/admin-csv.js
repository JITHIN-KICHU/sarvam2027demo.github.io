/**
 * SARVAM 2027 — RFC-4180 Client-Side Student CSV Parser & Validator
 * Handles UTF-8 BOM, standard double-quoted fields, commas inside quotes,
 * escaped quotes (""), CRLF/LF/CR line endings, reordered columns by header name,
 * blank trailing lines, leading-zero PRN preservation, and malformed CSV detection.
 *
 * SECURITY BOUNDARY:
 * - Parsed rows are kept in memory ONLY (never stored in localStorage/sessionStorage).
 * - Does NOT create Supabase accounts or simulate backend import completion.
 */

import { ADMIN_DEPARTMENTS, VALID_SEMESTERS } from './admin-data.js';

export const CSV_CONFIG = Object.freeze({
  requiredHeaders: ['prn', 'full_name', 'department', 'semester', 'email'],
  maxFileSizeBytes: 5 * 1024 * 1024, // 5 MB
  maxRows: 1000, // Comfortably supports ~600 student rows from a single file
  templateFilename: 'SARVAM_2027_Student_Import_Template.csv',
});

const VALID_DEPT_CODES = new Set(ADMIN_DEPARTMENTS.map((d) => d.code));
const VALID_SEM_SET = new Set(VALID_SEMESTERS);
const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

/**
 * Generates and triggers download of a clean blank CSV template (headings only, zero sample rows).
 */
export function downloadBlankStudentCsvTemplate() {
  const headerLine = `${CSV_CONFIG.requiredHeaders.join(',')}\r\n`;
  const blob = new Blob([headerLine], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = CSV_CONFIG.templateFilename;
  document.body.appendChild(link);
  link.click();
  link.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/**
 * Parses CSV text following strict RFC-4180 quoting and line-ending rules,
 * capturing row numbers and per-row quote/syntax diagnostics.
 *
 * @param {string} rawText
 * @returns {{
 *   fatalSyntaxError: string|null,
 *   rows: Array<{ lineNumber: number, cells: string[], syntaxErrors: string[] }>
 * }}
 */
export function parseCsvWithDiagnostics(rawText) {
  const text = String(rawText || '').replace(/^\uFEFF/, ''); // Strip UTF-8 BOM
  const rows = [];
  let row = [];
  let rowSyntaxErrors = [];
  let field = '';
  let inQuotes = false;
  let afterClosingQuote = false;
  let fieldStarted = false;
  let currentLine = 1;
  let rowStartLine = 1;
  let quoteOpenLine = 1;

  function flushRow() {
    row.push(field);
    const hasNonBlank = row.some((cell) => cell.trim() !== '') || rowSyntaxErrors.length > 0;
    if (hasNonBlank) {
      rows.push({
        lineNumber: rowStartLine,
        cells: row,
        syntaxErrors: rowSyntaxErrors,
      });
    }
    row = [];
    rowSyntaxErrors = [];
    field = '';
    afterClosingQuote = false;
    fieldStarted = false;
  }

  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    const next = text[i + 1];

    if (inQuotes) {
      if (ch === '"' && next === '"') {
        field += '"';
        i += 1;
      } else if (ch === '"') {
        inQuotes = false;
        afterClosingQuote = true;
      } else {
        if (ch === '\r' && next === '\n') {
          field += '\r\n';
          currentLine += 1;
          i += 1;
        } else if (ch === '\n' || ch === '\r') {
          field += ch;
          currentLine += 1;
        } else {
          field += ch;
        }
      }
      continue;
    }

    if (ch === '"') {
      if (!fieldStarted && field.length === 0) {
        inQuotes = true;
        fieldStarted = true;
        quoteOpenLine = currentLine;
      } else {
        // Unescaped quote appearing mid-field or after closing quote
        field += ch;
        if (!rowSyntaxErrors.includes('Malformed CSV record: unescaped double quote inside field')) {
          rowSyntaxErrors.push('Malformed CSV record: unescaped double quote inside field');
        }
      }
    } else if (ch === ',') {
      row.push(field);
      field = '';
      afterClosingQuote = false;
      fieldStarted = false;
    } else if (ch === '\r' && next === '\n') {
      flushRow();
      currentLine += 1;
      rowStartLine = currentLine;
      i += 1;
    } else if (ch === '\n' || ch === '\r') {
      flushRow();
      currentLine += 1;
      rowStartLine = currentLine;
    } else {
      if (afterClosingQuote) {
        if (ch !== ' ' && ch !== '\t') {
          if (!rowSyntaxErrors.includes('Malformed CSV record: unexpected characters after closing quote')) {
            rowSyntaxErrors.push('Malformed CSV record: unexpected characters after closing quote');
          }
        }
      }
      fieldStarted = true;
      field += ch;
    }
  }

  if (inQuotes) {
    return {
      fatalSyntaxError: `Malformed CSV syntax: unclosed double-quoted field starting on line ${quoteOpenLine}.`,
      rows: [],
    };
  }

  if (field.length > 0 || row.length > 0 || rowSyntaxErrors.length > 0) {
    flushRow();
  }

  return { fatalSyntaxError: null, rows };
}

/**
 * Parses CSV text into a plain 2D string array (backward-compatible helper).
 * Throws or returns empty array on unclosed quote syntax errors.
 * @param {string} rawText
 * @returns {string[][]}
 */
export function parseCsvMatrix(rawText) {
  const parsed = parseCsvWithDiagnostics(rawText);
  if (parsed.fatalSyntaxError) return [];
  return parsed.rows.map((r) => r.cells);
}

/**
 * Normalizes semester input (e.g. "5", "S5", "s5" -> "S5").
 * @param {string} raw
 * @returns {string}
 */
export function normalizeSemester(raw) {
  const clean = String(raw || '').trim().toUpperCase();
  if (/^[1-6]$/.test(clean)) return `S${clean}`;
  return clean;
}

/**
 * Normalizes department input strictly against CHE, EE, ME only.
 * @param {string} raw
 * @returns {string}
 */
export function normalizeDepartment(raw) {
  return String(raw || '').trim().toUpperCase();
}

/**
 * Validates parsed CSV content against SARVAM 2027 student import rules.
 * Explicitly separates parse status, validation status, and database provisioning status.
 *
 * @param {string} csvText
 * @param {{ fileSizeBytes?: number }} [meta]
 */
export function validateStudentCsv(csvText, meta = {}) {
  const result = {
    fatalError: null,
    parsed: false,
    validated: false,
    provisionedInDatabase: false, // Always false until Supabase backend integration
    headers: [],
    totalRows: 0,
    validRows: [],
    invalidRows: [],
    duplicatePrnCount: 0,
    duplicateEmailCount: 0,
    malformedRowCount: 0,
    allParsedRows: [],
  };

  if (typeof meta.fileSizeBytes === 'number' && meta.fileSizeBytes > CSV_CONFIG.maxFileSizeBytes) {
    result.fatalError = `File exceeds the maximum supported size of ${Math.round(
      CSV_CONFIG.maxFileSizeBytes / (1024 * 1024)
    )} MB.`;
    return result;
  }

  const parsedDiag = parseCsvWithDiagnostics(csvText);
  if (parsedDiag.fatalSyntaxError) {
    result.fatalError = parsedDiag.fatalSyntaxError;
    return result;
  }

  if (parsedDiag.rows.length === 0) {
    result.fatalError = 'The selected CSV file is empty.';
    return result;
  }

  const headerRow = parsedDiag.rows[0];
  if (headerRow.syntaxErrors.length > 0) {
    result.fatalError = `Malformed CSV header row on line ${headerRow.lineNumber}: ${headerRow.syntaxErrors.join('; ')}.`;
    return result;
  }

  const rawHeaders = headerRow.cells.map((h) => h.trim().toLowerCase());
  result.headers = rawHeaders;

  const missingHeaders = CSV_CONFIG.requiredHeaders.filter((req) => !rawHeaders.includes(req));
  if (missingHeaders.length > 0) {
    result.fatalError = `Missing required CSV column heading(s): ${missingHeaders.join(', ')}. Required headings are: ${CSV_CONFIG.requiredHeaders.join(', ')}.`;
    return result;
  }

  const duplicateHeaders = rawHeaders.filter((h, idx) => h !== '' && rawHeaders.indexOf(h) !== idx);
  if (duplicateHeaders.length > 0) {
    result.fatalError = `Malformed CSV header row: duplicate column heading(s) detected (${Array.from(new Set(duplicateHeaders)).join(', ')}).`;
    return result;
  }

  const dataRows = parsedDiag.rows.slice(1);
  if (dataRows.length > CSV_CONFIG.maxRows) {
    result.fatalError = `CSV contains ${dataRows.length} rows, exceeding the configured single-upload limit of ${CSV_CONFIG.maxRows} rows.`;
    return result;
  }

  result.parsed = true;
  result.totalRows = dataRows.length;

  const expectedColumnCount = rawHeaders.length;
  const colIndex = Object.fromEntries(
    CSV_CONFIG.requiredHeaders.map((key) => [key, rawHeaders.indexOf(key)])
  );

  const seenPrns = new Map();
  const seenEmails = new Map();

  dataRows.forEach((rowObj, idx) => {
    const rowNumber = rowObj.lineNumber || idx + 2;
    const cells = rowObj.cells;
    const errors = [...rowObj.syntaxErrors];

    if (cells.length !== expectedColumnCount) {
      errors.push(
        `Malformed CSV record: expected ${expectedColumnCount} columns, found ${cells.length}`
      );
    }

    const isMalformed = errors.length > 0;
    if (isMalformed) {
      result.malformedRowCount += 1;
    }

    const prn = String(cells[colIndex.prn] ?? '').trim(); // Kept strictly as text (preserves leading zeros)
    const fullName = String(cells[colIndex.full_name] ?? '').trim();
    const department = normalizeDepartment(cells[colIndex.department]);
    const semester = normalizeSemester(cells[colIndex.semester]);
    const email = String(cells[colIndex.email] ?? '').trim();
    const prnKey = prn.toLowerCase();
    const emailKey = email.toLowerCase();

    if (!prn) errors.push('Missing PRN');
    else if (/\s/.test(prn)) errors.push('PRN must not contain spaces');

    if (!fullName) errors.push('Missing full name');

    if (!department) errors.push('Missing department');
    else if (!VALID_DEPT_CODES.has(department)) {
      errors.push(`Invalid department "${department}" (allowed: CHE, EE, ME)`);
    }

    if (!semester) errors.push('Missing semester');
    else if (!VALID_SEM_SET.has(semester)) {
      errors.push(`Invalid semester "${semester}" (allowed: S1–S6)`);
    }

    if (!email) errors.push('Missing email');
    else if (!EMAIL_REGEX.test(email)) errors.push('Invalid email format');

    if (prn && seenPrns.has(prnKey)) {
      result.duplicatePrnCount += 1;
      errors.push(`Duplicate PRN within file (first seen on row ${seenPrns.get(prnKey)})`);
    } else if (prn) {
      seenPrns.set(prnKey, rowNumber);
    }

    if (email && seenEmails.has(emailKey)) {
      result.duplicateEmailCount += 1;
      errors.push(`Duplicate email within file (first seen on row ${seenEmails.get(emailKey)})`);
    } else if (email) {
      seenEmails.set(emailKey, rowNumber);
    }

    const record = {
      rowNumber,
      prn,
      full_name: fullName,
      department,
      semester,
      email,
      valid: errors.length === 0,
      errors,
    };

    result.allParsedRows.push(record);
    if (record.valid) result.validRows.push(record);
    else result.invalidRows.push(record);
  });

  result.validated = result.totalRows > 0 && result.invalidRows.length === 0;
  return result;
}
