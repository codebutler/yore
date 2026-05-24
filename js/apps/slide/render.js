// Render a card into a target div. Used by author + present modes.

export function renderCard(targetEl, card, opts = {}) {
  const mode  = opts.mode  || 'author';
  const width = opts.width  || 640;
  const height = opts.height || 400;

  targetEl.replaceChildren();
  targetEl.style.width  = width  + 'px';
  targetEl.style.height = height + 'px';

  const canvas = document.createElement('canvas');
  canvas.className = 'slide-paint';
  canvas.width  = width;
  canvas.height = height;
  if (card.paint) {
    const img = new Image();
    img.onload = () => canvas.getContext('2d').drawImage(img, 0, 0);
    img.src = card.paint;
  }
  targetEl.appendChild(canvas);

  for (const obj of card.objects) {
    const el = document.createElement('div');
    el.className = 'slide-obj slide-obj-' + obj.kind;
    el.dataset.id = obj.id;
    el.style.left = obj.x + 'px';
    el.style.top  = obj.y + 'px';
    el.style.width  = obj.w + 'px';
    el.style.height = obj.h + 'px';

    if (obj.kind === 'text') {
      el.textContent = obj.content || '';
    } else if (obj.kind === 'button') {
      el.textContent = obj.label || 'Button';
    } else if (obj.kind === 'image' && obj.src) {
      const img = document.createElement('img');
      img.src = obj.src;
      img.style.width = '100%';
      img.style.height = '100%';
      img.style.objectFit = 'fill';
      img.draggable = false;
      el.appendChild(img);
    }

    if (mode === 'author') {
      const handle = document.createElement('div');
      handle.className = 'slide-resize';
      el.appendChild(handle);
    }
    targetEl.appendChild(el);
  }
}
