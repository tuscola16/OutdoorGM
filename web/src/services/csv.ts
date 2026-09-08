/**
 * RFC 4180 CSV parse/serialize for the GM dashboard's import/export (ROADMAP #103).
 *
 * **Splitting on `,` is not an option here.** The runbook's payload is prose a GM wrote:
 * Day 1's hazards read "You found a noxious swamp. The smell makes you violently ill, and
 * you will have to eat two rations…", and the voucher-itinerary boon is a *five-line*
 * string with embedded newlines. Both survive a round trip only through real quoting, so
 * this is a character-state parser rather than a `split()`.
 *
 * Deliberately dependency-free: the web app already pulls Mapbox GL and the Firebase SDK,
 * and a CSV parser is ~80 lines. Nothing here is web-specific — if mobile ever needs it,
 * move the file to `common/` unchanged.
 */

/** A parsed sheet: the header row, then one array of cells per data row. */
export interface CsvTable {
  header: string[];
  rows: string[][];
}

/**
 * Parse CSV text into rows of raw cells.
 *
 * Accepts `\n` and `\r\n` line endings (Sheets exports the former, Excel the latter) and
 * strips a UTF-8 BOM, which Excel prepends and which would otherwise corrupt the first
 * header name into `﻿key` and fail column validation with a baffling message.
 */
export function parseCsv(text: string): string[][] {
  const src = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let quoted = false;
  let i = 0;
  // `started` distinguishes an empty *unquoted* trailing field from no field at all, so a
  // row ending in `,` keeps its final empty cell instead of silently losing a column.
  let started = false;

  const endField = () => {
    row.push(field);
    field = '';
    started = false;
  };
  const endRow = () => {
    endField();
    // A blank line is not a record. Excel and Sheets both end files with one.
    if (!(row.length === 1 && row[0] === '')) rows.push(row);
    row = [];
  };

  while (i < src.length) {
    const c = src[i];

    if (quoted) {
      if (c === '"') {
        if (src[i + 1] === '"') {
          // "" inside a quoted field is a literal quote.
          field += '"';
          i += 2;
          continue;
        }
        quoted = false;
        i++;
        continue;
      }
      field += c;
      i++;
      continue;
    }

    if (c === '"' && !started) {
      quoted = true;
      started = true;
      i++;
      continue;
    }
    if (c === ',') {
      endField();
      i++;
      continue;
    }
    if (c === '\r') {
      // Swallow CRLF as one terminator; a lone CR is treated the same way.
      endRow();
      i += src[i + 1] === '\n' ? 2 : 1;
      continue;
    }
    if (c === '\n') {
      endRow();
      i++;
      continue;
    }
    field += c;
    started = true;
    i++;
  }

  // A file with no trailing newline still has one record pending.
  if (started || field !== '' || row.length > 0) endRow();
  return rows;
}

/**
 * Parse into a header + data rows, with the header lower-cased and trimmed so a sheet
 * that capitalises its columns still imports. Throws when the file is empty — an empty
 * import is far more likely to be the wrong file than an intentional no-op.
 */
export function parseCsvTable(text: string): CsvTable {
  const rows = parseCsv(text);
  if (rows.length === 0) throw new Error('That file has no rows in it.');
  const header = rows[0].map((h) => h.trim().toLowerCase());
  return { header, rows: rows.slice(1) };
}

/** Look up a cell by column name, trimmed. Missing column or missing cell → ''. */
export function cell(table: CsvTable, row: string[], column: string): string {
  const idx = table.header.indexOf(column);
  if (idx < 0) return '';
  return (row[idx] ?? '').trim();
}

/**
 * Columns present in the file that the importer does not understand.
 *
 * Surfaced as a hard error rather than ignored: a renamed or misspelled header would
 * otherwise drop that column's behavior silently, and "the traps didn't fire" is a much
 * worse thing to debug in the field than "row 1: unknown column `messsage`".
 */
export function unknownColumns(table: CsvTable, known: readonly string[]): string[] {
  return table.header.filter((h) => h !== '' && !known.includes(h));
}

/** Quote a cell only when it needs it — keeps hand-editable files readable in a diff. */
function quote(value: string): string {
  if (value === '') return '';
  const needs =
    value.includes(',') ||
    value.includes('"') ||
    value.includes('\n') ||
    value.includes('\r') ||
    value !== value.trim();
  return needs ? `"${value.replace(/"/g, '""')}"` : value;
}

/**
 * Serialize rows to CSV text.
 *
 * CRLF endings and a UTF-8 BOM, because the output's first stop is Excel or Google Sheets:
 * without the BOM Excel mis-decodes the em-dashes and ellipses a GM's flavour text is full
 * of, and `parseCsv` above strips it again on the way back in.
 */
export function toCsv(header: readonly string[], rows: readonly (readonly string[])[]): string {
  const lines = [header.map(quote).join(',')];
  for (const row of rows) lines.push(row.map(quote).join(','));
  return '﻿' + lines.join('\r\n') + '\r\n';
}

/** Trigger a browser download of `text` as `filename`. */
export function downloadCsv(filename: string, text: string): void {
  const blob = new Blob([text], { type: 'text/csv;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  // Revoking synchronously can cancel the download in Safari; a tick is enough.
  setTimeout(() => URL.revokeObjectURL(url), 0);
}
