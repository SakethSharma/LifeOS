import { EXPENSE_CATEGORIES } from '../models/transaction.model';

/**
 * Category colours follow the category, never its rank, so a category keeps
 * its colour across ranges, filters and pages. The first eight are a
 * validated categorical palette (light / dark steps); the rest are extra
 * distinct hues. Every place that shows these colours also prints the
 * category name, so identity never depends on colour alone.
 */
const LIGHT = [
  '#257de0', '#f47230', '#00b894', '#f2a600', '#ee7fac', '#008a17', '#6a4ce2', '#ec4647',
  '#0e7490', '#a16207', '#be185d', '#4d7c0f', '#7c3aed', '#b45309', '#0369a1', '#9f1239', '#475569',
];
const DARK = [
  '#338ced', '#e76624', '#00a888', '#d28e05', '#e24d8b', '#0aac23', '#9887ef', '#eb6263',
  '#22a6c7', '#c9a227', '#e0569a', '#7cb342', '#a78bfa', '#e08a3c', '#4aa3df', '#e06c88', '#94a3b8',
];

const ORDER: readonly string[] = EXPENSE_CATEGORIES;

export function categoryColor(category: string, dark: boolean): string {
  const palette = dark ? DARK : LIGHT;
  let index = ORDER.indexOf(category);
  if (index < 0) {
    // Categories outside the list (should not exist after migration) get a stable slot.
    let h = 0;
    for (let i = 0; i < category.length; i++) h = (h * 31 + category.charCodeAt(i)) >>> 0;
    index = h % palette.length;
  }
  return palette[index % palette.length];
}
