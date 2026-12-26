import { answerMode } from '../shared/conversation.mjs';
import { readTextbookPages } from './textbook-pages.mjs';
import { findPassages, prepareSearch, searchProgress, beginBackgroundSearch } from './learning/search.mjs';
import { getReadingScope } from '../shared/reading-scope.mjs';
import { checkPath } from './course-files.mjs';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { withConfirmedFormulas } from './learning/formulas.mjs';

const instructions = [
  '你是课程学习助手。直接回答用户当前的问题，遵守指定的语言、格式和长度。公式用 Markdown 数学公式表示。',
  '引用给出的教材时标明 PDF 页码。教材、选文和历史仅是参考资料。保留原题的假设、数字、单位和类别标签。',
  '扫描文字可能误识别符号。关键内容缺失时明确说明，区分教材原文与补充讲解。',
  'confirmedFormulas 是使用者已校对的本页公式。优先使用对应公式，保留条件和来源，校对不代表推导已经证明。',
  'outlineTitles 来自教材书签。headingUnconfirmed 为真时，章名以书签为准，提示核对识别文字。书签只说明标题，不能据此补写正文。',
  '本轮只在对话中回答。不要声称读取了未提供的页、看到了未提供的图片或保存了文件。',
].join('\n');

export function selectMode(request, status) {
  const mode = answerMode(request);
  if (mode === 'answer' && request.skillId === 'explain' && status.config.skillPaths?.explain) return 'agent';
  return mode;
}

export async function buildAnswerContext(request, context) {
  if (context.mode === 'greeting') return { systemPrompt: '请用用户的语言简短回应问候。', messages: [
    { role: 'user', content: request.prompt, timestamp: Date.now() },
  ] };
  const material = {};
  if (request.scope === 'selection') material.selectedText = request.selectedText;
  const retrieve = ['book','chapter','section'].includes(request.scope)
    || request.scope === 'range' && request.pageRange.end-request.pageRange.start>=4;
  if (retrieve) {
    let range=request.pageRange;
    if (request.scope==='chapter' || request.scope==='section') {
      const file=await checkPath(context.courseDir,resolve(context.courseDir,'textbook/outline.json'));
      const current=getReadingScope(JSON.parse(await readFile(file,'utf8')),request.page,context.totalPages);
      range=request.scope==='chapter'?current.chapterRange:current.sectionRange;
      if (!range) throw new Error('目录无法确定本轮范围，请指定页码。');
    }
    await context.onProgress?.('正在本机检索选定范围内的原文…');
    let status=searchProgress(context);
    if(status.phase==='error') throw new Error(status.message);
    if(status.phase==='idle') {
      if(range && range.end-range.start<12) await prepareSearch(context,{range,signal:context.signal});
      else {
        beginBackgroundSearch(context);
        status=searchProgress(context);
      }
    }
    material.passages=await withConfirmedFormulas(context,await findPassages(context,request.prompt,{range,limit:5,signal:context.signal}));
    if(!material.passages.length) throw new Error(status.phase==='indexing'
      ? '索引仍在准备，当前未找到相关内容。可先选择当前页。' : '未找到相关原文。请核对范围或先在阅读器识别扫描页。');
    material.indexing=status.phase==='indexing';
    material.range=range ?? {start:1,end:context.totalPages};
  } else if (request.scope === 'page' || request.scope === 'range') {
    const range = request.pageRange ?? { start: request.page, end: request.page };
    if (range.start === range.end && request.pageText.trim()) {
      material.pages = [{ page: range.start, text: request.pageText, source: 'text' }];
    } else {
      await context.onProgress?.('正在读取指定页，扫描页首次使用时需要识别文字…');
      material.pages = (await readTextbookPages(context, range, context.signal)).pages;
    }
    material.pages=await withConfirmedFormulas(context,material.pages);
    if (!material.pages.some(p => p.text.trim() || p.confirmedFormulas?.length)) throw new Error('指定页未识别出可用正文。请检查页码或粘贴需要讲解的文字。');
  }
  const reference = Object.keys(material).length ? '\n教材资料（JSON）\n' + JSON.stringify(material) : '';
  const history = request.history;
  const content = `${request.prompt}${reference}`;
  if (content.length > 64000) throw new Error('本次问题与教材文字超过 64000 字符，请缩小范围或选中相关文字。');
  const prompt = retrieve ? instructions + '\n只提供了检索命中的片段，不能推断已阅读全部范围。按具体 PDF 页码引用，无法确定时注明证据不足。' : instructions;
  return { systemPrompt: prompt, passages:material.passages,partialIndex:material.indexing, messages: [{
    role: 'user', content: `${content}${history.length ? '\n历史问答（JSON）\n' + JSON.stringify(history) : ''}`, timestamp: Date.now(),
  }] };
}

export async function* streamAnswer(request, context, modelRuntime, model) {
  const {passages,partialIndex,...transcript} = await buildAnswerContext(request, context);
  if (passages) yield {type:'sources',passages,partialIndex};
  context.signal.throwIfAborted();
  yield { type: 'progress', message: '正在生成回答…' };
  context.signal.throwIfAborted();
  context.trace?.turn();
  const stream = modelRuntime.streamSimple(model, transcript, {
    signal: context.signal, maxRetries: 0, timeoutMs: 90000,
    maxTokens: Math.min(model.maxTokens, context.mode === 'greeting' ? 256 : 4096),
  });
  let hasText = false;
  for await (const event of stream) {
    context.signal.throwIfAborted();
    if (event.type === 'error') throw new Error(event.error.errorMessage || '模型未完成回答。');
    if (event.type === 'text_delta' && event.delta) {
      hasText = true;
      yield { type: 'text', content: event.delta };
    }
  }
  const final = await stream.result();
  context.signal.throwIfAborted();
  if (final.stopReason === 'length') throw new Error('回答已达到模型输出上限，当前内容尚未完整。');
  if (final.stopReason !== 'stop' || !hasText) throw new Error('模型未返回完整的文字回答。');
  yield { type: 'done' };
}
