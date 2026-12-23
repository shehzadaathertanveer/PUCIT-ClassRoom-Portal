// Minimal, dependency-free XLSX writer for result exports.
//
// Plain CSV cannot store cell fills, column widths or merged cells, so bypassed
// marks lost their yellow highlight and long student names were clipped when
// opened in a spreadsheet. This writes a real .xlsx workbook (an uncompressed
// OOXML zip) so the exported sheet preserves:
//   - whole-cell yellow fill for bypassed marks
//   - generous roll-number and name columns (name spans two columns)
//   - proper column widths and frozen header row
//
// Cell objects accepted by buildXlsxWorkbook:
//   { value, style?: 'default'|'header'|'bypass'|'legend'|'text'|'center'|'name',
//     type?: 'number'|'string', colSpan?: number }
// A row can be an array of cells, or { cells: [...], height?: number }, or
// { blank: true } / null for an empty separator row.

const STYLE_IDS = {
  default: 0,
  header: 1,
  bypass: 2,
  legend: 3,
  text: 4,
  center: 5,
  name: 6,
  absent: 7,
};

const encoder = new TextEncoder();

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i += 1) {
    let c = i;
    for (let k = 0; k < 8; k += 1) {
      c = (c & 1) ? (0xEDB88320 ^ (c >>> 1)) : (c >>> 1);
    }
    table[i] = c >>> 0;
  }
  return table;
})();

function crc32(bytes) {
  let c = 0xFFFFFFFF;
  for (let i = 0; i < bytes.length; i += 1) {
    c = CRC_TABLE[(c ^ bytes[i]) & 0xFF] ^ (c >>> 8);
  }
  return (c ^ 0xFFFFFFFF) >>> 0;
}

