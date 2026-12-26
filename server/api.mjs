import { createReadStream, readFileSync } from 'node:fs';
import { realpath, stat } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { once } from 'node:events';
import { extname, resolve, sep } from 'node:path';
import { codingAgent, getAgentStatus, getSkillAvailability, configureAgent, listModels } from './agent.mjs';
export { disposeAgent } from './agent.mjs';
import { handleCourseApi } from './course-api.mjs';
import { createGeneratedArtifactSaver, getCoursePaths, outputUrl } from './course-store.mjs';
import { pageRangeError } from '../shared/page-range.mjs';
import { slideTemplates } from './slide-templates.mjs';
import { requireContentType } from './http-security.mjs';
import { checkForUpdate } from '../shared/release-updates.mjs';
import { selectMode } from './answer.mjs';
import { historyForRequest } from '../shared/conversation.mjs';
import { beginRun, stopRun } from './run-control.mjs';
import { localInference } from './learning/worker.mjs';
import { beginTask, resumeRequest } from './learning/tasks.mjs';

const pdfAssetsRoot = fileURLToPath(new URL('../node_modules/pdfjs-dist/', import.meta.url));
const { version: currentVersion } = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
const managedByDesktop = Boolean(process.send && process.env.ELECTRON_RUN_AS_NODE === '1');
const updateInterval = 6 * 60 * 60 * 1000;
let updateResult;
let updateCheckedAt = 0;
let updateInFlight;

class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

async function getUpdate(refresh) {
  if (managedByDesktop) return { currentVersion, managedByDesktop: true };
  if (updateResult && Date.now() - updateCheckedAt < (refresh ? 60000 : updateInterval)) return updateResult;
  if (!updateInFlight) {
    updateInFlight = checkForUpdate(currentVersion).then(result => {
      updateCheckedAt = Date.now();
      updateResult = { ...result, managedByDesktop: false, checkedAt: new Date(updateCheckedAt).toISOString() };
      return updateResult;
    }).catch(error => {
      throw new HttpError(502, `版本检查失败：${error instanceof Error ? error.message : String(error)}`);
    }).finally(() => { updateInFlight = undefined; });
  }
  return updateInFlight;
}

function sendJson(res, status, value) {
  if (res.destroyed || res.writableEnded) return;
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(value));
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    const limit = 2 * 1024 * 1024;
    let size = 0;
    const chunks = [];
    let failed = false;
    req.on('data', (chunk) => {
      size += chunk.length;
      if (failed) return;
      if (size > limit) {
        failed = true;
        chunks.length = 0;
        reject(new HttpError(413, '请求内容太长，请减少输入文字或对话历史。'));
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (failed) return;
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')));
      } catch {
        reject(new HttpError(400, '请求内容不是有效的 JSON。'));
      }
    });
    req.on('aborted', () => reject(new HttpError(400, '请求已中断。')));
    req.on('error', reject);
  });
}

function checkRequest(request) {
  if (!request || typeof request !== 'object' || Array.isArray(request)
    || typeof request.skillId !== 'string' || !request.book
    || !['id', 'title', 'filename'].every((key) => typeof request.book[key] === 'string')
    || !Number.isInteger(request.page) || request.page < 1
    || !['page', 'section', 'chapter', 'selection', 'range', 'book', 'none'].includes(request.scope)
    || (request.knowledgeGraphDetail !== undefined && !['overview', 'detailed'].includes(request.knowledgeGraphDetail))
    || !['selectedText', 'pageText', 'prompt'].every((key) => typeof request[key] === 'string')
    || !Array.isArray(request.history)
    || !request.history.every((item) => item && ['user', 'assistant'].includes(item.role) && typeof item.content === 'string')) {
    throw new HttpError(400, '缺少教材、页码、操作范围或问题内容，请刷新页面后重试。');
  }
  if (request.requestId !== undefined && (typeof request.requestId !== 'string' || !/^[a-f0-9-]{36}$/i.test(request.requestId))) {
    throw new HttpError(400, '请求编号无效。');
  }
  if (request.scope === 'range') {
    const error = pageRangeError(request.pageRange);
    if (error) throw new HttpError(400, error);
    if (request.page !== request.pageRange.start) throw new HttpError(400, '请求页码应为指定范围的起始页。');
  } else if (request.pageRange !== undefined) throw new HttpError(400, '页码范围只能用于“指定页码”操作。');
  if (request.scope === 'selection' && !request.selectedText.trim()) throw new HttpError(400, '请先选中文字，或改用指定页码。');
  if (request.templateId !== undefined && !slideTemplates.some(template => template.id === request.templateId)) {
    throw new HttpError(400, '请选择白底深蓝、米白宋体或蓝色标题栏模板。');
  }
  if (request.referenceIds !== undefined && (!Array.isArray(request.referenceIds) || request.referenceIds.length > 50
      || request.referenceIds.some(id => typeof id !== 'string' || !/^[a-f0-9-]{36}$/.test(id)))) {
    throw new HttpError(400, '请选择当前课程的辅助资料，每次最多 50 份。');
  }
}

