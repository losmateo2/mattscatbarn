import "./style.css";
import { EMOJI_GROUPS, QUICK_EMOJIS } from "./emojis.js";
import {
  getLabelTypeName,
  PrinterController,
  saveSizeForBarcode,
} from "./printer.js";
import { renderLabel } from "./renderer.js";

const PRESETS = [
  "50x30",
  "50x50",
  "40x30",
  "40x20",
  "50x25",
  "50x80",
  "40x60",
  "30x20",
  "30x15",
];

// App state
const state = {
  connected: false,
  connecting: false,
  printing: false,
  dpi: 300,
  printheadWidth: 576,
  supportsGrayscale: false,

  // Active paper dimensions (mm + exact pixel overrides when printer supplies them)
  widthMm: 50,
  heightMm: 30,
  exactWidthPx: null,
  exactHeightPx: null,
  paperSource: "default", // "default" | "manual" | "printer" | "remembered"
  labelType: null,
  barCode: "",
  remainingLabels: null,
  totalLabels: null,

  // Editor & print options
  text: "",
  rotated: false,
  bold: true,
  align: "center", // "center" | "left"
  mode: "dither", // "dither" | "crisp" | "grayscale"
  density: 3,
  copies: 1,
  autoSize: true,
  manualFontSize: 64,

  lastRender: null,
};

// DOM references
const el = {
  connectActions: document.getElementById("connect-actions"),
  btnConnectBle: document.getElementById("btn-connect-ble"),
  btnConnectUsb: document.getElementById("btn-connect-usb"),
  connectedPill: document.getElementById("connected-pill"),
  statusDot: document.getElementById("status-dot"),
  connectedName: document.getElementById("connected-name"),
  connectedMeta: document.getElementById("connected-meta"),
  btnDisconnect: document.getElementById("btn-disconnect"),
  btnTheme: document.getElementById("btn-theme"),
  iconMoon: document.getElementById("icon-moon"),
  iconSun: document.getElementById("icon-sun"),

  browserWarning: document.getElementById("browser-warning"),
  statusBanner: document.getElementById("status-banner"),

  paperBadge: document.getElementById("paper-badge"),
  paperDims: document.getElementById("paper-dims"),
  paperExtra: document.getElementById("paper-extra"),
  btnRedetect: document.getElementById("btn-redetect"),
  presetSelect: document.getElementById("preset-select"),
  btnRotate: document.getElementById("btn-rotate"),
  customSizeRow: document.getElementById("custom-size-row"),
  customWidth: document.getElementById("custom-width"),
  customHeight: document.getElementById("custom-height"),

  stickerFrame: document.getElementById("sticker-frame"),
  previewCanvas: document.getElementById("preview-canvas"),
  emptyHint: document.getElementById("empty-hint"),
  previewCaption: document.getElementById("preview-caption"),

  labelText: document.getElementById("label-text"),
  quickEmojis: document.getElementById("quick-emojis"),
  btnMoreEmojis: document.getElementById("btn-more-emojis"),
  emojiDrawer: document.getElementById("emoji-drawer"),

  renderMode: document.getElementById("render-mode"),
  optGrayscale: document.getElementById("opt-grayscale"),
  densitySelect: document.getElementById("density-select"),
  btnBold: document.getElementById("btn-bold"),
  btnAlign: document.getElementById("btn-align"),
  btnCopiesDec: document.getElementById("btn-copies-dec"),
  btnCopiesInc: document.getElementById("btn-copies-inc"),
  copiesValue: document.getElementById("copies-value"),
  btnSizeAuto: document.getElementById("btn-size-auto"),
  btnSizeDec: document.getElementById("btn-size-dec"),
  btnSizeInc: document.getElementById("btn-size-inc"),
  sizeSlider: document.getElementById("size-slider"),
  sizeReadout: document.getElementById("size-readout"),

  progressWrap: document.getElementById("progress-wrap"),
  progressBar: document.getElementById("progress-bar"),
  btnPrint: document.getElementById("btn-print"),
  btnPrintLabel: document.getElementById("btn-print-label"),
  shortcutHint: document.getElementById("shortcut-hint"),
};

let bannerTimeout = null;

