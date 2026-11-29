// The categories of spec B4 ("Categorie predefinite") and their colours: one fixed colour
// per category, the same in every view and in light and dark mode (spec B5, style
// paragraph). Only names and colours live here for now; the initial rules come with the
// classifier (PLAN.md M4). Pure: no chrome.*, document or network.

/** The default categories, in the spec's order, each with its colour. */
export const CATEGORIES = Object.freeze(
  [
    { name: 'studio', color: '#4e79a7' },
    { name: 'lavoro', color: '#9c755f' },
    { name: 'sviluppo e tecnologia', color: '#59a14f' },
    { name: 'informazione', color: '#edc948' },
    { name: 'intrattenimento', color: '#e15759' },
    { name: 'social', color: '#ff9da7' },
    { name: 'musica e podcast', color: '#b07aa1' },
    { name: 'comunicazione', color: '#f28e2b' },
    { name: 'shopping', color: '#d37295' },
    { name: 'servizi e utilità', color: '#76b7b2' },
    { name: 'non classificato', color: '#bab0ac' },
  ].map((category) => Object.freeze(category)),
);

/** The colour of a category that is not in CATEGORIES (e.g. one the user adds later). */
export const OTHER_CATEGORY_COLOR = '#7f7f7f';

const COLORS = new Map(CATEGORIES.map(({ name, color }) => [name, color]));

/** The fixed colour of `name`, or OTHER_CATEGORY_COLOR for a category not listed. */
export function categoryColor(name) {
  return COLORS.get(name) ?? OTHER_CATEGORY_COLOR;
}
