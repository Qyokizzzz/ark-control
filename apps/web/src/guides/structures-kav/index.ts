import { categories, entries } from './entries';
import type { Entry } from './entries';
export * from './entries';

export const categoryList = Object.entries(categories).map(([id, label]) => ({
  id,
  label,
  count: entries.filter((e) => e.category === id).length,
}));

function normalize(value: string) {
  return value
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[\s·_，。？?！!、/-]+/g, '');
}

const index = entries.map((entry) => {
  const title = normalize(entry.title + ' ' + entry.name);
  const aliases = normalize(entry.keywords);
  const full = normalize(
    [categories[entry.category], entry.answer, ...entry.steps, entry.tip].join(' '),
  );
  return { entry, title, aliases, full };
});

export function findEntries(query: string, category = ''): Entry[] {
  const words = query
    .slice(0, 100)
    .normalize('NFKC')
    .toLowerCase()
    .replace(/(?:structures\s*(?:plus|kav)|s\+|kav)(?=\s|[\u4e00-\u9fff])/g, ' ')
    .replace(
      /怎么用|怎么办|怎么|为什么|不显示|没反应|无法|没有|不了|不工作|不出|不(?=[\u4e00-\u9fff])|如何|在哪[里儿]?|什么|哪个|可以|不能|怎样|的|了|呢|吗/g,
      ' ',
    )
    .split(/[\s，。？?！!、/]+/)
    .map(normalize)
    .filter(Boolean);
  if (!words.length && query.trim()) words.push(normalize(query));
  const matches: { entry: Entry; score: number }[] = [];
  for (const { entry, title, aliases, full } of index) {
    if (category && entry.category !== category) continue;
    let score = 0;
    for (const word of words) {
      const rank = title.includes(word)
        ? 6
        : aliases.includes(word)
          ? 4
          : full.includes(word)
            ? 1
            : 0;
      if (!rank) {
        score = -1;
        break;
      }
      score += rank;
    }
    if (score >= 0) matches.push({ entry, score });
  }
  return matches.sort((a, b) => b.score - a.score).map((m) => m.entry);
}