function showBanner(message, type = "info", autoHideMs = 0) {
  clearTimeout(bannerTimeout);
  if (!message) {
    el.statusBanner.classList.add("hidden");
    return;
  }
  el.statusBanner.textContent = message;
  el.statusBanner.className = `banner${type === "error" ? " banner-error" : type === "success" ? " banner-success" : type === "warn" ? " banner-warn" : ""}`;
  if (autoHideMs > 0) {
    bannerTimeout = setTimeout(() => el.statusBanner.classList.add("hidden"), autoHideMs);
  }
}

function getPhysicalPixels() {
  const pxPerMm = state.dpi / 25.4;
  const rawW = state.exactWidthPx ?? Math.round(state.widthMm * pxPerMm);
  const rawH = state.exactHeightPx ?? Math.round(state.heightMm * pxPerMm);

  // Clamp width to physical printhead width and round to multiple of 8 for clean byte rows
  const clampedW = Math.min(rawW, state.printheadWidth);
  const widthPx = Math.max(32, Math.floor(clampedW / 8) * 8);
  const heightPx = Math.max(32, rawH);

  return { widthPx, heightPx };
}

function updatePreview() {
  const { widthPx, heightPx } = getPhysicalPixels();
  const res = renderLabel({
    canvas: el.previewCanvas,
    text: state.text,
    physicalWidthPx: widthPx,
    physicalHeightPx: heightPx,
    rotated: state.rotated,
    bold: state.bold,
    align: state.align,
    mode: state.mode,
    manualFontSize: state.autoSize ? null : state.manualFontSize,
  });
  state.lastRender = res;

  // Keep slider range scaled sensibly to the current label height
  const maxSlider = Math.max(120, Math.min(420, Math.round(res.logicalH * 1.1)));
  el.sizeSlider.max = String(maxSlider);
  if (state.autoSize) {
    if (res.fontSize > 0) {
      state.manualFontSize = res.fontSize;
      el.sizeSlider.value = String(Math.min(maxSlider, res.fontSize));
      el.sizeReadout.textContent = `${res.fontSize}px`;
    } else {
      el.sizeReadout.textContent = "Auto";
    }
    el.sizeReadout.classList.remove("overflow");
  } else {
    el.sizeSlider.value = String(Math.min(maxSlider, state.manualFontSize));
    el.sizeReadout.textContent = res.overflow
      ? `${res.fontSize}px ⚠`
      : `${state.manualFontSize}px`;
    el.sizeReadout.classList.toggle("overflow", Boolean(res.overflow));
  }
  el.btnSizeAuto.classList.toggle("active", state.autoSize);
  el.btnSizeAuto.setAttribute("aria-pressed", String(state.autoSize));

  // Size sticker frame on screen while keeping true physical aspect ratio
  const maxDisplayW = 460;
  const maxDisplayH = 260;
  const aspect = res.logicalW / res.logicalH;

  let displayW = maxDisplayW;
  let displayH = displayW / aspect;
  if (displayH > maxDisplayH) {
    displayH = maxDisplayH;
    displayW = displayH * aspect;
  }

  el.stickerFrame.style.width = `${Math.round(displayW)}px`;
  el.stickerFrame.style.height = `${Math.round(displayH)}px`;

  const hasText = state.text.trim().length > 0;
  el.emptyHint.classList.toggle("hidden", hasText);

  const displayMmW = state.rotated ? state.heightMm : state.widthMm;
  const displayMmH = state.rotated ? state.widthMm : state.heightMm;
  const sizeModeLabel = state.autoSize ? "Auto" : "Manual";
  const fontPart = res.fontSize > 0 ? ` · ${sizeModeLabel} ${res.fontSize}px` : "";
  el.previewCaption.textContent = `${displayMmW} × ${displayMmH} mm · ${widthPx} × ${heightPx} px · ${state.dpi} DPI${fontPart}`;

  updatePrintButton();
}