async function writeEvent(res, event, signal) {
  signal.throwIfAborted();
  if (!res.write(`${JSON.stringify(event)}\n`)) {
    await once(res, 'drain', { signal });
  }
}

async function runAgent(req, res, request, status, started) {
  const mode = request.resumeId ? 'agent' : selectMode(request,status);
  request.history = historyForRequest(request.history, request.referenceIds);
  const skills = status.skills.filter(item => item.configured).map(({ configured, ...item }) => item);
  const paths = await getCoursePaths(request.book.id);
  if (paths.totalPages && request.page > paths.totalPages) throw new HttpError(400, '请求页超出教材范围。');
  if (request.scope === 'range') {
    const error = pageRangeError(request.pageRange, paths.totalPages);
    if (error) throw new HttpError(400, error);
  }
  let saveGeneratedArtifact;
  let task;
  const controller = beginRun(request, mode, started);
  const stop = () => {
    if (!res.writableFinished) controller.stop();
  };
  let endType;
  try {
    if (req.aborted || res.destroyed) return;
    req.on('aborted', stop);
    res.on('close', stop);
    res.writeHead(200, {
      'Content-Type': 'application/x-ndjson; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      'X-Accel-Buffering': 'no',
    });
    res.flushHeaders();
    await writeEvent(res, { type: 'progress', message: request.scope === 'range'
      ? `正在准备教材 PDF 第 ${request.pageRange.start}–${request.pageRange.end} 页的任务…` : '正在准备课程资料…' }, controller.signal);
    if (mode === 'agent') {
      task=await beginTask(paths,request);
      saveGeneratedArtifact=await createGeneratedArtifactSaver(request.book.id, request);
    }
    controller.signal.throwIfAborted();
    for await (const rawEvent of codingAgent(request, {
      signal: controller.signal, trace: controller, ...paths, skills, status, mode, task,
      onProgress: message => writeEvent(res, { type: 'progress', message }, controller.signal),
      publishArtifact: async artifact => {
        controller.signal.throwIfAborted();
        const saved = await saveGeneratedArtifact(artifact);
        controller.material();
        await writeEvent(res, { type: 'artifact', artifact: saved }, controller.signal);
        return saved;
      },
      ...saveGeneratedArtifact?.knowledgeGraphContext,
      outputUrl: (filename) => outputUrl(request.book.id, filename),
    })) {
      let event = rawEvent;
      if (!event || !['progress', 'text', 'artifact', 'sources', 'done', 'error'].includes(event.type)) {
        throw new Error('Coding Agent 返回了无法识别的内容。');
      }
      if (event.type === 'done') {
        if (task?.remaining().length) throw new Error('仍有未完成的资料，请在任务记录中继续制作。');
        endType = 'done';
        break;
      }
      controller.signal.throwIfAborted();
      if (event.type === 'text' && event.content) controller.text();
      if (event.type === 'artifact') {
        event = { ...event, artifact: await saveGeneratedArtifact(event.artifact) };
        controller.material();
      }
      await writeEvent(res, event, controller.signal);
      if (event.type === 'error') {
        endType = 'error';
        break;
      }
    }
    if (endType === 'done' && !controller.signal.aborted) {
      task?.finish('done');
      await writeEvent(res, { type: 'done' }, controller.signal);
    } else if (!endType && !controller.signal.aborted) {
      await writeEvent(res, { type: 'error', message: 'Coding Agent 已结束，但没有返回完成信息，请检查接入函数。' }, controller.signal);
    }
  } catch (error) {
    if (!res.destroyed && !res.writableEnded) {
      const cause = controller.signal.aborted ? controller.signal.reason : error;
      const reason = cause instanceof Error ? cause.message : '请稍后重试。';
      res.write(`${JSON.stringify({ type: 'error', message: `Coding Agent 执行失败：${reason}` })}\n`);
    }
  } finally {
    saveGeneratedArtifact?.dispose();
    const summary=controller.finish(endType);
    task?.finish(summary.status);
    console.info('[course-run] ' + JSON.stringify(summary));
    req.off('aborted', stop);
    res.off('close', stop);
    if (!res.destroyed) res.end();
  }
}

