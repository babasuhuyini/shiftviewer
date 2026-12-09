/**
 * Italic cells in every supported format. On the MICU roster an italic shift letter
 * means a day off, so italics must be read from Word, Excel (.xlsx and .xls),
 * HTML saved as .xls, and PDF. All names are made up.
 */
import { readFileSync } from 'node:fs';
import JSZip from 'jszip';
import { describe, expect, it } from 'vitest';
import { readDocx } from '../src/lib/parse/docx';
import { isSlanted } from '../src/lib/parse/pdfGrid';
import { readWorkbook } from '../src/lib/parse/xlsx';
import type { RawTable } from '../src/lib/types';

/** The grid with italic cells written as /text/. */
const marked = (t: RawTable) => t.rows.map((r) => r.map((c) => (c.italic ? `/${c.text}/` : c.text)));
const arrayBuffer = (b: Uint8Array) => b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer;

// Every fixture holds the same sheet: whole-cell italics (B2, F3, A4:B4), all text italic
// through the text itself (C2), and only the M of "M*" italic (D2 — not an italic cell).
const EXPECTED = [
  ['NAME', '1', '2', '3', '4', '5'],
  ['Test One', '/M/', '/A*/', 'M*', 'M', 'X'],
  ['Test Two', 'A', 'A', 'N', 'X', '/M/'],
];

describe('Excel 97–2003 (.xls)', () => {
  it('reads italic cells, italic text and italic numbers (file saved by Excel)', async () => {
    const ex = await readWorkbook(arrayBuffer(readFileSync('tests/fixtures/italics.xls')), 'italics.xls', 'xls');
    expect(ex.warnings).toEqual([]);
    const rows = marked(ex.tables[0]);
    expect(rows.slice(0, 3)).toEqual(EXPECTED);
    expect(rows[3].slice(0, 2)).toEqual(['/7/', '/8/']);
  });
});

describe('Excel 2007+ (.xlsx)', () => {
  async function makeXlsx(): Promise<ArrayBuffer> {
    const NS = 'xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"';
    const R = 'xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"';
    const zip = new JSZip();
    zip.file(
      '[Content_Types].xml',
      `<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/><Override PartName="/xl/sharedStrings.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sharedStrings+xml"/></Types>`,
    );
    zip.file('_rels/.rels', `<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>`);
    zip.file('xl/workbook.xml', `<?xml version="1.0"?><workbook ${NS} ${R}><sheets><sheet name="Dec" sheetId="1" r:id="rId1"/></sheets></workbook>`);
    zip.file(
      'xl/_rels/workbook.xml.rels',
      `<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/><Relationship Id="rId3" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/sharedStrings" Target="sharedStrings.xml"/></Relationships>`,
    );
    // Fonts: 0 normal, 1 italic, 2 bold italic, 3 explicitly not italic. Formats 0–3 use them in order.
    zip.file(
      'xl/styles.xml',
      `<?xml version="1.0"?><styleSheet ${NS}><fonts count="4"><font><sz val="11"/></font><font><i/><sz val="11"/></font><font><b/><i/></font><font><i val="0"/></font></fonts><cellXfs count="4"><xf fontId="0"/><xf fontId="1" applyFont="1"/><xf fontId="2" applyFont="1"/><xf fontId="3" applyFont="1"/></cellXfs></styleSheet>`,
    );
    // 0 NAME … 5 "5", 6 Test One, 7 M, 8 A*, 9 X, 10 Test Two, 11 A, 12 N,
    // 13 "M*" as Excel saves a partly italic cell: the M uses the (italic) cell font, the * is set upright.
    // 14 "A*" made italic through the text itself in a plain cell.
    const si = ['NAME', '1', '2', '3', '4', '5', 'Test One', 'M', 'A*', 'X', 'Test Two', 'A', 'N'].map((t) => `<si><t>${t}</t></si>`);
    si.push('<si><r><t>M</t></r><r><rPr><sz val="11"/></rPr><t>*</t></r></si>');
    si.push('<si><r><rPr><i/></rPr><t>A</t></r><r><rPr><i/><sz val="11"/></rPr><t>*</t></r></si>');
    zip.file('xl/sharedStrings.xml', `<?xml version="1.0"?><sst ${NS}>${si.join('')}</sst>`);
    const c = (ref: string, s: number, v: number) => `<c r="${ref}" s="${s}" t="s"><v>${v}</v></c>`;
    const rows = [
      ['A1', 0, 0], ['B1', 0, 1], ['C1', 0, 2], ['D1', 0, 3], ['E1', 0, 4], ['F1', 0, 5],
      ['A2', 0, 6], ['B2', 1, 7], ['C2', 0, 14], ['D2', 1, 13], ['E2', 0, 7], ['F2', 0, 9],
      ['A3', 0, 10], ['B3', 0, 11], ['C3', 3, 11], ['D3', 0, 12], ['E3', 0, 9], ['F3', 2, 7],
    ] as const;
    const row = (n: number) => `<row r="${n}">${rows.filter(([ref]) => ref.endsWith(String(n))).map(([ref, s, v]) => c(ref, s, v)).join('')}</row>`;
    // Row 4: an italic number and an inline string that is italic through its text.
    const row4 = `<row r="4"><c r="A4" s="1"><v>7</v></c><c r="B4" t="inlineStr"><is><r><rPr><i/></rPr><t>8</t></r></is></c></row>`;
    zip.file('xl/worksheets/sheet1.xml', `<?xml version="1.0"?><worksheet ${NS}><sheetData>${row(1)}${row(2)}${row(3)}${row4}</sheetData></worksheet>`);
    return zip.generateAsync({ type: 'arraybuffer' });
  }

  it('reads italic cell formats, italic text runs and inline strings', async () => {
    const ex = await readWorkbook(await makeXlsx(), 'italics.xlsx', 'xlsx');
    expect(ex.warnings).toEqual([]);
    const rows = marked(ex.tables[0]);
    expect(rows.slice(0, 3)).toEqual(EXPECTED);
    expect(rows[3].slice(0, 2)).toEqual(['/7/', '/8/']);
  });
});