function updatePaperUI() {
  el.paperDims.textContent = `${state.widthMm} × ${state.heightMm} mm`;

  if (state.paperSource === "printer") {
    el.paperBadge.textContent = "Detected";
    el.paperBadge.className = "paper-badge detected";
  } else if (state.paperSource === "remembered") {
    el.paperBadge.textContent = "Roll Match";
    el.paperBadge.className = "paper-badge remembered";
  } else if (state.paperSource === "manual") {
    el.paperBadge.textContent = "Manual";
    el.paperBadge.className = "paper-badge";
  } else {
    el.paperBadge.textContent = "Default";
    el.paperBadge.className = "paper-badge";
  }

  const extras = [];
  if (state.labelType) {
    extras.push(getLabelTypeName(state.labelType));
  }
  if (state.remainingLabels !== null && state.totalLabels !== null) {
    extras.push(`${state.remainingLabels}/${state.totalLabels} left`);
  } else if (state.remainingLabels !== null) {
    extras.push(`${state.remainingLabels} left`);
  }
  el.paperExtra.textContent = extras.join(" · ");

  // Sync preset dropdown
  const key = `${Math.round(state.widthMm)}x${Math.round(state.heightMm)}`;
  if (PRESETS.includes(key)) {
    el.presetSelect.value = key;
    el.customSizeRow.classList.add("hidden");
  } else {
    el.presetSelect.value = "custom";
    el.customWidth.value = Math.round(state.widthMm);
    el.customHeight.value = Math.round(state.heightMm);
  }
}

function updateConnectionUI(snapshot) {
  state.connected = Boolean(snapshot?.connected);

  el.connectActions.classList.toggle("hidden", state.connected);
  el.connectedPill.classList.toggle("hidden", !state.connected);
  el.btnRedetect.classList.toggle("hidden", !state.connected);

  if (state.connected && snapshot) {
    state.dpi = snapshot.dpi;
    state.printheadWidth = snapshot.printheadWidth;
    state.supportsGrayscale = snapshot.supportsGrayscale;
    el.optGrayscale.hidden = !snapshot.supportsGrayscale;

    el.connectedName.textContent = snapshot.deviceName || snapshot.modelName;

    const metaParts = [snapshot.modelName, `${snapshot.dpi} DPI`];
    if (typeof snapshot.batteryPercents === "number") {
      metaParts.push(`${snapshot.batteryPercents}%`);
    }
    if (snapshot.lidClosed === false) {
      metaParts.push("Lid open!");
    } else if (snapshot.paperInserted === false) {
      metaParts.push("No paper");
    }

    el.connectedMeta.textContent = metaParts.join(" · ");
    el.statusDot.classList.toggle(
      "warn",
      snapshot.lidClosed === false || snapshot.paperInserted === false
    );
  } else {
    state.dpi = 300;
    state.printheadWidth = 576;
    state.supportsGrayscale = false;
    el.optGrayscale.hidden = true;
    if (state.mode === "grayscale") {
      state.mode = "dither";
      el.renderMode.value = "dither";
    }
  }

  updatePrintButton();
}

function applyDetectedPaper(paper) {
  if (!paper) return;

  state.labelType = paper.labelType;
  state.barCode = paper.barCode || "";
  state.remainingLabels = paper.remainingLabels;
  state.totalLabels = paper.totalLabels;

  if ((paper.source === "printer" || paper.source === "remembered") && paper.widthMm && paper.heightMm) {
    state.widthMm = paper.widthMm;
    state.heightMm = paper.heightMm;
    state.exactWidthPx = paper.source === "printer" ? paper.widthPx : null;
    state.exactHeightPx = paper.source === "printer" ? paper.heightPx : null;
    state.paperSource = paper.source;
    el.customSizeRow.classList.add("hidden");
  } else if (state.connected && state.paperSource === "default") {
    state.paperSource = "manual";
  }

  updatePaperUI();
  updatePreview();
}

function updatePrintButton() {
  const hasText = state.text.trim().length > 0;

  if (state.printing) {
    el.btnPrint.disabled = true;
    el.shortcutHint.classList.add("hidden");
    return;
  }

  if (!state.connected) {
    el.btnPrint.disabled = true;
    el.btnPrintLabel.textContent = "Connect printer to print";
    el.shortcutHint.classList.add("hidden");
    return;
  }

  if (!hasText) {
    el.btnPrint.disabled = true;
    el.btnPrintLabel.textContent = "Type something to print";
    el.shortcutHint.classList.add("hidden");
    return;
  }

  el.btnPrint.disabled = false;
  const copySuffix = state.copies > 1 ? ` (${state.copies} copies)` : "";
  el.btnPrintLabel.textContent = `Print Label${copySuffix}`;
  el.shortcutHint.classList.remove("hidden");
}

