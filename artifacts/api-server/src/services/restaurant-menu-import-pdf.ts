/**
 * Page-aware PDF reading for restaurant menu import.
 *
 * Text pages stay on the text path. Pages without usable text are rasterized
 * to JPEG data URLs and sent as OpenAI image_url parts. This module does not
 * call a second AI provider.
 *
 * Rasterization needs `@napi-rs/canvas` installed on api-server. The import is
 * dynamic. If that native module is missing at runtime, rasterizePdfPage returns
 * `{ ok: false, reason: "renderer_unavailable" }` and the import job fails closed.
 * Do not import `@napi-rs/canvas` from knowledge-platform; PdfParser stays text-only.
 *
 * Rendering uses in-memory buffers only.
 */

export const MAX_PDF_PAGES = 20;
export const MAX_PDF_RASTER_PAGES = 8;
export const MAX_PDF_TEXT_CHARS = 60_000;
export const MIN_USABLE_TEXT_CHARS = 8;

const TARGET_RASTER_WIDTH = 1400;
const JPEG_QUALITY = 0.7;
const MAX_LONGEST_SIDE = 2000;
/** Reject corrupt or poster-sized media boxes before allocating a canvas. ~200 inches. */
const MAX_PAGE_POINTS = 14_400;
const CANVAS_MAX_AREA_BYTES = 32_000_000;
const PDFJS_SPECIFIER = "pdfjs-dist/legacy/build/pdf.mjs";
const KNOWLEDGE_PDF_SPECIFIER = "@workspace/knowledge-platform/ingestion";
const NAPI_CANVAS_SPECIFIER = "@napi-rs/canvas";

export type PdfPageAnalysis = {
  pageNumber: number;
  /** Trimmed page text. Line breaks are kept. May be empty for a scanned page. */
  text: string;
  hasUsableText: boolean;
};

export type PdfDocumentAnalysis = {
  pageCount: number;
  pages: PdfPageAnalysis[];
};

export type PdfDocumentAnalysisResult =
  | PdfDocumentAnalysis
  | { tooManyPages: number }
  | { unavailable: true; reason: string };

export type PdfPageRenderResult =
  | { ok: true; pageNumber: number; dataUrl: string; width: number; height: number }
  | { ok: false; pageNumber: number; reason: string };

export type PdfMenuContentPart =
  | { type: "text"; text: string }
  | { type: "image_url"; image_url: { url: string; detail?: "auto" | "low" | "high" } };

export type PdfPageText = { pageNumber: number; text: string };

export type PdfAnalyzeDeps = {
  /** Test double. When omitted, PdfParser is used, then pdfjs-dist. */
  readPages?: (bytes: Buffer) => Promise<PdfPageText[]>;
};

export type PdfCanvas = {
  width: number;
  height: number;
  getContext: (kind: "2d") => unknown;
  encode?: (format: "jpeg", quality?: number) => Promise<Uint8Array | Buffer>;
  toBuffer?: (mime: "image/jpeg", quality?: number) => Uint8Array | Buffer;
};

export type NapiCanvasModule = {
  createCanvas: (width: number, height: number) => PdfCanvas;
  DOMMatrix?: unknown;
  Path2D?: unknown;
};

export type PdfRasterPage = {
  getViewport: (params: { scale: number }) => { width: number; height: number };
  render: (params: {
    canvas: unknown;
    viewport: unknown;
    background?: string;
  }) => { promise?: Promise<void> } | Promise<void>;
};

export type PdfRasterDocument = {
  numPages: number;
  getPage: (pageNumber: number) => Promise<PdfRasterPage>;
  destroy?: () => Promise<void> | void;
};

export type RasterizePdfPageOptions = {
  targetWidth?: number;
  jpegQuality?: number;
  maxLongestSide?: number;
  maxPagePoints?: number;
  /** Test double. Null or a throw means the renderer is not installed. */
  loadCanvas?: () => Promise<NapiCanvasModule | null>;
  /** Test double. When omitted, pdfjs renders the page into a canvas. */
  loadPdfDocument?: (bytes: Buffer) => Promise<PdfRasterDocument | null>;
};