describe('HTML table saved as .xls', () => {
  it('reads italics from CSS classes, inline styles and <i> tags, placing merged cells correctly', async () => {
    const html = `<html><head><style>
<!--
td { font-style: normal; }
.xl66 { mso-style-parent: style0; font-style: italic; }
.font0 { font-style: normal; }
-->
</style></head><body><table>
 <tr><td>NAME</td><td>1</td><td>2</td><td>3</td><td>4</td><td>5</td></tr>
 <tr><td>Test One</td><td class=xl66>M</td><td><i>A*</i></td><td class=xl66>M<font class="font0">*</font></td><td>M</td><td>X</td></tr>
 <tr><td>Test Two</td><td colspan=2>A</td><td>N</td><td>X</td><td style="font-style:italic">M</td></tr>
</table></body></html>`;
    const ex = await readWorkbook(arrayBuffer(new TextEncoder().encode(html)), 'web.xls', 'xls');
    const rows = marked(ex.tables[0]);
    expect(rows[0]).toEqual(EXPECTED[0]);
    expect(rows[1]).toEqual(EXPECTED[1]);
    // The merged "A" covers two days; the italic M still lands on day 5.
    expect(rows[2][5]).toBe('/M/');
    expect(rows[2][3]).toBe('N');
  });
});

describe('Word styles', () => {
  it('counts italics that come from a character or paragraph style', async () => {
    const WNS = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';
    const zip = new JSZip();
    zip.file(
      'word/styles.xml',
      `<?xml version="1.0"?><w:styles ${WNS}>
        <w:style w:type="paragraph" w:default="1" w:styleId="Normal"/>
        <w:style w:type="character" w:styleId="Emphasis"><w:rPr><w:i/></w:rPr></w:style>
        <w:style w:type="character" w:styleId="Changed"><w:basedOn w:val="Emphasis"/></w:style>
        <w:style w:type="paragraph" w:styleId="OffDay"><w:basedOn w:val="Normal"/><w:rPr><w:i/></w:rPr></w:style>
      </w:styles>`,
    );
    const td = (inner: string) => `<w:tc><w:p>${inner}</w:p></w:tc>`;
    const run = (t: string, rPr = '') => `<w:r>${rPr ? `<w:rPr>${rPr}</w:rPr>` : ''}<w:t>${t}</w:t></w:r>`;
    const cells = [
      td(run('NAME')),
      td(run('M', '<w:rStyle w:val="Emphasis"/>')), // character style
      td(run('A', '<w:rStyle w:val="Changed"/>')), // style based on an italic style
      `<w:tc><w:p><w:pPr><w:pStyle w:val="OffDay"/></w:pPr>${run('M')}</w:p></w:tc>`, // paragraph style
      `<w:tc><w:p><w:pPr><w:pStyle w:val="OffDay"/></w:pPr>${run('A', '<w:i w:val="0"/>')}</w:p></w:tc>`, // switched off directly
      td(run('X')),
    ];
    zip.file('word/document.xml', `<?xml version="1.0"?><w:document ${WNS}><w:body><w:tbl><w:tr>${cells.join('')}</w:tr><w:tr>${cells.join('')}</w:tr></w:tbl></w:body></w:document>`);
    const ex = await readDocx(await zip.generateAsync({ type: 'arraybuffer' }), 'r.docx');
    expect(marked(ex.tables[0])[0]).toEqual(['NAME', '/M/', '/A/', '/M/', 'A', 'X']);
  });
});

describe('PDF slanted text', () => {
  it('treats text drawn slanted as italic, upright and rotated text as not', () => {
    expect(isSlanted([10, 0, 0, 10, 0, 0])).toBe(false); // upright
    expect(isSlanted([10, 0, 2.1, 10, 0, 0])).toBe(true); // Word's fake italic (about 12°)
    expect(isSlanted([0, 10, -10, 0, 0, 0])).toBe(false); // rotated page, upright text
    expect(isSlanted([0, 10, -10, 2.1, 0, 0])).toBe(true); // rotated page, slanted text
  });
});
