import type { PdfDocDefinition } from '../utilities/report-pdf';

/**
 * Produces the report PDF on this device with pdfmake (browser build, its
 * embedded Roboto fonts include ₹). pdfmake is loaded only when a PDF is
 * requested, and every network fetch is refused: the PDF is made entirely
 * from the data passed in, nothing is uploaded.
 */
export async function renderReportPdf(definition: PdfDocDefinition): Promise<Blob> {
  const [{ default: pdfMake }, { default: vfs }] = await Promise.all([
    import('pdfmake/build/pdfmake'),
    import('pdfmake/build/vfs_fonts'),
  ]);
  pdfMake.addVirtualFileSystem(vfs);
  pdfMake.setUrlAccessPolicy(() => false);
  return pdfMake.createPdf(definition).getBlob();
}
