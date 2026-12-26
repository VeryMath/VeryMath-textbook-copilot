import { createCanvas } from '@napi-rs/canvas';
import { Tensor } from 'onnxruntime-node';
import { Tokenizer } from '@huggingface/tokenizers';
import { openModel,readModelJson } from './models.mjs';

const block = n => Math.ceil(n/32)*32;
function strongest(values,first=0) {
  let best = first;
  for (let i=first+1;i<values.length;i++) if (values[i]>values[best]) best=i;
  return best-first;
}

// 归一化前先去掉空白边缘，保留右侧和下方的输入补白。
function formulaPixels(picture) {
  const {width,height}=picture;
  if (!width || !height || width*height>12000000) throw new Error('公式区域过大，请只框选一个公式。');
  const canvas=createCanvas(width,height);
  const ctx=canvas.getContext('2d');
  ctx.fillStyle='white';
  ctx.fillRect(0,0,width,height);
  ctx.drawImage(picture,0,0);
  const pixels=ctx.getImageData(0,0,width,height);
  const rgba=pixels.data;
  let min=255, max=0, sum=0;
  for(let i=0;i<rgba.length;i+=4) {
    const gray=Math.round(rgba[i]*0.299+rgba[i+1]*0.587+rgba[i+2]*0.114);
    rgba[i]=gray;
    min=Math.min(min,gray); max=Math.max(max,gray); sum+=gray;
  }
  if (max-min<16) throw new Error('框选区域没有清晰的公式。');
  const light=sum/(width*height)>(min+max)/2;
  let left=width,right=-1,top=height,bottom=-1;
  for(let i=0;i<rgba.length;i+=4) {
    const value=255*(light?rgba[i]-min:max-rgba[i])/(max-min);
    rgba[i]=rgba[i+1]=rgba[i+2]=value;
    if(value>127) continue;
    const x=(i/4)%width, y=Math.floor(i/4/width);
    left=Math.min(left,x);right=Math.max(right,x);
    top=Math.min(top,y);bottom=Math.max(bottom,y);
  }
  if (right-left<3 || bottom-top<3) throw new Error('请完整框选公式。');
  ctx.putImageData(pixels,0,0);
  const w=right-left+1,h=bottom-top+1;
  return target => {
    const ratio=Math.min(672/w,192/h,target ? target/w : 1);
    const x=Math.max(1,Math.round(w*ratio)),y=Math.max(1,Math.round(h*ratio));
    const cols=block(x),rows=block(y);
    const padded=createCanvas(cols,rows).getContext('2d');
    padded.fillStyle='white';
    padded.fillRect(0,0,cols,rows);
    padded.imageSmoothingQuality='high';
    padded.drawImage(canvas,left,top,w,h,0,0,x,y);
    const gray=padded.getImageData(0,0,cols,rows).data;
    const data=new Float32Array(rows*cols);
    for (let i=0;i<data.length;i++) data[i]=(gray[4*i]/255-0.7931)/0.1738;
    return new Tensor('float32',data,[1,1,rows,cols]);
  };
}

export async function createFormulaReader() {
  const tokenizer=new Tokenizer(await readModelJson('rapid-tokenizer'),{});
  const resizer=await openModel('rapid-image_resizer');
  const encoder=await openModel('rapid-encoder');
  const decoder=await openModel('rapid-decoder');
  async function recognize(image,signal) {
    const prepare=formulaPixels(image);
    let input=prepare(), context;
    try {
      const seen=new Set();
      for(let round=0;round<6;round++) {
        signal?.throwIfAborted();
        const {output}=await resizer.run({input});
        const width=(strongest(output.data)+1)*32;
        output.dispose();
        if (seen.has(width) || width===input.dims[3]) break;
        seen.add(input.dims[3]);
        input.dispose();
        input=prepare(width);
      }
      context=(await encoder.run({input})).output;
      const ids=[1];
      let complete=false;
      while(ids.length<=256) {
        signal?.throwIfAborted();
        const x=new Tensor('int64',BigInt64Array.from(ids,BigInt),[1,ids.length]);
        const mask=new Tensor('bool',new Uint8Array(ids.length).fill(1),[1,ids.length]);
        const {output}=await decoder.run({x,mask,context});
        const next=strongest(output.data,output.data.length-output.dims.at(-1));
        output.dispose(); x.dispose(); mask.dispose();
        if(next===2) {complete=true; break;}
        ids.push(next);
      }
      const latex=tokenizer.decode(ids.slice(1),{skip_special_tokens:true})
        .replaceAll(' ','').replaceAll('Ġ',' ').replace(/\s+([{}_^=+\-*/()[\]])/g,'$1')
        .replace(/([{}_^=+\-*/()[\]])\s+/g,'$1').trim();
      if(!latex) throw new Error('未识别到公式，请重新框选。');
      return {latex,complete};
    } finally { input.dispose(); context?.dispose(); }
  }
  return {recognize,close:()=>Promise.all([resizer,encoder,decoder].map(m=>m.release()))};
}
