import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { answerMode } from '../shared/conversation.mjs';
import { buildAnswerContext } from '../server/answer.mjs';

const text = await readFile(new URL('../skills/explain/SKILL.md', import.meta.url), 'utf8');
const prompt = '只回复本页论文的完整英文题名，不要另加解释。';

test('有正文的单页讲解直接使用这一页，无范围和选文不会夹带整页', async () => {
  const request = { skillId:'explain', scope:'page', page:1, pageText:text, prompt, history:[] };
  assert.equal(answerMode(request), 'answer');
  const page = await buildAnswerContext(request, {mode:'answer'});
  assert(page.messages[0].content.includes('name: explain'));
  const none = await buildAnswerContext({...request,scope:'none'}, {mode:'answer'});
  assert.equal(none.messages[0].content, prompt);
  const selection = await buildAnswerContext({...request,scope:'selection',selectedText:'教材讲解'}, {mode:'answer'});
  assert(selection.messages[0].content.includes('教材讲解'));
  assert(!selection.messages[0].content.includes('name: explain'));
});

test('问候无需加载教材，用户要求保存时使用资料工具', async () => {
  const request = {skillId:'explain', scope:'chapter', page:134, prompt:'你好'};
  const mode = answerMode(request);
  assert.equal(mode, 'greeting');
  const greeting = await buildAnswerContext(request,{mode});
  assert.equal(greeting.messages[0].content, request.prompt);
  assert.equal(answerMode({skillId:'chat',scope:'page',prompt:'请生成并保存一道关于一元函数求导的练习卡，带两级提示、参考答案和解析。'}), 'agent');
});
