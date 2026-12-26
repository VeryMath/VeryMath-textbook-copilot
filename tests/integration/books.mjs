import assert from 'node:assert/strict';
import { test } from 'node:test';
import { channel } from 'node:diagnostics_channel';
import { createReadStream } from 'node:fs';
import { copyFile, mkdir, mkdtemp, readFile, readdir, rm } from 'node:fs/promises';
import { basename, join, resolve } from 'node:path';
import { randomUUID } from 'node:crypto';
import { createPiTools } from '../../server/pi-tools.mjs';

const corpus = process.env.TEXTBOOK_TEST_LIBRARY;
assert(corpus, '请用 TEXTBOOK_TEST_LIBRARY 指定含两本原教材的课程目录。');
const parent = resolve('.local-checks');
await mkdir(parent, { recursive: true });
const home = await mkdtemp(join(parent, 'pages-'));
process.env.COURSE_COPILOT_HOME = home;
const store = await import('../../server/course-store.mjs');
const jobs = channel('child_process');

async function importBook(folder) {
  const path = join(corpus, folder);
  const meta = JSON.parse(await readFile(join(path, 'textbook/course.json')));
  const chapters = JSON.parse(await readFile(join(path, 'textbook/outline.json')));
  const book = await store.importCourse(createReadStream(join(path, 'textbook.pdf')), meta.filename);
  await store.updateTextbook(book.id, { chapters, totalPages: meta.totalPages });
  return { ...await store.getCoursePaths(book.id), book, path };
}
async function toolFor(context, page, end = page) {
  const resultId = randomUUID();
  const request = { book: context.book, page, scope: 'range', pageRange: { start: page, end } };
  const {tools} = await createPiTools({ ...context, request, resultId, resultPath:join(context.outputsDir, 'pending-' + resultId + '.json') });
  const tool = tools.find(t => t.name === 'read_textbook_pages');
  return async (start, last, signal) => {
    const result = await tool.execute(randomUUID(), {start, end:last, images:'none'}, signal);
    return JSON.parse(result.content[0].text).pages;
  };
}

