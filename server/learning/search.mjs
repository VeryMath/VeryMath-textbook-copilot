import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { cachedPage } from '../textbook-pages.mjs';
import { checkPath } from '../course-files.mjs';
import { localInference } from './worker.mjs';
import { openLearning,transaction } from './database.mjs';
import {pageVersion,markIndexed,changesInRange} from './index-changes.mjs';

const revision='minilm-2c4055b-2';
const running=new Map();
const status=new Map();
const normalize=s=>s.normalize('NFKC').toLowerCase().replace(/\s+/gu,' ').trim();

async function open(context) {
  const db=await openLearning(context,'search');
  db.exec(`CREATE TABLE IF NOT EXISTS pages (page INTEGER PRIMARY KEY, digest TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS passages (
      page INTEGER NOT NULL REFERENCES pages(page) ON DELETE CASCADE, start INTEGER NOT NULL,
      text TEXT NOT NULL, title TEXT NOT NULL, source TEXT NOT NULL, vector BLOB NOT NULL,
      PRIMARY KEY(page,start)
    );
    CREATE TABLE IF NOT EXISTS headings (page INTEGER NOT NULL, title TEXT NOT NULL, vector BLOB NOT NULL,
      PRIMARY KEY(page,title));`);
  return db;
}

function splitPage(page, title) {
  const rows=[];
  const size=/[\p{Script=Han}]/u.test(page.text.slice(0,480))?110:380;
  let cursor=0;
  while(cursor<page.text.length) {
    while (cursor<page.text.length && /\s/u.test(page.text[cursor])) cursor++;
    if (cursor>=page.text.length) break;
    let end=Math.min(cursor+size,page.text.length);
    if (end<page.text.length) {
      const boundary=Math.max(...['。','\n','. ','；'].map(stop=>page.text.lastIndexOf(stop,end-1)));
      if(boundary>cursor+size*0.6) end=boundary+1;
    }
    if (/[\uD800-\uDBFF]/.test(page.text[end-1])) end--;
    const text=page.text.slice(cursor,end).trimEnd();
    if (text) {
      rows.push({page:page.page,source:page.source,start:cursor,text,title});
    }
    if(end>=page.text.length) break;
    cursor=Math.max(cursor+1,end-Math.floor(size/8));
    if (/[\uDC00-\uDFFF]/.test(page.text[cursor])) cursor++;
  }
  return rows;
}

function bounds(context,range) {
  const start=range?.start ?? 1,end=range?.end ?? context.totalPages;
  if(!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start<1 || end<start || !context.totalPages || end>context.totalPages) {
    throw Object.assign(new Error('未取得教材总页数或检索范围无效。'),{status:400});
  }
  return {start,end};
}

export async function prepareSearch(context,{range,signal,onProgress}={}) {
  const {start,end}=bounds(context,range);
  const outline=JSON.parse(await readFile(await checkPath(context.courseDir,resolve(context.courseDir,'textbook/outline.json')),'utf8'));
  const headings=new Map();
  for (const item of outline) headings.set(item.page,[...(headings.get(item.page)??[]),item.title]);
  const db=await open(context);
  try {
    const stored=db.prepare('SELECT page,title FROM headings WHERE page BETWEEN ? AND ?').all(start,end);
    const titles=outline.filter(row=>row.page>=start && row.page<=end && row.title.trim());
    const fresh=titles.filter(row=>!stored.some(old=>old.page===row.page && old.title===row.title));
    const addTitle=db.prepare('INSERT OR REPLACE INTO headings VALUES (?,?,?)');
    const removeTitle=db.prepare('DELETE FROM headings WHERE page=? AND title=?');
    for(const old of stored) if(!headings.get(old.page)?.includes(old.title)) removeTitle.run(old.page,old.title);
    for(let i=0;i<fresh.length;i+=16) {
      const group=fresh.slice(i,i+16);
      const vectors=await localInference('embed',group.map(row=>
        row.title.replace(/^第\s*[\d一二三四五六七八九十百零〇两]+\s*[章节篇]\s*/u,'').trim()||row.title),signal);
      transaction(db,()=>group.forEach(({page,title},n)=>{
        const {buffer,byteOffset,byteLength}=vectors[n];
        addTitle.run(page,title,new Uint8Array(buffer,byteOffset,byteLength));
      }));
    }
    const existing=db.prepare('SELECT digest FROM pages WHERE page=?');
    const remove=db.prepare('DELETE FROM pages WHERE page=?');
    const addPage=db.prepare('INSERT INTO pages VALUES (?,?)');
    const add=db.prepare('INSERT INTO passages VALUES (?,?,?,?,?,?)');
    let encoded=0, updated=0;
    for(let page=start;page<=end;page++) {
      signal?.throwIfAborted();
      const version=pageVersion(context.courseDir,page);
      const item=await cachedPage(context,page,signal);
      const title=(headings.get(page)??[]).join(' · ').slice(0,500);
      const digest=createHash('sha256').update(JSON.stringify([revision,context.sha256,title,item.source,item.text])).digest('hex');
      if (existing.get(page)?.digest !== digest) {
        const rows=splitPage(item,title);
        if (rows.length>1024) throw new Error(`第 ${page} 页文字过长，无法建立检索索引。`);
        const vectors=[];
        for(let i=0;i<rows.length;i+=12) {
          const texts=rows.slice(i,i+12).map(row=>row.start<40 && title?title+'\n'+row.text:row.text);
          vectors.push(...await localInference('embed',texts,signal));
        }
        signal?.throwIfAborted();
        transaction(db,()=>{
          remove.run(page);
          addPage.run(page,digest);
          rows.forEach((row,i)=>{
            const {buffer,byteOffset,byteLength}=vectors[i];
            add.run(row.page,row.start,row.text,title,row.source,new Uint8Array(buffer,byteOffset,byteLength));
          });
        });
        updated++;
        encoded+=rows.length;
      }
      markIndexed(context.courseDir,page,version);
      onProgress?.({page,end,encoded,updated});
    }
    const {pages,passages}=db.prepare('SELECT count(DISTINCT page) pages, count(*) passages FROM passages WHERE page BETWEEN ? AND ?').get(start,end);
    return {pages,passages,encoded,updated};
  } finally { db.close(); }
}

