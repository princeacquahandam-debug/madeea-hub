/**
 * Reads the text out of documents uploaded to Create with AI (PRD 3, ST-3.2
 * and ST-3.7): PDF, Word (.docx), TXT, Markdown or CSV, up to 4 files of 4 MB.
 * Everything happens in the browser; only the text is sent to the AI.
 */
export const MAX_FILES = 4;
export const MAX_BYTES = 4 * 1024 * 1024;
export const ACCEPT = ".pdf,.docx,.txt,.md,.markdown,.csv,application/pdf,application/vnd.openxmlformats-officedocument.wordprocessingml.document,text/plain,text/markdown,text/csv";

export async function extractText(file: File): Promise<string> {
  const name = file.name;
  const ext = (name.split(".").pop() ?? "").toLowerCase();
  if (file.size > MAX_BYTES) throw new Error(`"${name}" is ${(file.size / 1048576).toFixed(1)} MB. Each file can be up to 4 MB.`);
  if (ext === "doc") throw new Error(`"${name}" is an old Word .doc file, which can't be read. Open it in Word, save it as .docx, and upload it again.`);

  if (ext === "pdf") {
    const pdfjs = await import("pdfjs-dist");
    const worker = (await import("pdfjs-dist/build/pdf.worker.min.mjs?url")).default;
    pdfjs.GlobalWorkerOptions.workerSrc = worker;
    let doc;
    try {
      doc = await pdfjs.getDocument({ data: new Uint8Array(await file.arrayBuffer()), isEvalSupported: false }).promise;
    } catch (e) {
      const m = e instanceof Error ? e.message : String(e);
      throw new Error(/password/i.test(m) ? `"${name}" is password-protected. Remove the password and upload it again.` : `"${name}" couldn't be opened as a PDF.`);
    }
    const pages: string[] = [];
    for (let i = 1; i <= doc.numPages; i++) {
      const page = await doc.getPage(i);
      const content = await page.getTextContent();
      pages.push(content.items.map((it) => ("str" in it ? it.str : "")).join(" ").replace(/\s+/g, " ").trim());
    }
    const text = pages.join("\n\n").trim();
    if (text.replace(/\s/g, "").length < Math.max(80, doc.numPages * 20)) {
      throw new Error(`"${name}" looks like a scanned PDF: it has pictures of pages but no text to read. Upload a PDF with selectable text, or a Word file.`);
    }
    return text;
  }

  if (ext === "docx") {
    const mammoth = await import("mammoth");
    try {
      const r = await mammoth.extractRawText({ arrayBuffer: await file.arrayBuffer() });
      const text = r.value.trim();
      if (!text) throw new Error("empty");
      return text;
    } catch {
      throw new Error(`"${name}" couldn't be read as a Word document. Check it opens in Word, or save it as PDF.`);
    }
  }

  if (["txt", "md", "markdown", "csv"].includes(ext)) {
    const text = (await file.text()).trim();
    if (!text) throw new Error(`"${name}" is empty.`);
    return text;
  }

  throw new Error(`"${name}" isn't a supported file. Use PDF, Word (.docx), TXT, Markdown or CSV.`);
}
