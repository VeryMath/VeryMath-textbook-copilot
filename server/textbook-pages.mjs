import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { lstat, mkdir, mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { checkPath, cleanEnvironment } from './course-files.mjs';
import { ocrLanguage, recognizeImage } from './reference-text.mjs';
import { textbookStorage } from './textbook-index.mjs';
import {pageChanged} from './learning/index-changes.mjs';

const execute = promisify(execFile);
const script = fileURLToPath(new URL('../skills/textbook-parse/scripts/read-pages.mjs', import.meta.url));
const pageLimit = 1024 * 1024;

async function existingFile(root, path, signal) {
  signal.throwIfAborted();
  try {
    await checkPath(root, path);
    const info = await lstat(path);
    if (!info.isFile() || info.size > pageLimit) throw new Error('教材页面文件超出读取范围。');
    return await readFile(path, { encoding: 'utf8', signal });
  } catch (error) {
    if (error.code === 'ENOENT') return undefined;
    throw error;
  }
}

async function pageFromDisk(root, cache, index, page, signal) {
  const raw = await existingFile(root, resolve(cache, page + '.json'), signal);
  if (raw !== undefined) {
    const entry = JSON.parse(raw);
    if (entry.page !== page || !['text', 'ocr'].includes(entry.source) || !entry.text?.trim()) throw new Error('教材页面缓存无效。');
    return entry;
  }
  const reader = await existingFile(root, resolve(root, 'textbook/pages', page + '.txt'), signal);
  if (reader?.trim()) return { page, text: reader, source: 'text' };
  const native = await existingFile(root, resolve(index, page + '.txt'), signal);
  if (native?.trim()) return { page, text: native, source: 'text' };
  const base = resolve(root, 'outputs/.build/textbook-content', 'page-' + page);
  const blocks = await existingFile(root, base + '.json', signal);
  if (blocks) {
    const entry = JSON.parse(blocks);
    if (entry.page === page && entry.scope !== 'selection' && Array.isArray(entry.blocks)) {
      const text = entry.blocks.map(b => [b.title, b.content, b.note].filter(t => typeof t === 'string').join('\n')).join('\n');
      if (text.trim()) return { page, text, source: 'structured' };
    }
  }
  const recognized = await existingFile(root, base + '-chi.txt', signal);
  if (recognized?.trim()) return { page, text: recognized, source: 'ocr' };
  const legacy = await existingFile(root, base + '.txt', signal);
  if (legacy?.trim()) return { page, text: legacy, source: 'legacy' };
  // 空结果单独标记，任何一种已有正文都优先于该记录。
  const empty = await existingFile(root, resolve(cache,page+'.empty.json'),signal);
  if (empty) {
    const marker = JSON.parse(empty);
    if (marker.page !== page || marker.source !== 'empty') throw new Error('教材页识别记录无效。');
    return {page,source:'empty',text:'',needsVisualReading:true};
  }
}

const compactTitle = value => value.normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');

async function attachOutlineTitles(root, pages, signal) {
  if (!pages.some(item => item.source === 'ocr')) return;
  const raw = await existingFile(root, resolve(root,'textbook/outline.json'), signal);
  if (raw === undefined) return;
  const outline = JSON.parse(raw);
  for (const item of pages) {
    if (item.source !== 'ocr') continue;
    const titles = outline.filter(entry => entry.page === item.page && typeof entry.title === 'string')
      .map(entry => entry.title.trim()).filter(Boolean);
    if (!titles.length) continue;
    const head = compactTitle(item.text.slice(0,240));
    item.outlineTitles = titles;
    item.headingUnconfirmed = !titles.some(title => {
      const key = compactTitle(title.replace(/^第\s*[\d一二三四五六七八九十百零〇两]+\s*[章节篇]/u, ''));
      return key && head.includes(key);
    });
  }
}

export async function cachedPage(context, page, signal = new AbortController().signal) {
  if (!Number.isSafeInteger(page) || page < 1 || (context.totalPages && page > context.totalPages)) {
    throw Object.assign(new Error('页码超出教材范围。'), {status:400});
  }
  const {cache,index} = await textbookStorage(context);
  const item = await pageFromDisk(context.courseDir, cache, index, page, signal);
  if (!item) return {page,source:'unread',text:''};
  const result = {page,source:item.source,text:item.text};
  await attachOutlineTitles(context.courseDir, [result], signal);
  return result;
}

async function saveExtracted(root, cache, entry, signal) {
  if (!entry.text?.trim() && entry.source !== 'empty') return;
  const body = JSON.stringify(entry);
  if (Buffer.byteLength(body) > pageLimit) throw new Error('单页正文过长，无法保存。');
  await checkPath(root, cache, true);
  await mkdir(cache, { recursive: true, mode: 0o700 });
  const path = await checkPath(root, resolve(cache, entry.page + (entry.source === 'empty' ? '.empty.json' : '.json')), true);
  const temp = resolve(cache, '.writing-' + randomUUID());
  try {
    await writeFile(temp, body, { signal, flag: 'wx', mode: 0o600 });
    signal.throwIfAborted();
    await rename(temp, path);
    pageChanged(root,entry.page);
  } finally {
    await rm(temp, { force: true });
  }
}

async function extract(pdf, out, start, end, images, signal) {
  const env = await cleanEnvironment(resolve(out, '.runtime'));
  await execute(process.execPath, [script, '--pdf', pdf, '--start', String(start), '--end', String(end),
    '--images', images, '--out', out], { cwd: out, env, signal, timeout: 120000, maxBuffer: 20 * pageLimit });
  return JSON.parse(await readFile(resolve(out, 'source.json'), { encoding: 'utf8', signal }));
}

export async function readTextbookPages(context, params, signal = new AbortController().signal, taskDir) {
  const { courseDir: root, totalPages } = context;
  const { start, end, images = 'none' } = params;
  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < 1 || end < start
      || end - start >= 30 || (totalPages && end > totalPages)) throw new Error('请选择教材范围内连续的 1 至 30 页。');
  if (!['none', 'pages', 'all'].includes(images)) throw new Error('无效的图片模式。');
  signal.throwIfAborted();
  const { pdf, cache, index } = await textbookStorage(context);
  const pages = [];
  for (let p = start; p <= end; p++) {
    const page = await pageFromDisk(root, cache, index, p, signal);
    pages.push(params.retryEmpty && page?.source === 'empty' ? undefined : page);
  }
  if (images === 'none' && pages.every(Boolean)) {
    await attachOutlineTitles(root, pages, signal);
    return { start, end, totalPages, pages };
  }
  const parent = await checkPath(root, taskDir ?? resolve(root, 'textbook'));
  const out = await mkdtemp(resolve(parent, '.read-'));
  let keep = false;
  try {
    const source = await extract(pdf, out, start, end, images, signal);
    const env = { ...await cleanEnvironment(resolve(out, '.runtime')), PATH: process.env.PATH, OMP_THREAD_LIMIT: '1',
      ...(process.env.TESSDATA_PREFIX ? { TESSDATA_PREFIX: process.env.TESSDATA_PREFIX } : {}) };
    let language;
    for (const [i, item] of source.pages.entries()) {
      signal.throwIfAborted();
      if (!pages[i]) {
        const page = item.page;
        let text = item.text;
        let origin = 'text';
        if (!text.trim() && images === 'none') {
          await context.onProgress?.(`正在识别 PDF 第 ${page} 页的文字…`);
          language ??= await ocrLanguage(signal, env);
          const dir = resolve(out, 'ocr-' + page);
          const rendered = await extract(pdf, dir, page, page, 'pages', signal);
          const preview = resolve(dir, rendered.pages[0].preview);
          text = await recognizeImage(preview, language, signal, env);
          origin = text.trim() ? 'ocr' : 'empty';
        }
        const entry = { page, text, source: origin, needsVisualReading: !text.trim() };
        if (origin === 'ocr' && language.message) entry.warning = language.message;
        await saveExtracted(root, cache, entry, signal);
        pages[i] = entry;
      }
      if (images !== 'none') Object.assign(pages[i], { preview: item.preview, images: item.images, notes: item.notes });
    }
    signal.throwIfAborted();
    await attachOutlineTitles(root,pages,signal);
    keep = Boolean(taskDir && images !== 'none');
    return { start, end, totalPages: source.totalPages, pages, ...(keep ? { directory: out } : {}) };
  } finally {
    if (!keep) await rm(out, { recursive: true, force: true });
  }
}