function xmlEscape(value) {
  return String(value)
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

export function xlsxColumnName(colNumber) {
  let n = Number(colNumber) || 0;
  let out = '';
  while (n > 0) {
    const rem = (n - 1) % 26;
    out = String.fromCharCode(65 + rem) + out;
    n = Math.floor((n - 1) / 26);
  }
  return out || 'A';
}

function zipStore(files) {
  const localParts = [];
  const centralParts = [];
  let offset = 0;
  const DOS_DATE = 0x21; // 1980-01-01, a valid fixed DOS date.
  const DOS_TIME = 0;

  files.forEach(({ name, data }) => {
    const nameBytes = encoder.encode(name);
    const crc = crc32(data);

    const local = new Uint8Array(30 + nameBytes.length);
    const lv = new DataView(local.buffer);
    lv.setUint32(0, 0x04034b50, true);
    lv.setUint16(4, 20, true);
    lv.setUint16(6, 0x0800, true); // UTF-8 file names
    lv.setUint16(8, 0, true); // store (no compression)
    lv.setUint16(10, DOS_TIME, true);
    lv.setUint16(12, DOS_DATE, true);
    lv.setUint32(14, crc, true);
    lv.setUint32(18, data.length, true);
    lv.setUint32(22, data.length, true);
    lv.setUint16(26, nameBytes.length, true);
    lv.setUint16(28, 0, true);
    local.set(nameBytes, 30);

    const central = new Uint8Array(46 + nameBytes.length);
    const cv = new DataView(central.buffer);
    cv.setUint32(0, 0x02014b50, true);
    cv.setUint16(4, 20, true);
    cv.setUint16(6, 20, true);
    cv.setUint16(8, 0x0800, true);
    cv.setUint16(10, 0, true);
    cv.setUint16(12, DOS_TIME, true);
    cv.setUint16(14, DOS_DATE, true);
    cv.setUint32(16, crc, true);
    cv.setUint32(20, data.length, true);
    cv.setUint32(24, data.length, true);
    cv.setUint16(28, nameBytes.length, true);
    cv.setUint16(30, 0, true); // extra
    cv.setUint16(32, 0, true); // comment
    cv.setUint16(34, 0, true); // disk
    cv.setUint16(36, 0, true); // internal attrs
    cv.setUint32(38, 0, true); // external attrs
    cv.setUint32(42, offset, true);
    central.set(nameBytes, 46);

    localParts.push(local, data);
    centralParts.push(central);
    offset += local.length + data.length;
  });

  const centralSize = centralParts.reduce((sum, part) => sum + part.length, 0);
  const end = new Uint8Array(22);
  const ev = new DataView(end.buffer);
  ev.setUint32(0, 0x06054b50, true);
  ev.setUint16(4, 0, true);
  ev.setUint16(6, 0, true);
  ev.setUint16(8, files.length, true);
  ev.setUint16(10, files.length, true);
  ev.setUint32(12, centralSize, true);
  ev.setUint32(16, offset, true);
  ev.setUint16(20, 0, true);

  const out = new Uint8Array(offset + centralSize + end.length);
  let cursor = 0;
  localParts.forEach((part) => { out.set(part, cursor); cursor += part.length; });
  centralParts.forEach((part) => { out.set(part, cursor); cursor += part.length; });
  out.set(end, cursor);
  return out;
}

const STYLES_XML = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
  <fonts count="3">
    <font><sz val="11"/><name val="Calibri"/><family val="2"/></font>
    <font><b/><sz val="11"/><name val="Calibri"/><family val="2"/></font>
    <font><i/><sz val="10"/><color rgb="FF6B7280"/><name val="Calibri"/><family val="2"/></font>
  </fonts>
  <fills count="5">
    <fill><patternFill patternType="none"/></fill>
    <fill><patternFill patternType="gray125"/></fill>
    <fill><patternFill patternType="solid"><fgColor rgb="FFFFFF00"/><bgColor indexed="64"/></patternFill></fill>
    <fill><patternFill patternType="solid"><fgColor rgb="FFE5E7EB"/><bgColor indexed="64"/></patternFill></fill>
    <fill><patternFill patternType="solid"><fgColor rgb="FFFFC7CE"/><bgColor indexed="64"/></patternFill></fill>
  </fills>
  <borders count="2">
    <border><left/><right/><top/><bottom/><diagonal/></border>
    <border>
      <left style="thin"><color rgb="FFCBD5E1"/></left>
      <right style="thin"><color rgb="FFCBD5E1"/></right>
      <top style="thin"><color rgb="FFCBD5E1"/></top>
      <bottom style="thin"><color rgb="FFCBD5E1"/></bottom>
      <diagonal/>
    </border>
  </borders>
  <cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>
  <cellXfs count="8">
    <xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>
    <xf numFmtId="0" fontId="1" fillId="3" borderId="1" xfId="0" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment horizontal="center" vertical="center" wrapText="1"/></xf>
    <xf numFmtId="0" fontId="1" fillId="2" borderId="1" xfId="0" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment horizontal="center" vertical="center"/></xf>
    <xf numFmtId="0" fontId="2" fillId="0" borderId="0" xfId="0" applyFont="1" applyAlignment="1"><alignment horizontal="left" vertical="center"/></xf>
    <xf numFmtId="0" fontId="0" fillId="0" borderId="1" xfId="0" applyFont="1" applyBorder="1" applyAlignment="1"><alignment horizontal="left" vertical="center"/></xf>
    <xf numFmtId="0" fontId="0" fillId="0" borderId="1" xfId="0" applyFont="1" applyBorder="1" applyAlignment="1"><alignment horizontal="center" vertical="center"/></xf>
    <xf numFmtId="0" fontId="0" fillId="0" borderId="1" xfId="0" applyFont="1" applyBorder="1" applyAlignment="1"><alignment horizontal="left" vertical="center" wrapText="1"/></xf>
    <xf numFmtId="0" fontId="0" fillId="4" borderId="1" xfId="0" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment horizontal="center" vertical="center"/></xf>
  </cellXfs>
  <cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles>
</styleSheet>`;

export function buildXlsxWorkbook({
  sheetName = 'Marksheet',
  columns = [],
  rows = [],
} = {}) {
  const safeSheetName = String(sheetName || 'Marksheet')
    .replace(/[\\/?*[\]:]/g, ' ')
    .trim()
    .slice(0, 31) || 'Marksheet';

  const colsXml = columns.map((col, idx) => {
    const width = Math.max(2, Number(col && typeof col === 'object' ? col.width : col) || 14);
    return `<col min="${idx + 1}" max="${idx + 1}" width="${width.toFixed(2)}" customWidth="1"/>`;
  }).join('');

  const sheetRowsXml = [];
  const mergeRefs = [];

  rows.forEach((rawRow, rowIdx) => {
    const rowNumber = rowIdx + 1;
    const isBlank = rawRow === null || rawRow === undefined || rawRow.blank === true;
    const rowCells = Array.isArray(rawRow)
      ? rawRow
      : (rawRow && Array.isArray(rawRow.cells) ? rawRow.cells : []);
    const height = !Array.isArray(rawRow) && rawRow && Number(rawRow.height) > 0
      ? Number(rawRow.height)
      : null;

    if (isBlank || rowCells.length === 0) {
      sheetRowsXml.push(`<row r="${rowNumber}"/>`);
      return;
    }

    let colNumber = 1;
    const cellsXml = [];
    rowCells.forEach((rawCell) => {
      if (rawCell === undefined) return;
      const cell = (rawCell !== null && typeof rawCell === 'object' && !Array.isArray(rawCell))
        ? rawCell
        : { value: rawCell };
      const span = Math.max(1, Number(cell.colSpan) || 1);
      const styleKey = typeof cell.style === 'string' ? cell.style : 'default';
      const styleId = STYLE_IDS[styleKey] ?? (Number.isFinite(Number(cell.style)) ? Number(cell.style) : 0);
      const ref = `${xlsxColumnName(colNumber)}${rowNumber}`;
      const value = cell.value;

      if (span > 1) {
        mergeRefs.push(`${ref}:${xlsxColumnName(colNumber + span - 1)}${rowNumber}`);
      }

      if (value === undefined || value === null || value === '') {
        cellsXml.push(`<c r="${ref}" s="${styleId}"/>`);
      } else if (cell.type === 'number' || (typeof value === 'number' && Number.isFinite(value))) {
        cellsXml.push(`<c r="${ref}" s="${styleId}"><v>${Number(value)}</v></c>`);
      } else {
        cellsXml.push(
          `<c r="${ref}" t="inlineStr" s="${styleId}"><is><t xml:space="preserve">${xmlEscape(value)}</t></is></c>`
        );
      }

      colNumber += span;
    });

    const heightAttr = height ? ` ht="${height}" customHeight="1"` : '';
    sheetRowsXml.push(`<row r="${rowNumber}"${heightAttr}>${cellsXml.join('')}</row>`);
  });

  const mergesXml = mergeRefs.length > 0
    ? `<mergeCells count="${mergeRefs.length}">${mergeRefs.map((ref) => `<mergeCell ref="${ref}"/>`).join('')}</mergeCells>`
    : '';

  const worksheetXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
  <sheetViews><sheetView workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews>
  <sheetFormatPr defaultRowHeight="18"/>
  <cols>${colsXml}</cols>
  <sheetData>${sheetRowsXml.join('')}</sheetData>
  ${mergesXml}
</worksheet>`;

  const contentTypesXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
  <Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>
  <Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>
  <Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>
</Types>`;

  const rootRelsXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>
</Relationships>`;

  const workbookXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
  <sheets><sheet name="${xmlEscape(safeSheetName)}" sheetId="1" r:id="rId1"/></sheets>
</workbook>`;

  const workbookRelsXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/>
  <Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>
</Relationships>`;

  const files = [
    { name: '[Content_Types].xml', data: encoder.encode(contentTypesXml) },
    { name: '_rels/.rels', data: encoder.encode(rootRelsXml) },
    { name: 'xl/workbook.xml', data: encoder.encode(workbookXml) },
    { name: 'xl/_rels/workbook.xml.rels', data: encoder.encode(workbookRelsXml) },
    { name: 'xl/styles.xml', data: encoder.encode(STYLES_XML) },
    { name: 'xl/worksheets/sheet1.xml', data: encoder.encode(worksheetXml) },
  ];

  return zipStore(files);
}

