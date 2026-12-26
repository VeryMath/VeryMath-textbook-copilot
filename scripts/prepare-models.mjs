import { createHash, randomUUID } from 'node:crypto';
import { createReadStream, createWriteStream } from 'node:fs';
import { mkdir, rename, rm, stat } from 'node:fs/promises';
import { resolve } from 'node:path';
import { pipeline } from 'node:stream/promises';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

const { values } = parseArgs({options:{from:{type:'string'},check:{type:'boolean'}}});
const root = fileURLToPath(new URL('../models/',import.meta.url));
const rapid='https://github.com/RapidAI/RapidLaTeXOCR/releases/download/v0.0.0/';
const minilm='https://huggingface.co/Xenova/paraphrase-multilingual-MiniLM-L12-v2/resolve/2c4055b12046f11709e9df2c122e59ffbdc2f900/';
const assets = [
  ['rapid-encoder.onnx',rapid+'encoder.onnx','01bf5dc25539ca0cd5b1bd29296ea495977a6ba5f629dc4178277809d26e5e7d'],
  ['rapid-decoder.onnx',rapid+'decoder.onnx','bd695497bf1b22279b7626f5916c79226e1e244c84355f8da7edfd2d921d0072'],
  ['rapid-image_resizer.onnx',rapid+'image_resizer.onnx','e0b075c39700f64d50400f39c8fc186bbb3b5d84d31864008313f376603aca9d'],
  ['rapid-tokenizer.json',rapid+'tokenizer.json','1dc27b18d6a518d0d5ff3f4bb7bd98521fe80ad39e5b2a246d4109f1bb9d5019'],
  ['minilm-model_quantized.onnx',minilm+'onnx/model_quantized.onnx','66fc00f5f29afcaff34092e1bdd20008ca3918265a82fb9695a551e510cc4ebc'],
  ['minilm-tokenizer.json',minilm+'tokenizer.json','b60b6b43406a48bf3638526314f3d232d97058bc93472ff2de930d43686fa441'],
  ['minilm-tokenizer_config.json',minilm+'tokenizer_config.json','3f5961b9ac86288cccdb97f32fb848d6187c78e1603958c53f3ea1f296b7d8a2'],
];
async function verify(path, expected) {
  const digest = createHash('sha256');
  for await (const bytes of createReadStream(path)) digest.update(bytes);
  if (digest.digest('hex') !== expected) throw new Error('模型文件校验未通过，请检查来源。');
}
await mkdir(root,{recursive:true});
for (const [name,url,hash] of assets) {
  const path=resolve(root,name);
  const present = await stat(path).then(info=>info.isFile(),error=>{if(error.code==='ENOENT')return false;throw error;});
  if (present || values.check) await verify(path,hash);
  else {
    const temporary=resolve(root,'.'+randomUUID());
    try {
      let stream;
      if (values.from) stream=createReadStream(resolve(values.from,name));
      else {
        const response=await fetch(url,{signal:AbortSignal.timeout(600000)});
        if (!response.ok || !response.body) throw new Error(`${name} 下载失败，HTTP ${response.status}`);
        stream=response.body;
      }
      await pipeline(stream,createWriteStream(temporary,{flags:'wx'}));
      await verify(temporary,hash);
      await rename(temporary,path);
    } finally { await rm(temporary,{force:true}); }
  }
  console.log('校验通过',name);
}
