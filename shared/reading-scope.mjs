const chapterTitle = /^(?:第\s*[\d一二三四五六七八九十百零〇两]+\s*章|chapter\s+(?:\d+|[ivxlcdm]+)\b)/i;
const partTitle = /^(?:第\s*[\d一二三四五六七八九十百零〇两]+\s*(?:篇|部|卷)|part\s+(?:\d+|[ivxlcdm]+)\b)/i;

// 只检查当前页在目录中的祖先，避免把上一章的末节带到下一章。
export function getReadingScope(outline, page, totalPages) {
  if (!Number.isSafeInteger(page) || page < 1 || (totalPages && page > totalPages)) return {};
  const entries = outline.filter(item => item && Number.isSafeInteger(item.page) && item.page > 0
    && Number.isSafeInteger(item.level) && item.level >= 0 && typeof item.title === 'string');
  let current = -1;
  for (const [index, item] of entries.entries()) {
    if (item.page <= page && (current < 0 || item.page >= entries[current].page)) current = index;
  }
  if (current < 0) return {};
  const path = [current];
  for (let i = current - 1; i >= 0 && entries[path[0]].level > 0; i--) {
    if (entries[i].level < entries[path[0]].level && entries[i].page <= page) path.unshift(i);
  }
  const explicit = path.findIndex(i => chapterTitle.test(entries[i].title.trim()));
  const depth = explicit >= 0 ? explicit : path.findIndex(i => !partTitle.test(entries[i].title.trim()));
  if (depth < 0) return {};
  function range(index) {
    if (index === undefined) return undefined;
    const item = entries[index];
    const next = entries.find((entry, i) => i > index && entry.level <= item.level && entry.page > item.page);
    const end = next ? Math.min(next.page - 1, totalPages ?? next.page - 1) : totalPages;
    if (!Number.isSafeInteger(end) || end < page) return undefined;
    return { start: item.page, end };
  }
  const chapter = path[depth], section = path[depth + 1];
  return { chapter: entries[chapter], section: entries[section], chapterRange: range(chapter), sectionRange: range(section) };
}
