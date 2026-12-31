import {
  ImageEncoder,
  LabelType,
  NiimbotBluetoothClient,
  NiimbotSerialClient,
  PageColorType,
} from "@mmote/niimbluelib";

const BARCODE_SIZE_STORAGE_KEY = "niimbot_barcode_sizes_v1";

const LABEL_TYPE_NAMES = {
  [LabelType.Invalid]: "Unknown",
  [LabelType.WithGaps]: "With Gaps",
  [LabelType.Black]: "Black Mark",
  [LabelType.Continuous]: "Continuous",
  [LabelType.Perforated]: "Perforated",
  [LabelType.Transparent]: "Transparent",
  [LabelType.PvcTag]: "PVC Tag",
  [LabelType.BlackMarkGap]: "Black Mark Gap",
  [LabelType.HeatShrinkTube]: "Heat Shrink",
};

export function getLabelTypeName(type) {
  return LABEL_TYPE_NAMES[type] ?? "Standard";
}

function loadSavedBarcodeSizes() {
  try {
    return JSON.parse(localStorage.getItem(BARCODE_SIZE_STORAGE_KEY) || "{}");
  } catch {
    return {};
  }
}

export function saveSizeForBarcode(barCode, widthMm, heightMm) {
  if (!barCode) return;
  try {
    const map = loadSavedBarcodeSizes();
    map[barCode] = { widthMm, heightMm };
    localStorage.setItem(BARCODE_SIZE_STORAGE_KEY, JSON.stringify(map));
  } catch {
    // ignore storage errors
  }
}

export function getSavedSizeForBarcode(barCode) {
  if (!barCode) return null;
  const map = loadSavedBarcodeSizes();
  return map[barCode] ?? null;
}

/**
 * High-level controller wrapping @mmote/niimbluelib for Niimbot B21 Pro (and other Niimbot printers).
 */
export class PrinterController {
  constructor(callbacks = {}) {
    this.callbacks = callbacks;
    this.client = null;
    this.transport = null;
    this.deviceName = "";
    this.isPrinting = false;
  }

  static checkBrowserSupport() {
    return {
      bluetooth: NiimbotBluetoothClient.isAvailable(),
      serial: NiimbotSerialClient.isAvailable(),
    };
  }

  isConnected() {
    return Boolean(this.client?.isConnected());
  }

  async connect(transport = "bluetooth") {
    await this.disconnect();

    const client =
      transport === "serial" ? new NiimbotSerialClient() : new NiimbotBluetoothClient();

    this.client = client;
    this.transport = transport;
    this._bindEvents(client);

    try {
      const conn = await client.connect();
      this.deviceName = conn.deviceName || (transport === "serial" ? "USB Printer" : "Niimbot");
      this._emitState();
      return this.getSnapshot();
    } catch (err) {
      this.client = null;
      this.transport = null;
      throw err;
    }
  }

  async disconnect() {
    if (this.client) {
      const old = this.client;
      this.client = null;
      this.transport = null;
      this.deviceName = "";
      try {
        await old.disconnect();
      } catch {
        // ignore disconnect errors
      }
      this.callbacks.onDisconnect?.();
    }
  }

  async refreshPaperInfo() {
    if (!this.isConnected()) return null;
    const rfid = await this.client.fetchRfidInfo();
    this._emitPaper(rfid);
    return this.extractPaperDetection(rfid);
  }

