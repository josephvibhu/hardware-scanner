import { prepareZXingModule, readBarcodes, type BarcodeFormat } from 'zxing-wasm/reader';
import wasmUrl from 'zxing-wasm/reader/zxing_reader.wasm?url';

export type ScanMode = '1d' | '2d';

let initPromise: Promise<unknown> | null = null;

export function initBarcodeEngine(): Promise<unknown> {
  if (!initPromise) {
    initPromise = prepareZXingModule({
      overrides: {
        locateFile: () => wasmUrl,
      },
      fireImmediately: true,
    }) as Promise<unknown>;
  }
  return initPromise;
}

const FORMATS_1D: BarcodeFormat[] = [
  'Code128',
  'Code39',
  'Code93',
  'ITF',
  'EAN-13',
  'EAN-8',
  'UPC-A',
  'Codabar',
];

const FORMATS_2D: BarcodeFormat[] = [
  'QRCode',
  'DataMatrix',
  'PDF417',
  'Aztec',
  'Code128',
  'Code39',
];

export interface DecodedBarcode {
  text: string;
  format: string;
}

/**
 * Crops the video frame to match the visible on-screen target box
 * (accounting for object-cover scaling) and decodes with zxing-wasm.
 */
export async function decodeVideoFrame(
  video: HTMLVideoElement,
  canvas: HTMLCanvasElement,
  mode: ScanMode,
  cssZoom = 1
): Promise<DecodedBarcode | null> {
  if (video.readyState < HTMLMediaElement.HAVE_CURRENT_DATA) return null;
  const vw = video.videoWidth;
  const vh = video.videoHeight;
  if (!vw || !vh) return null;

  // Determine the visible portion of the video inside its object-cover container
  const rect = video.getBoundingClientRect();
  const elemW = rect.width || vw;
  const elemH = rect.height || vh;

  const videoAspect = vw / vh;
  const elemAspect = elemW / elemH;

  let visX = 0;
  let visY = 0;
  let visW = vw;
  let visH = vh;

  if (videoAspect > elemAspect) {
    // Video is wider than container -> cropped horizontally
    visW = vh * elemAspect;
    visX = (vw - visW) / 2;
  } else {
    // Video is taller than container -> cropped vertically
    visH = vw / elemAspect;
    visY = (vh - visH) / 2;
  }

  // When zoom is emulated via CSS scale(), only the centre 1/zoom of the frame is visible
  if (cssZoom > 1) {
    const zw = visW / cssZoom;
    const zh = visH / cssZoom;
    visX += (visW - zw) / 2;
    visY += (visH - zh) / 2;
    visW = zw;
    visH = zh;
  }

  // Target reticle proportions inside the visible area
  const boxWFrac = mode === '1d' ? 0.9 : 0.72;
  const boxHFrac = mode === '1d' ? 0.34 : 0.62;

  const cropW = Math.max(64, Math.floor(visW * boxWFrac));
  const cropH = Math.max(64, Math.floor(visH * boxHFrac));
  const cropX = Math.max(0, Math.floor(visX + (visW - cropW) / 2));
  const cropY = Math.max(0, Math.floor(visY + (visH - cropH) / 2));

  // Keep full resolution for tiny, dense SSD 1D barcodes (downscaling drops thin bars)
  const maxOutW = 1600;
  const scale = cropW > maxOutW ? maxOutW / cropW : 1;
  const outW = Math.round(cropW * scale);
  const outH = Math.round(cropH * scale);

  if (canvas.width !== outW || canvas.height !== outH) {
    canvas.width = outW;
    canvas.height = outH;
  }

  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) return null;

  ctx.drawImage(video, cropX, cropY, cropW, cropH, 0, 0, outW, outH);
  const imageData = ctx.getImageData(0, 0, outW, outH);

  const results = await readBarcodes(imageData, {
    formats: mode === '1d' ? FORMATS_1D : FORMATS_2D,
    tryHarder: true,
    tryRotate: true,
    tryInvert: true,
    maxNumberOfSymbols: 1,
  });

  const first = results[0];
  if (!first || !first.isValid || !first.text?.trim()) return null;

  return {
    text: first.text.trim(),
    format: first.format,
  };
}

/**
 * Requires N identical consecutive reads within a short window to eliminate
 * partial/corrupted 1D reads. After a code is accepted, the SAME code is ignored
 * for as long as it stays in view, and only becomes scannable again once it has
 * been out of frame for `releaseMs`. This prevents a just-added drive from
 * immediately re-triggering as a red "DUPLICATE".
 */
export class ConsensusTracker {
  private lastCandidate = '';
  private lastCandidateTime = 0;
  private candidateCount = 0;

  private lastAccepted = '';
  private lastAcceptedSeen = 0;

  constructor(
    private readonly requiredMatches = 2,
    private readonly matchWindowMs = 650,
    private readonly releaseMs = 1500
  ) {}

  public push(rawValue: string): string | null {
    const value = rawValue.replace(/[\x00-\x1F\x7F]+/g, '').trim().toUpperCase();
    if (!value) return null;

    const now = Date.now();

    // Same code still in view since it was handled -> keep suppressing
    if (value === this.lastAccepted && now - this.lastAcceptedSeen < this.releaseMs) {
      this.lastAcceptedSeen = now;
      return null;
    }

    if (value === this.lastCandidate && now - this.lastCandidateTime <= this.matchWindowMs) {
      this.candidateCount += 1;
    } else {
      this.lastCandidate = value;
      this.candidateCount = 1;
    }
    this.lastCandidateTime = now;

    if (this.candidateCount >= this.requiredMatches) {
      this.lastAccepted = value;
      this.lastAcceptedSeen = now;
      this.candidateCount = 0;
      this.lastCandidate = '';
      return value;
    }

    return null;
  }

  /** Call after a code has been fully handled (saved / confirmed / skipped). */
  public markHandled(value?: string): void {
    if (value) this.lastAccepted = value.trim().toUpperCase();
    this.lastAcceptedSeen = Date.now();
  }

  public reset(): void {
    this.lastCandidate = '';
    this.candidateCount = 0;
  }
}
