import { Tokenizer } from '@huggingface/tokenizers';
import { Tensor } from 'onnxruntime-node';
import { openModel, readModelJson } from './models.mjs';

export const embeddingSize = 384;
const maxTokens = 128;

export async function createEmbedder() {
  const tokenizer = new Tokenizer(await readModelJson('minilm-tokenizer'), await readModelJson('minilm-tokenizer_config'));
  const model = await openModel('minilm-model_quantized');
  async function embed(texts) {
    if (!texts.length || texts.length > 32) throw new Error('每次编码 1 至 32 个文本片段。');
    const rows = texts.map(text => {
      const ids = tokenizer.encode(text).ids;
      return ids.length > maxTokens ? [...ids.slice(0,maxTokens-1),ids.at(-1)] : ids;
    });
    const width = Math.max(...rows.map(row => row.length));
    const shape = [rows.length,width];
    const values = new BigInt64Array(width * rows.length).fill(1n);
    const masks = new BigInt64Array(values.length);
    for (const [i,row] of rows.entries()) {
      values.set(row.map(BigInt),i*width);
      masks.fill(1n,i*width,i*width+row.length);
    }
    const tensors = {
      input_ids:new Tensor('int64',values,shape),
      attention_mask:new Tensor('int64',masks,shape),
      token_type_ids:new Tensor('int64',new BigInt64Array(values.length),shape),
    };
    const {last_hidden_state:features} = await model.run(tensors);
    try {
      if (features.dims[2] !== embeddingSize) throw new Error('检索模型输出维数与索引不一致。');
      return rows.map((row,i) => {
        const vector = new Float32Array(embeddingSize);
        const end = (i*width+row.length)*embeddingSize;
        for (let pos=i*width*embeddingSize;pos<end;pos+=embeddingSize) {
          for (let j=0;j<embeddingSize;j++) vector[j]+=features.data[pos+j];
        }
        const norm = Math.hypot(...vector);
        if (!Number.isFinite(norm) || norm===0) throw new Error('检索模型返回了无效向量。');
        return vector.map(v=>v/norm);
      });
    } finally {
      features.dispose();
      for (const input of Object.values(tensors)) input.dispose();
    }
  }
  return {embed, close:()=>model.release()};
}
