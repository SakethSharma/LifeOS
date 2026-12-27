/**
 * Test helper: reads the text of each page of a PDF produced by pdfmake
 * (pdfkit), so tests can check what is really printed on every page. It
 * understands what pdfkit writes: Flate-compressed content streams, embedded
 * fonts with ToUnicode maps, hex-string Tj/TJ text and form XObjects.
 * Not a general PDF parser.
 */
import { inflateSync } from 'node:zlib';

interface PdfObject {
  dict: string;
  stream: Buffer | null;
}

function parseObjects(pdf: Buffer): Map<number, PdfObject> {
  const text = pdf.toString('latin1');
  const objects = new Map<number, PdfObject>();
  const re = /(\d+) 0 obj\s*/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text))) {
    const start = m.index + m[0].length;
    const end = text.indexOf('endobj', start);
    const body = text.slice(start, end);
    const s = body.indexOf('stream');
    let stream: Buffer | null = null;
    let dict = body;
    if (s >= 0 && /^stream\r?\n/.test(body.slice(s))) {
      dict = body.slice(0, s);
      const dataStart = s + (body[s + 6] === '\r' ? 8 : 7);
      const dataEnd = body.lastIndexOf('endstream');
      let raw = Buffer.from(body.slice(dataStart, dataEnd), 'latin1');
      const len = /\/Length (\d+)(?!\s+0\s+R)/.exec(dict);
      if (len) raw = raw.subarray(0, Number(len[1]));
      stream = /\/FlateDecode/.test(dict) ? inflateSync(raw) : raw;
    }
    objects.set(Number(m[1]), { dict, stream });
    re.lastIndex = end;
  }
  return objects;
}

function ref(dict: string, key: string): number | null {
  const m = new RegExp(`/${key}\\s+(\\d+) 0 R`).exec(dict);
  return m ? Number(m[1]) : null;
}

/** "<< ... >>" content of a named sub-dictionary, resolving an indirect reference. */
function subDict(objects: Map<number, PdfObject>, dict: string, key: string): string {
  const r = ref(dict, key);
  if (r !== null) return objects.get(r)?.dict ?? '';
  const at = dict.indexOf(`/${key}`);
  if (at < 0) return '';
  let i = dict.indexOf('<<', at);
  if (i < 0) return '';
  let depth = 0;
  const start = i;
  for (; i < dict.length; i++) {
    if (dict.startsWith('<<', i)) {
      depth++;
      i++;
    } else if (dict.startsWith('>>', i)) {
      depth--;
      i++;
      if (depth === 0) return dict.slice(start, i + 1);
    }
  }
  return '';
}

function namedRefs(d: string): Map<string, number> {
  const out = new Map<string, number>();
  for (const m of d.matchAll(/\/([A-Za-z0-9_.+-]+)\s+(\d+) 0 R/g)) out.set(m[1], Number(m[2]));
  return out;
}

function toUnicodeMap(cmap: string): Map<number, string> {
  const map = new Map<number, string>();
  const hex = (raw: string) => {
    const h = raw.replace(/\s+/g, '');
    let s = '';
    for (let i = 0; i + 4 <= h.length; i += 4) s += String.fromCharCode(parseInt(h.slice(i, i + 4), 16));
    return s;
  };
  for (const block of cmap.matchAll(/beginbfchar([\s\S]*?)endbfchar/g)) {
    for (const m of block[1].matchAll(/<([0-9a-fA-F]+)>\s*<([0-9a-fA-F\s]+)>/g)) map.set(parseInt(m[1], 16), hex(m[2]));
  }
  for (const block of cmap.matchAll(/beginbfrange([\s\S]*?)endbfrange/g)) {
    for (const m of block[1].matchAll(/<([0-9a-fA-F]+)>\s*<([0-9a-fA-F]+)>\s*(\[[^\]]*\]|<[0-9a-fA-F]+>)/g)) {
      const lo = parseInt(m[1], 16);
      const hi = parseInt(m[2], 16);
      if (m[3].startsWith('[')) {
        [...m[3].matchAll(/<([0-9a-fA-F\s]+)>/g)].forEach((x, i) => map.set(lo + i, hex(x[1])));
      } else {
        const base = hex(m[3].slice(1, -1));
        for (let c = lo; c <= hi; c++) map.set(c, base.slice(0, -1) + String.fromCharCode(base.charCodeAt(base.length - 1) + (c - lo)));
      }
    }
  }
  return map;
}