/**
 * Size the roll-number column and split the name column into two merged halves.
 * Widths are in Excel character units; the name gets a combined width of two
 * columns so long student names stay readable instead of being clipped.
 */
export function computeXlsxWidths(roster, getId, { minRoll = 24, minNameTotal = 42 } = {}) {
  let maxRoll = 0;
  let maxName = 0;
  (roster || []).forEach((student) => {
    maxRoll = Math.max(maxRoll, String(getId(student) || '').length);
    maxName = Math.max(maxName, String(student?.name || '').length);
  });
  const roll = Math.min(34, Math.max(minRoll, maxRoll + 4));
  const nameTotal = Math.min(64, Math.max(minNameTotal, maxName + 4));
  const nameHalf = Math.max(18, Math.ceil(nameTotal / 2));
  return { roll, nameHalf, nameTotal: nameHalf * 2 };
}

/** Approximate row height so wrapped merged names remain fully visible. */
export function estimateTextRowHeight(text, charsAcross, lineHeight = 15, padding = 5) {
  const chars = Math.max(8, Number(charsAcross) || 30);
  const len = String(text || '').length;
  const lines = Math.max(1, Math.ceil(len / chars));
  return lines > 1 ? lines * lineHeight + padding : 20;
}

/** Download a generated workbook as a real .xlsx file. */
export function downloadXlsx(filename, workbookBytes) {
  const blob = new Blob([workbookBytes], {
    type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.setAttribute('href', url);
  link.setAttribute('download', filename);
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
