import assert from 'node:assert/strict';
import { test } from 'node:test';
import { cp, mkdir, mkdtemp, readFile, readdir, rm, stat } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { randomUUID } from 'node:crypto';
import { createPiTools } from '../../server/pi-tools.mjs';

const corpus = process.env.TEXTBOOK_TEST_LIBRARY;
assert(corpus, '请用 TEXTBOOK_TEST_LIBRARY 指定原课程目录。');
const parent = resolve('.local-checks');
await mkdir(parent, {recursive:true});
const home = await mkdtemp(join(parent, 'materials-'));
process.env.COURSE_COPILOT_HOME = home;
const store = await import('../../server/course-store.mjs');
const load = async path => JSON.parse(await readFile(path, 'utf8'));

test('同一任务的多份资料独立登记', async t => {
  t.after(() => rm(home,{recursive:true}));
  const target = join(home,'courses/textbook');
  await cp(join(corpus,'textbook'),target,{recursive:true});
  const book = (await store.listCourses())[0];
  const paths = await store.getCoursePaths(book.id);
  await t.test('重开教材与翻页保留原对话的时间，目录没有变化时不改写', async () => {
    const current = await store.getState(book.id);
    const file = join(target,'conversations',current.conversationId+'.json');
    const previous = await load(file);
    const outline = join(target,'textbook/outline.json');
    const modified = (await stat(outline,{bigint:true})).mtimeNs;
    await store.updateTextbook(book.id,{totalPages:book.totalPages,chapters:book.chapters});
    await store.saveState(book.id,current);
    const page = current.page + 1;
    await store.saveState(book.id,{...current,page});
    assert.equal((await store.getState(book.id)).page,page);
    assert.equal((await load(file)).updatedAt,previous.updatedAt);
    assert.equal((await stat(outline,{bigint:true})).mtimeNs,modified);
  });
  const output = paths.outputsDir;
  const firstFile = async (dir,prefix) => {
    const file = (await readdir(dir)).find(f => f.startsWith(prefix) && f.endsWith('.json'));
    return load(join(dir,file));
  };
  const map = await firstFile(join(output,'mindmaps'),'mindmap-');
  const graph = await firstFile(join(output,'knowledge-graphs'),'kg-');
  const quiz = await firstFile(join(output,'quizzes'),'quiz-');
  const summary = (await store.getState(book.id)).artifacts.find(item=>item.id===quiz.id && item.kind==='markdown');
  assert(summary,'原练习卡和原汇总应使用同一个编号');
  assert.equal(map.id,graph.id);
  const request = {book,skillId:'chat',page:134,scope:'range',pageRange:{start:134,end:141}};
  await t.test('碰到同名不同类型的文件保留原资料', async () => {
    await store.saveArtifact(book.id,map);
    await assert.rejects(store.saveArtifact(book.id,graph), {status:409});
    const existing = (await store.getState(book.id)).artifacts.find(a=>a.id===map.id);
    assert.equal(existing.kind,'mindmap');
  });
  await t.test('每个提交生成独立 ID，重复提交不增加副本，退出后仍可读取', async () => {
    const resultId = randomUUID();
    const save = await store.createGeneratedArtifactSaver(book.id,request);
    const ids = [];
    try {
      const tools = await createPiTools({...paths,request,resultId,resultPath:join(output,'pending-'+resultId+'.json'),publishArtifact:save});
      const publish = tools.tools.find(tool=>tool.name==='publish_material');
      assert(publish);
      for (const artifact of [map,graph,summary,map]) {
        const reply = await publish.execute(randomUUID(),{artifact},new AbortController().signal);
        ids.push(JSON.parse(reply.content[0].text).id);
      }
    } finally { save.dispose(); }
    assert.equal(ids[0],ids[3]);
    assert.equal(new Set(ids).size,3);
    assert(!ids.includes(map.id) && !ids.includes(summary.id));
    const materials = (await store.getState(book.id)).artifacts;
    assert.deepEqual(ids.slice(0,3).map(id=>materials.find(a=>a.id===id)?.kind),['mindmap','knowledge-graph','markdown']);
  });
  await t.test('未完成的零字节课件不能通过检查', async () => {
    const {validateOutputFile} = await import('../../server/validate-output.mjs');
    const dir = join(output,'.build');
    const source = (await readdir(dir)).find(f=>f.startsWith('slides-'));
    await assert.rejects(validateOutputFile(join(dir,source,'svm-ch7.pdf')),/空文件/);
    await validateOutputFile(paths.textbookPath);
  });
  await t.test('移动样本时，原题未要求更改的类别不能被改写', async () => {
    const dir = join(target,'conversations');
    const conversations = await Promise.all((await readdir(dir)).filter(name=>name.endsWith('.json')).map(name=>load(join(dir,name))));
    const prompts = conversations.flatMap(c=>c.messages).filter(m=>m.role==='user' && m.content.includes('5,4') && m.content.includes('2,2'));
    assert(prompts.length > 0);
    for (const {content:prompt} of prompts) {
      const save = await store.createGeneratedArtifactSaver(book.id,{...request,prompt});
      try {
        await assert.rejects(save({...quiz,id:randomUUID()}), /样本类别/);
      } finally { save.dispose(); }
    }
  });
});
