import { Type } from 'typebox';
import { randomUUID } from 'node:crypto';
import { defineTool, createExtensionRuntime } from '@earendil-works/pi-coding-agent';
import { readFile, writeFile, readdir, mkdir, lstat, realpath, copyFile } from 'node:fs/promises';
import { canPrintSlides, printSlidePdf } from './slide-pdf.mjs';
import { createWriteStream } from 'node:fs';
import { pipeline } from 'node:stream/promises';
import { resolve, relative, dirname, extname, sep } from 'node:path';
import { checkPath, inside, cleanEnvironment } from './course-files.mjs';
import { readTextbookPages } from './textbook-pages.mjs';
import { withConfirmedFormulas } from './learning/formulas.mjs';
import { fileURLToPath } from 'node:url';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import yauzl from 'yauzl';
import yazl from 'yazl';
import { validateMindmap } from '../skills/mindmap/scripts/validate-mindmap.mjs';
import { validateKnowledgeGraph } from '../skills/knowledge-graph/scripts/validate-knowledge-graph.mjs';
import { getReadingScope } from '../shared/reading-scope.mjs';

const execute = promisify(execFile);
const readPagesScript = fileURLToPath(new URL('../skills/textbook-parse/scripts/read-pages.mjs', import.meta.url));
const maxFileBytes = 20 * 1024 * 1024;
const maxArchiveBytes = 100 * 1024 * 1024;
const outputKinds = ['notes', 'slides', 'quizzes', 'mindmaps', 'knowledge-graphs', 'files'];
const textExtensions = new Set(['.md', '.txt', '.json', '.tex', '.csv', '.svg', '.log']);
function fail(message) { throw new Error(message); }

export function createCourseResourceLoader(instructions, skills) {
  const extensions = { extensions: [], errors: [], runtime: createExtensionRuntime() };
  return {
    getExtensions: () => extensions,
    getSkills: () => ({ skills, diagnostics: [] }),
    getPrompts: () => ({ prompts: [], diagnostics: [] }),
    getThemes: () => ({ themes: [], diagnostics: [] }),
    getAgentsFiles: () => ({ agentsFiles: [] }),
    getSystemPrompt: () => instructions, getSystemPromptSource: () => undefined,
    getAppendSystemPrompt: () => [], getAppendSystemPromptSources: () => [],
    extendResources: () => fail('课程会话不允许加载外部资源。'), reload: async () => {},
  };
}

async function pageRange(request, textbookDir, totalPages) {
  if (['none', 'selection'].includes(request.scope)) return null;
  if (request.scope === 'range') return { ...request.pageRange };
  if (request.scope === 'page') return { start: request.page, end: request.page };
  if (request.scope === 'book') return { start: 1, end: totalPages || Number.MAX_SAFE_INTEGER };
  const path = await checkPath(textbookDir, resolve(textbookDir, 'outline.json'));
  const outline = JSON.parse(await readFile(path, 'utf8'));
  const scope = getReadingScope(outline, request.page, totalPages);
  const selected = request.scope === 'chapter' ? scope.chapterRange : scope.sectionRange;
  if (!selected) fail('当前目录无法确定所选章或节，请选择指定页码。');
  return selected;
}

