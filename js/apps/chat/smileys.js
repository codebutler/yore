// Map common emoticon shortcodes to pixel-art Dotto Emoji SVGs and turn
// arbitrary message text into a DocumentFragment of text nodes + <img>
// elements. Original shortcodes survive in the message body — substitution
// is purely a render concern, so users can still copy the underlying
// characters and the wire format stays text.

const SHORTCODE_TO_IMG = {
  ':-)': 'img/emoji/smiley.svg',     ':)': 'img/emoji/smiley.svg',
  ':-(': 'img/emoji/frowny.svg',     ':(': 'img/emoji/frowny.svg',
  ':-D': 'img/emoji/big-smile.svg',  ':D': 'img/emoji/big-smile.svg',
  ':-P': 'img/emoji/tongue.svg',     ':P': 'img/emoji/tongue.svg', ':p': 'img/emoji/tongue.svg',
  ';-)': 'img/emoji/wink.svg',       ';)': 'img/emoji/wink.svg',
  '<3':  'img/emoji/heart.svg',
  'B-)': 'img/emoji/sunglasses.svg', 'B)': 'img/emoji/sunglasses.svg',
};

// The 8 emoji shown in the picker (the 7 expressive ones plus the
// default "smile" used as the picker's button icon). Canonical shortcode
// + path, used by the composer to render the popover grid and to seed
// what gets inserted into the input on click.
export const PICKER_EMOJI = [
  { code: ':)', src: 'img/emoji/smiley.svg',     label: 'Smile'      },
  { code: ':(', src: 'img/emoji/frowny.svg',     label: 'Frown'      },
  { code: ':D', src: 'img/emoji/big-smile.svg',  label: 'Big smile'  },
  { code: ':P', src: 'img/emoji/tongue.svg',     label: 'Tongue out' },
  { code: ';)', src: 'img/emoji/wink.svg',       label: 'Wink'       },
  { code: '<3', src: 'img/emoji/heart.svg',      label: 'Heart'      },
  { code: 'B)', src: 'img/emoji/sunglasses.svg', label: 'Sunglasses' },
];

export const DEFAULT_SMILEY_SRC = 'img/emoji/smile.svg';

const sorted = Object.keys(SHORTCODE_TO_IMG).sort((a, b) => b.length - a.length);
function escapeRegex(s) { return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'); }
const pattern = new RegExp('(' + sorted.map(escapeRegex).join('|') + ')', 'g');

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
  const img = document.createElement('img');
  img.src = SHORTCODE_TO_IMG[shortcode] || DEFAULT_SMILEY_SRC;
  img.alt = shortcode;
  img.title = shortcode;
  img.className = 'cb-talk-emoji';
  return img;
}
