/**
 * Avatars de l’ATM-Chatbot (messages, barre du haut, page d'accueil, paramètres).
 *
 * Chaque avatar est un DESSIN SVG défini en code (couleurs + tracés des
 * cheveux), animé en CSS (components.css) selon son data-state :
 * repos (respiration légère), "thinking" (réfléchit, main au menton),
 * "error", "speaking" (parle), "listening".
 *
 * Option : `image: "/assets/avatars/mon-avatar.png"` remplace le dessin par
 * une image fixe, sans animation (mode d'emploi : public/assets/README.md).
 *
 * Pour AJOUTER un avatar : ajouter une entrée ici. Il apparaît
 * automatiquement dans les paramètres.
 */

export const AVATARS = Object.freeze({
  female: {
    label: "Technicienne",
    // image: "/assets/avatars/technicienne.png",  // décommenter pour utiliser une image
    skin: "#f1c3a0",
    hairColor: "#5a3524",
    hairShade: "#3a2015",
    // Masse arrière irrégulière, deux mèches ondulées sur les épaules (pointes effilées),
    // frange balayée sur le côté avec une raie, et quelques mèches plus sombres.
    hairBack: "M60 15 C41 15 28 28 29 47 C29.5 57 26 64 28 73 C29.5 80 27 86 31 90 L89 90 C93 86 90.5 80 92 73 C94 64 90.5 57 91 47 C92 28 79 15 60 15 Z",
    hairLocks: "M37 52 C34 62 35 70 33 78 C31 86 33 93 30 99 C35 97 38 92 39 86 C40 92 42 95 45 96 C42 90 43 83 41 76 C40 68 41 60 40 54 Z M83 52 C86 62 85 70 87 78 C89 86 87 93 90 99 C85 97 82 92 81 86 C80 92 78 95 75 96 C78 90 77 83 79 76 C80 68 79 60 80 54 Z",
    hairFront: "M36 50 C35 33 46 24 60 24 C75 24 85 33 84 50 C82 44 79 40 75 38 C76 42 75 45 73 47 C70 40 63 36 55 36 C53 40 49 43 45 44 C47 41 48 39 48 37 C42 40 38 45 36 50 Z",
    hairStrands: "M50 27 C46 31 43 36 41 42 M66 27 C71 31 75 35 77 41 M58 25 C56 29 55 32 55 36 M36 60 C35 68 36 75 34 84 M84 60 C85 68 84 75 86 84",
  },
  male: {
    label: "Technicien",
    // image: "/assets/avatars/technicien.png",  // décommenter pour utiliser une image
    skin: "#e2a982",
    hairColor: "#33241b",
    hairBack: "",
    hairFront: "M37 50 C34 30 46 21 60 21 C75 21 87 30 83 50 C80 41 73 35 60 35 C48 35 40 41 37 50 Z",
  },
  robot: {
    label: "Robot",
    robotic: true,
  },
});

export const DEFAULT_AVATAR = "female";

