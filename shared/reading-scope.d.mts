import type { Chapter, PageRange } from '../src/lib/types';

export function getReadingScope(outline: Chapter[], page: number, totalPages?: number): {
  chapter?: Chapter;
  section?: Chapter;
  chapterRange?: PageRange;
  sectionRange?: PageRange;
};
