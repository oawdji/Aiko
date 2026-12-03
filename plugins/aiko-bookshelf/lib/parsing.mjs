import path from 'node:path';
import { inflateRawSync } from 'node:zlib';

/**
 * 书籍解析与切块（纯函数，零依赖——bookshelf 插件从 index.mjs 拆出）：
 * - TXT：UTF-8 严格解码 + 章节正则识别，无章节标记则整本一块；
 * - EPUB：手写 zip 中央目录解析（无第三方依赖），按 spine 抽正文；
 * - 切块：章节内 800~1200 字，段落边界优先，末块过短并入上一章。
 */

const CHAPTER_RE = /^(第[一二三四五六七八九十百千零0-9]+[章卷回节部]|序章|序言|楔子|尾声|后记|CHAPTER\s+[0-9IVXLC]+).*$/im;
const CHUNK_TARGET = 1000;
const MAX_EPUB_ENTRY_BYTES = 8 * 1024 * 1024;

export function parseTxt(buf) {
  const text = new TextDecoder('utf-8', { fatal: true }).decode(buf);
  const lines = text.split(/\r?\n/);
  const chapters = [];
  let current = { title: null, lines: [] };
  for (const line of lines) {
    if (CHAPTER_RE.test(line.trim())) {
      if (current.lines.some((part) => part.trim())) chapters.push(current);
      current = { title: line.trim(), lines: [] };
    } else {
      current.lines.push(line);
    }
  }
  if (current.lines.some((part) => part.trim())) chapters.push(current);
  return chapters.length > 0 ? chapters : [{ title: null, lines }];
}

export function parseEpub(buf) {
  let eocd = -1;
  for (let i = buf.length - 22; i >= 0 && i > buf.length - 66_000; i -= 1) {
    if (buf.readUInt32LE(i) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw new Error('epub: zip EOCD not found');
  const count = buf.readUInt16LE(eocd + 10);
  const cdOffset = buf.readUInt32LE(eocd + 16);
  const entries = new Map();
  let pointer = cdOffset;
  for (let i = 0; i < count; i += 1) {
    if (pointer + 46 > buf.length || buf.readUInt32LE(pointer) !== 0x02014b50) {
      throw new Error('epub: invalid central directory');
    }
    const method = buf.readUInt16LE(pointer + 10);
    const compressedSize = buf.readUInt32LE(pointer + 20);
    const nameLength = buf.readUInt16LE(pointer + 28);
    const extraLength = buf.readUInt16LE(pointer + 30);
    const commentLength = buf.readUInt16LE(pointer + 32);
    const localOffset = buf.readUInt32LE(pointer + 42);
    const name = buf.slice(pointer + 46, pointer + 46 + nameLength).toString('utf8');
    entries.set(name, { method, compressedSize, localOffset });
    pointer += 46 + nameLength + extraLength + commentLength;
  }

  const readEntry = (name) => {
    const entry = entries.get(name);
    if (!entry) throw new Error(`epub: missing ${name}`);
    const offset = entry.localOffset;
    if (offset + 30 > buf.length || buf.readUInt32LE(offset) !== 0x04034b50) {
      throw new Error(`epub: invalid local header for ${name}`);
    }
    const method = buf.readUInt16LE(offset + 8);
    const nameLength = buf.readUInt16LE(offset + 26);
    const extraLength = buf.readUInt16LE(offset + 28);
    const start = offset + 30 + nameLength + extraLength;
    const end = start + entry.compressedSize;
    if (end > buf.length) throw new Error(`epub: truncated entry ${name}`);
    const data = buf.slice(start, end);
    if (method === 0) return data;
    if (method === 8) return inflateRawSync(data, { maxOutputLength: MAX_EPUB_ENTRY_BYTES });
    throw new Error(`epub: unsupported compression method ${method}`);
  };

  const container = readEntry('META-INF/container.xml').toString('utf8');
  const opfPath = container.match(/full-path="([^"]+)"/)?.[1];
  if (!opfPath) throw new Error('epub: rootfile not found');
  const opfDir = path.posix.dirname(opfPath);
  const opf = readEntry(opfPath).toString('utf8');
  const manifest = new Map();
  for (const match of opf.matchAll(/<item\b[^>]*>/g)) {
    const id = match[0].match(/\bid="([^"]+)"/)?.[1];
    const href = match[0].match(/\bhref="([^"]+)"/)?.[1];
    if (id && href) manifest.set(id, href);
  }
  const spine = [...opf.matchAll(/<itemref\b[^>]*\bidref="([^"]+)"/g)].map((match) => match[1]);
  const decode = (value) =>
    value
      .replace(/&amp;/g, '&')
      .replace(/&lt;/g, '<')
      .replace(/&gt;/g, '>')
      .replace(/&quot;/g, '"')
      .replace(/&#39;/g, "'")
      .replace(/&nbsp;/g, ' ');
  const chapters = [];
  for (const idref of spine) {
    const href = manifest.get(idref);
    if (!href) continue;
    const htmlPath = decodeURIComponent(path.posix.join(opfDir, href));
    let html;
    try {
      html = readEntry(htmlPath).toString('utf8');
    } catch {
      continue;
    }
    const title = html.match(/<h[1-3][^>]*>([\s\S]*?)<\/h[1-3]>/)?.[1];
    const text = decode(
      html
        .replace(/<(script|style)[\s\S]*?<\/\1>/gi, '')
        .replace(/<[^>]+>/g, '\n'),
    ).replace(/\n{3,}/g, '\n\n').trim();
    if (text) chapters.push({ title: decode((title || '').trim()) || null, lines: text.split('\n') });
  }
  if (chapters.length === 0) throw new Error('epub: no text content');
  return chapters;
}

export function chunkChapters(chapters) {
  const chunks = [];
  let index = 0;
  for (const chapter of chapters) {
    let buffer = [];
    let size = 0;
    const flush = () => {
      if (buffer.length === 0) return;
      chunks.push({ index: index++, chapter: chapter.title, content: buffer.join('\n').trim() });
      buffer = [];
      size = 0;
    };
    for (const paragraph of chapter.lines.filter((line) => line.trim())) {
      let rest = paragraph.trim();
      while (rest.length > CHUNK_TARGET * 1.4) {
        buffer.push(rest.slice(0, CHUNK_TARGET));
        rest = rest.slice(CHUNK_TARGET);
        flush();
      }
      if (buffer.length > 0 && size + rest.length > CHUNK_TARGET * 1.4) flush();
      buffer.push(rest);
      size += rest.length;
      if (size >= CHUNK_TARGET) flush();
    }
    flush();
  }
  if (chunks.length >= 2) {
    const last = chunks[chunks.length - 1];
    const previous = chunks[chunks.length - 2];
    if (last.content.length < 200 && last.chapter === previous.chapter) {
      previous.content += `\n${last.content}`;
      chunks.pop();
    }
  }
  return chunks;
}
