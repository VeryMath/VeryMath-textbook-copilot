import assert from 'node:assert/strict';
import { createReadStream } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { join, resolve } from 'node:path';
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';
import { readFile, rm } from 'node:fs/promises';
import { createPiTools } from '../../server/pi-tools.mjs';
import { createGeneratedArtifactSaver, importCourse, getCoursePaths, getState } from '../../server/course-store.mjs';

const [message] = await once(process,'message');
assert.equal(message.type,'test-deck');
assert(process.env.COURSE_COPILOT_HOME.startsWith(resolve('.local-checks/print-')));
const book = await importCourse(createReadStream(process.env.TEXTBOOK_PRINT_BOOK),'arxiv.pdf');
const paths = await getCoursePaths(book.id);
const request = { book, skillId:'slides', scope:'none',page:1 };
const save = await createGeneratedArtifactSaver(book.id,request);
try {
  const resultId = randomUUID();
  const { publish } = await createPiTools({...paths,request,resultId,publishArtifact:save,resultPath:join(paths.outputsDir,'pending-'+resultId+'.json')});
  await publish({kind:'slides',title:'梯度下降的步长',slides:message.slides},new AbortController().signal);
} finally { save.dispose(); }
const [saved] = (await getState(book.id)).artifacts;
assert.equal(saved.chapters.length,1);
const path = saved.chapters[0].url.split('/outputs/')[1];
const loading = getDocument({data:new Uint8Array(await readFile(join(paths.outputsDir,path))),verbosity:0});
assert.equal((await loading.promise).numPages,message.slides.length);
await loading.destroy();
console.log('课程服务已登记三页 PDF');
await rm(paths.courseDir,{recursive:true});
process.disconnect();
