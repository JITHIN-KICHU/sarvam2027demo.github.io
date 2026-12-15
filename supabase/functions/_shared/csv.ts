/**
 * SARVAM 2027 — Server-Side RFC-4180 Student CSV Validator & Safe Export Serializer (Phase 10)
 * Mirrors and independently enforces all CSV rules on the server:
 * - UTF-8 BOM stripping, double-quoted fields, commas inside quotes, escaped quotes (""),
 *   CRLF/LF/CR line endings, reordered columns by header name, blank trailing lines,
 *   and strict PRN text preservation (leading zeros never stripped).
 * - Approved departments: CHE, EE, ME only (Civil Engineering strictly rejected).
 * - Approved semesters: S1–S6 (accepting 1–6 normalized to S1–S6).
 * - Spreadsheet Formula Injection neutralization on CSV export (`=`, `+`, `-`, `@`, `\t`, `\r`).
 */

export const SERVER_CSV_CONFIG = {
  requiredHeaders: ['prn', 'full_name', 'department', 'semester', 'email'] as const,
  maxBytes: 5 * 1024 * 1024, // 5 MB
  maxRows: 1000, // Supports ~600 student rows in one file
};

const VALID_DEPARTMENTS = new Set(['CHE', 'EE', 'ME']);
const VALID_SEMESTERS = new Set(['S1', 'S2', 'S3', 'S4', 'S5', 'S6']);
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

export interface ParsedCsvRowDiag {
  lineNumber: number;
  cells: string[];
  syntaxErrors: string[];
}

export interface ValidatedStudentCsvRow {
  rowNumber: number;
  prn: string;
  full_name: string;
  department: string;
  semester: string;
  email: string;
  valid: boolean;
  errors: string[];
}

export interface ServerCsvValidationResult {
  fatalError: string | null;
  totalRows: number;
  validRows: ValidatedStudentCsvRow[];
  invalidRows: ValidatedStudentCsvRow[];
  allRows: ValidatedStudentCsvRow[];
  duplicatePrnCount: number;
  duplicateEmailCount: number;
  malformedRowCount: number;
  departmentCounts: { CHE: number; EE: number; ME: number };
}

export function normalizeDepartmentCode(raw: unknown): string {
  return String(raw ?? '').trim().toUpperCase();
}

export function normalizeSemesterCode(raw: unknown): string {
  const clean = String(raw ?? '').trim().toUpperCase();
  if (/^[1-6]$/.test(clean)) return `S${clean}`;
  return clean;
}

