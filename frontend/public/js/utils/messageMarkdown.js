/**
 * Sous-ensemble Markdown des réponses : aucun HTML ni URL du modèle n'est exécuté.
 *
 * Images : un marqueur « [image:N] » est retiré du texte et remplacé, à cet
 * endroit, par l'élément que renvoie `options.renderImage(N)` (rien si la
 * fonction est absente ou renvoie null : le marqueur disparaît simplement).
 * Les images qui se suivent sans texte entre elles sont rangées côte à côte
 * dans une même rangée (<div class="reply-image-row">), comme une galerie.
 *
 * Couleurs : « {{rouge:texte}} » (aussi orange, vert, bleu) donne un
 * <span class="reply-color reply-color-rouge"> qui ne contient que du texte
 * (le gras à l'intérieur reste permis). La lecture vocale lit le texte
 * affiché (messageMarkdownToText) : elle ne lit donc jamais ces marqueurs.
 */

const IMAGE_MARKER = /\[image:(\d+)\]/g;

/** Les numéros d'image cités par une ligne, et la ligne sans ses marqueurs. */
function takeImageMarkers(line) {
  const imageIds = Array.from(line.matchAll(IMAGE_MARKER), (match) => Number(match[1]));
  return { imageIds, text: imageIds.length ? line.replace(IMAGE_MARKER, "").replace(/[ \t]{2,}/g, " ") : line };
}

/** Début de marqueur encore incomplet en fin de texte (réponse en cours d'écriture). */
export function hidePartialImageMarker(text) {
  return text
    .replace(/\[(?:i(?:m(?:a(?:g(?:e(?::\d*)?)?)?)?)?)?$/, "")
    // Début de couleur encore incomplet (« {{ », « {{rou ») : rien n'est montré tant que « : » n'est pas écrit.
    .replace(/\{\{?[a-z]*$/, "");
}

const COLOR_NAMES = ["rouge", "orange", "vert", "bleu"];
// {{couleur:texte}} ; fermeture encore absente en fin de ligne pendant l'écriture de la réponse.
const COLOR_MARKER = /\{\{(rouge|orange|vert|bleu):([^{}\n]*?)(?:\}\}|$)/g;

function appendColored(parent, text) {
  let offset = 0;
  for (const match of text.matchAll(COLOR_MARKER)) {
    appendInline(parent, text.slice(offset, match.index));
    const span = document.createElement("span");
    span.className = `reply-color reply-color-${COLOR_NAMES.includes(match[1]) ? match[1] : "bleu"}`;
    appendInline(span, match[2]);
    parent.append(span);
    offset = match.index + match[0].length;
  }
  appendInline(parent, text.slice(offset));
}
function appendInline(parent, text) {
  const tokens = /(\*\*\*([^*\n]+)\*\*\*|\*\*([^*\n]+)\*\*|__([^_\n]+)__|`([^`\n]+)`|\*([^*\n]+)\*)/g;
  let offset = 0;
  for (const match of text.matchAll(tokens)) {
    parent.append(document.createTextNode(text.slice(offset, match.index)));
    const element = document.createElement(match[5] ? "code" : match[6] ? "em" : "strong");
    if (match[2]) {
      const emphasis = document.createElement("em");
      emphasis.textContent = match[2];
      element.append(emphasis);
    } else {
      element.textContent = match[3] || match[4] || match[5] || match[6];
    }
    parent.append(element);
    offset = match.index + match[0].length;
  }
  parent.append(document.createTextNode(text.slice(offset)));
}

/**
 * @param {string} text
 * @param {{renderImage?: (imageId: number) => Node | null}} [options]
 */
export function renderMessageMarkdown(text, { renderImage } = {}) {
  const fragment = document.createDocumentFragment();
  let list = null;
  let codeBlock = null;
  const imagesFor = (imageIds) => imageIds.map((imageId) => renderImage?.(imageId)).filter(Boolean);
  // Rangée d'images en cours : les images suivantes la rejoignent tant qu'aucun texte n'est écrit.
  let imageRow = null;
  const placeImages = (parent, images) => {
    if (!images.length) return;
    if (!imageRow || imageRow.parentNode !== parent) {
      imageRow = document.createElement("div");
      imageRow.className = "reply-image-row";
      parent.append(imageRow);
    }
    imageRow.append(...images);
  };
  for (const rawLine of text.replace(/\r\n?/g, "\n").split("\n")) {
    const { imageIds, text: line } = codeBlock ? { imageIds: [], text: rawLine } : takeImageMarkers(rawLine);
    if (/^\s*```/.test(line)) {
      list = null;
      imageRow = null;
      if (codeBlock) codeBlock = null;
      else {
        const pre = document.createElement("pre");
        codeBlock = document.createElement("code");
        pre.append(codeBlock);
        fragment.append(pre);
      }
      continue;
    }
    if (codeBlock) {
      codeBlock.append(document.createTextNode(`${line}\n`));
      continue;
    }
    const trimmed = line.trim();
    if (!trimmed) {
      const images = imagesFor(imageIds);
      // Image seule sur sa ligne juste après une étape : elle illustre cette étape.
      if (images.length && list?.lastElementChild) placeImages(list.lastElementChild, images);
      else {
        if (imageIds.length === 0) list = null;
        if (images.length) {
          list = null;
          placeImages(fragment, images);
        }
      }
      continue;
    }
    const item = trimmed.match(/^(?:([-*+])|(\d+)[.)])\s+(.+)$/);
    if (item) {
      const tag = item[2] ? "ol" : "ul";
      if (!list || list.localName !== tag) {
        list = document.createElement(tag);
        if (item[2]) list.start = Number(item[2]);
        fragment.append(list);
      }
      const li = document.createElement("li");
      appendColored(li, item[3]);
      imageRow = null;
      placeImages(li, imagesFor(imageIds));
      list.append(li);
      continue;
    }
    list = null;
    const heading = trimmed.match(/^(#{1,6})\s+(.+)$/);
    const element = document.createElement(heading ? `h${Math.min(heading[1].length + 2, 6)}` : "p");
    appendColored(element, heading ? heading[2] : trimmed);
    fragment.append(element);
    imageRow = null;
    placeImages(fragment, imagesFor(imageIds));
  }
  return fragment;
}

export function messageMarkdownToText(text) {
  const fragment = renderMessageMarkdown(text);
  return Array.from(fragment.children, (element) =>
    element.localName === "ul" || element.localName === "ol"
      ? Array.from(element.children, (item) => item.textContent).join("\n")
      : element.textContent,
  ).join("\n").trim();
}