export type PdfMenuBuildDeps = {
  readPages?: (bytes: Buffer) => Promise<PdfPageText[]>;
  rasterize?: (bytes: Buffer, pageNumber: number) => Promise<PdfPageRenderResult>;
};

export type PdfMenuBuildResult =
  | { ok: true; parts: PdfMenuContentPart[] }
  | { ok: false; code: "too_many_pages"; pageCount: number; message: string }
  | { ok: false; code: "too_many_raster_pages"; rasterCount: number; message: string }
  | { ok: false; code: "pdf_unreadable"; reason: string; message: string }
  | {
      ok: false;
      code: "pdf_page_render_failed";
      failures: Array<{ pageNumber: number; reason: string }>;
      message: string;
    };

type PdfJsTextItem = { str?: string };

type PdfJsPage = PdfRasterPage & {
  getTextContent: () => Promise<{ items: PdfJsTextItem[] }>;
};

type PdfJsDocument = PdfRasterDocument & {
  getPage: (pageNumber: number) => Promise<PdfJsPage>;
};

type PdfJsModule = {
  version?: string;
  GlobalWorkerOptions: { workerSrc: string };
  getDocument: (src: Record<string, unknown>) => { promise: Promise<PdfJsDocument> };
};

let pdfJsModulePromise: Promise<PdfJsModule> | null = null;