function decodeHex(h: string, map: Map<number, string> | undefined): string {
  let s = '';
  const width = 4; // pdfkit writes 2-byte glyph codes for embedded fonts
  for (let i = 0; i + width <= h.length; i += width) {
    const code = parseInt(h.slice(i, i + width), 16);
    s += map?.get(code) ?? '';
  }
  return s;
}

function contentText(objects: Map<number, PdfObject>, content: string, resources: string, depth = 0): string {
  const fonts = namedRefs(subDict(objects, resources, 'Font'));
  const xobjects = namedRefs(subDict(objects, resources, 'XObject'));
  const maps = new Map<string, Map<number, string>>();
  const mapFor = (name: string) => {
    if (!maps.has(name)) {
      const f = objects.get(fonts.get(name) ?? -1);
      const tu = f ? ref(f.dict, 'ToUnicode') : null;
      const stream = tu !== null ? objects.get(tu)?.stream : null;
      maps.set(name, stream ? toUnicodeMap(stream.toString('latin1')) : new Map());
    }
    return maps.get(name);
  };
  let font = '';
  let out = '';
  const tokens = /\/([A-Za-z0-9_.+-]+)\s+[\d.]+\s+Tf|\[((?:[^\]\\]|\\.)*)\]\s*TJ|<([0-9a-fA-F]*)>\s*Tj|\/([A-Za-z0-9_.+-]+)\s+Do|\bET\b/g;
  for (const m of content.matchAll(tokens)) {
    if (m[1]) font = m[1];
    else if (m[2] !== undefined) for (const h of m[2].matchAll(/<([0-9a-fA-F]*)>/g)) out += decodeHex(h[1], mapFor(font));
    else if (m[3] !== undefined) out += decodeHex(m[3], mapFor(font));
    else if (m[4] && depth < 4) {
      const x = objects.get(xobjects.get(m[4]) ?? -1);
      if (x?.stream && /\/Subtype\s*\/Form/.test(x.dict)) out += contentText(objects, x.stream.toString('latin1'), subDict(objects, x.dict, 'Resources') || x.dict, depth + 1);
    } else out += '\n';
  }
  return out;
}

interface PdfPage {
  content: string;
  resources: string;
}

function pdfPages(objects: Map<number, PdfObject>): PdfPage[] {
  const catalog = [...objects.values()].find((o) => /\/Type\s*\/Catalog/.test(o.dict));
  if (!catalog) throw new Error('No PDF catalog');
  const pages: number[] = [];
  const walk = (id: number) => {
    const o = objects.get(id);
    if (!o) return;
    if (/\/Type\s*\/Pages/.test(o.dict)) {
      const kids = /\/Kids\s*\[([^\]]*)\]/.exec(o.dict)?.[1] ?? '';
      for (const k of kids.matchAll(/(\d+) 0 R/g)) walk(Number(k[1]));
    } else pages.push(id);
  };
  walk(ref(catalog.dict, 'Pages') ?? -1);
  return pages.map((id) => {
    const page = objects.get(id)!;
    const list = /\/Contents\s*\[([^\]]*)\]/.exec(page.dict)?.[1];
    const contentIds = list ? [...list.matchAll(/(\d+) 0 R/g)].map((x) => Number(x[1])) : [ref(page.dict, 'Contents') ?? -1];
    const content = contentIds.map((c) => objects.get(c)?.stream?.toString('latin1') ?? '').join('\n');
    return { content, resources: subDict(objects, page.dict, 'Resources') || page.dict };
  });
}

/** The text of every page, in page order. */
export function pdfPageTexts(pdf: Buffer): string[] {
  const objects = parseObjects(pdf);
  return pdfPages(objects).map((p) => contentText(objects, p.content, p.resources));
}

/** The raw (decompressed) drawing commands of every page, in page order. */
export function pdfPageContents(pdf: Buffer): string[] {
  return pdfPages(parseObjects(pdf)).map((p) => p.content);
}
