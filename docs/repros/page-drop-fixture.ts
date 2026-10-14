// The files the drop journeys drag onto Page, in both renderers
// (docs/repros/page-file-drop-browser.ts, scripts/native/page-file-drop-gpu.test.ts):
// a 48×32 PNG (a blue bar on red) and a text file.
export const PAGE_DROP_PNG =
  "iVBORw0KGgoAAAANSUhEUgAAADAAAAAgCAYAAABU1PscAAAAgklEQVR4AeyS0QmAMAxEQ1fKLq7gTK7gLo7gLDrCIUcJqa+Qr5KDey/jznw6z4jmjwLVAjGAAZPA+ie05RGVowStb0ARqP7HAAZMApyQCdBex4CN0AzAgAnQXv+TARvWlAAMTMH6IVQaOK89Kkd1kQVUQPU/BTBgEuCETID2ensDLwAAAP//7grNUAAAAAZJREFUAwDw68yhUy1JtAAAAABJRU5ErkJggg==";
export const PAGE_DROP_TEXT = "Dropped notes.\n";
export const PAGE_DROP_START = "<p>Start here.</p><p>End.</p>";
/** The page after the PNG lands after "Start" and the text file after "End.". */
export const PAGE_DROP_RESULT =
  `<p>Start​<img src="data:image/png;base64,${PAGE_DROP_PNG}" alt="dot.png" class="picture">​ here.</p>` +
  `<p>End.<a href="file:///Home/Documents/Drop/notes.txt">notes.txt</a></p>`;
