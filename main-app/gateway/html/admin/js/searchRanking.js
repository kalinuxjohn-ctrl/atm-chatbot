/**
 * Classement des résultats d'une recherche : le plus proche de ce qui est tapé d'abord.
 * « 22 » : code 22, puis codes qui commencent par 22, puis 122, puis les fiches
 * qui ne contiennent 22 que dans leur texte.
 */

/** Minuscules, sans accents : « ecran » trouve « Écran ». */
export function normalizeSearchText(text) {
  return String(text ?? "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLocaleLowerCase("fr").trim();
}

const wordsOf = (text) => text.split(/[^\p{L}\p{N}]+/u).filter(Boolean);

/**
 * Rang d'une fiche (0 = le meilleur), ou null si elle ne correspond pas.
 * @param {string} query
 * @param {{ code?: string, title?: string, body?: string, details?: string }} record
 */
export function searchRank(query, { code = "", title = "", body = "", details = "" }) {
  const searched = normalizeSearchText(query);
  if (!searched) return 0;
  const [codeText, titleText, bodyText, detailsText] = [code, title, body, details].map(normalizeSearchText);
  if (codeText && codeText === searched) return 0;
  if (codeText && codeText.startsWith(searched)) return 1;
  if (codeText && codeText.includes(searched)) return 2;
  if (titleText.startsWith(searched) || wordsOf(titleText).includes(searched)) return 3;
  if (wordsOf(titleText).some((word) => word.startsWith(searched))) return 4;
  if (titleText.includes(searched)) return 5;
  const terms = wordsOf(searched);
  if (terms.length > 1 && terms.every((term) => titleText.includes(term))) return 6;
  if (detailsText.includes(searched)) return 7;
  const everything = `${codeText} ${titleText} ${detailsText} ${bodyText}`;
  return terms.length && terms.every((term) => everything.includes(term)) ? 8 : null;
}
