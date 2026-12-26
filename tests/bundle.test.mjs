import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
const require=createRequire(import.meta.url);

test('带本机检查记录的源码目录不能通过安装包检查',async()=>{
  const {verifyBundle}=require('../scripts/check-bundle.cjs');
  await assert.rejects(verifyBundle(process.cwd()),/非发布文件/);
});
