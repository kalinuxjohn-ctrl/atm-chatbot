/** Met le mot cherché en surbrillance, sans tenir compte des majuscules ni des accents (comme la recherche du serveur). */

const foldCharacter = (character) => character.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();

/** Texte simplifié, et pour chacun de ses caractères sa position dans le texte d'origine. */
function fold(text) {
  let folded = "";
  const positions = [];
  let position = 0;
  for (const character of text) {
    const simple = foldCharacter(character);
    folded += simple;
    for (let index = 0; index < simple.length; index += 1) positions.push(position);
    position += character.length;
  }
  positions.push(position);
  return { folded, positions };
}

function findMatches(text, searchText) {
  const { folded: wanted } = fold(searchText.trim());
  if (!wanted) return [];
  const { folded, positions } = fold(text);
  const matches = [];
  for (let start = folded.indexOf(wanted); start >= 0; start = folded.indexOf(wanted, start + wanted.length)) {
    matches.push([positions[start], positions[start + wanted.length]]);
  }
  return matches;
}

/** Écrit `text` dans l'élément, chaque mot trouvé dans un <mark> (jamais de HTML : anti-XSS). */
export function writeHighlighted(element, text, searchText) {
  const nodes = [];
  let end = 0;
  for (const [from, to] of findMatches(text, searchText)) {
    const mark = document.createElement("mark");
    mark.className = "search-highlight";
    mark.textContent = text.slice(from, to);
    nodes.push(text.slice(end, from), mark);
    end = to;
  }
  element.replaceChildren(...nodes, text.slice(end));
}

/** Extrait qui montre le mot même s'il est loin dans un long message. */
export function excerptAround(text, searchText) {
  const start = findMatches(text, searchText)[0]?.[0] ?? 0;
  return start > 24 ? `…${text.slice(start - 16)}` : text;
}
