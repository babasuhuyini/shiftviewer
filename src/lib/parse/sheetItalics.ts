/**
 * Which spreadsheet cells are written in italics.
 *
 * The spreadsheet library used for reading values does not report fonts, so italics are
 * read here straight from the file. On some rosters an italic shift letter marks a day off.
 *
 * Supported: Excel 2007+ (.xlsx, .xlsm), Excel 97–2003 (.xls, BIFF8, and BIFF5 from Excel 95),
 * and HTML tables saved with an .xls name. A cell counts as italic when every visible
 * character is italic — whether the whole cell is formatted or only its text.
 */
import JSZip from 'jszip';

/** Sheet name → addresses ("B3") of italic cells. */
export type SheetItalics = Map<string, Set<string>>;

type EncodeCell = (cell: { r: number; c: number }) => string;
interface Cfb {
  read: (data: Uint8Array, opts: { type: 'array' }) => unknown;
  find: (cfb: unknown, path: string) => { content: ArrayLike<number> } | null;
}

/** A piece of text and whether it is italic; null = uses the cell's own font. */
interface Run {
  text: string;
  italic: boolean | null;
}

/** Every visible character is italic. */
function allItalic(runs: Run[], cellItalic: boolean): boolean {
  let any = false;
  for (const r of runs) {
    if (!r.text.trim()) continue;
    any = true;
    if (!(r.italic ?? cellItalic)) return false;
  }
  return any ? true : cellItalic;
}

export async function readSheetItalics(
  buf: ArrayBuffer,
  sheetNames: string[],
  encodeCell: EncodeCell,
  cfb: Cfb,
): Promise<SheetItalics> {
  const bytes = new Uint8Array(buf);
  if (bytes[0] === 0x50 && bytes[1] === 0x4b) return readOoxml(buf);
  if (bytes[0] === 0xd0 && bytes[1] === 0xcf && bytes[2] === 0x11 && bytes[3] === 0xe0) return readBiff(bytes, encodeCell, cfb);
  const text = new TextDecoder('utf-8').decode(bytes);
  if (/<table/i.test(text)) return readHtml(text, sheetNames, encodeCell);
  return new Map();
}

// ───────────────────────── Excel 2007+ (.xlsx) ─────────────────────────

const el = (parent: Element | Document, local: string): Element[] =>
  Array.from(parent.getElementsByTagNameNS('*', local));
const firstChild = (parent: Element, local: string): Element | null =>
  Array.from(parent.children).find((c) => c.localName === local) ?? null;

/** <i/> and <i val="1"/> are on; <i val="0"/> is off; absent → null. */
function ooxmlFlag(rPr: Element | null, local: string): boolean | null {
  const f = rPr ? firstChild(rPr, local) : null;
  if (!f) return null;
  const v = f.getAttribute('val');
  return v === null || !['0', 'false'].includes(v.toLowerCase());
}

/** Text runs of a shared or inline string (<si>/<is>). Phonetic guides (<rPh>) are skipped. */
function ooxmlRuns(si: Element): Run[] {
  const runs: Run[] = [];
  for (const c of Array.from(si.children)) {
    if (c.localName === 't') runs.push({ text: c.textContent ?? '', italic: null });
    else if (c.localName === 'r') {
      const t = firstChild(c, 't');
      // A run with its own formatting carries a full font: no <i/> means not italic.
      const rPr = firstChild(c, 'rPr');
      runs.push({ text: t?.textContent ?? '', italic: rPr ? (ooxmlFlag(rPr, 'i') ?? false) : null });
    }
  }
  return runs;
}

