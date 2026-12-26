import { access,readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { InferenceSession } from 'onnxruntime-node';

function modelPath(name) {
  return fileURLToPath(new URL('../../models/'+name, import.meta.url));
}

export async function openModel(name) {
  const file=modelPath(name+'.onnx');
  await access(file);
  return InferenceSession.create(file,{intraOpNumThreads:2,interOpNumThreads:1,executionProviders:['cpu']});
}

export async function readModelJson(name) {
  return JSON.parse(await readFile(modelPath(name+'.json'),'utf8'));
}
