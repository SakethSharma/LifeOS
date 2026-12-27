/** Minimal typings for the pdfmake browser build used by Financial Reports (loaded on demand). */
declare module 'pdfmake/build/pdfmake' {
  interface PdfMakeOutput {
    getBlob(): Promise<Blob>;
  }
  interface PdfMakeBrowser {
    createPdf(docDefinition: object, options?: object): PdfMakeOutput;
    addVirtualFileSystem(vfs: Record<string, string>): void;
    setUrlAccessPolicy(callback: (url: string) => boolean): void;
  }
  const pdfMake: PdfMakeBrowser;
  export default pdfMake;
}

declare module 'pdfmake/build/vfs_fonts' {
  const vfs: Record<string, string>;
  export default vfs;
}
