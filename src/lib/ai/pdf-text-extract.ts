import "./pdfjs-dommatrix-polyfill";

/* Use the bundled server worker and stop once the parser has enough text. */
export async function extractPdfText(pdfBuffer: Buffer): Promise<string> {
  try {
    const { getDocument } = await import("unpdf/pdfjs");
    const task = getDocument({ data: new Uint8Array(pdfBuffer) });
    try {
      const pdf = await task.promise;
      let text = "";
      for (let i = 1; i <= pdf.numPages && text.length < 40000; i++) {
        const page = await pdf.getPage(i);
        const content = await page.getTextContent();
        text += content.items.map((item) => ("str" in item ? item.str : "")).join(" ") + "\n";
      }
      return text.trim().slice(0, 40000);
    } finally {
      await task.destroy();
    }
  } catch {
    return "";
  }
}
