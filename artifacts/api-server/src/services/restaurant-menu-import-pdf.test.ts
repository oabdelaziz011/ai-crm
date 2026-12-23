/**
 * Unit tests with mocked PDF parsing and rasterization.
 * These tests do not render a real scanned PDF and do not claim that a live
 * scanned-PDF rasterization ran. Canvas and pdf.js are injected doubles.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  MAX_PDF_PAGES,
  MAX_PDF_RASTER_PAGES,
  MAX_PDF_TEXT_CHARS,
  MIN_USABLE_TEXT_CHARS,
  analyzePdfDocument,
  buildRestaurantMenuPdfParts,
  rasterizePdfPage,
  type PdfCanvas,
  type PdfPageText,
  type PdfRasterDocument,
} from "./restaurant-menu-import-pdf.js";

const bytes = Buffer.from("%PDF-1.4 mocked");

function textPages(pages: PdfPageText[]) {
  return async () => pages;
}

describe("restaurant menu PDF import (mocked, not a live scanned PDF)", () => {
  it("keeps text pages on the text path", async () => {
    let rasterCalls = 0;
    const analysis = await analyzePdfDocument(bytes, {
      readPages: textPages([
        { pageNumber: 1, text: "  Fresh   juices\nand salads  " },
        { pageNumber: 2, text: "Desserts and coffee" },
      ]),
    });
    assert.equal("pages" in analysis, true);
    if (!("pages" in analysis)) return;
    assert.equal(analysis.pageCount, 2);
    assert.equal(analysis.pages[0]?.hasUsableText, true);
    assert.equal(analysis.pages[0]?.text, "Fresh juices\nand salads");
    assert.equal(analysis.pages[1]?.hasUsableText, true);

    const built = await buildRestaurantMenuPdfParts(bytes, "lunch.pdf", {
      readPages: textPages([
        { pageNumber: 1, text: "Fresh juices and salads" },
        { pageNumber: 2, text: "Desserts and coffee" },
      ]),
      rasterize: async () => {
        rasterCalls += 1;
        return { ok: false, pageNumber: 0, reason: "should_not_rasterize" };
      },
    });
    assert.equal(rasterCalls, 0);
    assert.equal(built.ok, true);
    if (!built.ok) return;
    assert.deepEqual(built.parts, [
      { type: "text", text: "Page 1 of lunch.pdf:\nFresh juices and salads" },
      { type: "text", text: "Page 2 of lunch.pdf:\nDesserts and coffee" },
    ]);
  });

  it("treats whitespace shorter than the usable minimum as textless", async () => {
    const short = "a".repeat(MIN_USABLE_TEXT_CHARS - 1);
    const usable = "a".repeat(MIN_USABLE_TEXT_CHARS);
    const analysis = await analyzePdfDocument(bytes, {
      readPages: textPages([
        { pageNumber: 1, text: " \n\t  " },
        { pageNumber: 2, text: short },
        { pageNumber: 3, text: `  ${usable}  ` },
      ]),
    });
    if (!("pages" in analysis)) throw new Error("expected analysis");
    assert.equal(analysis.pages[0]?.hasUsableText, false);
    assert.equal(analysis.pages[0]?.text, "");
    assert.equal(analysis.pages[1]?.hasUsableText, false);
    assert.equal(analysis.pages[2]?.hasUsableText, true);
  });

  it("rasterizes a scanned page and keeps the image part", async () => {
    const calls: number[] = [];
    const built = await buildRestaurantMenuPdfParts(bytes, "scan.pdf", {
      readPages: textPages([
        { pageNumber: 1, text: "" },
        { pageNumber: 2, text: "   " },
      ]),
      rasterize: async (_bytes, pageNumber) => {
        calls.push(pageNumber);
        return {
          ok: true,
          pageNumber,
          dataUrl: `data:image/jpeg;base64,page${pageNumber}`,
          width: 1400,
          height: 1800,
        };
      },
    });
    assert.deepEqual(calls, [1, 2]);
    assert.equal(built.ok, true);
    if (!built.ok) return;
    assert.deepEqual(built.parts, [
      { type: "text", text: "Page 1 image of scan.pdf" },
      { type: "image_url", image_url: { url: "data:image/jpeg;base64,page1", detail: "high" } },
      { type: "text", text: "Page 2 image of scan.pdf" },
      { type: "image_url", image_url: { url: "data:image/jpeg;base64,page2", detail: "high" } },
    ]);
  });

  it("keeps mixed text and scanned pages in order", async () => {
    const built = await buildRestaurantMenuPdfParts(bytes, "mixed.pdf", {
      readPages: textPages([
        { pageNumber: 1, text: "Fresh juices and salads" },
        { pageNumber: 2, text: "" },
        { pageNumber: 3, text: "Desserts and coffee" },
      ]),
      rasterize: async (_bytes, pageNumber) => ({
        ok: true,
        pageNumber,
        dataUrl: "data:image/jpeg;base64,QQ==",
        width: 1400,
        height: 900,
      }),
    });
    assert.equal(built.ok, true);
    if (!built.ok) return;
    assert.deepEqual(built.parts.map((part) => part.type === "text" ? part.text : part.image_url.detail), [
      "Page 1 of mixed.pdf:\nFresh juices and salads",
      "Page 2 image of mixed.pdf",
      "high",
      "Page 3 of mixed.pdf:\nDesserts and coffee",
    ]);
  });

  it("returns unavailable when the PDF cannot be parsed", async () => {
    const analysis = await analyzePdfDocument(bytes, {
      readPages: async () => {
        throw new Error("bad xref");
      },
    });
    assert.deepEqual(analysis, { unavailable: true, reason: "pdf_unreadable" });

    const built = await buildRestaurantMenuPdfParts(Buffer.from("not-a-pdf"), "broken.pdf", {
      readPages: async () => {
        throw new Error("corrupt");
      },
      rasterize: async () => {
        throw new Error("rasterize should not run");
      },
    });
    assert.equal(built.ok, false);
    if (built.ok) return;
    assert.equal(built.code, "pdf_unreadable");
  });

  it("fails closed for bytes the real parsers cannot read", async () => {
    // This hits the real parser failure path only. It does not rasterize.
    const analysis = await analyzePdfDocument(Buffer.from("not-a-pdf"));
    assert.equal("unavailable" in analysis, true);
  });

  it("returns the failed page and reason and does not invent image parts", async () => {
    const built = await buildRestaurantMenuPdfParts(bytes, "scan.pdf", {
      readPages: textPages([
        { pageNumber: 1, text: "" },
        { pageNumber: 2, text: "Printed menu items" },
        { pageNumber: 3, text: "" },
      ]),
      rasterize: async (_bytes, pageNumber) => pageNumber === 1
        ? { ok: false, pageNumber, reason: "renderer_unavailable" }
        : { ok: true, pageNumber, dataUrl: "data:image/jpeg;base64,QQ==", width: 10, height: 10 },
    });
    assert.equal(built.ok, false);
    if (built.ok) return;
    assert.equal(built.code, "pdf_page_render_failed");
    if (built.code !== "pdf_page_render_failed") return;
    assert.deepEqual(built.failures, [{ pageNumber: 1, reason: "renderer_unavailable" }]);
    assert.equal(built.message, "page 1: renderer_unavailable");
    assert.equal("parts" in built, false);
  });

  it("rejects documents over the page limit", async () => {
    let rasterCalls = 0;
    const pages = Array.from({ length: MAX_PDF_PAGES + 1 }, (_, index) => ({
      pageNumber: index + 1,
      text: "Menu item with a printed price",
    }));
    const analysis = await analyzePdfDocument(bytes, { readPages: textPages(pages) });
    assert.deepEqual(analysis, { tooManyPages: MAX_PDF_PAGES + 1 });
    const built = await buildRestaurantMenuPdfParts(bytes, "long.pdf", {
      readPages: textPages(pages),
      rasterize: async () => {
        rasterCalls += 1;
        return { ok: false, pageNumber: 1, reason: "should_not_rasterize" };
      },
    });
    assert.equal(rasterCalls, 0);
    assert.equal(built.ok, false);
    if (built.ok) return;
    assert.equal(built.code, "too_many_pages");
  });

  it("fails closed when textless pages exceed the raster cap", async () => {
    let rasterCalls = 0;
    const pages = Array.from({ length: MAX_PDF_RASTER_PAGES + 1 }, (_, index) => ({
      pageNumber: index + 1,
      text: "",
    }));
    const built = await buildRestaurantMenuPdfParts(bytes, "scans.pdf", {
      readPages: textPages(pages),
      rasterize: async () => {
        rasterCalls += 1;
        return { ok: true, pageNumber: 1, dataUrl: "data:image/jpeg;base64,QQ==", width: 1, height: 1 };
      },
    });
    assert.equal(rasterCalls, 0);
    assert.equal(built.ok, false);
    if (built.ok) return;
    assert.equal(built.code, "too_many_raster_pages");
    if (built.code !== "too_many_raster_pages") return;
    assert.equal(built.rasterCount, MAX_PDF_RASTER_PAGES + 1);
    assert.match(built.message, /too_many_raster_pages/);
  });

  it("allows exactly the raster cap of scanned pages", async () => {
    let rasterCalls = 0;
    const pages = Array.from({ length: MAX_PDF_RASTER_PAGES }, (_, index) => ({
      pageNumber: index + 1,
      text: "",
    }));
    const built = await buildRestaurantMenuPdfParts(bytes, "scans.pdf", {
      readPages: textPages(pages),
      rasterize: async (_bytes, pageNumber) => {
        rasterCalls += 1;
        return { ok: true, pageNumber, dataUrl: "data:image/jpeg;base64,QQ==", width: 8, height: 8 };
      },
    });
    assert.equal(rasterCalls, MAX_PDF_RASTER_PAGES);
    assert.equal(built.ok, true);
  });

  it("truncates page text at the character budget", async () => {
    const built = await buildRestaurantMenuPdfParts(bytes, "long.pdf", {
      readPages: textPages([{ pageNumber: 1, text: "a".repeat(MAX_PDF_TEXT_CHARS + 25) }]),
      rasterize: async () => {
        throw new Error("text page must not be rasterized");
      },
    });
    assert.equal(built.ok, true);
    if (!built.ok) return;
    const part = built.parts[0];
    assert.equal(part?.type, "text");
    if (part?.type !== "text") return;
    const body = part.text.split("\n").slice(1).join("\n");
    assert.equal(body.length, MAX_PDF_TEXT_CHARS);
  });

  it("reports renderer_unavailable when canvas cannot be loaded", async () => {
    const rendered = await rasterizePdfPage(bytes, 1, {
      loadCanvas: async () => null,
      loadPdfDocument: async () => {
        throw new Error("pdfjs should not open when the renderer is missing");
      },
    });
    assert.deepEqual(rendered, { ok: false, pageNumber: 1, reason: "renderer_unavailable" });
  });

  it("returns the page and reason when rendering fails", async () => {
    const rendered = await rasterizePdfPage(bytes, 2, {
      loadCanvas: async () => fakeCanvasModule(),
      loadPdfDocument: async () => fakeDocument({
        width: 612,
        height: 792,
        render: () => {
          throw new Error("draw failed");
        },
      }),
    });
    assert.deepEqual(rendered, { ok: false, pageNumber: 2, reason: "render_failed" });
  });

  it("rejects an absurd page size before creating a canvas", async () => {
    let created = 0;
    const rendered = await rasterizePdfPage(bytes, 1, {
      loadCanvas: async () => fakeCanvasModule(() => {
        created += 1;
      }),
      loadPdfDocument: async () => fakeDocument({ width: 80_000, height: 80_000 }),
    });
    assert.equal(created, 0);
    assert.deepEqual(rendered, { ok: false, pageNumber: 1, reason: "page_size_rejected" });
  });

  it("encodes a mocked page near the target width as a jpeg data URL", async () => {
    const rendered = await rasterizePdfPage(bytes, 1, {
      loadCanvas: async () => fakeCanvasModule(),
      loadPdfDocument: async () => fakeDocument({ width: 612, height: 792 }),
    });
    assert.equal(rendered.ok, true);
    if (!rendered.ok) return;
    assert.equal(rendered.pageNumber, 1);
    assert.equal(rendered.dataUrl.startsWith("data:image/jpeg;base64,"), true);
    assert.equal(rendered.width, 1400);
    assert.ok(rendered.height > 1400 && rendered.height <= 2000);
  });
});

function fakeCanvasModule(onCreate?: () => void) {
  return {
    createCanvas(width: number, height: number): PdfCanvas {
      onCreate?.();
      return {
        width,
        height,
        getContext: () => ({}),
        encode: async () => Buffer.from("jpeg-bytes"),
      };
    },
  };
}

function fakeDocument(input: {
  width: number;
  height: number;
  render?: () => void;
}): PdfRasterDocument {
  return {
    numPages: 3,
    async getPage() {
      return {
        getViewport: ({ scale }) => ({ width: input.width * scale, height: input.height * scale }),
        render: () => {
          input.render?.();
          return { promise: Promise.resolve() };
        },
      };
    },
    destroy: () => undefined,
  };
}
