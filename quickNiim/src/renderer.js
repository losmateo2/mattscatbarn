/**
 * Label rendering, auto-sizing, emoji handling, and 1-bit thermal dithering.
 */

const FONT_STACK =
  '-apple-system, BlinkMacSystemFont, "SF Pro Display", "Segoe UI", Roboto, Helvetica, Arial, "Apple Color Emoji", "Segoe UI Emoji", "Noto Color Emoji", sans-serif';

/**
 * Splits a string into grapheme clusters so multi-codepoint emojis (ZWJ sequences,
 * skin tones, variation selectors) are never broken mid-cluster.
 */
function splitGraphemes(str) {
  if (typeof Intl !== "undefined" && Intl.Segmenter) {
    const seg = new Intl.Segmenter(undefined, { granularity: "grapheme" });
    return Array.from(seg.segment(str), (s) => s.segment);
  }
  return Array.from(str);
}

/**
 * Word-wraps a single paragraph to fit within maxWidth using the current canvas font.
 * Returns { lines, overflow } where overflow=true if any single unbroken word/cluster
 * exceeds maxWidth (so binary search knows to shrink the font size).
 */
function wrapParagraph(ctx, paragraph, maxWidth) {
  if (paragraph.trim() === "") {
    return { lines: [""], overflow: false };
  }

  const words = paragraph.split(/(\s+)/).filter((part) => part.length > 0);
  const lines = [];
  let current = "";

  for (const part of words) {
    const isSpace = /^\s+$/.test(part);
    if (isSpace && current === "") continue;

    const candidate = current + part;
    if (ctx.measureText(candidate).width <= maxWidth) {
      current = candidate;
    } else if (current === "") {
      // Single token wider than maxWidth
      // Check if it's a long unbroken string of graphemes (e.g. emojis without spaces)
      const clusters = splitGraphemes(part);
      if (clusters.length > 1 && ctx.measureText(clusters[0]).width <= maxWidth) {
        // Allow breaking long emoji/symbol runs across lines only if it still doesn't fit as one word,
        // otherwise signal overflow so single words stay intact whenever possible.
        return { lines: [part], overflow: true };
      }
      return { lines: [part], overflow: true };
    } else {
      lines.push(current.trimEnd());
      if (isSpace) {
        current = "";
      } else {
        if (ctx.measureText(part).width > maxWidth) {
          return { lines: [...lines, part], overflow: true };
        }
        current = part;
      }
    }
  }

  if (current.trimEnd() !== "") {
    lines.push(current.trimEnd());
  }

  return { lines, overflow: false };
}

/**
 * Measures wrapped layout for a given font size.
 */
function layoutText(ctx, text, fontSize, maxWidth, bold) {
  ctx.font = `${bold ? "700" : "500"} ${fontSize}px ${FONT_STACK}`;
  const paragraphs = text.replace(/\r\n/g, "\n").split("\n");
  const lines = [];
  let overflow = false;

  for (const para of paragraphs) {
    const wrapped = wrapParagraph(ctx, para, maxWidth);
    if (wrapped.overflow) overflow = true;
    lines.push(...wrapped.lines);
  }

  const lineHeight = fontSize * 1.18;
  const totalHeight = lines.length * lineHeight;

  let maxLineWidth = 0;
  for (const line of lines) {
    const w = ctx.measureText(line).width;
    if (w > maxLineWidth) maxLineWidth = w;
  }

  return {
    lines,
    lineHeight,
    totalHeight,
    maxLineWidth,
    overflow,
  };
}

/**
 * Finds the largest font size that fits text cleanly inside (availW, availH).
 */
