// 只处理题目中明确标注类别的二维坐标和明确的移动关系，歧义交给出题者核对。
const tuple = /\([+-]?\d{1,12}(?:\.\d{1,12})?,[+-]?\d{1,12}(?:\.\d{1,12})?\)/g;
const move = /^(?:分别)?(?:移到|移动到|移至|移动至|平移到|平移至|移动为)$/;
const label = /(正类|负类)(?:\(y=[+-]?1\))?(?:样本点?|点)?(?:是|为|有|:)?(?:x_?\d+=)?$/;
const relabel = /(?:改为|改成|变为|变成|成为|标记为|标为|重新标为)(?:新的?)?(?:正类|负类)|(?:改变|修改|交换|翻转)(?:其)?(?:标签|类别)/;

function compact(text) {
  return text.normalize('NFKC').replace(/\s|\$|\\[,!]/g, '');
}

function labels(text) {
  const classes = new Map();
  let previous, lastEnd = 0;
  for (const match of text.matchAll(tuple)) {
    const point = match[0];
    const before = text.slice(Math.max(lastEnd, match.index - 64), match.index);
    const after = text.slice(match.index + point.length, match.index + point.length + 26);
    const declared = before.match(label)?.[1] ?? before.match(/(正类|负类)(?:样本点?|点)?(?:从原位)?(?:移到|移至|移动到|移动至)$/)?.[1];
    const changed = after.match(/^(?:成为|变为|改为|标记为|是)(?:新的?)?(正类|负类)/)?.[1];
    const group = /^(?:和|与|、|,)(?:x_?\d+=)?$/.test(before);
    const category = changed ?? declared ?? (move.test(before) || group ? previous : undefined);
    if (category) {
      const values = classes.get(point) ?? new Set();
      values.add(category);
      classes.set(point, values);
    }
    previous = category ?? (classes.get(point)?.size === 1 ? [...classes.get(point)][0] : undefined);
    lastEnd = match.index + point.length;
  }
  return classes;
}

export function checkQuizConditions(prompt, questions) {
  if (!prompt) return;
  const original = compact(prompt);
  if (!original.includes('正类') || !original.includes('负类') || relabel.test(original)) return;
  const expected = labels(original);
  for (const question of questions) {
    for (const [point, found] of labels(compact(question.prompt))) {
      const known = expected.get(point);
      if (known?.size === 1 && [...found].some(value => !known.has(value))) {
        throw Object.assign(new Error(`练习改变了原题中 ${point} 的样本类别，请核对正负类后再保存。`), {status:400});
      }
    }
  }
}
