import { randomUUID } from 'node:crypto';

const running = new Map();
const toolNames = new Set(['read_textbook_pages', 'read_reference', 'read_file', 'write_file', 'copy_file',
  'list_outputs', 'read_pdf_pages', 'package_sources', 'extract_sources', 'validate_result', 'publish_material','plan_materials']);

export async function stopRun(id) {
  const run = running.get(id);
  if (!run) return false;
  run.stop();
  await run.finished;
  return true;
}

export function stopAllRuns() {
  for (const run of running.values()) run.stop();
}

export function beginRun(request, mode, start = performance.now()) {
  const id = request.requestId ?? randomUUID();
  if (running.has(id)) throw Object.assign(new Error('本次请求已经开始。'), {status:409});
  const controller = new AbortController();
  const { promise, resolve } = Promise.withResolvers();
  const elapsed = () => Math.round(performance.now() - start);
  const extended = request.scope === 'book' || request.scope === 'chapter';
  const timeLimit = mode === 'agent' ? (extended ? 1800000 : 900000) : 120000;
  const turnLimit = extended ? 160 : 48;
  const data = { id, startedAt:new Date().toISOString(), skill:request.skillId, scope:request.scope, mode,
    turns:0, tools:[], retries:0, materials:0 };
  let ending;
  function cancel(reason, message) {
    if (controller.signal.aborted) return;
    ending = reason;
    controller.abort(new Error(message));
  }
  const timer = setTimeout(() => cancel('timeout', '任务已超时。已完成的资料仍保存在课程中。'), timeLimit);
  timer.unref();
  const stop = () => cancel('stopped', '任务已停止。已完成的资料仍保存在课程中。');
  running.set(id, {stop, finished:promise});
  let lastRead, repeats = 0;
  const activeTools = new Map();
  return {
    signal:controller.signal, stop,
    turn() {
      data.modelStartMs ??= elapsed();
      if (++data.turns > turnLimit) cancel('limit', '已达到本轮处理次数上限，请缩小范围后继续。');
    },
    readPages(start, end, mode = 'none') {
      const key = [start,end,mode].join('-');
      repeats = lastRead === key ? repeats + 1 : 1;
      lastRead = key;
      if (repeats > 2) cancel('limit', '助手正在重复读取同一范围，已停止本次任务。请检查页码或选择具体文字。');
    },
    toolStarted(event) {
      const entry = { name: toolNames.has(event.toolName) ? event.toolName : 'other', startMs: elapsed() };
      if (data.tools.length >= 256) return cancel('limit', '工具调用过多，已停止本次任务。');
      data.tools.push(entry);
      activeTools.set(event.toolCallId,entry);
    },
    toolEnded(event) {
      const entry = activeTools.get(event.toolCallId);
      if (!entry) return;
      entry.durationMs = elapsed() - entry.startMs;
      entry.error = Boolean(event.isError);
      activeTools.delete(event.toolCallId);
    },
    text() { data.firstTextMs ??= elapsed(); },
    material() { data.materials++; },
    retry() { data.retries++; },
    finish(status = 'error') {
      clearTimeout(timer);
      running.delete(id);
      resolve();
      return { ...data, elapsedMs:elapsed(), status:ending ?? status };
    },
  };
}