async function servePdfAsset(req, res, directory, encodedFilename) {
  if (req.method !== 'GET' && req.method !== 'HEAD') throw new HttpError(405, '此地址仅支持 GET 或 HEAD。');
  let filename;
  try {
    filename = decodeURIComponent(encodedFilename);
  } catch {
    throw new HttpError(400, '资源地址格式不正确。');
  }
  if (!/^[a-zA-Z0-9_.-]+$/.test(filename) || filename === '.' || filename === '..') {
    throw new HttpError(404, '没有找到 PDF 阅读资源。');
  }
  let filePath;
  let info;
  try {
    const directoryPath = await realpath(resolve(pdfAssetsRoot, directory));
    filePath = await realpath(resolve(directoryPath, filename));
    if (!filePath.startsWith(`${directoryPath}${sep}`)) throw new HttpError(404, '没有找到 PDF 阅读资源。');
    info = await stat(filePath);
    if (!info.isFile()) throw new HttpError(404, '没有找到 PDF 阅读资源。');
  } catch (error) {
    if (error.code === 'ENOENT' || error.code === 'ENOTDIR') throw new HttpError(404, '没有找到 PDF 阅读资源，请检查依赖是否已安装。');
    throw error;
  }
  const mimeTypes = {
    '.wasm': 'application/wasm', '.js': 'text/javascript; charset=utf-8',
    '.ttf': 'font/ttf', '.otf': 'font/otf',
  };
  res.writeHead(200, {
    'Content-Type': mimeTypes[extname(filename)] || 'application/octet-stream',
    'Content-Length': info.size, 'Cache-Control': 'no-cache',
  });
  if (req.method === 'HEAD') return void res.end();
  const stream = createReadStream(filePath);
  res.on('close', () => stream.destroy());
  stream.on('error', (error) => res.destroy(error));
  stream.pipe(res);
}

