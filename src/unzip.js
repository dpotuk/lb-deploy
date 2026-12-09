/**
 * Минимальный распаковщик ZIP (xlsx/docx — это zip) на одних встроенных модулях.
 * Читает центральный каталог и отдаёт нужные файлы. Deflate и stored.
 */
const zlib = require('zlib');

function findEOCD(buf) {
  for (let i = buf.length - 22; i >= 0 && i > buf.length - 22 - 65536; i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) return i;
  }
  return -1;
}

function entries(buf) {
  const eocd = findEOCD(buf);
  if (eocd < 0) throw new Error('Не ZIP-файл');
  const count = buf.readUInt16LE(eocd + 10);
  let off = buf.readUInt32LE(eocd + 16);
  const list = [];
  for (let n = 0; n < count; n++) {
    if (buf.readUInt32LE(off) !== 0x02014b50) break;
    const method = buf.readUInt16LE(off + 10);
    const compSize = buf.readUInt32LE(off + 20);
    const nameLen = buf.readUInt16LE(off + 28);
    const extraLen = buf.readUInt16LE(off + 30);
    const commLen = buf.readUInt16LE(off + 32);
    const localOff = buf.readUInt32LE(off + 42);
    const name = buf.toString('utf8', off + 46, off + 46 + nameLen);
    list.push({ name, method, compSize, localOff });
    off += 46 + nameLen + extraLen + commLen;
  }
  return list;
}

function readFile(buf, entry) {
  // данные лежат после локального заголовка
  const lh = entry.localOff;
  if (buf.readUInt32LE(lh) !== 0x04034b50) throw new Error('битый локальный заголовок');
  const nameLen = buf.readUInt16LE(lh + 26);
  const extraLen = buf.readUInt16LE(lh + 28);
  const start = lh + 30 + nameLen + extraLen;
  const raw = buf.slice(start, start + entry.compSize);
  return entry.method === 0 ? raw : zlib.inflateRawSync(raw);
}

function extract(buf, nameRe) {
  const es = entries(buf);
  const e = es.find((x) => nameRe.test(x.name));
  return e ? readFile(buf, e).toString('utf8') : '';
}

// xlsx → массив строк (первый лист), с учётом sharedStrings
function xlsxRows(buf) {
  const shared = [];
  const ss = extract(buf, /^xl\/sharedStrings\.xml$/);
  if (ss) for (const m of ss.matchAll(/<si>([\s\S]*?)<\/si>/g)) {
    const text = [...m[1].matchAll(/<t[^>]*>([\s\S]*?)<\/t>/g)].map((x) => x[1]).join('');
    shared.push(unxml(text));
  }
  let sheet = extract(buf, /^xl\/worksheets\/sheet1\.xml$/) || extract(buf, /^xl\/worksheets\/.*\.xml$/);
  const rows = [];
  for (const rm of sheet.matchAll(/<row[^>]*>([\s\S]*?)<\/row>/g)) {
    const cells = [];
    for (const cm of rm[1].matchAll(/<c\b([^>]*)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
      const attrs = cm[1] || '';
      const inner = cm[2] || '';
      const col = colNum((attrs.match(/\br="([A-Z]+)\d+"/) || [])[1]);
      const type = (attrs.match(/\bt="([a-z]+)"/) || [])[1];
      const vm = inner.match(/<v>([\s\S]*?)<\/v>/);
      const im = inner.match(/<is>([\s\S]*?)<\/is>/);
      let val = vm ? vm[1] : im ? [...im[1].matchAll(/<t[^>]*>([\s\S]*?)<\/t>/g)].map((x) => x[1]).join('') : '';
      val = unxml(val);
      if (type === 's') val = shared[Number(val)] ?? '';
      if (col != null) cells[col] = val; else cells.push(val);
    }
    rows.push(Array.from({ length: cells.length }, (_, i) => cells[i] ?? ''));
  }
  return rows;
}

function docxText(buf) {
  const xml = extract(buf, /^word\/document\.xml$/);
  return unxml(xml.replace(/<w:p[ >]/g, '\n<w:p ').replace(/<w:tab\/>/g, '\t').replace(/<[^>]+>/g, ''));
}

const colNum = (a) => (a ? [...a].reduce((n, ch) => n * 26 + (ch.charCodeAt(0) - 64), 0) - 1 : null);
const unxml = (s) => String(s || '').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&#(\d+);/g, (_, d) => String.fromCharCode(+d)).replace(/&amp;/g, '&');

module.exports = { xlsxRows, docxText, extract };