// Printer controller instance
const printer = new PrinterController({
  onStateChange: (snapshot) => {
    updateConnectionUI(snapshot);
  },
  onPaperDetected: (paper) => {
    applyDetectedPaper(paper);
  },
  onDisconnect: () => {
    updateConnectionUI(null);
    state.exactWidthPx = null;
    state.exactHeightPx = null;
    state.barCode = "";
    state.remainingLabels = null;
    state.totalLabels = null;
    if (state.paperSource === "printer" || state.paperSource === "remembered") {
      state.paperSource = "default";
    }
    updatePaperUI();
    updatePreview();
    showBanner("Printer disconnected.", "info", 3500);
  },
});

async function handleConnect(transport) {
  if (state.connecting) return;
  state.connecting = true;
  el.btnConnectBle.disabled = true;
  el.btnConnectUsb.disabled = true;
  showBanner(
    transport === "serial" ? "Select your Niimbot USB port…" : "Select your Niimbot B21 Pro in Bluetooth picker…",
    "info"
  );

  try {
    const snapshot = await printer.connect(transport);
    updateConnectionUI(snapshot);
    applyDetectedPaper(snapshot.paper);

    if (snapshot.paper?.source === "printer") {
      showBanner(
        `Connected to ${snapshot.deviceName}! Detected ${snapshot.paper.widthMm} × ${snapshot.paper.heightMm} mm paper.`,
        "success",
        4000
      );
    } else if (snapshot.paper?.tagPresent) {
      showBanner(
        `Connected to ${snapshot.deviceName}! Roll detected — pick your paper size above if needed.`,
        "success",
        4500
      );
    } else {
      showBanner(`Connected to ${snapshot.deviceName}!`, "success", 3500);
    }
  } catch (err) {
    const msg = err?.message || String(err);
    // Ignore user cancelling the browser device picker
    if (err?.name === "NotFoundError" || /cancel/i.test(msg)) {
      showBanner("");
    } else {
      showBanner(`Connection failed: ${msg}`, "error");
    }
  } finally {
    state.connecting = false;
    el.btnConnectBle.disabled = false;
    el.btnConnectUsb.disabled = false;
  }
}

async function handlePrint() {
  if (!state.connected || state.printing || !state.text.trim()) return;

  state.printing = true;
  el.progressWrap.classList.remove("hidden");
  el.progressBar.style.width = "8%";
  el.btnPrintLabel.textContent = "Preparing…";
  updatePrintButton();
  showBanner("");

  try {
    // Re-render to ensure print canvas matches current state
    updatePreview();
    const printCanvas = state.lastRender.buildPrintCanvas();

    await printer.printCanvas(printCanvas, {
      copies: state.copies,
      density: state.density,
      labelType: state.labelType,
      useGrayscale: state.mode === "grayscale",
      onProgress: ({ phase, percent, page, pagesTotal }) => {
        el.progressBar.style.width = `${Math.max(8, percent)}%`;
        if (phase === "sending") {
          el.btnPrintLabel.textContent = `Sending… ${percent}%`;
        } else if (phase === "printing") {
          const suffix = pagesTotal > 1 ? ` (${page}/${pagesTotal})` : "";
          el.btnPrintLabel.textContent = `Printing${suffix}…`;
        } else if (phase === "done") {
          el.btnPrintLabel.textContent = "Printed!";
        }
      },
    });

    showBanner(
      state.copies > 1 ? `Printed ${state.copies} labels!` : "Label printed!",
      "success",
      3000
    );
  } catch (err) {
    console.error("Print failed:", err);
    showBanner(`Print failed: ${err?.message || err}`, "error");
  } finally {
    state.printing = false;
    setTimeout(() => {
      el.progressWrap.classList.add("hidden");
      el.progressBar.style.width = "0%";
    }, 600);
    updatePrintButton();
  }
}

