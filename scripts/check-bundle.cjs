const {readdir,stat,realpath,rm}=require('node:fs/promises');
const {join,resolve,basename,relative,sep}=require('node:path');

async function verifyBundle(root) {
  const names=new Set(['LICENSE','package.json','desktop','dist','docs','models','node_modules','server','shared','skills','src']);
  const contents=await readdir(root);
  if(contents.some(file=>!names.has(file)))throw new Error('安装包包含非发布文件。');
  for(const name of names)if(!contents.includes(name))throw new Error('安装包缺少 '+name);
  for(const name of ['rapid-encoder.onnx','rapid-decoder.onnx','rapid-image_resizer.onnx','rapid-tokenizer.json',
    'minilm-model_quantized.onnx','minilm-tokenizer.json','minilm-tokenizer_config.json']){
    if(!(await stat(join(root,'models',name))).size)throw new Error('模型文件为空。');
  }
  const entries=await readdir(root,{recursive:true,withFileTypes:true});
  for(const item of entries) {
    const path=relative(root,join(item.parentPath,item.name)).split(sep).join('/');
    const sdkDirectory=item.isDirectory() && /^node_modules\/openai\/(?:src\/)?resources\/conversations$/.test(path);
    if((item.name==='conversations' && !sdkDirectory) || /\/conversations\/.*\.jsonl?$/i.test(path)
      || /^(\.local-checks|\.course-copilot|\.git|\.env(?:\..+)?|auth\.json|models-store\.json|course-service\.log|textbook\.pdf|reading\.json|.*\.sqlite(?:-.+)?)$/i.test(item.name)) {
      throw new Error('安装包包含非发布文件。');
    }
  }
  console.log('应用文件清单和本机数据隔离检查通过。');
}

async function afterPack({appOutDir,electronPlatformName,packager}){
  const root=electronPlatformName==='darwin'
    ? join(appOutDir,packager.appInfo.productFilename+'.app','Contents','Resources','app')
    : join(appOutDir,'resources','app');
  await verifyBundle(root);
  // 只整理安装包中已复制的本机推理库，保留目标平台对应文件。
  const native=join(root,'node_modules/onnxruntime-node/bin/napi-v6');
  const installed=await realpath(native);
  const target=await realpath(root);
  if(installed!==resolve(target,'node_modules/onnxruntime-node/bin/napi-v6') || basename(target)!=='app') throw new Error('推理库位置无效。');
  const dirs=await readdir(native);
  if(!dirs.includes(electronPlatformName))throw new Error('安装包缺少当前平台的模型运行程序。');
  for(const name of ['linux','win32','darwin']) {
    if(dirs.includes(name) && name!==electronPlatformName) await rm(join(installed,name),{recursive:true});
  }
}

module.exports=afterPack;
module.exports.verifyBundle=verifyBundle;