export function parseCsvRfc4180(rawText: string): {
  fatalSyntaxError: string | null;
  rows: ParsedCsvRowDiag[];
} {
  const text = String(rawText || '').replace(/^\uFEFF/, '');
  const rows: ParsedCsvRowDiag[] = [];
  let row: string[] = [];
  let rowSyntaxErrors: string[] = [];
  let field = '';
  let inQuotes = false;
  let afterClosingQuote = false;
  let fieldStarted = false;
  let currentLine = 1;
  let rowStartLine = 1;
  let quoteOpenLine = 1;

  const flushRow = () => {
    row.push(field);
    const hasNonBlank = row.some((c) => c.trim() !== '') || rowSyntaxErrors.length > 0;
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
  };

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
      } else if (ch === '\r' && next === '\n') {
        field += '\r\n';
        currentLine += 1;
        i += 1;
      } else if (ch === '\n' || ch === '\r') {
        field += ch;
        currentLine += 1;
      } else {
        field += ch;
      }
      continue;
    }

    if (ch === '"') {
      if (!fieldStarted && field.length === 0) {
        inQuotes = true;
        fieldStarted = true;
        quoteOpenLine = currentLine;
      } else {
        field += ch;
        const msg = 'Malformed CSV record: unescaped double quote inside field';
        if (!rowSyntaxErrors.includes(msg)) rowSyntaxErrors.push(msg);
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
      if (afterClosingQuote && ch !== ' ' && ch !== '\t') {
        const msg = 'Malformed CSV record: unexpected characters after closing quote';
        if (!rowSyntaxErrors.includes(msg)) rowSyntaxErrors.push(msg);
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

export function validateServerStudentCsv(csvText: string): ServerCsvValidationResult {
  const emptyResult = (fatalError: string): ServerCsvValidationResult => ({
    fatalError,
    totalRows: 0,
    validRows: [],
    invalidRows: [],
    allRows: [],
    duplicatePrnCount: 0,
    duplicateEmailCount: 0,
    malformedRowCount: 0,
    departmentCounts: { CHE: 0, EE: 0, ME: 0 },
  });

  const byteLength = new TextEncoder().encode(String(csvText || '')).byteLength;
  if (byteLength === 0) {
    return emptyResult('The uploaded CSV file is empty.');
  }
  if (byteLength > SERVER_CSV_CONFIG.maxBytes) {
    return emptyResult('CSV file exceeds the 5 MB maximum size limit.');
  }

  const parsed = parseCsvRfc4180(csvText);
  if (parsed.fatalSyntaxError) {
    return emptyResult(parsed.fatalSyntaxError);
  }
  if (parsed.rows.length === 0) {
    return emptyResult('The uploaded CSV file contains no rows.');
  }

  const headerRow = parsed.rows[0];
  if (headerRow.syntaxErrors.length > 0) {
    return emptyResult(
      `Malformed CSV header row on line ${headerRow.lineNumber}: ${headerRow.syntaxErrors.join('; ')}.`
    );
  }

  const headers = headerRow.cells.map((h) => h.trim().toLowerCase());
  const missingHeaders = SERVER_CSV_CONFIG.requiredHeaders.filter((req) => !headers.includes(req));
  if (missingHeaders.length > 0) {
    return emptyResult(
      `Missing required CSV column heading(s): ${missingHeaders.join(', ')}. Required: ${SERVER_CSV_CONFIG.requiredHeaders.join(', ')}.`
    );
  }

  const duplicateHeaders = headers.filter((h, idx) => h !== '' && headers.indexOf(h) !== idx);
  if (duplicateHeaders.length > 0) {
    return emptyResult(
      `Duplicate CSV column heading(s) detected: ${Array.from(new Set(duplicateHeaders)).join(', ')}.`
    );
  }

  const dataRows = parsed.rows.slice(1);
  if (dataRows.length === 0) {
    return emptyResult('CSV file contains headings only (0 student rows).');
  }
  if (dataRows.length > SERVER_CSV_CONFIG.maxRows) {
    return emptyResult(
      `CSV contains ${dataRows.length} rows, exceeding the single-upload limit of ${SERVER_CSV_CONFIG.maxRows} rows.`
    );
  }

  const expectedCols = headers.length;
  const idxMap = {
    prn: headers.indexOf('prn'),
    full_name: headers.indexOf('full_name'),
    department: headers.indexOf('department'),
    semester: headers.indexOf('semester'),
    email: headers.indexOf('email'),
  };

  const seenPrns = new Map<string, number>();
  const seenEmails = new Map<string, number>();

  const validRows: ValidatedStudentCsvRow[] = [];
  const invalidRows: ValidatedStudentCsvRow[] = [];
  const allRows: ValidatedStudentCsvRow[] = [];
  let duplicatePrnCount = 0;
  let duplicateEmailCount = 0;
  let malformedRowCount = 0;
  const departmentCounts = { CHE: 0, EE: 0, ME: 0 };

  dataRows.forEach((rowObj, idx) => {
    const rowNumber = rowObj.lineNumber || idx + 2;
    const errors = [...rowObj.syntaxErrors];

    if (rowObj.cells.length !== expectedCols) {
      errors.push(`Malformed CSV record: expected ${expectedCols} columns, found ${rowObj.cells.length}`);
    }
    if (errors.length > 0) {
      malformedRowCount += 1;
    }

    const prn = String(rowObj.cells[idxMap.prn] ?? '').trim();
    const fullName = String(rowObj.cells[idxMap.full_name] ?? '').trim();
    const department = normalizeDepartmentCode(rowObj.cells[idxMap.department]);
    const semester = normalizeSemesterCode(rowObj.cells[idxMap.semester]);
    const email = String(rowObj.cells[idxMap.email] ?? '').trim().toLowerCase();

    if (!prn) errors.push('Missing PRN');
    else if (/\s/.test(prn) || prn.length > 64) errors.push('Invalid PRN format (spaces not allowed)');

    if (!fullName) errors.push('Missing full name');
    else if (fullName.length > 160) errors.push('Full name exceeds 160 characters');

    if (!department) errors.push('Missing department');
    else if (!VALID_DEPARTMENTS.has(department)) {
      errors.push(`Invalid department "${department}" (allowed: CHE, EE, ME)`);
    }

    if (!semester) errors.push('Missing semester');
    else if (!VALID_SEMESTERS.has(semester)) {
      errors.push(`Invalid semester "${semester}" (allowed: S1–S6)`);
    }

    if (!email) errors.push('Missing email');
    else if (!EMAIL_RE.test(email) || email.length > 254) errors.push('Invalid email format');

    const prnKey = prn.toLowerCase();
    if (prn && seenPrns.has(prnKey)) {
      duplicatePrnCount += 1;
      errors.push(`Duplicate PRN within file (first seen on row ${seenPrns.get(prnKey)})`);
    } else if (prn) {
      seenPrns.set(prnKey, rowNumber);
    }

    if (email && seenEmails.has(email)) {
      duplicateEmailCount += 1;
      errors.push(`Duplicate email within file (first seen on row ${seenEmails.get(email)})`);
    } else if (email) {
      seenEmails.set(email, rowNumber);
    }

    const valid = errors.length === 0;
    if (valid && (department === 'CHE' || department === 'EE' || department === 'ME')) {
      departmentCounts[department] += 1;
    }

    const rec: ValidatedStudentCsvRow = {
      rowNumber,
      prn,
      full_name: fullName,
      department,
      semester,
      email,
      valid,
      errors,
    };

    allRows.push(rec);
    if (valid) validRows.push(rec);
    else invalidRows.push(rec);
  });

  return {
    fatalError: null,
    totalRows: dataRows.length,
    validRows,
    invalidRows,
    allRows,
    duplicatePrnCount,
    duplicateEmailCount,
    malformedRowCount,
    departmentCounts,
  };
}

/**
 * Neutralizes spreadsheet formula injection (`=`, `+`, `-`, `@`, `\t`, `\r`) and applies
 * RFC-4180 double-quoting while preserving leading-zero PRN text strings.
 */
export function sanitizeCsvExportCell(rawValue: unknown): string {
  const str = String(rawValue ?? '');
  const formulaDanger = /^[\s]*[=+\-@\t\r]/.test(str);
  const safe = formulaDanger ? `'${str}` : str;

  if (/[",\r\n]/.test(safe) || formulaDanger) {
    return `"${safe.replace(/"/g, '""')}"`;
  }
  return safe;
}

export function serializeSafeCsv(headers: string[], rows: Array<Array<unknown>>): string {
  const lines = [headers.map((h) => sanitizeCsvExportCell(h)).join(',')];
  for (const row of rows) {
    lines.push(row.map((cell) => sanitizeCsvExportCell(cell)).join(','));
  }
  return `${lines.join('\r\n')}\r\n`;
}