function findBestFontSize(ctx, text, availW, availH, bold) {
  const minSize = 10;
  const maxSize = Math.max(minSize, Math.min(Math.floor(availH * 0.92), Math.floor(availW * 0.92), 420));

  let lo = minSize;
  let hi = maxSize;
  let bestSize = minSize;
  let bestLayout = layoutText(ctx, text, minSize, availW, bold);

  while (lo <= hi) {
    const mid = Math.floor((lo + hi) / 2);
    const layout = layoutText(ctx, text, mid, availW, bold);

    if (!layout.overflow && layout.totalHeight <= availH && layout.maxLineWidth <= availW) {
      bestSize = mid;
      bestLayout = layout;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }

  // Fallback for very long unbroken strings (e.g. long URL or unbroken emoji row)
  if (bestLayout.overflow) {
    // Character-wrap at minSize if even minSize overflows
    const clusters = splitGraphemes(text.replace(/\r\n/g, "\n"));
    const lines = [];
    let current = "";
    ctx.font = `${bold ? "700" : "500"} ${bestSize}px ${FONT_STACK}`;
    for (const ch of clusters) {
      if (ch === "\n") {
        lines.push(current);
        current = "";
        continue;
      }
      if (ctx.measureText(current + ch).width <= availW || current === "") {
        current += ch;
      } else {
        lines.push(current);
        current = ch;
      }
    }
    if (current) lines.push(current);
    bestLayout = {
      lines,
      lineHeight: bestSize * 1.18,
      totalHeight: lines.length * bestSize * 1.18,
      maxLineWidth: availW,
      overflow: false,
    };
  }

  return { fontSize: bestSize, layout: bestLayout };
}

/**
 * Computes effective luminance (0 = black ink, 255 = white paper) with a gentle
 * chromatic darkness boost so bright yellow/pastel emojis (like 🐱, ⭐, 😀)
 * stay clearly visible on thermal paper while white eyes/highlights stay white.
 */
function toThermalLuminance(r, g, b) {
  const lum = 0.299 * r + 0.587 * g + 0.114 * b;
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const chroma = max - min;

  // Achromatic pixels (pure black text, white background, gray anti-aliasing) stay untouched
  if (chroma < 14) {
    return lum;
  }

  const sat = max > 0 ? chroma / max : 0;
  // Pull bright saturated colors (like yellow emoji faces) into mid-gray halftone range
  const boost = sat * (lum / 255) * 72;
  return Math.max(0, Math.min(255, lum - boost));
}

/**
 * Converts RGBA ImageData in-place to thermal 1-bit (#000000 / #FFFFFF)
 * or clean 16-level grayscale preview.
 */
function applyThermalFilter(imageData, mode) {
  const { data, width, height } = imageData;

  if (mode === "grayscale") {
    for (let i = 0; i < data.length; i += 4) {
      const lum = toThermalLuminance(data[i], data[i + 1], data[i + 2]);
      // Quantize to 16 levels to match Niimbot 4-bit grayscale accurately
      const level = Math.round((1 - lum / 255) * 15);
      const q = Math.round((1 - level / 15) * 255);
      data[i] = q;
      data[i + 1] = q;
      data[i + 2] = q;
      data[i + 3] = 255;
    }
    return;
  }

  if (mode === "crisp") {
    const threshold = 185;
    for (let i = 0; i < data.length; i += 4) {
      const lum = toThermalLuminance(data[i], data[i + 1], data[i + 2]);
      const v = lum < threshold ? 0 : 255;
      data[i] = v;
      data[i + 1] = v;
      data[i + 2] = v;
      data[i + 3] = 255;
    }
    return;
  }

  // Default: Atkinson dithering (crisp text + detailed, readable emojis)
  const buf = new Float32Array(width * height);
  for (let p = 0, i = 0; p < buf.length; p++, i += 4) {
    buf[p] = toThermalLuminance(data[i], data[i + 1], data[i + 2]);
  }

  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const idx = y * width + x;
      const oldVal = buf[idx];
      const newVal = oldVal < 138 ? 0 : 255;
      buf[idx] = newVal;

      const err = (oldVal - newVal) / 8;
      if (err === 0) continue;

      if (x + 1 < width) buf[idx + 1] += err;
      if (x + 2 < width) buf[idx + 2] += err;
      if (y + 1 < height) {
        if (x > 0) buf[idx + width - 1] += err;
        buf[idx + width] += err;
        if (x + 1 < width) buf[idx + width + 1] += err;
      }
      if (y + 2 < height) {
        buf[idx + width * 2] += err;
      }
    }
  }

  for (let p = 0, i = 0; p < buf.length; p++, i += 4) {
    const v = buf[p] < 128 ? 0 : 255;
    data[i] = v;
    data[i + 1] = v;
    data[i + 2] = v;
    data[i + 3] = 255;
  }
}

/**
 * Finds the tight non-white ink bounding box on a rendered canvas for optical centering.
 */
function findInkBounds(ctx, width, height) {
  const { data } = ctx.getImageData(0, 0, width, height);
  let minY = height;
  let maxY = -1;
  let minX = width;
  let maxX = -1;

  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = (y * width + x) * 4;
      if (data[i] < 250 || data[i + 1] < 250 || data[i + 2] < 250) {
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
      }
    }
  }

  if (maxY < minY) return null;
  return { minX, maxX, minY, maxY };
}

/**
 * Renders the label onto a preview canvas (in reading orientation) and returns:
 * - fontSize: chosen (auto or manual) font size in px
 * - autoFontSize: what Auto mode would choose for this label
 * - overflow: true if manual text extends past the label edges
 * - logicalW / logicalH: preview canvas dimensions
 * - buildPrintCanvas(): returns a canvas in exact physical printhead dimensions
 */
