// Mount the "shell" windows whose bodies are populated by render.js — they
// have no app module of their own, just a window stamp + a renderer. The
// shells are mounted before renderAll() runs so the populators can find
// their target containers by id.

import { mountApp } from './app-mount.js';

function div(className, id) {
  const d = document.createElement('div');
  d.className = className;
  if (id) d.id = id;
  return d;
}

function aboutBody()    { return div('cb-body-inner', 'about-body'); }
function contactBody()  { return div('file-grid', 'contact-grid'); }

function archivePairBody(currentId, archiveId, statusId) {
  return [
    div('file-grid grid-current', currentId),
    div('file-grid grid-archive', archiveId),
    Object.assign(document.createElement('cb-statusbar'), { id: statusId }),
  ];
}

function timelineBody() {
  const toolbar = document.createElement('cb-toolbar');
  for (const [filter, label] of [['work', 'Worked'], ['project', 'Built'], ['post', 'Wrote']]) {
    const btn = document.createElement('button');
    btn.className = 'filter-btn active';
    btn.dataset.filter = filter;
    btn.textContent = label;
    toolbar.appendChild(btn);
  }
  const scroll = div('cb-body-inner cb-scroll');
  scroll.appendChild(div('timeline', 'timeline-list'));
  const status = document.createElement('cb-statusbar');
  status.id = 'timeline-statusbar';
  status.textContent = '15 entries';
  return [toolbar, scroll, status];
}

export function initShellApps() {
  mountApp({ title: 'About', label: 'ABOUT.md', body: aboutBody });
  mountApp({ title: 'Contact', minId: 'min-contact', minimized: true, body: contactBody });
  mountApp({
    title: 'Work', minId: 'min-work', minimized: true,
    label: 'WORK', labelSuffix: ' / ARCHIVE',
    body: () => archivePairBody('work-current', 'work-archive', 'work-status'),
  });
  mountApp({
    title: 'Projects', minId: 'min-projects', minimized: true,
    label: 'PROJECTS', labelSuffix: ' / ARCHIVE',
    body: () => archivePairBody('projects-current', 'projects-archive', 'projects-status'),
  });
  mountApp({ title: 'Timeline', body: timelineBody });
}