function insertAtCursor(str) {
  const ta = el.labelText;
  const start = ta.selectionStart ?? ta.value.length;
  const end = ta.selectionEnd ?? ta.value.length;
  const before = ta.value.slice(0, start);
  const after = ta.value.slice(end);
  ta.value = before + str + after;
  const nextPos = start + str.length;
  ta.selectionStart = nextPos;
  ta.selectionEnd = nextPos;
  ta.focus();
  state.text = ta.value;
  updatePreview();
}

function buildEmojiUI() {
  for (const emoji of QUICK_EMOJIS) {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "emoji-btn";
    btn.textContent = emoji;
    btn.title = `Insert ${emoji}`;
    btn.addEventListener("click", () => insertAtCursor(emoji));
    el.quickEmojis.appendChild(btn);
  }

  for (const group of EMOJI_GROUPS) {
    const section = document.createElement("div");
    const title = document.createElement("div");
    title.className = "emoji-group-title";
    title.textContent = group.name;

    const grid = document.createElement("div");
    grid.className = "emoji-grid";
    for (const emoji of group.emojis) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "emoji-btn";
      btn.textContent = emoji;
      btn.addEventListener("click", () => insertAtCursor(emoji));
      grid.appendChild(btn);
    }

    section.appendChild(title);
    section.appendChild(grid);
    el.emojiDrawer.appendChild(section);
  }
}

function setManualPaperSize(w, h) {
  const widthMm = Math.max(10, Math.min(50, Number(w) || 50));
  const heightMm = Math.max(10, Math.min(200, Number(h) || 30));
  state.widthMm = widthMm;
  state.heightMm = heightMm;
  state.exactWidthPx = null;
  state.exactHeightPx = null;
  state.paperSource = "manual";

  if (state.barCode) {
    saveSizeForBarcode(state.barCode, widthMm, heightMm);
  }

  updatePaperUI();
  updatePreview();
}

function initEvents() {
  el.btnConnectBle.addEventListener("click", () => handleConnect("bluetooth"));
  el.btnConnectUsb.addEventListener("click", () => handleConnect("serial"));
  el.btnDisconnect.addEventListener("click", () => printer.disconnect());

  el.btnRedetect.addEventListener("click", async () => {
    el.btnRedetect.disabled = true;
    try {
      const detected = await printer.refreshPaperInfo();
      if (detected?.source === "printer") {
        showBanner(`Paper detected: ${detected.widthMm} × ${detected.heightMm} mm`, "success", 3000);
      } else {
        showBanner("No automatic paper size reported by roll — using manual size.", "info", 3500);
      }
    } catch (err) {
      showBanner(`Could not read paper info: ${err?.message || err}`, "error");
    } finally {
      el.btnRedetect.disabled = false;
    }
  });

  el.presetSelect.addEventListener("change", () => {
    const val = el.presetSelect.value;
    if (val === "custom") {
      el.customSizeRow.classList.remove("hidden");
      el.customWidth.value = Math.round(state.widthMm);
      el.customHeight.value = Math.round(state.heightMm);
      el.customWidth.focus();
      return;
    }
    el.customSizeRow.classList.add("hidden");
    const [w, h] = val.split("x").map(Number);
    setManualPaperSize(w, h);
  });

  const onCustomInput = () => {
    const w = parseFloat(el.customWidth.value);
    const h = parseFloat(el.customHeight.value);
    if (w >= 10 && h >= 10) {
      setManualPaperSize(w, h);
    }
  };
  el.customWidth.addEventListener("input", onCustomInput);
  el.customHeight.addEventListener("input", onCustomInput);

  el.btnRotate.addEventListener("click", () => {
    state.rotated = !state.rotated;
    el.btnRotate.setAttribute("aria-pressed", String(state.rotated));
    updatePreview();
  });

  el.labelText.addEventListener("input", () => {
    state.text = el.labelText.value;
    updatePreview();
  });

  el.labelText.addEventListener("keydown", (e) => {
    if ((e.metaKey || e.ctrlKey) && e.key === "Enter") {
      e.preventDefault();
      handlePrint();
    }
  });

  el.btnMoreEmojis.addEventListener("click", () => {
    const open = el.emojiDrawer.classList.toggle("hidden") === false;
    el.btnMoreEmojis.setAttribute("aria-expanded", String(open));
    el.btnMoreEmojis.textContent = open ? "Less ▴" : "More ▾";
  });

  el.renderMode.addEventListener("change", () => {
    state.mode = el.renderMode.value;
    updatePreview();
  });

  el.densitySelect.addEventListener("change", () => {
    state.density = Number(el.densitySelect.value);
  });

  el.btnBold.addEventListener("click", () => {
    state.bold = !state.bold;
    el.btnBold.classList.toggle("active", state.bold);
    el.btnBold.setAttribute("aria-pressed", String(state.bold));
    updatePreview();
  });

  el.btnAlign.addEventListener("click", () => {
    state.align = state.align === "center" ? "left" : "center";
    el.btnAlign.textContent = state.align === "center" ? "Center" : "Left";
    updatePreview();
  });

  el.btnCopiesDec.addEventListener("click", () => {
    if (state.copies > 1) {
      state.copies -= 1;
      el.copiesValue.textContent = String(state.copies);
      updatePrintButton();
    }
  });

  el.btnCopiesInc.addEventListener("click", () => {
    if (state.copies < 20) {
      state.copies += 1;
      el.copiesValue.textContent = String(state.copies);
      updatePrintButton();
    }
  });

  const setManualFontSize = (px) => {
    const maxSlider = Number(el.sizeSlider.max) || 300;
    state.autoSize = false;
    state.manualFontSize = Math.max(12, Math.min(maxSlider, Math.round(px)));
    updatePreview();
  };

  el.btnSizeAuto.addEventListener("click", () => {
    state.autoSize = true;
    updatePreview();
  });

  el.sizeSlider.addEventListener("input", () => {
    setManualFontSize(Number(el.sizeSlider.value));
  });

  el.btnSizeDec.addEventListener("click", () => {
    const base = state.autoSize ? state.lastRender?.fontSize || state.manualFontSize : state.manualFontSize;
    setManualFontSize(base - 6);
  });

  el.btnSizeInc.addEventListener("click", () => {
    const base = state.autoSize ? state.lastRender?.fontSize || state.manualFontSize : state.manualFontSize;
    setManualFontSize(base + 6);
  });

  el.btnPrint.addEventListener("click", handlePrint);
}

