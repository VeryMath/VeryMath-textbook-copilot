import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { openLearning } from './database.mjs';
import { checkPath } from '../course-files.mjs';

const active=new Set();
const kinds=new Set(['markdown','mindmap','knowledge-graph','quiz','slides','file']);
const key=item=>item.kind+'|'+item.title.trim().normalize('NFKC').replace(/\s+/gu,' ');
function fail(status,message){throw Object.assign(new Error(message),{status});}

async function open(context){
  const db=await openLearning(context,'tasks');
  db.exec(`CREATE TABLE IF NOT EXISTS jobs(
    id TEXT PRIMARY KEY, status TEXT NOT NULL, request TEXT NOT NULL, plan TEXT NOT NULL,
    fixed INTEGER NOT NULL, updated TEXT NOT NULL, attempts INTEGER NOT NULL
  )`);
  return db;
}

async function readReceipts(context,items){
  const saved=new Map();
  for(const item of items){
    if (!/^[a-f0-9-]{36}$/.test(item.id))fail(409,'任务中有无效的资料编号。');
    const file=resolve(context.courseDir,'outputs/.build/artifacts','result-'+item.id+'.json');
    try {
      const artifact=JSON.parse(await readFile(await checkPath(context.courseDir,file),'utf8'));
      if(artifact.id!==item.id || artifact.kind!==item.kind)fail(409,'任务记录与已保存资料的编号或类型不一致。');
      saved.set(item.id,artifact);
    } catch(error){if(error.code!=='ENOENT')throw error;}
  }
  return saved;
}

function summary(job) {
  const {prompt,skillId,page,scope,pageRange,referenceIds}=job.request;
  const items=job.items.map(item=>({...item,done:job.saved.has(item.id)}));
  const status=job.status==='running'&&!active.has(job.id)?'interrupted':job.status;
  return {id:job.id,status,planned:Boolean(job.fixed),attempts:job.attempts,updated:job.updated,items,skillId,page,scope,pageRange,
    prompt:prompt.slice(0,400),references:referenceIds?.length??0};
}

async function hydrate(context,row){
  const items=JSON.parse(row.plan);
  const request=JSON.parse(row.request);
  if(context.id && request.book.id!==context.id)fail(409,'任务不属于当前教材。');
  const saved=await readReceipts(context,items);
  const liveItems=row.fixed?items:items.filter(item=>saved.has(item.id));
  return {...row,items:liveItems,request,saved};
}

export async function listTasks(context){
  const db=await open(context);
  try {
    const jobs=db.prepare('SELECT * FROM jobs ORDER BY updated DESC LIMIT 100').all();
    const records=[];
    for (const row of jobs) records.push(summary(await hydrate(context,row)));
    return records;
  } finally { db.close(); }
}

export async function resumeRequest(context,id){
  if(typeof id!=='string'||!/^[a-f0-9-]{36}$/.test(id))fail(400,'任务编号无效。');
  const db=await open(context);
  try {
    const row=db.prepare('SELECT * FROM jobs WHERE id=?').get(id);
    if(!row)fail(404,'本课程没有这项任务。');
    if(active.has(id)||row.status==='done')fail(409,'任务已经完成或正在运行。');
    const job=await hydrate(context,row);
    return {...job.request,resumeId:id};
  } finally {db.close();}
}

