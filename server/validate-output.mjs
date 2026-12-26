import { lstat, readFile } from 'node:fs/promises';
import { extname } from 'node:path';
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';
import { openPromise } from 'yauzl';

function invalid(message) {
  throw Object.assign(new Error(message), { status: 400 });
}

export async function validateOutputFile(path) {
  const info = await lstat(path);
  if (!info.isFile() || !info.size) invalid('生成资料包含空文件或无效文件。');
  if (info.size > 100 * 1024 * 1024) invalid('生成文件超过 100 MiB。');
  const ext = extname(path).toLowerCase();
  if (ext === '.pdf') {
    const loading = getDocument({ data: new Uint8Array(await readFile(path)), isEvalSupported: false, verbosity: 0, stopAtErrors: true });
    try {
      const pdf = await loading.promise;
      if (!pdf.numPages) invalid('课件 PDF 没有页面。');
      await pdf.getPage(1);
      if (pdf.numPages > 1) await pdf.getPage(pdf.numPages);
    } finally { await loading.destroy(); }
  } else if (ext === '.zip') {
    const zip = await openPromise(path, { lazyEntries: true, strictFileNames: true });
    try {
      if (!zip.entryCount) invalid('源码压缩包没有内容。');
      let hasSource = false;
      for await (const entry of zip.eachEntry()) {
        if (!entry.fileName.endsWith('/') && entry.uncompressedSize) hasSource = true;
      }
      if (!hasSource) invalid('源码压缩包中没有可读取的文件。');
    } finally { zip.close(); }
  }
}