function buildSvg({ skin, hairColor, hairShade = hairColor, hairBack, hairLocks = "", hairFront, hairStrands = "", robotic = false }) {
  if (robotic) {
    return `
      <svg viewBox="0 0 120 120" role="img" focusable="false" aria-hidden="true">
        <path class="avatar-body" d="M22 120 V103 Q22 86 40 86 H80 Q98 86 98 103 V120" fill="#183a55"/>
        <rect x="43" y="96" width="34" height="19" rx="6" fill="#0b243c" stroke="#91d9f4" stroke-width="2"/>
        <circle cx="53" cy="105" r="3" fill="#5ce5d1"/>
        <path d="M62 105 H70" stroke="#91d9f4" stroke-width="3" stroke-linecap="round"/>
        <rect x="51" y="74" width="18" height="16" rx="4" fill="#779eb8"/>
        <g class="avatar-head">
          <path d="M60 23 V14" stroke="#91d9f4" stroke-width="4"/>
          <circle cx="60" cy="12" r="5" fill="#5ce5d1"/>
          <rect x="25" y="43" width="9" height="22" rx="4" fill="#779eb8"/>
          <rect x="86" y="43" width="9" height="22" rx="4" fill="#779eb8"/>
          <rect x="31" y="25" width="58" height="55" rx="17" fill="#c4e3ef" stroke="#779eb8" stroke-width="2"/>
          <rect x="37" y="35" width="46" height="36" rx="11" fill="#0b243c"/>
          <g stroke="#91d9f4" stroke-width="2" stroke-linecap="round">
            <path class="avatar-brow-left" d="M44 44 H53"/>
            <path class="avatar-brow-right" d="M67 44 H76"/>
          </g>
          <g class="avatar-eyes" fill="#5ce5d1">
            <rect x="45" y="48" width="7" height="8" rx="3"/>
            <rect x="68" y="48" width="7" height="8" rx="3"/>
          </g>
          <ellipse class="avatar-mouth" cx="60" cy="63" rx="6" ry="1.5" fill="#91d9f4"/>
        </g>
        <g class="avatar-thinking-arm">
          <path d="M87 109 Q97 99 81 86" fill="none" stroke="#779eb8" stroke-width="13" stroke-linecap="round"/>
          <path d="M81 86 L73 74" fill="none" stroke="#c4e3ef" stroke-width="9" stroke-linecap="round"/>
          <path d="M74 76 H64 Q59 76 59 71 V67 M64 71 V65" fill="none" stroke="#c4e3ef" stroke-width="5" stroke-linecap="round" stroke-linejoin="round"/>
          <circle cx="84" cy="89" r="4" fill="#5ce5d1"/>
        </g>
      </svg>`;
  }
  // Les cheveux arrière sont dessinés AVANT le corps (donc derrière lui), mais
  // portent aussi la classe avatar-head : ils pivotent avec la tête quand
  // l'avatar réfléchit ou réagit à une erreur (animations de components.css).
  return `
    <svg viewBox="0 0 120 120" role="img" focusable="false" aria-hidden="true">
      ${hairBack ? `<g class="avatar-head avatar-hair-back"><path d="${hairBack}" fill="${hairColor}"/></g>` : ""}
      <path class="avatar-body" d="M16 120 C18 94 35 83 60 83 C85 83 102 94 104 120 Z" fill="#10243a"/>
      <path d="M47 83 L60 99 L73 83" fill="none" stroke="#168b87" stroke-width="4" stroke-linejoin="round"/>
      <rect x="72" y="102" width="12" height="7" rx="1.5" fill="#85d2c9"/>
      <rect x="52" y="68" width="16" height="17" rx="6" fill="${skin}"/>
      <g class="avatar-head">
      ${hairLocks ? `<path d="${hairLocks}" fill="${hairColor}"/>` : ""}
      <ellipse cx="60" cy="52" rx="23" ry="25" fill="${skin}"/>
      <path d="${hairFront}" fill="${hairColor}"/>
      ${hairStrands ? `<path d="${hairStrands}" fill="none" stroke="${hairShade}" stroke-width="1.1" stroke-linecap="round" opacity="0.6"/>` : ""}
      <g fill="none" stroke="${hairColor}" stroke-width="2" stroke-linecap="round">
        <path class="avatar-brow-left" d="M48 46 Q52 44 55 46"/>
        <path class="avatar-brow-right" d="M65 46 Q68 44 72 46"/>
      </g>
      <g class="avatar-eyes" fill="#1d2d3d">
        <ellipse cx="51.5" cy="53" rx="2.3" ry="2.9"/>
        <ellipse cx="68.5" cy="53" rx="2.3" ry="2.9"/>
      </g>
      <ellipse cx="46" cy="61" rx="3.6" ry="2" fill="#e88f7a" opacity="0.35"/>
      <ellipse cx="74" cy="61" rx="3.6" ry="2" fill="#e88f7a" opacity="0.35"/>
      <ellipse class="avatar-mouth" cx="60" cy="66" rx="5" ry="1.8" fill="#8a3b3b"/>
      <path d="M35 52 C35 23 85 23 85 52" fill="none" stroke="#168b87" stroke-width="4" stroke-linecap="round"/>
      <rect x="31" y="46" width="7" height="13" rx="3.5" fill="#10243a"/>
      <rect x="82" y="46" width="7" height="13" rx="3.5" fill="#10243a"/>
      <path d="M35 58 C37 70 44 74 52 73" fill="none" stroke="#10243a" stroke-width="2.4" stroke-linecap="round"/>
      <circle cx="53.5" cy="73" r="2.6" fill="#168b87"/>
      </g>
      <g class="avatar-thinking-arm">
        <!-- Pose « je réfléchis » : poing sous le menton, index le long de la joue. -->
        <path d="M90 112 Q99 98 85 89" fill="none" stroke="#183a55" stroke-width="15" stroke-linecap="round"/>
        <path d="M85 89 L75 83" fill="none" stroke="${skin}" stroke-width="9" stroke-linecap="round"/>
        <path d="M72 78 Q75 72 73.5 65" fill="none" stroke="#b77e61" stroke-width="5.4" stroke-linecap="round"/>
        <path d="M72 78 Q75 72 73.5 65" fill="none" stroke="${skin}" stroke-width="3.8" stroke-linecap="round"/>
        <ellipse cx="67.5" cy="81" rx="8" ry="5.6" fill="${skin}" stroke="#b77e61" stroke-width="0.8"/>
        <path d="M62.5 79 Q61.8 81 62.5 83 M66 78.2 Q65.3 80.5 66 83.4" fill="none" stroke="#b77e61" stroke-width="0.7" stroke-linecap="round" opacity="0.7"/>
      </g>
    </svg>`;
}

/**
 * L'avatar : le dessin SVG animé en CSS, ou l'image du champ `image`.
 * @param {string} kind clé de AVATARS (clé inconnue → avatar par défaut)
 * @returns {HTMLSpanElement} conteneur `.avatar` ; poser data-state="thinking" | "error" | "speaking" pour l'animer
 */
export function renderAvatar(kind, className = "") {
  const avatar = AVATARS[kind] ? kind : DEFAULT_AVATAR;
  const wrapper = document.createElement("span");
  wrapper.className = `avatar ${className}`.trim();
  wrapper.dataset.avatar = avatar;

  const { image, label } = AVATARS[avatar];
  if (image) {
    const picture = document.createElement("img");
    picture.className = "avatar-image";
    picture.src = image;
    picture.alt = "";
    picture.setAttribute("aria-hidden", "true");
    // Chemin erroné ou fichier absent : on revient au dessin plutôt que d'afficher une image cassée.
    picture.addEventListener("error", () => {
      console.warn(`[avatar] Image introuvable pour « ${label} » : ${image} -- dessin SVG utilisé à la place.`);
      wrapper.innerHTML = buildSvg(AVATARS[avatar]);
    }, { once: true });
    wrapper.append(picture);
    return wrapper;
  }

  wrapper.innerHTML = buildSvg(AVATARS[avatar]); // contenu statique défini ci-dessus, aucune donnée utilisateur
  return wrapper;
}