const THEME_STORAGE_KEY = "quickniim_theme";

function applyTheme(theme, persist = false) {
  const isDark = theme === "dark";
  document.documentElement.setAttribute("data-theme", isDark ? "dark" : "light");
  el.iconMoon.classList.toggle("hidden", isDark);
  el.iconSun.classList.toggle("hidden", !isDark);
  el.btnTheme.setAttribute("aria-label", isDark ? "Switch to light mode" : "Switch to dark mode");
  el.btnTheme.title = isDark ? "Switch to light mode" : "Switch to dark mode";
  if (persist) {
    try {
      localStorage.setItem(THEME_STORAGE_KEY, isDark ? "dark" : "light");
    } catch {
      // ignore storage errors
    }
  }
}

function initTheme() {
  let initial = document.documentElement.getAttribute("data-theme");
  if (initial !== "dark" && initial !== "light") {
    initial = window.matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light";
  }
  applyTheme(initial, false);

  el.btnTheme.addEventListener("click", () => {
    const current = document.documentElement.getAttribute("data-theme");
    applyTheme(current === "dark" ? "light" : "dark", true);
  });
}

function init() {
  initTheme();
  const support = PrinterController.checkBrowserSupport();
  if (!support.bluetooth && !support.serial) {
    el.browserWarning.classList.remove("hidden");
  }
  if (!support.bluetooth) {
    el.btnConnectBle.disabled = true;
    el.btnConnectBle.title = "Web Bluetooth is not available in this browser";
  }
  if (!support.serial) {
    el.btnConnectUsb.disabled = true;
    el.btnConnectUsb.title = "Web Serial is not available in this browser";
  }

  // Update shortcut hint for non-Mac
  if (!/Mac|iPhone|iPad/i.test(navigator.platform || navigator.userAgent)) {
    el.shortcutHint.textContent = "Ctrl↵";
  }

  buildEmojiUI();
  initEvents();
  updatePaperUI();
  updatePreview();
}

init();