export async function beginTask(context,request){
  const id=request.resumeId??randomUUID();
  if(active.has(id))fail(409,'任务正在运行。');
  active.add(id);
  let db;
  try {
    db=await open(context);
    const now=new Date().toISOString();
    let job;
    if(request.resumeId){
      const row=db.prepare('SELECT * FROM jobs WHERE id=?').get(id);
      if(!row || row.status==='done')fail(409,'任务已经完成或不存在。');
      job=await hydrate(context,row);
      job.status='running';job.attempts++;job.updated=now;
      db.prepare("UPDATE jobs SET status='running',updated=?,attempts=? WHERE id=?").run(now,job.attempts,id);
    }else {
      const input={};
      for(const k of ['prompt','skillId','scope','page','pageRange','chapter','referenceIds','selectedText','pageText',
        'knowledgeGraphDetail','templateId','history','artifact']) if(request[k]!==undefined) input[k]=request[k];
      const {id:bookId,filename,title,totalPages}=request.book;
      input.book={id:bookId,filename,title,totalPages};
      job={id,items:[],fixed:false,status:'running',attempts:1,updated:now,saved:new Map(),request:input};
      db.prepare("INSERT INTO jobs VALUES (?,'running',?,'[]',0,?,1)").run(id,JSON.stringify(input),now);
    }
    let disposed=false;
    const pending=new Map();
    function persist(items,fixed){
      if(disposed)fail(409,'任务已结束。');
      if(items.length>20)fail(400,'每次最多制作 20 份资料。');
      const updated=new Date().toISOString();
      db.prepare('UPDATE jobs SET plan=?, fixed=?, updated=? WHERE id=?').run(JSON.stringify(items),+fixed,updated,id);
      job.items=items; job.fixed=fixed; job.updated=updated;
    }
    function plan(items) {
      if(!Array.isArray(items)||!items.length||items.some(item=>!kinds.has(item?.kind)||typeof item.title!=='string'||!item.title.trim()||item.title.length>400)) fail(400,'请为每项资料提供支持的类型和标题。');
      if(new Set(items.map(key)).size!==items.length)fail(400,'同类资料请使用不同的标题。');
      if(job.fixed)return summary(job);
      const planned=items.map(item=>job.items.find(saved=>key(saved)===key(item))??{id:randomUUID(),kind:item.kind,title:item.title.trim()});
      const previous=job.items.filter(saved=>!planned.includes(saved));
      persist([...previous,...planned],true);
      return summary(job);
    }
    async function publish(item,register) {
      if(disposed)fail(409,'任务已结束。');
      if(!kinds.has(item?.kind) || typeof item.title!=='string' || !item.title.trim() || item.title.length>400) {
        fail(400,'请使用已支持的资料类型和非空标题，笔记类型为 markdown。');
      }
      let slot=job.items.find(entry=>key(entry)===key(item));
      if(!slot && job.fixed){
        const same=job.items.filter(entry=>entry.kind===item.kind);
        if(same.length!==1)fail(400,'请按已登记的任务清单使用原类型和标题。');
        slot=same[0];
      }
      if(!slot) {
        slot={id:randomUUID(),kind:item.kind,title:item.title};
        persist([...job.items,slot],false);
      }
      if(job.saved.has(slot.id))return job.saved.get(slot.id);
      if(pending.has(slot.id))return pending.get(slot.id);
      const saving=register(slot.id);
      pending.set(slot.id,saving);
      try {
        const saved=await saving;
        if(saved.id!==slot.id || saved.kind!==slot.kind)fail(409,'登记结果与预留编号不一致。');
        job.saved.set(slot.id,saved);
        return saved;
      } catch(error) {
        if(!job.fixed) {
          const committed=await readReceipts(context,[slot]);
          if(committed.has(slot.id))job.saved.set(slot.id,committed.get(slot.id));
          else persist(job.items.filter(existing=>existing.id!==slot.id),false);
        }
        throw error;
      } finally {pending.delete(slot.id);}
    }
    const remaining=()=>job.items.filter(item=>!job.saved.has(item.id));
    function finish(status) {
      if(disposed)return;
      try {
        const outcome=status==='done' && remaining().length?'interrupted':status;
        db.prepare('UPDATE jobs SET status=?,updated=? WHERE id=?').run(outcome,new Date().toISOString(),id);
      } finally {disposed=true;active.delete(id);db.close();}
    }
    return {id,plan,publish,finish,remaining,describe:()=>summary(job)};
  } catch(error) {active.delete(id);db?.close();throw error;}
}
