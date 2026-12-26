import test from 'node:test';
import assert from 'node:assert/strict';
import { join,resolve } from 'node:path';
import { mkdir,mkdtemp,rm,cp,readFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';

const library=process.env.TEXTBOOK_TEST_LIBRARY;
assert(library,'请指定含测试教材的 TEXTBOOK_TEST_LIBRARY。');
const parent=resolve('.local-checks');
await mkdir(parent,{recursive:true});
const root=await mkdtemp(join(parent,'study-'));
process.env.COURSE_COPILOT_HOME=root;
const store=await import('../../server/course-store.mjs');

test('教材检索和公式校对',async t=>{
  t.after(()=>rm(root,{recursive:true}));
  const dir=join(root,'courses/textbook');
  await cp(join(library,'textbook'),dir,{recursive:true,preserveTimestamps:true});
  const [book]=await store.listCourses();
  const paths=await store.getCoursePaths(book.id);
  const {cachedPage}=await import('../../server/textbook-pages.mjs');
  await t.test('跨语言检索定位原文，结果不越过指定页范围',async()=>{
    const {prepareSearch,findPassages}=await import('../../server/learning/search.mjs');
    const {stopLearningWorkers}=await import('../../server/learning/worker.mjs');
    t.after(stopLearningWorkers);
    const range={start:134,end:141};
    const indexed=await prepareSearch(paths,{range});
    assert.equal(indexed.pages,8);
    assert(indexed.passages>=8);
    const hits=await findPassages(paths,'support vector machine',{range,limit:4});
    assert(hits.length>0 && hits.length<=4);
    assert(hits.some(hit=>[134,135,141].includes(hit.page)));
    for(const hit of hits) {
      assert(hit.page>=134 && hit.page<=141);
      const page=await cachedPage(paths,hit.page);
      assert.equal(page.text.slice(hit.start,hit.end),hit.text);
    }
    const other=await findPassages(paths,'支持向量机',{range:{start:134,end:134}});
    assert.deepEqual(other.map(hit=>hit.page),[134]);
    const {answerMode}=await import('../../shared/conversation.mjs');
    const {buildAnswerContext}=await import('../../server/answer.mjs');
    const req={skillId:'chat',scope:'range',pageRange:range,prompt:'分离超平面与支持向量有什么关系？',history:[]};
    assert.equal(answerMode(req),'answer');
    const answer=await buildAnswerContext(req,{...paths,mode:'answer'});
    assert(answer.passages.length>0 && answer.passages.every(hit=>hit.page>=134 && hit.page<=141));
    assert.equal(answerMode({...req,scope:'book',prompt:'请总结整本教材的内容'}),'agent');
    assert.equal((await prepareSearch(paths,{range})).encoded,0);
    const page=await cachedPage(paths,135);
    assert.equal(page.source,'ocr');
    await store.savePage(book.id,135,page.text);
    const refreshed=await findPassages(paths,'分离超平面',{range:{start:135,end:135}});
    assert.equal(refreshed[0].source,'text');
    assert.equal((await prepareSearch(paths,{range})).encoded,0);
    const table={start:353,end:353};
    const {readTextbookPages}=await import('../../server/textbook-pages.mjs');
    await readTextbookPages(paths,table);
    assert((await prepareSearch(paths,{range:table})).passages>1);
    const tableHits=await findPassages(paths,'Index Words',{range:table});
    assert.equal(tableHits[0].page,353);
    const {searchProgress,stopSearchIndexes}=await import('../../server/learning/search.mjs');
    try {
      const cold=await buildAnswerContext({...req,scope:'book',pageRange:undefined,prompt:'支持向量机'},
        {...paths,mode:'answer',signal:AbortSignal.timeout(7500)});
      assert(cold.passages.some(hit=>hit.page>=134 && hit.page<=141));
      assert.equal(searchProgress(paths).phase,'indexing');
      assert.equal(cold.partialIndex,true);
    } finally {await stopSearchIndexes();}
  });
});
