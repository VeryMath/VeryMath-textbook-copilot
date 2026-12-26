import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { resolve } from 'node:path';
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';
import katex from 'katex';
import { checkPath } from '../course-files.mjs';
import { openLearning,transaction } from './database.mjs';
import { localInference } from './worker.mjs';

function fail(status,message) { throw Object.assign(new Error(message),{status}); }
function checkPage(context,page) {
  if(!Number.isSafeInteger(page) || page<1 || (context.totalPages && page>context.totalPages)) fail(400,'公式页码无效。');
}
async function open(context) {
  const db=await openLearning(context,'formulas');
  db.exec(`CREATE TABLE IF NOT EXISTS annotations(
    id TEXT PRIMARY KEY, page INTEGER NOT NULL, rect TEXT NOT NULL, draft TEXT NOT NULL,
    complete INTEGER NOT NULL, latex TEXT, revision INTEGER NOT NULL DEFAULT 0, updated TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS annotations_page ON annotations(page);
  CREATE TABLE IF NOT EXISTS revisions(
    id TEXT NOT NULL REFERENCES annotations(id) ON DELETE CASCADE, revision INTEGER NOT NULL,
    latex TEXT, updated TEXT NOT NULL, PRIMARY KEY(id,revision)
  );`);
  return db;
}

function record(row) {
  return {...row,rect:JSON.parse(row.rect),complete:Boolean(row.complete)};
}

export async function formulasForPage(context,page) {
  checkPage(context,page);
  const db=await open(context);
  try { return db.prepare('SELECT * FROM annotations WHERE page=? ORDER BY updated DESC').all(page).map(record); }
  finally { db.close(); }
}

export async function withConfirmedFormulas(context,pages) {
  if (!context.courseDir || !pages.length) return pages;
  const db=await open(context);
  try {
    const get=db.prepare('SELECT latex FROM annotations WHERE page=? AND latex IS NOT NULL ORDER BY updated');
    return pages.map(item=>{
      const rows=get.all(item.page);
      return rows.length ? {...item,confirmedFormulas:rows.map(row=>row.latex)} : item;
    });
  } finally { db.close(); }
}

async function renderCrop(context,page,rect,signal) {
  checkPage(context,page);
  if(!rect || !['x','y','width','height'].every(k=>Number.isFinite(rect[k]))) fail(400,'请选择公式区域。');
  const {x,y,width,height}=rect;
  if(x<0 || y<0 || width<0.005 || height<0.003 || x+width>1.000001 || y+height>1.000001 || width*height>0.55) {
    fail(400,'请框选页内的一个完整公式。');
  }
  const pdfPath=await checkPath(context.courseDir,resolve(context.courseDir,'textbook.pdf'));
  const assets=fileURLToPath(new URL('../../node_modules/pdfjs-dist/',import.meta.url));
  const task=getDocument({data:new Uint8Array(await readFile(pdfPath,{signal})),isEvalSupported:false,verbosity:0,
    cMapUrl:assets+'cmaps/',cMapPacked:true,standardFontDataUrl:assets+'standard_fonts/',wasmUrl:assets+'wasm/'});
  try {
    const pdf=await task.promise;
    if(page>pdf.numPages) fail(400,'页码超出教材范围。');
    const original=await pdf.getPage(page);
    const base=original.getViewport({scale:1});
    // 以 216 DPI 取样。过大的字形会让尺寸模型将短公式识别成长表达式。
    const scale=Math.min(3,2200/(width*base.width),800/(height*base.height));
    const view=original.getViewport({scale});
    const target=pdf.canvasFactory.create(Math.ceil(width*view.width),Math.ceil(height*view.height));
    try {
      signal.throwIfAborted();
      const render=original.render({canvasContext:target.context,viewport:view,transform:[1,0,0,1,-x*view.width,-y*view.height],background:'white'});
      const abort=()=>render.cancel();
      signal.addEventListener('abort',abort,{once:true});
      try { await render.promise; }
      finally { signal.removeEventListener('abort',abort); }
      return target.canvas.toBuffer('image/png');
    } finally { pdf.canvasFactory.destroy(target); }
  } finally { await task.destroy(); }
}

export async function recognizeRegion(context,page,rect,signal=AbortSignal.timeout(90000)) {
  const image=await renderCrop(context,page,rect,signal);
  const {latex:draft,complete}=await localInference('formula',image,signal);
  signal.throwIfAborted();
  const db=await open(context);
  try {
    const id=randomUUID();
    const row=db.prepare('INSERT INTO annotations (id,page,rect,draft,complete,updated) VALUES(?,?,?,?,?,?) RETURNING *')
      .get(id,page,JSON.stringify({x:rect.x,y:rect.y,width:rect.width,height:rect.height}),draft,Number(complete),new Date().toISOString());
    return {...record(row),preview:image.toString('base64')};
  } finally {db.close();}
}

export async function formulaImage(context,id,signal=AbortSignal.timeout(30000)) {
  const db=await open(context);
  let row;
  try { row=db.prepare('SELECT page,rect FROM annotations WHERE id=?').get(id); }
  finally {db.close();}
  if(!row) fail(404,'没有找到所选公式。');
  return renderCrop(context,row.page,JSON.parse(row.rect),signal);
}

export async function reviewFormula(context,id,value) {
  if(!value || !Number.isSafeInteger(value.revision)) fail(400,'缺少校对版本。');
  let latex=null;
  if(value.latex!==null) {
    if(typeof value.latex!=='string' || !value.latex.trim() || value.latex.length>4000) fail(400,'请填写 LaTeX 公式。');
    latex=value.latex.trim();
    try { katex.renderToString(latex,{throwOnError:true,trust:false,maxExpand:400,maxSize:24}); }
    catch {fail(400,'公式排版有误，请检查括号和 LaTeX 命令。');}
  }
  const db=await open(context);
  try {
    return transaction(db,()=>{
      const updated=new Date().toISOString();
      const row=db.prepare('UPDATE annotations SET latex=?,revision=revision+1,updated=? WHERE id=? AND revision=? RETURNING *')
        .get(latex,updated,id,value.revision);
      if(!row) fail(409,'这条公式已经有新的校对结果，请重新打开。');
      db.prepare('INSERT INTO revisions VALUES(?,?,?,?)').run(id,row.revision,latex,updated);
      return record(row);
    });
  } finally {db.close();}
}