export function startSearchIndex(context) {
  const key=context.courseDir;
  if(running.has(key)) return running.get(key).promise;
  const controller=new AbortController();
  status.set(key,{phase:'indexing',page:0,end:context.totalPages});
  const promise=prepareSearch(context,{signal:controller.signal,onProgress:data=>status.set(key,{phase:'indexing',...data})})
    .then(data=>{status.set(key,{phase:'ready',...data});return data;},error=>{
      if (controller.signal.aborted) status.delete(key);
      else status.set(key,{phase:'error',message:error.message});
      throw error;
    }).finally(()=>running.delete(key));
  running.set(key,{controller,promise});
  return promise;
}

export function searchProgress(context) {
  return status.get(context.courseDir) ?? {phase:'idle'};
}

export function stopSearchIndexes() {
  const jobs=[...running.values()];
  for(const job of jobs) job.controller.abort();
  return Promise.allSettled(jobs.map(job=>job.promise));
}

export function beginBackgroundSearch(context) {
  if (!context.totalPages || running.has(context.courseDir)) return;
  void startSearchIndex(context).catch(error=>{
    if(error.name!=='AbortError') console.error('教材检索索引未完成',error.message);
  });
}

function scoreVector(bytes,query) {
  if(bytes.byteLength!==query.byteLength) throw new Error('检索向量长度不一致。');
  const vector=new Float32Array(bytes.buffer.slice(bytes.byteOffset,bytes.byteOffset+bytes.byteLength));
  let score=0;
  for(let i=0;i<query.length;i++) score+=vector[i]*query[i];
  return score;
}

export async function findPassages(context,query,{range,limit=6,signal}={}) {
  const {start,end}=bounds(context,range);
  if(typeof query!=='string' || !query.trim() || query.length>1500 || !Number.isSafeInteger(limit) || limit<1 || limit>20) {
    throw Object.assign(new Error('请输入 1 至 1500 个字符的检索词。'),{status:400});
  }
  const progress=searchProgress(context);
  // 尚未处理的页由后台任务负责。当前请求只刷新已经索引过、随后又有变动的页面。
  const changed=changesInRange(context.courseDir,start,progress.phase==='indexing'?Math.min(end,progress.page):end);
  for(let i=0;i<changed.length;i++){
    const first=changed[i];
    while(i+1<changed.length && changed[i+1]===changed[i]+1)i++;
    await prepareSearch(context,{range:{start:first,end:changed[i]},signal});
  }
  const [vector]=await localInference('embed',[query],signal);
  const needle=normalize(query);
  const db=await open(context);
  const best=new Map();
  try {
    const headings=new Map();
    for(const item of db.prepare('SELECT * FROM headings WHERE page BETWEEN ? AND ?').iterate(start,end)) {
      const score=scoreVector(item.vector,vector);
      headings.set(item.page,Math.max(score,headings.get(item.page)??-1));
    }
    const rows=db.prepare('SELECT * FROM passages WHERE page BETWEEN ? AND ? ORDER BY page,start');
    for(const row of rows.iterate(start,end)) {
      signal?.throwIfAborted();
      const semantic=scoreVector(row.vector,vector);
      const exact=normalize(row.text).includes(needle);
      const inTitle=normalize(row.title).includes(needle);
      const heading=headings.get(row.page)??-1;
      // 目录直接对应概念时，优先返回章首页中也与提问相关的片段。
      const score=Math.max(semantic+(exact?0.18:0),heading+0.18*semantic)+(inTitle?0.25:0);
      if ((!exact && !inTitle && Math.max(semantic,heading)<0.21) || (best.get(row.page)?.score??-Infinity)>=score) continue;
      best.set(row.page,{page:row.page,start:row.start,end:row.start+row.text.length,text:row.text,title:row.title,
        source:row.source,match:exact?'text':inTitle?'title':'semantic',score});
    }
  } finally { db.close(); }
  return [...best.values()].sort((a,b)=>b.score-a.score || a.page-b.page).slice(0,limit);
}