  getSnapshot() {
    if (!this.client) {
      return {
        connected: false,
        deviceName: "",
        modelName: "B21_PRO",
        dpi: 300,
        printDirection: "top",
        printheadWidth: 576,
        supportsGrayscale: false,
        densityMin: 1,
        densityMax: 5,
        densityDefault: 3,
      };
    }

    const info = this.client.getPrinterInfo();
    const meta = this.client.getModelMetadata();
    const hb = this.client.getHeartbeatData();
    const rfid = this.client.getRfidInfo();

    const dpi =
      meta?.dpi ??
      (info.capabilities?.printheadDpi === 300 ? 300 : info.capabilities?.printheadDpi ? 203 : 300);

    const printheadWidth =
      info.printheadWidth || info.capabilities?.printheadWidth || (dpi === 300 ? 576 : 384);

    const supportsGrayscale = Boolean(
      info.capabilities?.sixteenGrayMaxBuffer && info.capabilities.sixteenGrayMaxBuffer > 0
    );

    return {
      connected: this.client.isConnected(),
      transport: this.transport,
      deviceName: this.deviceName,
      modelName: meta?.model || (info.modelId === 785 ? "B21_PRO" : `Model ${info.modelId ?? "?"}`),
      dpi,
      printDirection: meta?.printDirection ?? "top",
      printheadWidth,
      batteryPercents: hb?.batteryPercents ?? info.batteryPercents,
      lidClosed: hb?.lidClosed,
      paperInserted: hb?.paperInserted,
      supportsGrayscale,
      densityMin: meta?.densityMin ?? 1,
      densityMax: meta?.densityMax ?? 5,
      densityDefault: meta?.densityDefault ?? 3,
      paper: this.extractPaperDetection(rfid, dpi, printheadWidth),
    };
  }

  extractPaperDetection(rfid, dpiOverride, printheadWidthOverride) {
    const info = this.client?.getPrinterInfo();
    const meta = this.client?.getModelMetadata();
    const dpi = dpiOverride ?? meta?.dpi ?? 300;
    const printheadWidth =
      printheadWidthOverride ?? info?.printheadWidth ?? info?.capabilities?.printheadWidth ?? 576;

    const p = rfid?.paperInfo;
    const tag = rfid?.labelRfidInfo;

    const barCode = tag?.tagPresent ? tag.barCode : "";
    const remainingLabels =
      tag?.tagPresent && tag.allPaper > 0 && tag.usedPaper >= 0
        ? Math.max(0, tag.allPaper - tag.usedPaper)
        : null;
    const totalLabels = tag?.tagPresent && tag.allPaper > 0 ? tag.allPaper : null;

    // 1. Direct PaperInfo from printer sensor / RFID (B21 Pro supports this natively!)
    if (p?.valid && p.paperWidth > 0 && p.paperHeight > 0) {
      const pxPerMm = dpi / 25.4;
      const rawWidthPx =
        p.paperWidthPixel && p.paperWidthPixel > 0
          ? p.paperWidthPixel
          : Math.round(p.paperWidth * pxPerMm);
      const rawHeightPx =
        p.paperHeightPixel && p.paperHeightPixel > 0
          ? p.paperHeightPixel
          : Math.round(p.paperHeight * pxPerMm);

      return {
        source: "printer",
        widthMm: Math.round(p.paperWidth * 10) / 10,
        heightMm: Math.round(p.paperHeight * 10) / 10,
        widthPx: Math.min(rawWidthPx, printheadWidth),
        heightPx: rawHeightPx,
        labelType:
          p.paperType && p.paperType !== LabelType.Invalid
            ? p.paperType
            : tag?.consumablesType && tag.consumablesType !== LabelType.Invalid
              ? tag.consumablesType
              : LabelType.WithGaps,
        gapMm: p.gapHeight ?? null,
        barCode,
        remainingLabels,
        totalLabels,
        tagPresent: Boolean(tag?.tagPresent),
      };
    }

    // 2. Fallback: RFID tag present with a previously saved size for this roll's barcode
    if (barCode) {
      const saved = getSavedSizeForBarcode(barCode);
      if (saved) {
        const pxPerMm = dpi / 25.4;
        return {
          source: "remembered",
          widthMm: saved.widthMm,
          heightMm: saved.heightMm,
          widthPx: Math.min(Math.round(saved.widthMm * pxPerMm), printheadWidth),
          heightPx: Math.round(saved.heightMm * pxPerMm),
          labelType:
            tag?.consumablesType && tag.consumablesType !== LabelType.Invalid
              ? tag.consumablesType
              : LabelType.WithGaps,
          gapMm: null,
          barCode,
          remainingLabels,
          totalLabels,
          tagPresent: true,
        };
      }
    }

    // 3. No size detected from printer
    return {
      source: "manual",
      widthMm: null,
      heightMm: null,
      widthPx: null,
      heightPx: null,
      labelType:
        tag?.consumablesType && tag.consumablesType !== LabelType.Invalid
          ? tag.consumablesType
          : LabelType.WithGaps,
      gapMm: null,
      barCode,
      remainingLabels,
      totalLabels,
      tagPresent: Boolean(tag?.tagPresent),
    };
  }