test('两本教材的读页流程', async t => {
  t.after(() => rm(home, {recursive:true}));
  const native = await importBook('Machine-Learning-Systems-Vol1');
  const scan = await importBook('textbook');
  await t.test('中止任务按问答对移出历史，问候和资料任务走各自的流程', async () => {
    const { historyForRequest, answerMode } = await import('../../shared/conversation.mjs');
    const dir = join(scan.path, 'conversations');
    const sessions = await Promise.all((await readdir(dir)).filter(f=>f.endsWith('.json')).map(async file =>
      JSON.parse(await readFile(join(dir,file)))));
    const material = sessions.find(s=>s.messages.some(m=>m.content.includes('四份')));
    assert(material);
    assert.deepEqual(historyForRequest(material.messages.slice(0,2)),[]);
    assert.equal(answerMode({skillId:'chat',scope:'page',prompt:material.messages[0].content}),'agent');
    const explanation = sessions.find(s => s.messages[0].skillId === 'explain' && s.messages.length === 4);
    assert(explanation);
    const kept = historyForRequest(explanation.messages);
    assert.equal(kept.length,2);
    assert.equal(kept[1].content,explanation.messages[1].content);
    assert.equal(answerMode({skillId:'explain',scope:'page',prompt:explanation.messages[0].content}),'answer');
    assert.equal(answerMode({skillId:'explain',scope:'page',prompt:explanation.messages[2].content}),'greeting');
  });
  const launched = [];
  const record = ({process}) => launched.push(process);
  jobs.subscribe(record);
  t.after(() => jobs.unsubscribe(record));
  await t.test('重复提取同一页直接复用文字，限制页码有效', async () => {
    const read = await toolFor(native, 46);
    const [first] = await read(46, 46);
    assert.match(first.text, /Introduction/);
    const before = launched.length;
    const [second] = await (await toolFor(native, 46))(46, 46);
    assert.equal(second.text, first.text);
    assert.equal(launched.length, before);
    await assert.rejects(read(47, 47), /页码/);
  });
  await t.test('旧中文识别文本无需再次运行识别工具', async () => {
    const file = 'page-134-chi.txt';
    const dir = join(scan.outputsDir,'.build/textbook-content');
    await mkdir(dir, {recursive:true});
    await copyFile(join(scan.path,'outputs/.build/textbook-content',file),join(dir,file));
    const before = launched.length;
    const [page] = await (await toolFor(scan,134))(134,134);
    assert.match(page.text,/支持向量机/);
    assert.equal(page.source,'ocr');
    assert.equal(launched.length,before);
  });
  await t.test('未识别的扫描页自动进行中文 OCR，重复读取不启动子进程', async () => {
    const read = await toolFor(scan,135);
    const [first] = await read(135,135);
    assert.equal(first.source,'ocr');
    assert.match(first.text.replace(/\s/g,''), /分离超平面|支持向量机/);
    assert(launched.some(child=>basename(child.spawnfile).startsWith('tesseract')));
    const before = launched.length;
    assert.equal((await read(135,135))[0].text,first.text);
    assert.equal(launched.length,before);
  });
  await t.test('预览已识别文字保留来源，查看未处理页面不会启动 OCR', async () => {
    const { cachedPage } = await import('../../server/textbook-pages.mjs');
    const before = launched.length;
    const legacy = await cachedPage(scan,134);
    assert.equal(legacy.source,'ocr');
    assert.match(legacy.text,/支持向量机/);
    assert.equal((await cachedPage(scan,135)).source,'ocr');
    assert.equal((await cachedPage(scan,136)).source,'unread');
    await assert.rejects(cachedPage(scan,488),{status:400});
    assert.equal(launched.length,before);
  });
  await t.test('识别章首页时同时保留书签标题和原始 OCR，问答与预览一致', async () => {
    const { cachedPage } = await import('../../server/textbook-pages.mjs');
    const [entry] = await (await toolFor(scan,114))(114,114);
    assert.equal(entry.source,'ocr');
    assert.deepEqual(entry.outlineTitles,['第6章　逻辑斯谛回归与最大熵模型']);
    const preview = await cachedPage(scan,114);
    assert.deepEqual(preview.outlineTitles,entry.outlineTitles);
    assert.equal(preview.text,entry.text);
    if (!entry.text.slice(0,240).replace(/\s/g,'').includes('逻辑斯谛回归与最大熵模型')) {
      assert.equal(preview.headingUnconfirmed,true);
      assert.equal(entry.headingUnconfirmed,true);
    }
  });
  await t.test('阅读器空文本不能覆盖已有正文', async () => {
    const original = await readFile(join(native.path,'textbook/pages/46.txt'),'utf8');
    await store.savePage(native.book.id,46,original);
    await assert.rejects(store.savePage(native.book.id,46,' '), /正文/);
    assert.equal(await readFile(join(native.textbookDir,'pages/46.txt'),'utf8'),original);
  });
  await t.test('已识别但无正文的页面不反复运行 OCR，可以明确重试', async () => {
    const { cachedPage, readTextbookPages } = await import('../../server/textbook-pages.mjs');
    const read = await toolFor(scan,7);
    const [empty] = await read(7,7);
    assert.equal(empty.text.trim(),'');
    const before = launched.length;
    await read(7,7);
    assert.equal(launched.length,before);
    assert.equal((await cachedPage(scan,7)).source,'empty');
    await readTextbookPages(scan,{start:7,end:7,retryEmpty:true});
    assert(launched.length>before);
  });
  await t.test('取消读页后没有残留半份文件', async () => {
    const read = await toolFor(scan,138,140);
    const cancel = new AbortController();
    const abort = () => setImmediate(() => cancel.abort());
    jobs.subscribe(abort);
    try {
      await assert.rejects(read(138,140,cancel.signal), {name:'AbortError'});
      assert(cancel.signal.aborted);
      assert(!(await readdir(scan.textbookDir,{recursive:true})).some(file=>file.includes('.writing-')));
    } finally { jobs.unsubscribe(abort); }
  });
  await t.test('完整索引逐页计数，并发启动只处理一次，重开后复用正文', async () => {
    const { indexTextbook } = await import('../../server/textbook-index.mjs');
    const count = launched.length;
    const [a, b] = await Promise.all([indexTextbook(native), indexTextbook(native)]);
    assert.deepEqual(a,b);
    assert.equal(launched.length, count+1);
    assert.equal(a.totalPages,1087);
    assert.equal(a.textPages,1063);
    const reread = await indexTextbook(native);
    assert.deepEqual(reread,a);
    const [data] = await (await toolFor(native,47))(47,47);
    assert.match(data.text,/AI Systems Moment/);
    assert.equal(launched.length,count+1);
    const scanned = await indexTextbook(scan);
    assert.equal(scanned.totalPages,487);
    assert.equal(scanned.textPages,0);
    assert.equal(launched.length,count+2);
    assert.equal((await (await toolFor(scan,135))(135,135))[0].source,'ocr');
  });
});
