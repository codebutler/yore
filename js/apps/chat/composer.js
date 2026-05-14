// Shared message-input wiring used by both IM windows and chat-room
// windows. Each window's template provides its own button + textarea
// elements; we hook them up here. Owns: per-window `fmt` state
// (bold/italic/underline/color), live-preview styling on the textarea
// while typing, the smiley-picker popover (driven by PICKER_EMOJI),
// and an enter-to-send key binding.
//
// Usage:
//   const composer = wireComposer({
//     text:        win.querySelector('.cb-talk-im-textarea'),
//     fmtBold:     win.querySelector('[data-fmt="bold"]'),
//     fmtItalic:   win.querySelector('[data-fmt="italic"]'),
//     fmtUnderline: win.querySelector('[data-fmt="underline"]'),
//     color:       win.querySelector('.cb-talk-tool-color input'),
//     smileyBtn:   win.querySelector('.cb-talk-smiley-btn'),
//   }, {
//     onSend: () => doSend(composer),
//   });

import { PICKER_EMOJI } from './smileys.js';

export function wireComposer(elements, { onSend, onTyping } = {}) {
  const fmt = { bold: false, italic: false, underline: false, color: '#000000' };

  function applyPreview() {
    const t = elements.text;
    if (!t) return;
    t.style.fontWeight     = fmt.bold ? 'bold' : '';
    t.style.fontStyle      = fmt.italic ? 'italic' : '';
    t.style.textDecoration = fmt.underline ? 'underline' : '';
    t.style.color          = (fmt.color && fmt.color !== '#000000') ? fmt.color : '';
  }

  if (elements.fmtBold) {
    elements.fmtBold.addEventListener('click', () => {
      fmt.bold = !fmt.bold;
      elements.fmtBold.classList.toggle('active', fmt.bold);
      applyPreview();
    });
  }
  if (elements.fmtItalic) {
    elements.fmtItalic.addEventListener('click', () => {
      fmt.italic = !fmt.italic;
      elements.fmtItalic.classList.toggle('active', fmt.italic);
      applyPreview();
    });
  }
  if (elements.fmtUnderline) {
    elements.fmtUnderline.addEventListener('click', () => {
      fmt.underline = !fmt.underline;
      elements.fmtUnderline.classList.toggle('active', fmt.underline);
      applyPreview();
    });
  }
  if (elements.color) {
    elements.color.addEventListener('input', () => {
      fmt.color = elements.color.value;
      applyPreview();
    });
  }
  if (elements.smileyBtn) {
    wireSmileyPicker(elements.smileyBtn, elements.text);
  }
  if (elements.text) {
    elements.text.addEventListener('keydown', e => {
      if (e.key === 'Enter' && !e.shiftKey) {
        e.preventDefault();
        if (onSend) onSend();
      } else if (onTyping) {
        onTyping();
      }
    });
  }

  return {
    fmt,
    applyPreview,
    clear() {
      if (elements.text) elements.text.value = '';
      applyPreview();
    },
    focus() {
      if (elements.text) elements.text.focus();
    },
    // Returns an outgoing `body.style` blob suitable for the message
    // envelope (undefined if no style is active).
    bodyStyle() {
      const style = {};
      if (fmt.bold)      style.bold = true;
      if (fmt.italic)    style.italic = true;
      if (fmt.underline) style.underline = true;
      if (fmt.color && fmt.color !== '#000000') style.color = fmt.color;
      return Object.keys(style).length ? style : undefined;
    },
  };
}

// Smiley popover: clicking the smiley button toggles a small grid of
// emoji images anchored just above the button. Clicking one inserts
// its shortcode into the textarea at the current caret position and
// closes the popover. ESC and outside-clicks dismiss.
function wireSmileyPicker(btn, textarea) {
  let popover = null;

  function close() {
    if (!popover) return;
    popover.remove();
    popover = null;
    btn.setAttribute('aria-expanded', 'false');
    document.removeEventListener('click', onDocClick, true);
    document.removeEventListener('keydown', onKey, true);
  }

  function onDocClick(e) {
    if (popover && !popover.contains(e.target) && e.target !== btn && !btn.contains(e.target)) close();
  }
  function onKey(e) {
    if (e.key === 'Escape') { e.stopPropagation(); close(); }
  }

  function open() {
    if (popover) { close(); return; }
    popover = document.createElement('div');
    popover.className = 'cb-talk-smiley-popover';
    for (const item of PICKER_EMOJI) {
      const choice = document.createElement('button');
      choice.type = 'button';
      choice.className = 'cb-talk-smiley-choice';
      choice.title = item.label + '   ' + item.code;
      const img = document.createElement('img');
      img.src = item.src;
      img.alt = item.code;
      img.width = 16; img.height = 16;
      choice.appendChild(img);
      choice.addEventListener('click', () => {
        insertAtCursor(textarea, item.code);
        close();
      });
      popover.appendChild(choice);
    }
    // Anchor: position fixed at the button's coordinates so the popover
    // sits above the button regardless of overflow ancestors.
    const r = btn.getBoundingClientRect();
    popover.style.position = 'fixed';
    popover.style.left = Math.max(8, r.left) + 'px';
    popover.style.bottom = (window.innerHeight - r.top + 4) + 'px';
    document.body.appendChild(popover);
    btn.setAttribute('aria-expanded', 'true');
    // Defer listener attach so the click that opened us doesn't close us.
    setTimeout(() => {
      document.addEventListener('click', onDocClick, true);
      document.addEventListener('keydown', onKey, true);
    }, 0);
  }

  btn.addEventListener('click', (e) => {
    e.preventDefault();
    open();
  });
}

function insertAtCursor(textarea, str) {
  const start = textarea.selectionStart ?? textarea.value.length;
  const end   = textarea.selectionEnd ?? textarea.value.length;
  textarea.value = textarea.value.slice(0, start) + str + textarea.value.slice(end);
  const pos = start + str.length;
  textarea.setSelectionRange(pos, pos);
  textarea.focus();
}
