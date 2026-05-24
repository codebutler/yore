// Render a card into a target div. Used by author + present modes.
//
// Layers (bottom-to-top): bg paint, bg objects, card paint, card objects.
// Bg-layer DOM is stamped with data-layer="bg"; card-layer with
// data-layer="card". Click handlers and the author's selection logic
// use that attribute to resolve the right objects array.

export function renderCard(targetEl, card, background, opts = {}) {
  const mode  = opts.mode  || 'author';
  const width = opts.width  || 640;
  const height = opts.height || 400;

  targetEl.replaceChildren();
  targetEl.style.width  = width  + 'px';
  targetEl.style.height = height + 'px';

  appendPaintCanvas(targetEl, background?.paint || '', width, height, 'bg');
  if (background) {
    for (const obj of background.objects) {
      targetEl.appendChild(buildObjectEl(obj, mode, 'bg'));
    }
  }

  appendPaintCanvas(targetEl, card.paint || '', width, height, 'card');
  for (const obj of card.objects) {
    targetEl.appendChild(buildObjectEl(obj, mode, 'card'));
  }
}

function appendPaintCanvas(targetEl, dataURL, width, height, layer) {
  const canvas = document.createElement('canvas');
  canvas.className = 'slide-paint';
  canvas.dataset.layer = layer;
  canvas.width  = width;
  canvas.height = height;
  if (dataURL) {
    const img = new Image();
    img.onload = () => canvas.getContext('2d').drawImage(img, 0, 0);
    img.src = dataURL;
  }
  targetEl.appendChild(canvas);
}

function buildObjectEl(obj, mode, layer) {
  const el = document.createElement('div');
  el.className = 'slide-obj slide-obj-' + obj.kind;
  el.dataset.id = obj.id;
  el.dataset.layer = layer;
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
  return el;
}