async function readOoxml(buf: ArrayBuffer): Promise<SheetItalics> {
  const zip = await JSZip.loadAsync(buf);
  const parser = new DOMParser();
  const xml = async (path: string) => {
    const f = zip.file(path);
    return f ? parser.parseFromString(await f.async('string'), 'application/xml') : null;
  };
  const out: SheetItalics = new Map();
  const wb = await xml('xl/workbook.xml');
  if (!wb) return out;

  // Cell formats (s="n") → italic, through their font.
  const styles = await xml('xl/styles.xml');
  const fontItalic: boolean[] = [];
  const xfItalic: boolean[] = [];
  if (styles) {
    const fonts = el(styles, 'fonts')[0];
    if (fonts) for (const f of Array.from(fonts.children)) fontItalic.push(ooxmlFlag(f, 'i') ?? false);
    const xfs = el(styles, 'cellXfs')[0];
    if (xfs) for (const xf of Array.from(xfs.children)) xfItalic.push(fontItalic[Number(xf.getAttribute('fontId') ?? 0)] ?? false);
  }

  const sst = await xml('xl/sharedStrings.xml');
  const shared: Run[][] = sst ? el(sst, 'si').map(ooxmlRuns) : [];

  // Sheet name → part path.
  const rels = await xml('xl/_rels/workbook.xml.rels');
  const target = new Map<string, string>();
  if (rels) {
    for (const r of el(rels, 'Relationship')) {
      const t = r.getAttribute('Target') ?? '';
      target.set(r.getAttribute('Id') ?? '', t.startsWith('/') ? t.slice(1) : `xl/${t}`);
    }
  }
  const R_NS = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
  for (const sh of el(wb, 'sheet')) {
    const name = sh.getAttribute('name') ?? '';
    const id = sh.getAttributeNS(R_NS, 'id') ?? sh.getAttribute('r:id') ?? '';
    const path = target.get(id);
    const doc = path ? await xml(path.replace(/\/\.\//g, '/')) : null;
    if (!doc) continue;
    const set = new Set<string>();
    for (const c of el(doc, 'c')) {
      const ref = c.getAttribute('r');
      if (!ref || c.parentElement?.localName !== 'row') continue;
      const cellItalic = xfItalic[Number(c.getAttribute('s') ?? 0)] ?? false;
      const type = c.getAttribute('t');
      let italic = cellItalic;
      if (type === 's') {
        const v = firstChild(c, 'v');
        const runs = shared[Number(v?.textContent ?? -1)];
        if (runs) italic = allItalic(runs, cellItalic);
      } else if (type === 'inlineStr') {
        const is = firstChild(c, 'is');
        if (is) italic = allItalic(ooxmlRuns(is), cellItalic);
      }
      if (italic) set.add(ref);
    }
    out.set(name, set);
  }
  return out;
}

// ───────────────────────── Excel 97–2003 (.xls, BIFF) ─────────────────────────

const u16 = (d: ArrayLike<number>, o: number) => d[o] | (d[o + 1] << 8);
const u32 = (d: ArrayLike<number>, o: number) => (d[o] | (d[o + 1] << 8) | (d[o + 2] << 16)) + d[o + 3] * 0x1000000;

interface BiffRecord {
  type: number;
  data: Uint8Array;
}

function records(stream: Uint8Array, from: number): BiffRecord[] {
  const out: BiffRecord[] = [];
  let p = from;
  while (p + 4 <= stream.length) {
    const type = u16(stream, p);
    const len = u16(stream, p + 2);
    out.push({ type, data: stream.subarray(p + 4, p + 4 + len) });
    p += 4 + len;
    if (type === 0x000a) break; // EOF of this substream
  }
  return out;
}

/** Reads across an SST record and its CONTINUE records. */
class SegmentReader {
  private seg = 0;
  private off = 0;
  constructor(private segs: Uint8Array[]) {}
  private settle() {
    while (this.seg < this.segs.length && this.off >= this.segs[this.seg].length) {
      this.seg++;
      this.off = 0;
    }
  }
  get done() {
    this.settle();
    return this.seg >= this.segs.length;
  }
  u8(): number {
    this.settle();
    if (this.seg >= this.segs.length) throw new Error('SST ended early');
    return this.segs[this.seg][this.off++];
  }
  u16() {
    return this.u8() | (this.u8() << 8);
  }
  u32() {
    return this.u16() + this.u16() * 0x10000;
  }
  skip(n: number) {
    for (let i = 0; i < n; i++) this.u8();
  }
  /** Characters; a new CONTINUE record starts with a fresh "wide characters" flag byte. */
  chars(count: number, wide: boolean): string {
    let s = '';
    for (let i = 0; i < count; i++) {
      if (this.off >= (this.segs[this.seg]?.length ?? 0)) {
        this.settle();
        wide = (this.u8() & 1) === 1;
      }
      s += String.fromCharCode(wide ? this.u16() : this.u8());
    }
    return s;
  }
}

interface BiffString {
  text: string;
  /** Formatting runs: from character `ich`, use font `ifnt`. */
  runs: { ich: number; ifnt: number }[];
}

function readSst(segs: Uint8Array[]): BiffString[] {
  const r = new SegmentReader(segs);
  r.u32(); // total count
  const unique = r.u32();
  const out: BiffString[] = [];
  for (let i = 0; i < unique && !r.done; i++) {
    const cch = r.u16();
    const flags = r.u8();
    const nRuns = flags & 0x08 ? r.u16() : 0;
    const ext = flags & 0x04 ? r.u32() : 0;
    const text = r.chars(cch, (flags & 1) === 1);
    const runs: BiffString['runs'] = [];
    for (let k = 0; k < nRuns; k++) runs.push({ ich: r.u16(), ifnt: r.u16() });
    r.skip(ext);
    out.push({ text, runs });
  }
  return out;
}

function readBiff(bytes: Uint8Array, encodeCell: EncodeCell, cfb: Cfb): SheetItalics {
  const out: SheetItalics = new Map();
  const file = cfb.read(bytes, { type: 'array' });
  const entry = cfb.find(file, 'Workbook') ?? cfb.find(file, 'Book');
  if (!entry) return out;
  const stream = entry.content instanceof Uint8Array ? entry.content : Uint8Array.from(entry.content);

  const globals = records(stream, 0);
  const biff8 = globals[0]?.type === 0x0809 && u16(globals[0].data, 0) === 0x0600;
  const fontItalic: boolean[] = [];
  const xfFont: number[] = [];
  const sheets: { name: string; pos: number }[] = [];
  let sstSegs: Uint8Array[] | null = null;
  let last = 0;
  for (const rec of globals) {
    if (rec.type === 0x0031) fontItalic.push((u16(rec.data, 2) & 0x0002) !== 0);
    else if (rec.type === 0x00e0) xfFont.push(u16(rec.data, 0));
    else if (rec.type === 0x0085) {
      const cch = rec.data[6];
      let name = '';
      if (biff8) {
        const wide = (rec.data[7] & 1) === 1;
        for (let i = 0; i < cch; i++) name += String.fromCharCode(wide ? u16(rec.data, 8 + i * 2) : rec.data[8 + i]);
      } else {
        for (let i = 0; i < cch; i++) name += String.fromCharCode(rec.data[7 + i]);
      }
      sheets.push({ name, pos: u32(rec.data, 0) });
    } else if (rec.type === 0x00fc) sstSegs = [rec.data];
    else if (rec.type === 0x003c && last === 0x00fc && sstSegs) sstSegs.push(rec.data);
    if (rec.type !== 0x003c) last = rec.type;
  }
  // Font index 4 does not exist in BIFF; later indexes are shifted by one.
  const isFontItalic = (ifnt: number) => fontItalic[ifnt < 4 ? ifnt : ifnt - 1] ?? false;
  const xfItalic = (ixfe: number) => isFontItalic(xfFont[ixfe] ?? 0);
  const sst = sstSegs ? readSst(sstSegs) : [];

  const stringItalic = (s: BiffString, cellItalic: boolean) => {
    if (!s.runs.length) return cellItalic;
    const runs: Run[] = [];
    if (s.runs[0].ich > 0) runs.push({ text: s.text.slice(0, s.runs[0].ich), italic: null });
    s.runs.forEach((run, i) => runs.push({ text: s.text.slice(run.ich, s.runs[i + 1]?.ich ?? s.text.length), italic: isFontItalic(run.ifnt) }));
    return allItalic(runs, cellItalic);
  };

  for (const sheet of sheets) {
    const set = new Set<string>();
    for (const rec of records(stream, sheet.pos)) {
      const d = rec.data;
      switch (rec.type) {
        case 0x00fd: {
          // LABELSST: text from the shared string table.
          const italic = xfItalic(u16(d, 4));
          const s = sst[u32(d, 6)];
          if (s ? stringItalic(s, italic) : italic) set.add(encodeCell({ r: u16(d, 0), c: u16(d, 2) }));
          break;
        }
        case 0x0204: // LABEL
        case 0x00d6: // RSTRING
        case 0x027e: // RK
        case 0x0203: // NUMBER
        case 0x0205: // BOOLERR
        case 0x0006: // FORMULA
          if (xfItalic(u16(d, 4))) set.add(encodeCell({ r: u16(d, 0), c: u16(d, 2) }));
          break;
        case 0x00bd: {
          // MULRK: several numbers in one row.
          const row = u16(d, 0);
          const first = u16(d, 2);
          const n = (d.length - 6) / 6;
          for (let i = 0; i < n; i++) if (xfItalic(u16(d, 4 + i * 6))) set.add(encodeCell({ r: row, c: first + i }));
          break;
        }
      }
    }
    out.set(sheet.name, set);
  }
  return out;
}

// ───────────────────────── HTML saved as .xls ─────────────────────────

const ITALIC_TAGS = new Set(['I', 'EM', 'CITE', 'VAR', 'DFN', 'ADDRESS']);

/** font-style from simple CSS rules in <style> blocks: "td", ".xl66", "td.xl66". */
function cssRules(html: string) {
  const byClass = new Map<string, boolean>();
  const byTag = new Map<string, boolean>();
  for (const block of html.match(/<style[^>]*>[\s\S]*?<\/style>/gi) ?? []) {
    const css = block.replace(/<\/?style[^>]*>|<!--|-->/gi, '');
    for (const m of css.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
      const fs = /font-style\s*:\s*(italic|oblique|normal)/i.exec(m[2]);
      if (!fs) continue;
      const italic = fs[1].toLowerCase() !== 'normal';
      for (const sel of m[1].split(',')) {
        const s = /^\s*([a-z][a-z0-9]*)?(?:\.([\w-]+))?\s*$/i.exec(sel);
        if (!s || (!s[1] && !s[2])) continue;
        if (s[2]) byClass.set(s[2], italic);
        else byTag.set(s[1].toLowerCase(), italic);
      }
    }
  }
  return { byClass, byTag };
}

function readHtml(html: string, sheetNames: string[], encodeCell: EncodeCell): SheetItalics {
  const out: SheetItalics = new Map();
  const { byClass, byTag } = cssRules(html);
  const parser = new DOMParser();

  /** This element's own font-style setting, if it has one. */
  const own = (e: Element): boolean | null => {
    const inline = /font-style\s*:\s*(italic|oblique|normal)/i.exec(e.getAttribute('style') ?? '');
    if (inline) return inline[1].toLowerCase() !== 'normal';
    let v: boolean | null = null;
    for (const c of Array.from(e.classList)) if (byClass.has(c)) v = byClass.get(c)!;
    if (v !== null) return v;
    if (ITALIC_TAGS.has(e.tagName)) return true;
    return byTag.get(e.tagName.toLowerCase()) ?? null;
  };

  // Same table → sheet and cell placement as the spreadsheet library's HTML reader.
  const tables = html.match(/<table[\s\S]*?<\/table>/gi) ?? [];
  tables.forEach((tableHtml, ti) => {
    const name = sheetNames[ti];
    if (name === undefined) return;
    const set = new Set<string>();
    const body = tableHtml.replace(/<!--[\s\S]*?-->/g, '');
    const rows = body.split(/(?=<tr[^<>]*>)/i);
    const merges: { s: { r: number; c: number }; e: { r: number; c: number } }[] = [];
    let R = -1;
    let rowStyle: boolean | null = null;
    for (const chunk of rows) {
      const trTag = /^<tr[^<>]*>/i.exec(chunk);
      if (!trTag) continue;
      R++;
      let C = 0;
      const tr = parser.parseFromString(`<table>${trTag[0]}</tr></table>`, 'text/html').querySelector('tr');
      rowStyle = tr ? own(tr) : null;
      const content = chunk.slice(trTag[0].length).trim();
      if (!/^<t[dh]/i.test(content)) continue; // the library skips such rows too
      for (const raw of content.split(/<\/t[dh]>/i)) {
        const cell = raw.trim();
        if (!/<t[dh]/i.test(cell)) continue;
        for (let k = 0; k < merges.length; k++) {
          const m = merges[k];
          if (m.s.c === C && m.s.r < R && R <= m.e.r) {
            C = m.e.c + 1;
            k = -1;
          }
        }
        const doc = parser.parseFromString(`<table><tr>${cell.slice(cell.search(/<t[dh]/i))}</td></tr></table>`, 'text/html');
        const td = doc.querySelector('td, th');
        const cs = Number(td?.getAttribute('colspan')) || 1;
        const rs = Number(td?.getAttribute('rowspan')) || 0;
        if (rs > 1 || cs > 1) merges.push({ s: { r: R, c: C }, e: { r: R + (rs || 1) - 1, c: C + cs - 1 } });
        if (td && td.textContent?.trim()) {
          const runs: Run[] = [];
          const walker = doc.createTreeWalker(td, 4 /* NodeFilter.SHOW_TEXT */);
          for (let n = walker.nextNode(); n; n = walker.nextNode()) {
            let italic: boolean | null = null;
            for (let p = n.parentElement; p && italic === null; p = p === td ? null : p.parentElement) italic = own(p);
            runs.push({ text: n.textContent ?? '', italic });
          }
          if (allItalic(runs, rowStyle ?? byTag.get('td') ?? false)) set.add(encodeCell({ r: R, c: C }));
        }
        C += cs;
      }
    }
    out.set(name, set);
  });
  return out;
}