  /**
   * Sends the rendered canvas to the connected Niimbot printer.
   */
  async printCanvas(canvas, options = {}) {
    if (!this.isConnected()) {
      throw new Error("Printer is not connected.");
    }
    if (this.isPrinting) {
      throw new Error("A print job is already in progress.");
    }

    const snapshot = this.getSnapshot();
    const {
      copies = 1,
      density = snapshot.densityDefault,
      labelType = snapshot.paper?.labelType ?? LabelType.WithGaps,
      useGrayscale = false,
      onProgress,
    } = options;

    this.isPrinting = true;
    const printTaskName = this.client.getPrintTaskType() ?? "D110M_V4";
    const pageColor =
      useGrayscale && snapshot.supportsGrayscale
        ? PageColorType.Grayscale
        : PageColorType.SingleColor;

    const printTask = this.client.protocol.newPrintTask(printTaskName, {
      totalPages: copies,
      density,
      labelType: labelType === LabelType.Invalid ? LabelType.WithGaps : labelType,
      pageColor,
      statusPollIntervalMs: 150,
      statusTimeoutMs: 10_000,
      pageTimeoutMs: 15_000,
    });

    const onPacketProgress = (evt) => {
      onProgress?.({ phase: "sending", percent: evt.progress });
    };
    const onPrintProgress = (evt) => {
      const pct = Math.round(
        ((evt.page - 1 + evt.pagePrintProgress / 100) / Math.max(1, evt.pagesTotal)) * 100
      );
      onProgress?.({
        phase: "printing",
        percent: Math.min(100, Math.max(0, pct)),
        page: evt.page,
        pagesTotal: evt.pagesTotal,
      });
    };

    this.client.on("printpacketprogress", onPacketProgress);
    this.client.on("printprogress", onPrintProgress);

    try {
      onProgress?.({ phase: "starting", percent: 5 });
      const encoded = ImageEncoder.encodeCanvas(canvas, pageColor, snapshot.printDirection);

      await printTask.printInit();
      await printTask.printPage(encoded, copies);
      await printTask.waitForFinished();

      onProgress?.({ phase: "done", percent: 100 });
    } finally {
      this.client.off("printpacketprogress", onPacketProgress);
      this.client.off("printprogress", onPrintProgress);
      try {
        // Must use printTask.printEnd() (not protocol.printEnd()) so B21_PRO
        // gets its post-PrintEnd flush packet from D110MV4PrintTask.
        await printTask.printEnd();
      } catch (endErr) {
        console.warn("printEnd warning:", endErr);
      }
      this.isPrinting = false;
    }
  }

  _bindEvents(client) {
    client.on("disconnect", () => {
      if (this.client === client) {
        this.client = null;
        this.transport = null;
        this.deviceName = "";
        this.callbacks.onDisconnect?.();
      }
    });

    client.on("heartbeat", () => {
      if (this.client === client) {
        this._emitState();
      }
    });

    client.on("printerinfofetched", () => {
      if (this.client === client) {
        this._emitState();
      }
    });

    client.on("rfidinfofetched", (evt) => {
      if (this.client === client) {
        this._emitPaper(evt.info);
        this._emitState();
      }
    });
  }

  _emitState() {
    this.callbacks.onStateChange?.(this.getSnapshot());
  }

  _emitPaper(rfid) {
    const detected = this.extractPaperDetection(rfid);
    this.callbacks.onPaperDetected?.(detected);
  }
}

