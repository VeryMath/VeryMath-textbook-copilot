import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { getReadingScope } from '../src/lib/reading-scope.ts';

// 《统计学习方法》第 2 版 PDF 书签，保留原页序及目录层级。
const outline = [
  { id: 'outline-10', title: '第1篇　监督学习', page: 24, level: 0 },
  { id: 'outline-10-6', title: '第6章　逻辑斯谛回归与最大熵模型', page: 114, level: 1 },
  { id: 'outline-10-7', title: '第7章　支持向量机', page: 134, level: 1 },
  { id: 'outline-10-8', title: '第8章　提升方法', page: 178, level: 1 },
  { id: 'outline-10-12', title: '第12章　监督学习方法总结', page: 260, level: 1 },
  { id: 'outline-11', title: '第2篇　无监督学习', page: 266, level: 0 },
  { id: 'outline-11-1', title: '第13章　无监督学习概论', page: 268, level: 1 },
];

test('篇下的章保留原始 ID，终点在下一章之前', () => {
  for (const page of [134, 141, 177]) {
    const result = getReadingScope(outline, page, 487);
    assert.equal(result.chapter.id, 'outline-10-7');
    assert.deepEqual(result.chapterRange, { start: 134, end: 177 });
    assert.equal(result.section, undefined);
  }
  assert.equal(getReadingScope(outline, 178, 487).chapter.id, 'outline-10-8');
  assert.deepEqual(getReadingScope(outline, 260, 487).chapterRange, { start: 260, end: 265 });
  assert.equal(getReadingScope(outline, 266, 487).chapter, undefined);
});

test('普通目录保留章、节和末章边界', async () => {
  const { chapters, totalPages } = JSON.parse(await readFile(new URL('../src/data/textbook.json', import.meta.url), 'utf8'));
  const result = getReadingScope(chapters, 14, totalPages);
  assert.equal(result.chapter.id, 'chapter-1');
  assert.equal(result.section.id, 'chapter-3');
  assert.deepEqual(result.chapterRange, { start: 7, end: 17 });
  assert.deepEqual(result.sectionRange, { start: 9, end: 16 });
  assert.equal(getReadingScope(chapters, 1, totalPages).chapter, undefined);
  assert.equal(getReadingScope(chapters, totalPages, totalPages).chapterRange.end, totalPages);
});