export function normalizePdfPageText(text: string): string {
  return text
    .replace(/\r\n/g, "\n")
    .replace(/[^\S\n]+/g, " ")
    .replace(/ *\n */g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

/** Trim and collapse every whitespace run, including line breaks. */
export function collapsedPdfTextLength(text: string): number {
  return text.replace(/\s+/g, " ").trim().length;
}

export function formatPdfRenderFailures(
  failures: Array<{ pageNumber: number; reason: string }>,
): string {
  return failures.map((failure) => `page ${failure.pageNumber}: ${failure.reason}`).join("; ");
}

export async function analyzePdfDocument(
  bytes: Buffer,
  deps?: PdfAnalyzeDeps,
): Promise<PdfDocumentAnalysisResult> {
  try {
    if (!Buffer.isBuffer(bytes) || bytes.byteLength < 5) {
      return { unavailable: true, reason: "pdf_unreadable" };
    }
    const pages = deps?.readPages ? await deps.readPages(bytes) : await readPdfPages(bytes);
    if (!Array.isArray(pages)) return { unavailable: true, reason: "pdf_unreadable" };
    if (pages.length > MAX_PDF_PAGES) return { tooManyPages: pages.length };
    if (pages.length === 0) return { unavailable: true, reason: "pdf_empty" };
    return {
      pageCount: pages.length,
      pages: pages.map((page, index) => {
        const text = normalizePdfPageText(typeof page?.text === "string" ? page.text : "");
        return {
          pageNumber: positivePageNumber(page?.pageNumber, index),
          text,
          hasUsableText: collapsedPdfTextLength(text) >= MIN_USABLE_TEXT_CHARS,
        };
      }),
    };
  } catch (error) {
    const pageCount = readTooManyPages(error);
    if (pageCount != null) return { tooManyPages: pageCount };
    return { unavailable: true, reason: "pdf_unreadable" };
  }
}

export async function rasterizePdfPage(
  bytes: Buffer,
  pageNumber: number,
  options?: RasterizePdfPageOptions,
): Promise<PdfPageRenderResult> {
  try {
    return await renderPdfPage(bytes, pageNumber, options);
  } catch {
    return { ok: false, pageNumber, reason: "render_failed" };
  }
}

export async function buildRestaurantMenuPdfParts(
  bytes: Buffer,
  fileName: string,
  deps?: PdfMenuBuildDeps,
): Promise<PdfMenuBuildResult> {
  const analysis = await analyzePdfDocument(bytes, { readPages: deps?.readPages });
  if ("tooManyPages" in analysis) {
    return { ok: false, code: "too_many_pages", pageCount: analysis.tooManyPages, message: "too_many_pages" };
  }
  if ("unavailable" in analysis) {
    return {
      ok: false,
      code: "pdf_unreadable",
      reason: analysis.reason,
      message: `pdf_unreadable: ${analysis.reason}`,
    };
  }

  const textlessCount = analysis.pages.filter((page) => !page.hasUsableText).length;
  if (textlessCount > MAX_PDF_RASTER_PAGES) {
    return {
      ok: false,
      code: "too_many_raster_pages",
      rasterCount: textlessCount,
      message: `too_many_raster_pages: ${textlessCount} textless pages exceeds ${MAX_PDF_RASTER_PAGES}`,
    };
  }

  const rasterize = deps?.rasterize ?? rasterizePdfPage;
  const labelName = labelFileName(fileName);
  const parts: PdfMenuContentPart[] = [];
  const failures: Array<{ pageNumber: number; reason: string }> = [];
  let remainingText = MAX_PDF_TEXT_CHARS;

  for (const page of analysis.pages) {
    if (page.hasUsableText) {
      const body = page.text.slice(0, remainingText);
      remainingText -= body.length;
      parts.push({
        type: "text",
        text: `Page ${page.pageNumber} of ${labelName}:\n${body}`,
      });
      continue;
    }

    const rendered = await rasterize(bytes, page.pageNumber);
    if (!rendered.ok) {
      failures.push({ pageNumber: page.pageNumber, reason: safeReason(rendered.reason) });
      continue;
    }
    if (rendered.pageNumber !== page.pageNumber || !rendered.dataUrl.startsWith("data:image/jpeg;base64,")) {
      failures.push({ pageNumber: page.pageNumber, reason: "encode_failed" });
      continue;
    }
    parts.push({ type: "text", text: `Page ${page.pageNumber} image of ${labelName}` });
    parts.push({
      type: "image_url",
      image_url: { url: rendered.dataUrl, detail: "high" },
    });
  }

  if (failures.length > 0) {
    return {
      ok: false,
      code: "pdf_page_render_failed",
      failures,
      message: formatPdfRenderFailures(failures),
    };
  }
  return { ok: true, parts };
}

async function renderPdfPage(
  bytes: Buffer,
  pageNumber: number,
  options?: RasterizePdfPageOptions,
): Promise<PdfPageRenderResult> {
  if (!Number.isInteger(pageNumber) || pageNumber < 1) {
    return { ok: false, pageNumber, reason: "page_out_of_range" };
  }

  const targetWidth = positiveOption(options?.targetWidth, TARGET_RASTER_WIDTH);
  const maxLongestSide = positiveOption(options?.maxLongestSide, MAX_LONGEST_SIDE);
  const maxPagePoints = positiveOption(options?.maxPagePoints, MAX_PAGE_POINTS);
  const jpegQuality = options?.jpegQuality ?? JPEG_QUALITY;

  let canvasModule: NapiCanvasModule | null = null;
  try {
    canvasModule = options?.loadCanvas ? await options.loadCanvas() : await loadNapiCanvas();
  } catch {
    canvasModule = null;
  }
  if (!canvasModule || typeof canvasModule.createCanvas !== "function") {
    return { ok: false, pageNumber, reason: "renderer_unavailable" };
  }

  let document: PdfRasterDocument | null = null;
  try {
    if (options?.loadPdfDocument) {
      document = await options.loadPdfDocument(bytes);
    } else {
      installCanvasPolyfills(canvasModule);
      const pdfjs = await loadPdfJs();
      document = await openPdfDocument(pdfjs, bytes, canvasModule);
    }
  } catch {
    return { ok: false, pageNumber, reason: "pdf_unreadable" };
  }
  if (!document || !Number.isInteger(document.numPages) || document.numPages < 1) {
    return { ok: false, pageNumber, reason: "pdf_unreadable" };
  }

  try {
    if (pageNumber > document.numPages) {
      return { ok: false, pageNumber, reason: "page_out_of_range" };
    }
    const page = await document.getPage(pageNumber);
    let base: { width: number; height: number };
    try {
      base = page.getViewport({ scale: 1 });
    } catch {
      return { ok: false, pageNumber, reason: "page_size_rejected" };
    }
    const size = resolveRasterSize(base.width, base.height, { targetWidth, maxLongestSide, maxPagePoints });
    if (!size) return { ok: false, pageNumber, reason: "page_size_rejected" };

    const viewport = page.getViewport({ scale: size.scale });
    if (Math.max(viewport.width, viewport.height) > maxLongestSide + 1) {
      return { ok: false, pageNumber, reason: "page_size_rejected" };
    }
    const width = clampPixel(viewport.width, maxLongestSide);
    const height = clampPixel(viewport.height, maxLongestSide);
    if (width == null || height == null) return { ok: false, pageNumber, reason: "page_size_rejected" };

    let canvas: PdfCanvas;
    try {
      canvas = canvasModule.createCanvas(width, height);
    } catch {
      return { ok: false, pageNumber, reason: "page_size_rejected" };
    }

    try {
      await settleRender(page.render({
        canvas,
        viewport,
        background: "rgb(255,255,255)",
      }));
    } catch {
      return { ok: false, pageNumber, reason: "render_failed" };
    }

    let jpeg: Buffer;
    try {
      jpeg = Buffer.from(await encodeJpeg(canvas, jpegQuality));
    } catch {
      return { ok: false, pageNumber, reason: "encode_failed" };
    }
    if (jpeg.byteLength === 0) return { ok: false, pageNumber, reason: "encode_failed" };
    return {
      ok: true,
      pageNumber,
      dataUrl: `data:image/jpeg;base64,${jpeg.toString("base64")}`,
      width,
      height,
    };
  } finally {
    try {
      await document.destroy?.();
    } catch {
      // Keep the render result. Cleanup must not hide a page failure.
    }
  }
}

async function readPdfPages(bytes: Buffer): Promise<PdfPageText[]> {
  const parsed = await readPagesWithPdfParser(bytes);
  if (parsed && parsed.length > 0) return parsed;
  return readPagesWithPdfJs(bytes);
}

async function readPagesWithPdfParser(bytes: Buffer): Promise<PdfPageText[] | null> {
  try {
    const loaded = await import(KNOWLEDGE_PDF_SPECIFIER) as {
      PdfParser?: new () => {
        parse: (input: {
          content: string;
          mimeType: string;
          contentEncoding: "base64";
        }) => Promise<{ pages?: Array<{ pageNumber?: number; text?: string }> }>;
      };
    };
    if (!loaded.PdfParser) return null;
    const parsed = await new loaded.PdfParser().parse({
      content: bytes.toString("base64"),
      mimeType: "application/pdf",
      contentEncoding: "base64",
    });
    const pages = parsed.pages;
    if (!pages || pages.length === 0) return null;
    return pages.map((page, index) => ({
      pageNumber: positivePageNumber(page.pageNumber, index),
      text: typeof page.text === "string" ? page.text : "",
    }));
  } catch {
    return null;
  }
}

async function readPagesWithPdfJs(bytes: Buffer): Promise<PdfPageText[]> {
  const canvasModule = await loadNapiCanvas();
  if (canvasModule) installCanvasPolyfills(canvasModule);
  const pdfjs = await loadPdfJs();
  const document = await pdfjs.getDocument({
    data: copyPdfBytes(bytes),
    useSystemFonts: true,
    isOffscreenCanvasSupported: false,
  }).promise;
  try {
    if (document.numPages > MAX_PDF_PAGES) {
      throw Object.assign(new Error("too_many_pages"), { pageCount: document.numPages });
    }
    const pages: PdfPageText[] = [];
    for (let pageNumber = 1; pageNumber <= document.numPages; pageNumber += 1) {
      const page = await document.getPage(pageNumber) as PdfJsPage;
      const content = await page.getTextContent();
      const text = content.items.map((item: PdfJsTextItem) => (typeof item?.str === "string" ? item.str : "")).join(" ");
      pages.push({ pageNumber, text });
    }
    return pages;
  } finally {
    await document.destroy?.();
  }
}

async function loadPdfJs(): Promise<PdfJsModule> {
  if (!pdfJsModulePromise) {
    pdfJsModulePromise = importPdfJs().catch((error: unknown) => {
      pdfJsModulePromise = null;
      throw error;
    });
  }
  return pdfJsModulePromise;
}

async function importPdfJs(): Promise<PdfJsModule> {
  let moduleHref: string | undefined;
  let pdfjs: PdfJsModule;
  try {
    pdfjs = await import(PDFJS_SPECIFIER) as PdfJsModule;
  } catch {
    const located = await importPdfJsFromKnowledgePlatform();
    pdfjs = located.pdfjs;
    moduleHref = located.href;
  }
  await configurePdfWorker(pdfjs, moduleHref);
  return pdfjs;
}

async function importPdfJsFromKnowledgePlatform(): Promise<{ pdfjs: PdfJsModule; href: string }> {
  const { createRequire } = await import("node:module");
  const { pathToFileURL } = await import("node:url");
  const require = createRequire(import.meta.url);
  const packageJsonPath = require.resolve("@workspace/knowledge-platform/package.json");
  const requireFromPackage = createRequire(packageJsonPath);
  const pdfPath = requireFromPackage.resolve(PDFJS_SPECIFIER);
  const href = pathToFileURL(pdfPath).href;
  const pdfjs = await import(href) as PdfJsModule;
  return { pdfjs, href };
}

/**
 * Worker setup copied from PdfParser. Node resolves the local worker file.
 * `moduleHref` lets the worker resolve next to pdfjs when api-server does not
 * depend on pdfjs-dist directly.
 */
async function configurePdfWorker(pdfjs: PdfJsModule, moduleHref?: string): Promise<void> {
  if (pdfjs.GlobalWorkerOptions?.workerSrc) return;

  if ("window" in globalThis) {
    pdfjs.GlobalWorkerOptions.workerSrc =
      `https://cdn.jsdelivr.net/npm/pdfjs-dist@${pdfjs.version}/legacy/build/pdf.worker.min.mjs`;
    return;
  }

  try {
    const [{ createRequire }, { pathToFileURL }] = await Promise.all([
      import("node:module"),
      import("node:url"),
    ]);
    const require = createRequire(moduleHref ?? import.meta.url);
    const workerPath = require.resolve("pdfjs-dist/legacy/build/pdf.worker.mjs");
    pdfjs.GlobalWorkerOptions.workerSrc = pathToFileURL(workerPath).href;
  } catch {
    // Leave unset — pdf.js may fall back to a fake worker in Node.
  }
}

async function loadNapiCanvas(): Promise<NapiCanvasModule | null> {
  try {
    const loaded = await import(NAPI_CANVAS_SPECIFIER) as NapiCanvasModule;
    if (!loaded || typeof loaded.createCanvas !== "function") return null;
    return loaded;
  } catch {
    return null;
  }
}

function installCanvasPolyfills(canvasModule: NapiCanvasModule): void {
  const target = globalThis as unknown as Record<string, unknown>;
  if (target.DOMMatrix == null && canvasModule.DOMMatrix) target.DOMMatrix = canvasModule.DOMMatrix;
  if (target.Path2D == null && canvasModule.Path2D) target.Path2D = canvasModule.Path2D;
}

function napiCanvasFactory(canvasModule: NapiCanvasModule) {
  return class NapiMenuCanvasFactory {
    constructor(_options?: { ownerDocument?: unknown; enableHWA?: boolean }) {}

    create(width: number, height: number): { canvas: PdfCanvas; context: unknown } {
      if (!(width > 0) || !(height > 0)) throw new Error("Invalid canvas size");
      const canvas = canvasModule.createCanvas(Math.ceil(width), Math.ceil(height));
      return { canvas, context: canvas.getContext("2d") };
    }

    reset(entry: { canvas: { width: number; height: number } }, width: number, height: number): void {
      entry.canvas.width = Math.ceil(width);
      entry.canvas.height = Math.ceil(height);
    }

    destroy(entry: { canvas: { width: number; height: number } | null; context: unknown }): void {
      if (entry.canvas) {
        entry.canvas.width = 0;
        entry.canvas.height = 0;
      }
      entry.canvas = null;
      entry.context = null;
    }
  };
}

async function openPdfDocument(
  pdfjs: PdfJsModule,
  bytes: Buffer,
  canvasModule: NapiCanvasModule,
): Promise<PdfJsDocument> {
  const CanvasFactory = napiCanvasFactory(canvasModule);
  return pdfjs.getDocument({
    data: copyPdfBytes(bytes),
    useSystemFonts: true,
    isOffscreenCanvasSupported: false,
    canvasMaxAreaInBytes: CANVAS_MAX_AREA_BYTES,
    CanvasFactory,
  }).promise;
}

function resolveRasterSize(
  pageWidth: number,
  pageHeight: number,
  limits: { targetWidth: number; maxLongestSide: number; maxPagePoints: number },
): { width: number; height: number; scale: number } | null {
  if (!Number.isFinite(pageWidth) || !Number.isFinite(pageHeight)) return null;
  if (pageWidth < 1 || pageHeight < 1) return null;
  if (pageWidth > limits.maxPagePoints || pageHeight > limits.maxPagePoints) return null;
  const widthScale = limits.targetWidth / pageWidth;
  let width = Math.max(1, Math.round(pageWidth * widthScale));
  let height = Math.max(1, Math.round(pageHeight * widthScale));
  const longest = Math.max(width, height);
  if (longest > limits.maxLongestSide) {
    const fit = limits.maxLongestSide / longest;
    width = Math.max(1, Math.round(width * fit));
    height = Math.max(1, Math.round(height * fit));
  }
  if (width > limits.maxLongestSide || height > limits.maxLongestSide) return null;
  if (width * height > limits.maxLongestSide * limits.maxLongestSide) return null;
  const scale = width / pageWidth;
  if (!Number.isFinite(scale) || scale <= 0) return null;
  return { width, height, scale };
}

function clampPixel(value: number, maxLongestSide: number): number | null {
  if (!Number.isFinite(value) || value <= 0) return null;
  const rounded = Math.round(value);
  if (rounded > maxLongestSide + 1) return null;
  return Math.min(maxLongestSide, Math.max(1, rounded));
}

async function settleRender(task: { promise?: Promise<void> } | Promise<void> | undefined): Promise<void> {
  if (!task) throw new Error("render_failed");
  if (typeof (task as Promise<void>).then === "function") {
    await task;
    return;
  }
  const promise = (task as { promise?: Promise<void> }).promise;
  if (!promise) throw new Error("render_failed");
  await promise;
}

async function encodeJpeg(canvas: PdfCanvas, quality: number): Promise<Uint8Array> {
  const percent = jpegQualityPercent(quality);
  if (typeof canvas.encode === "function") {
    const encoded = await canvas.encode("jpeg", percent);
    return encoded instanceof Uint8Array ? encoded : Buffer.from(encoded);
  }
  if (typeof canvas.toBuffer === "function") {
    const encoded = canvas.toBuffer("image/jpeg", percent);
    return encoded instanceof Uint8Array ? encoded : Buffer.from(encoded);
  }
  throw new Error("encode_failed");
}

function jpegQualityPercent(quality: number): number {
  const normalized = Number.isFinite(quality) ? Math.min(0.95, Math.max(0.4, quality)) : JPEG_QUALITY;
  return Math.round(normalized * 100);
}

function copyPdfBytes(bytes: Buffer): Uint8Array {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  return copy;
}

function positivePageNumber(value: number | undefined, index: number): number {
  if (typeof value === "number" && Number.isInteger(value) && value > 0) return value;
  return index + 1;
}

function positiveOption(value: number | undefined, fallback: number): number {
  if (typeof value === "number" && Number.isFinite(value) && value > 0) return value;
  return fallback;
}

function labelFileName(fileName: string): string {
  const cleaned = fileName.replace(/\s+/g, " ").trim();
  return cleaned.slice(0, 180) || "menu.pdf";
}

function safeReason(reason: string): string {
  const cleaned = reason.trim().toLowerCase().replace(/[^a-z0-9_]+/g, "_").replace(/^_+|_+$/g, "");
  return cleaned.slice(0, 80) || "render_failed";
}

function readTooManyPages(error: unknown): number | null {
  if (!error || typeof error !== "object" || !("pageCount" in error)) return null;
  const pageCount = (error as { pageCount?: unknown }).pageCount;
  if (typeof pageCount !== "number" || !Number.isInteger(pageCount) || pageCount <= MAX_PDF_PAGES) return null;
  return pageCount;
}
