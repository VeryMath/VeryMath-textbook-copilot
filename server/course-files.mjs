import { lstat, mkdir } from 'node:fs/promises';
import { isAbsolute, relative, resolve, sep } from 'node:path';

export function inside(root, path) {
  const local = relative(root, path);
  return local === '' || (!isAbsolute(local) && local !== '..' && !local.startsWith(`..${sep}`));
}

export async function checkPath(root, path, allowMissing = false) {
  if (!inside(root, path)) throw new Error('文件超出本次任务允许的目录。');
  let current = root;
  for (const part of ['', ...relative(root, path).split(sep).filter(Boolean)]) {
    if (part) current = resolve(current, part);
    let info;
    try { info = await lstat(current); }
    catch (error) { if (allowMissing && error.code === 'ENOENT') return path; throw error; }
    if (info.isSymbolicLink() || info.isFile() && info.nlink > 1) throw new Error('任务文件不能使用链接文件。');
  }
  return path;
}

export async function cleanEnvironment(directory) {
  await mkdir(directory, { recursive: true, mode: 0o700 });
  return { PATH: '/usr/bin:/bin', HOME: directory, USERPROFILE: directory, TMPDIR: directory, TMP: directory, TEMP: directory,
    ...(process.platform === 'win32' ? { SystemRoot: process.env.SystemRoot, WINDIR: process.env.WINDIR } : {}),
    ...(process.env.ELECTRON_RUN_AS_NODE === '1' ? { ELECTRON_RUN_AS_NODE: '1' } : {}) };
}
