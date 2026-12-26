const kind=process.argv[2];
let embedder,reader;
async function execute(data) {
  if(kind==='math'){
    const {checkMath}=await import('./checks.mjs');
    return checkMath(data);
  }
  if (kind==='embed') {
    const {createEmbedder}=await import('./embedding-model.mjs');
    embedder ??= await createEmbedder();
    return embedder.embed(data);
  }
  if (kind==='formula') {
    const {createFormulaReader}=await import('./formula-model.mjs');
    const {loadImage}=await import('@napi-rs/canvas');
    reader ??= await createFormulaReader();
    return reader.recognize(await loadImage(data));
  }
  throw new Error('不支持的本机任务。');
}

let active=Promise.resolve();
process.on('message',({id,data})=>{
  active=active.then(()=>execute(data)).then(
    value=>process.send({id,value}),
    error=>process.send({id,error:error.message}),
  );
});
process.once('disconnect',()=>process.exit(0));
