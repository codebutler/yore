// Map common emoticon shortcodes to pixel-art Dotto Emoji SVGs and turn
// arbitrary message text into a DocumentFragment of text nodes + <img>
// elements. Original shortcodes survive in the message body — substitution
// is purely a render concern, so users can still copy the underlying
// characters and the wire format stays text.

// Paths resolve into img/icons/dotto/, the vendored Dotto Emoji set.
// Filenames match CLDR short names (see img/icons/dotto/emoji-map.json
// for the full char→file lookup).
const DOTTO = "img/icons/dotto/";

const SHORTCODE_TO_IMG = {
  ":-)": DOTTO + "slightly_smiling_face.svg",
  ":)": DOTTO + "slightly_smiling_face.svg",
  ":-(": DOTTO + "slightly_frowning_face.svg",
  ":(": DOTTO + "slightly_frowning_face.svg",
  ":-D": DOTTO + "grinning_face_with_smiling_eyes.svg",
  ":D": DOTTO + "grinning_face_with_smiling_eyes.svg",
  ":-P": DOTTO + "face_with_tongue.svg",
  ":P": DOTTO + "face_with_tongue.svg",
  ":p": DOTTO + "face_with_tongue.svg",
  ";-)": DOTTO + "winking_face.svg",
  ";)": DOTTO + "winking_face.svg",
  "<3": DOTTO + "orange_heart.svg",
  "B-)": DOTTO + "smiling_face_with_sunglasses.svg",
  "B)": DOTTO + "smiling_face_with_sunglasses.svg",
};

// The 7 expressive emoji shown in the picker (plus the default "smile"
// used as the picker's button icon, exported separately).
export const PICKER_EMOJI = [
  { code: ":)", src: DOTTO + "slightly_smiling_face.svg", label: "Smile" },
  { code: ":(", src: DOTTO + "slightly_frowning_face.svg", label: "Frown" },
  { code: ":D", src: DOTTO + "grinning_face_with_smiling_eyes.svg", label: "Big smile" },
  { code: ":P", src: DOTTO + "face_with_tongue.svg", label: "Tongue out" },
  { code: ";)", src: DOTTO + "winking_face.svg", label: "Wink" },
  { code: "<3", src: DOTTO + "orange_heart.svg", label: "Heart" },
  { code: "B)", src: DOTTO + "smiling_face_with_sunglasses.svg", label: "Sunglasses" },
];

export const DEFAULT_SMILEY_SRC = DOTTO + "smiling_face_with_smiling_eyes.svg";

const sorted = Object.keys(SHORTCODE_TO_IMG).sort((a, b) => b.length - a.length);
function escapeRegex(s) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}
const pattern = new RegExp("(" + sorted.map(escapeRegex).join("|") + ")", "g");

// Build a DocumentFragment containing text nodes and <img> elements
// suitable for `parent.append(smileyize(text))`. Returns an empty
// fragment for empty input.
export function smileyize(text) {
  const frag = document.createDocumentFragment();
  if (!text) return frag;
  let lastIndex = 0;
  for (const m of text.matchAll(pattern)) {
    if (m.index > lastIndex) {
      frag.appendChild(document.createTextNode(text.slice(lastIndex, m.index)));
    }
    frag.appendChild(makeEmojiImg(m[0]));
    lastIndex = m.index + m[0].length;
  }
  if (lastIndex < text.length) {
    frag.appendChild(document.createTextNode(text.slice(lastIndex)));
  }
  return frag;
}

export function makeEmojiImg(shortcode) {
  const img = document.createElement("img");
  img.src = SHORTCODE_TO_IMG[shortcode] || DEFAULT_SMILEY_SRC;
  img.alt = shortcode;
  img.title = shortcode;
  // Inline-styled (was .cb-talk-emoji) so this leaf helper doesn't
  // depend on a per-window or global stylesheet.
  img.style.display = "inline-block";
  img.style.width = "16px";
  img.style.height = "16px";
  img.style.verticalAlign = "-3px";
  img.style.imageRendering = "pixelated";
  return img;
}
