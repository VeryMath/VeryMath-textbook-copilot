import {join} from 'node:path';
import {randomUUID} from 'node:crypto';
import {readFile,readdir} from 'node:fs/promises';
import {listCourses, getCoursePaths, createGeneratedArtifactSaver} from '../../server/course-store.mjs';
import {createPiTools} from '../../server/pi-tools.mjs';
import {beginTask} from '../../server/learning/tasks.mjs';

const [book]=await listCourses();
const paths=await getCoursePaths(book.id);
const file=async(dir,prefix)=>{
  const folder=join(paths.outputsDir,dir);
  return JSON.parse(await readFile(join(folder,(await readdir(folder)).find(n=>n.startsWith(prefix)&&n.endsWith('.json')))));
};
const map=await file('mindmaps','mindmap-'),graph=await file('knowledge-graphs','kg-');
const request={book,skillId:'chat',page:134,scope:'range',pageRange:{start:134,end:141},selectedText:'',pageText:'',
  prompt:'请梳理当前内容中的知识点，以及它们之间的关系。',history:[],referenceIds:[]};
const task=await beginTask(paths,request);
const resultId=randomUUID();
const save=await createGeneratedArtifactSaver(book.id,request);
const {tools,publish}=await createPiTools({...paths,task,request,resultId,resultPath:join(paths.outputsDir,'pending-'+resultId+'.json'),publishArtifact:save});
await tools.find(t=>t.name==='plan_materials').execute(randomUUID(),{items:[map,graph].map(({kind,title})=>({kind,title}))},new AbortController().signal);
const first=await publish(map,new AbortController().signal);
process.on('message',()=>{throw new Error('本测试应由父进程在第一份资料保存后中断。');});
process.send({id:task.id,material:first.id});
