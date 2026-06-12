// Re-export surface for js/export-pdf.js — jsPDF (PDF document
// generation) + html2canvas (DOM → raster snapshot, used to embed the
// rich document apps as image pages). Bundled into vendor/pdf/pdf.mjs by
// vendor/build.sh. Imported only via dynamic import() from the export
// path, so this (large) bundle never loads on the boot path — it's
// fetched the first time the user actually runs an Export.

export { jsPDF } from 'jspdf';
export { default as html2canvas } from 'html2canvas';