async function handleApi(req, res, next) {
  const pathname = new URL(req.url || '/', 'http://localhost').pathname;
  if (!pathname.startsWith('/api/')) return next();
  if (await handleCourseApi(req, res)) return;

  if (pathname === '/api/update') {
    if (req.method !== 'GET') throw new HttpError(405, '版本检查仅支持 GET。');
    const refresh = new URL(req.url, 'http://localhost').searchParams.get('refresh') === '1';
    return sendJson(res, 200, await getUpdate(refresh));
  }
  if (pathname === '/api/skills') {
    if (req.method !== 'GET') throw new HttpError(405, '此地址仅支持 GET。');
    return sendJson(res, 200, getSkillAvailability(await getAgentStatus()));
  }
  if (pathname === '/api/agent/status') {
    if (req.method !== 'GET') throw new HttpError(405, '此地址仅支持 GET。');
    const checkLatex = new URL(req.url, 'http://localhost').searchParams.get('latex') === 'check';
    return sendJson(res, 200, await getAgentStatus(checkLatex));
  }
  if (pathname === '/api/agent/configure') {
    if (req.method !== 'POST') throw new HttpError(405, '此地址仅支持 POST。');
    requireContentType(req, 'application/json');
    return sendJson(res, 200, await configureAgent(await readBody(req)));
  }
  if (pathname === '/api/agent/models') {
    if (req.method !== 'GET') throw new HttpError(405, '此地址仅支持 GET。');
    const providerId = new URL(req.url || '/', 'http://localhost').searchParams.get('provider') || '';
    return sendJson(res, 200, await listModels(providerId));
  }
  const assetMatch = /^\/api\/pdf-assets\/(cmaps|standard_fonts|wasm)\/([^/]+)$/.exec(pathname);
  if (assetMatch) return servePdfAsset(req, res, assetMatch[1], assetMatch[2]);
  if (pathname === '/api/math/check') {
    if(req.method!=='POST') throw new HttpError(405,'数学核验需要 POST。');
    requireContentType(req,'application/json');
    const input=await readBody(req);
    if(Buffer.byteLength(JSON.stringify(input))>32768) throw new HttpError(413,'核验输入过长。');
    const controller=new AbortController();
    const stop=()=>controller.abort();
    res.once('close',stop);
    try {
      const result=await localInference('math',input,controller.signal);
      return sendJson(res,200,result);
    } finally {res.off('close',stop);}
  }
  if (pathname === '/api/agent/stop') {
    if (req.method !== 'POST') throw new HttpError(405, '停止任务请使用 POST。');
    requireContentType(req, 'application/json');
    const { requestId } = await readBody(req);
    if (typeof requestId !== 'string' || !/^[a-f0-9-]{36}$/i.test(requestId)) throw new HttpError(400, '请求编号无效。');
    return sendJson(res, 200, { stopped: await stopRun(requestId) });
  }
  if (pathname === '/api/agent/run') {
    const started = performance.now();
    if (req.method !== 'POST') throw new HttpError(405, '运行 Coding Agent 请使用 POST。');
    requireContentType(req, 'application/json');
    const input = await readBody(req);
    let request=input;
    if(input?.resumeId!==undefined) {
      if(typeof input.book?.id!=='string')throw new HttpError(400,'请选择原任务所在教材。');
      request={...await resumeRequest(await getCoursePaths(input.book.id),input.resumeId),requestId:input.requestId};
    }
    checkRequest(request);
    const status = await getAgentStatus();
    const skill = getSkillAvailability(status).find((item) => item.id === request.skillId);
    if (!skill) throw new HttpError(404, '没有找到这个课程操作。');
    if (!status.connected) return sendJson(res, 503, { error: status.message });
    if (!skill.available) return sendJson(res, 501, { error: `“${skill.title}”的 Skill 尚未配置，请打开工作区设置，填写真实 SKILL.md 路径。` });
    if (req.aborted || res.destroyed) return;
    return runAgent(req, res, request, status, started);
  }
  throw new HttpError(404, '没有找到这个接口。');
}

// Vite 开发服务与 Node 正式服务共用这一份接口。
export function createApiMiddleware(access) {
  if (!access || typeof access.check !== 'function') throw new Error('课程接口缺少本机访问检查。');
  return (req, res, next = () => sendJson(res, 404, { error: '没有找到这个地址。' })) => {
    void (async () => {
      if (access.check(req, res)) await handleApi(req, res, next);
    })().catch((error) => {
      if (res.headersSent) {
        if (!res.destroyed) res.destroy();
        return;
      }
      const status = Number.isInteger(error.status) && error.status >= 400 && error.status <= 599 ? error.status : error.code === 'ENOENT' ? 404 : 500;
      const message = error.status ? error.message : status === 404 ? '课程文件不存在，请检查个人课程目录。' : '服务暂时无法处理请求，请查看服务端输出。';
      if (status === 500) console.error(error);
      sendJson(res, status, { error: message });
    });
  };
}