export async function createPiTools(context) {
  const { request, resultId, resultPath, references = [], skillPaths = [], artifactFiles = [], signal } = context;
  const courseDir = await realpath(context.courseDir);
  const outputsDir = await checkPath(courseDir, resolve(courseDir, 'outputs'));
  const textbookDir = await checkPath(courseDir, resolve(courseDir, 'textbook'));
  const taskDir = resolve(outputsDir, '.build', `task-${resultId}`);
  const writeRoots = [taskDir, ...outputKinds.map(kind => resolve(outputsDir, kind, resultId))];
  for (const root of writeRoots) {
    await checkPath(outputsDir, root, true);
    await mkdir(root, { recursive: true, mode: 0o700 });
  }
  const range = await pageRange(request, textbookDir, context.totalPages);
  const readFiles = new Map(), readRoots = [];
  for (const skill of skillPaths) {
    const path = resolve(skill.path);
    await checkPath(dirname(path), path);
    if (skill.bundled) readRoots.push(dirname(path));
    else readFiles.set(path, dirname(path));
  }
  for (const reference of references) for (const path of [reference.path, reference.textPath].filter(Boolean)) {
    await checkPath(courseDir, path); readFiles.set(path, courseDir);
  }
  for (const path of artifactFiles) {
    await checkPath(outputsDir, path); readFiles.set(path, outputsDir);
  }
  if (range) readFiles.set(resolve(textbookDir, 'outline.json'), textbookDir);
  const pending = resolve(resultPath);
  if (pending !== resolve(outputsDir, `pending-${resultId}.json`)) fail('结果文件位置无效。');
  readFiles.set(pending, outputsDir);

  async function readablePath(value) {
    if (typeof value !== 'string' || value.includes('\0')) fail('文件路径无效。');
    const path = resolve(courseDir, value);
    const root = readFiles.get(path) || [...writeRoots, ...readRoots].find(item => inside(item, path));
    if (!root) fail('只能读取本次选定资料、Skill 和本次生成文件。');
    return checkPath(root, path);
  }
  async function writablePath(value) {
    if (typeof value !== 'string' || value.includes('\0')) fail('文件路径无效。');
    const path = resolve(outputsDir, value);
    const root = path === pending ? outputsDir : writeRoots.find(item => inside(item, path));
    if (!root) fail('只能写入本次任务的输出目录。');
    return checkPath(root, path, true);
  }
  const response = value => ({ content: [{ type: 'text', text: typeof value === 'string' ? value : JSON.stringify(value) }], details: {} });
  const tool = (name, description, parameters, operation) => defineTool({ name, label: name, description, parameters,
    execute: async (_id, params, toolSignal) => {
      signal?.throwIfAborted(); toolSignal?.throwIfAborted();
      return operation(params, signal && toolSignal ? AbortSignal.any([signal, toolSignal]) : signal || toolSignal);
    } });
  async function parsePdf(path, start, end, images, folder, taskSignal) {
    if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < 1 || end < start || end - start >= 30) fail('每次读取 1 至 30 页，页码必须有效。');
    const out = await writablePath(resolve(taskDir, folder));
    await mkdir(out, { recursive: true, mode: 0o700 });
    await execute(process.execPath, [readPagesScript, '--pdf', path, '--start', String(start), '--end', String(end), '--images', images || 'none', '--out', out], {
      cwd: taskDir, env: await cleanEnvironment(resolve(taskDir, '.runtime')), signal: taskSignal, timeout: 120000, maxBuffer: maxFileBytes,
    });
    const source = JSON.parse(await readFile(await checkPath(taskDir, resolve(out, 'source.json')), 'utf8'));
    return response({ ...source, directory: out });
  }

  const tools = [
    tool('read_textbook_pages', '读取本次允许范围内的教材页面，每次最多 30 页。selection 与 none 范围不读取原 PDF。', Type.Object({
      start: Type.Integer({ minimum: 1 }), end: Type.Integer({ minimum: 1 }), images: Type.Optional(Type.Union(['none', 'pages', 'all'].map(value => Type.Literal(value)))),
    }), async (params, taskSignal) => {
      if (!range || params.start < range.start || params.end > range.end) fail('页码超出本次选定的教材范围。');
      context.trace?.readPages(params.start, params.end, params.images);
      taskSignal?.throwIfAborted();
      const result=await readTextbookPages({ ...context, courseDir },params,taskSignal,taskDir);
      result.pages=await withConfirmedFormulas(context,result.pages);
      return response(result);
    }),
    tool('read_reference', '读取本次选定辅助资料的正文。PDF 可指定页码；图片通过 read_file 查看。', Type.Object({
      id: Type.String(), start: Type.Optional(Type.Integer({ minimum: 1 })), end: Type.Optional(Type.Integer({ minimum: 1 })),
    }), async (params, taskSignal) => {
      const reference = references.find(item => item.id === params.id);
      if (!reference) fail('这份资料没有在本次任务中选定。');
      if (reference.format === 'pdf') return parsePdf(await readablePath(reference.path), params.start || 1, params.end || params.start || 1, 'none', `reference-${reference.id}`, taskSignal);
      if (!reference.textPath) fail('资料正文尚未提取完成，请等待后重试。');
      const path = await readablePath(reference.textPath);
      if ((await lstat(path)).size > maxFileBytes) fail('资料正文超过单次读取上限。');
      return response(await readFile(path, 'utf8'));
    }),
    tool('read_file', '读取本次允许的文字文件或图片。相对路径以课程目录为基准。', Type.Object({ path: Type.String() }), async ({ path: value }) => {
      const path = await readablePath(value), info = await lstat(path);
      if (!info.isFile() || info.size > maxFileBytes) fail('文件类型或大小超出读取范围。');
      const mime = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp' }[extname(path).toLowerCase()];
      if (mime) return { content: [{ type: 'image', data: (await readFile(path)).toString('base64'), mimeType: mime }], details: {} };
      if (!textExtensions.has(extname(path).toLowerCase())) fail('此文件请使用对应的 PDF 或 ZIP 专用工具读取。');
      return response(await readFile(path, 'utf8'));
    }),
    tool('write_file', '保存本次生成的文字、JSON、LaTeX 或 SVG。相对路径以 outputs 为基准，使用指定任务目录。', Type.Object({ path: Type.String(), content: Type.String() }), async ({ path: value, content }) => {
      const path = await writablePath(value);
      if (!textExtensions.has(extname(path).toLowerCase()) || Buffer.byteLength(content) > maxFileBytes) fail('生成文件类型或大小不受支持。');
      await mkdir(dirname(path), { recursive: true, mode: 0o700 });
      await checkPath(outputsDir, path, true); await writeFile(path, content, { mode: 0o600 });
      return response({ path });
    }),
    tool('copy_file', '将允许读取的文件复制到本次输出目录。', Type.Object({ source: Type.String(), destination: Type.String() }), async params => {
      const source = await readablePath(params.source), destination = await writablePath(params.destination), info = await lstat(source);
      if (!info.isFile() || info.size > maxArchiveBytes) fail('文件超出复制范围。');
      await mkdir(dirname(destination), { recursive: true, mode: 0o700 }); await copyFile(source, destination);
      return response({ path: destination });
    }),
    tool('list_outputs', '列出本次任务输出目录中的文件。', Type.Object({ subdir: Type.String() }), async ({ subdir }) => {
      const path = await readablePath(resolve(outputsDir, subdir));
      if (!writeRoots.some(root => inside(root, path))) fail('只能列出本次任务目录。');
      return response((await readdir(path, { withFileTypes: true })).filter(item => !item.isSymbolicLink()).map(item => ({ name: item.name, directory: item.isDirectory() })));
    }),
  ];
  tools.push(tool('read_pdf_pages', '读取本次生成或明确选定 PDF 的页面，不接受主教材路径。', Type.Object({ path: Type.String(), start: Type.Integer({ minimum: 1 }), end: Type.Integer({ minimum: 1 }) }), async (params, taskSignal) => {
    const path = await readablePath(params.path);
    if (extname(path).toLowerCase() !== '.pdf') fail('请选择允许的 PDF 文件。');
    return parsePdf(path, params.start, params.end, 'pages', 'pdf-review', taskSignal);
  }));
  async function walk(directory, files = []) {
    for (const entry of await readdir(directory, { withFileTypes: true })) {
      const path = await checkPath(taskDir, resolve(directory, entry.name));
      if (entry.isDirectory()) await walk(path, files);
      else if (entry.isFile()) files.push(path);
      else fail('源码目录含有不支持的文件。');
      if (files.length > 1000) fail('源码目录文件过多。');
    }
    return files;
  }
  tools.push(tool('package_sources', '将本次编译项目保存为源码 ZIP。', Type.Object({ directory: Type.String(), destination: Type.String() }), async params => {
    const directory = await readablePath(params.directory);
    if (!inside(taskDir, directory)) fail('只能打包本次编译项目。');
    const destination = await writablePath(params.destination);
    if (extname(destination) !== '.zip' || inside(directory, destination)) fail('ZIP 必须保存到项目目录之外。');
    const files = await walk(directory);
    let size = 0;
    for (const path of files) size += (await lstat(path)).size;
    if (size > maxArchiveBytes) fail('源码 ZIP 超过大小上限。');
    await mkdir(dirname(destination), { recursive: true, mode: 0o700 });
    const zip = new yazl.ZipFile();
    zip.on('error', error => zip.outputStream.destroy(error));
    for (const path of files) zip.addFile(path, relative(directory, path).split(sep).join('/'));
    const saving = pipeline(zip.outputStream, createWriteStream(destination, { mode: 0o600 }));
    zip.end(); await saving;
    return response({ path: destination });
  }));
  tools.push(tool('extract_sources', '将已选课件的源码 ZIP 展开到本次项目目录。', Type.Object({ path: Type.String() }), async params => {
    const path = await readablePath(params.path);
    if (extname(path) !== '.zip') fail('请选择源码 ZIP。');
    const destination = resolve(taskDir, 'sources');
    await checkPath(taskDir, destination, true); await mkdir(destination, { recursive: true, mode: 0o700 });
    const zip = await new Promise((accept, reject) => yauzl.open(path, { lazyEntries: true, strictFileNames: true }, (error, archive) => error ? reject(error) : accept(archive)));
    let bytes = 0, count = 0;
    await new Promise((accept, reject) => {
      const stop = error => { zip.close(); reject(error); };
      zip.on('error', stop); zip.on('end', accept);
      zip.on('entry', entry => {
        void (async () => {
          const mode = (entry.externalFileAttributes >>> 16) & 0o170000;
          if (++count > 1000 || (mode && ![0o040000, 0o100000].includes(mode))) fail('源码 ZIP 文件类型或数量不受支持。');
          if (/^[a-z]:/i.test(entry.fileName) || entry.fileName.includes('\\')) fail('源码 ZIP 文件路径无效。');
          bytes += entry.uncompressedSize;
          if (bytes > maxArchiveBytes) fail('源码 ZIP 展开后超过大小上限。');
          const target = await checkPath(destination, resolve(destination, entry.fileName), true);
          if (entry.fileName.endsWith('/')) await mkdir(target, { recursive: true, mode: 0o700 });
          else {
            await mkdir(dirname(target), { recursive: true, mode: 0o700 });
            const stream = await new Promise((acceptStream, rejectStream) => zip.openReadStream(entry, (error, value) => error ? rejectStream(error) : acceptStream(value)));
            await pipeline(stream, createWriteStream(target, { flags: 'wx', mode: 0o600 }));
          }
          zip.readEntry();
        })().catch(stop);
      });
      zip.readEntry();
    });
    return response({ directory: destination });
  }));
  async function validateArtifact(artifact) {
    if (artifact.id !== resultId) fail('生成结果的 ID 与本次任务不一致。');
    if (!artifact.title?.trim()) fail('请填写资料标题。');
    if (artifact.kind === 'markdown' && !artifact.content?.trim()) fail('请填写笔记正文。');
    if (artifact.kind === 'slides' && !artifact.chapters?.length && !artifact.slides?.length) fail('课件没有可展示的页面。');
    if (artifact.kind === 'mindmap') validateMindmap(artifact, resultId, context.totalPages);
    if (artifact.kind === 'knowledge-graph') validateKnowledgeGraph(artifact, resultId, context.totalPages, { requireV2: true });
    const cited = [...(artifact.nodes ?? []), ...(artifact.questions ?? []),
      ...(artifact.edges ?? []).flatMap(edge => edge.evidence ?? [])].map(item => item.page).filter(p => p !== undefined);
    if (range && cited.some(page => !Number.isSafeInteger(page) || page < range.start || page > range.end)) {
      fail('引用的 PDF 页码超出本轮范围。');
    }
    const prefix = `/api/courses/${encodeURIComponent(request.book.id)}/outputs/`;
    for (const url of [artifact.url, artifact.sourceUrl, ...(artifact.chapters || []).map(item => item.url)].filter(Boolean)) {
      if (typeof url !== 'string') fail('生成文件地址无效。');
      const path = url.startsWith(prefix) ? resolve(outputsDir, decodeURIComponent(url.slice(prefix.length)))
        : resolve(outputsDir, url.replace(/^outputs\//, ''));
      if (!inside(outputsDir, path)) fail('生成文件地址超出课程输出目录。');
      await readablePath(path);
    }
  }
  const submitted = new Map();
  async function register(item, taskSignal, id) {
    if (item.kind === 'slides' && !item.chapters?.length && canPrintSlides) {
      const templateId = request.templateId ?? item.templateId ?? request.artifact?.templateId ?? 'navy';
      const pdf = await printSlidePdf({title:item.title,slides:item.slides,templateId}, taskSignal);
      taskSignal.throwIfAborted();
      const url = `slides/${resultId}/${id}.pdf`;
      const path = await writablePath(url);
      await writeFile(path,pdf,{flag:'wx',mode:0o600,signal:taskSignal});
      item = { ...item, templateId, chapters:[{ title:item.title, url }] };
    }
    taskSignal?.throwIfAborted();
    return context.publishArtifact({ ...item, id });
  }
  async function publish(artifact, taskSignal) {
    if (!context.publishArtifact) fail('当前服务没有启用资料登记。');
    taskSignal?.throwIfAborted();
    const item = { ...artifact, id: resultId };
    delete item.source;
    await validateArtifact(item);
    const key = JSON.stringify(item);
    if (submitted.has(key)) return submitted.get(key);
    if (submitted.size >= 20) fail('单次制作最多登记 20 份资料。');
    taskSignal?.throwIfAborted();
    const saving = context.task ? context.task.publish(item,id=>register(item,taskSignal,id)) : register(item,taskSignal,randomUUID());
    submitted.set(key, saving);
    try { return await saving; }
    catch (error) { submitted.delete(key); throw error; }
  }
  if (context.publishArtifact) {
    const materialKind = Type.Union(['markdown','quiz','mindmap','knowledge-graph','slides','file'].map(type=>Type.Literal(type)),
      {description:'笔记使用 markdown，练习卡使用 quiz，导图使用 mindmap，图谱使用 knowledge-graph，课件使用 slides。'});
    if(context.task) tools.push(tool('plan_materials','制作多份资料前一次登记所有类型和标题。恢复任务时返回已有清单，只完成未保存的条目。',Type.Object({
      items:Type.Array(Type.Object({kind:materialKind,title:Type.String()}),{minItems:1,maxItems:20}),
    }),async({items})=>response(context.task.plan(items).items)));
    tools.push(tool('publish_material', '在课程中登记一份资料。传入完整 artifact 对象，服务分配独立编号。每份资料单独调用。', Type.Object({
      artifact: Type.Object({
        kind:materialKind,title:Type.String(),
        content:Type.Optional(Type.String({description:'markdown 的笔记正文。'})),
        questions:Type.Optional(Type.Array(Type.Object({
          id:Type.String(),prompt:Type.String(),answer:Type.Optional(Type.String()),hints:Type.Optional(Type.Array(Type.String())),
          explanation:Type.Optional(Type.String()),mathCheck:Type.Optional(Type.Object({
            kind:Type.String(),expression:Type.String(),variable:Type.Optional(Type.String()),
          },{additionalProperties:true})),
        },{additionalProperties:true}))),
        slides:Type.Optional(Type.Array(Type.Object({title:Type.String(),content:Type.String()}))),
      },{additionalProperties:true}),
    }), async ({artifact}, taskSignal) => {
      const saved = await publish(artifact, taskSignal);
      return response({ id: saved.id, kind: saved.kind, title: saved.title, pdf: Boolean(saved.chapters?.length) });
    }));
  }
  tools.push(tool('validate_result', '检查本次结果文件中的图谱结构、页码与文件引用。', Type.Object({}), async () => {
    const artifact = JSON.parse(await readFile(await readablePath(pending), 'utf8'));
    await validateArtifact(artifact);
    return response('结果检查通过。');
  }));
  return { tools, taskDir, range, outputDirectories: writeRoots.slice(1), validateArtifact, publish,
    publishedCount: () => submitted.size };
}