export function renderLabel({
  canvas,
  text,
  physicalWidthPx,
  physicalHeightPx,
  rotated = false,
  bold = true,
  align = "center",
  mode = "dither",
  manualFontSize = null,
}) {
  // Logical reading dimensions
  const logicalW = rotated ? physicalHeightPx : physicalWidthPx;
  const logicalH = rotated ? physicalWidthPx : physicalHeightPx;

  canvas.width = logicalW;
  canvas.height = logicalH;

  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  ctx.fillStyle = "#ffffff";
  ctx.fillRect(0, 0, logicalW, logicalH);

  const trimmed = text.replace(/\s+$/g, "");
  if (!trimmed) {
    return {
      fontSize: 0,
      autoFontSize: 0,
      overflow: false,
      logicalW,
      logicalH,
      buildPrintCanvas: () => buildPhysicalCanvas(canvas, physicalWidthPx, physicalHeightPx, rotated),
    };
  }

  // Safe inner margin (6.5% / 8%, at least 12px)
  const padX = Math.max(12, Math.round(logicalW * 0.065));
  const padY = Math.max(12, Math.round(logicalH * 0.08));
  const availW = Math.max(20, logicalW - padX * 2);
  const availH = Math.max(20, logicalH - padY * 2);

  // Measure & lay out text (compute auto size either way so UI slider knows the baseline)
  const measureCanvas = document.createElement("canvas");
  const mctx = measureCanvas.getContext("2d");
  const autoResult = findBestFontSize(mctx, trimmed, availW, availH, bold);

  const isManual = typeof manualFontSize === "number" && manualFontSize > 0;
  const fontSize = isManual ? Math.max(10, Math.min(420, Math.round(manualFontSize))) : autoResult.fontSize;
  const layout = isManual ? layoutText(mctx, trimmed, fontSize, availW, bold) : autoResult.layout;

  const bleed = Math.max(32, Math.ceil(fontSize * 0.45));
  const scratchW = Math.max(logicalW, Math.ceil(layout.maxLineWidth)) + bleed * 2;
  const scratchH = Math.max(logicalH, Math.ceil(layout.totalHeight)) + bleed * 2;
  const scratch = document.createElement("canvas");
  scratch.width = scratchW;
  scratch.height = scratchH;
  const sctx = scratch.getContext("2d", { willReadFrequently: true });
  sctx.fillStyle = "#ffffff";
  sctx.fillRect(0, 0, scratchW, scratchH);

  sctx.font = `${bold ? "700" : "500"} ${fontSize}px ${FONT_STACK}`;
  sctx.fillStyle = "#000000";
  sctx.textBaseline = "middle";
  sctx.textAlign = align === "left" ? "left" : "center";

  const drawX = align === "left" ? bleed + padX : scratchW / 2;
  const startY = (scratchH - layout.totalHeight) / 2 + layout.lineHeight / 2;

  for (let i = 0; i < layout.lines.length; i++) {
    const line = layout.lines[i];
    if (line) {
      sctx.fillText(line, drawX, startY + i * layout.lineHeight);
    }
  }

  // Optical vertical centering (and horizontal centering when center-aligned)
  const bounds = findInkBounds(sctx, scratchW, scratchH);
  let overflow = false;
  if (bounds) {
    const inkW = bounds.maxX - bounds.minX + 1;
    const inkH = bounds.maxY - bounds.minY + 1;

    // Auto mode scales down slightly if rendered emoji/glyph exceeded avail box;
    // Manual mode respects the exact requested size so user can size freely.
    const scale = isManual ? 1 : Math.min(1, availW / inkW, availH / inkH);
    const destW = inkW * scale;
    const destH = inkH * scale;

    const destX = align === "left" ? padX : (logicalW - destW) / 2;
    const destY = (logicalH - destH) / 2;

    if (isManual) {
      overflow = destW > logicalW - 6 || destH > logicalH - 6 || (align === "left" && destX + destW > logicalW - 4);
    }

    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = "high";
    ctx.drawImage(
      scratch,
      bounds.minX,
      bounds.minY,
      inkW,
      inkH,
      destX,
      destY,
      destW,
      destH
    );
  }

  // Apply thermal filter (Atkinson dither / Crisp threshold / 16-level Grayscale)
  const imgData = ctx.getImageData(0, 0, logicalW, logicalH);
  applyThermalFilter(imgData, mode);
  ctx.putImageData(imgData, 0, 0);

  return {
    fontSize,
    autoFontSize: autoResult.fontSize,
    overflow,
    logicalW,
    logicalH,
    buildPrintCanvas: () => buildPhysicalCanvas(canvas, physicalWidthPx, physicalHeightPx, rotated),
  };
}

/**
 * Produces the final canvas in the printer's physical coordinate system.
 */
function buildPhysicalCanvas(previewCanvas, physicalWidthPx, physicalHeightPx, rotated) {
  if (!rotated) {
    return previewCanvas;
  }

  const out = document.createElement("canvas");
  out.width = physicalWidthPx;
  out.height = physicalHeightPx;
  const ctx = out.getContext("2d");
  ctx.fillStyle = "#ffffff";
  ctx.fillRect(0, 0, physicalWidthPx, physicalHeightPx);

  // Rotate 90 degrees clockwise from logical (H x W) back to physical (W x H)
  ctx.translate(physicalWidthPx / 2, physicalHeightPx / 2);
  ctx.rotate(Math.PI / 2);
  ctx.drawImage(previewCanvas, -previewCanvas.width / 2, -previewCanvas.height / 2);
  return out;
}
