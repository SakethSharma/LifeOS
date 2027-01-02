/**
 * Deep links into a section of a page (router fragments). The target page
 * expands / scrolls to the section when it sees the fragment.
 */

/** About LifeOS → "App information & privacy" (expanded). */
export const INFO_PRIVACY_FRAGMENT = 'app-privacy';

/** About LifeOS → "AI Insights" (expanded). */
export const INFO_AI_FRAGMENT = 'ai-insights';

/** Dashboard → the "Income vs Expenses" chart. */
export const DASHBOARD_INCOME_EXPENSES_FRAGMENT = 'income-vs-expenses';

/** Scrolls a section to the top of the view (respecting reduced motion and its scroll-margin). */
export function scrollToSection(element: HTMLElement | undefined | null): void {
  if (!element) return;
  const reduceMotion = typeof window !== 'undefined' && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  element.scrollIntoView({ behavior: reduceMotion ? 'auto' : 'smooth', block: 'start' });
}
