import { execFile } from 'node:child_process';
import { lstat, mkdtemp, readFile, rename, rm } from 'node:fs/promises';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { checkPath, cleanEnvironment } from './course-files.mjs';

const script = fileURLToPath(new URL('../skills/textbook-parse/scripts/read-pages.mjs', import.meta.url));
const run = promisify(execFile);
const jobs = new Map();
let queue = Promise.resolve();

export async function textbookStorage(context) {
  const root = context.courseDir;
  const pdf = await checkPath(root, resolve(root, 'textbook.pdf'));
  const info = await lstat(pdf);
  const hash = /^[a-f0-9]{64}$/.test(context.sha256) ? context.sha256 : 'local';
  const key = ['v1', hash, info.size, Math.trunc(info.mtimeMs)].join('-');
  const dir = await checkPath(root, resolve(root, 'textbook'));
  return { pdf, dir, cache: resolve(dir, 'page-cache', key), index: resolve(dir, 'index-' + key) };
}

async function readManifest(root, directory) {
  const path = await checkPath(root, resolve(directory, 'index.json'));
  const record = JSON.parse(await readFile(path, 'utf8'));
  if (!Number.isSafeInteger(record.totalPages) || !Number.isSafeInteger(record.textPages)
      || record.totalPages < 1 || record.textPages < 0 || record.textPages > record.totalPages) {
    throw new Error('教材索引的页数无效。');
  }
  return record;
}

async function build(context, signal) {
  signal.throwIfAborted();
  const { pdf, dir, index } = await textbookStorage(context);
  try { return await readManifest(dir, index); }
  catch (error) { if (error.code !== 'ENOENT') throw error; }
  const out = await mkdtemp(resolve(dir, '.indexing-'));
  try {
    const env = await cleanEnvironment(resolve(out, '.runtime'));
    await run(process.execPath, [script,'--pdf',pdf,'--out',out,'--index'], { cwd: out, env, signal, timeout: 300000 });
    const result = await readManifest(dir, out);
    signal.throwIfAborted();
    await rename(out, index);
    return result;
  } finally {
    await rm(out, { recursive: true, force: true });
  }
}

export function indexTextbook(context) {
  const key = context.courseDir;
  if (jobs.has(key)) return jobs.get(key).promise;
  const controller = new AbortController();
  const promise = queue.then(() => build(context, controller.signal)).finally(() => jobs.delete(key));
  // 排队只等待前一项结束，错误仍通过原 promise 交给发起请求的界面。
  queue = promise.then(() => undefined, () => undefined);
  jobs.set(key, { controller, promise });
  return promise;
}

export function stopTextbookIndexes() {
  for (const job of jobs.values()) job.controller.abort();
}
