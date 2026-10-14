// Browser half of the Page print comparison (the Skia half is
// scripts/native/page-print-gpu.test.ts). Opens the print fixture in Page and
// prints it with the print hold on (`yore.print.hold`), so the print classes
// and sheets stay applied and the document can be saved as the browser would
// print it:
//
//   bunx agent-browser --session <s> open "http://localhost:<port>/?user=E&saver=0&welcome=0"
//   bunx agent-browser --session <s> eval "(async()=>{const m=await import('/docs/repros/page-print.mjs');return m.run()})()"
//   bun docs/repros/print-to-pdf.ts <s> <path>
//
// (agent-browser's own `pdf` ignores the page's @page margins.)
import { prepare } from './page-editing.mjs';
import { PAGE_PRINT_FIXTURE } from './page-blocks-fixture.ts';

export async function run() {
  await prepare(PAGE_PRINT_FIXTURE);
  const { getAllInstanceWindows } = await import('/sdk/system/windows/mount.ts');
  const { getWindowInstance } = await import('/sdk/system/windows/internal/window-instance.ts');
  const { pageWindowInstanceKey } = await import('/apps/page/driver.ts');
  const page = getAllInstanceWindows('page').map((win) => getWindowInstance(win, pageWindowInstanceKey)).find(Boolean);
  localStorage.setItem('yore.print.hold', '1');
  page.driver.print();
  return 'held';
}
