import { useCallback, useEffect, useRef, useState } from 'react';
import type { FormEvent } from 'react';
import {
  AlertCircle,
  ArrowLeft,
  Camera,
  Flashlight,
  FlashlightOff,
  RefreshCw,
  Search,
  X,
  ZoomIn,
} from 'lucide-react';
import type { TranslationKey } from '../i18n/translations.ts';
import {
  parseTataBarcode,
  selectBestBarcodeCandidate,
  type ParsedBarcodeSuccess,
} from '../lib/barcodeParser.ts';
import {
  classifyCameraError,
  cleanupScannerResources,
  detectTorchSupport,
  setTrackTorch,
} from '../lib/cameraCleanup.ts';
import type { Language } from '../types/rackstock.ts';

export interface ScannedBarcodePayload {
  partNumber: string;
  description: string;
  raw: string;
}

interface BarcodeScannerModalProps {
  isOpen: boolean;
  t: (key: TranslationKey) => string;
  /**
   * When false (default), Tata '#'-delimited barcodes extract Part Number + Description
   * AND any standard 1D/2D barcode scans immediately into Part Number.
   * When true, strictly requires a '#'-delimited Tata barcode with Description.
   */
  requireDescription?: boolean;
  language?: Language;
  onClose: () => void;
  onScanSuccess: (result: ScannedBarcodePayload) => void;
}

type CameraStatus = 'idle' | 'starting' | 'active' | 'error' | 'closing';

interface DetectedBarcodeLike {
  rawValue?: string;
}

interface DetectorLike {
  detect: (source: CanvasImageSource) => Promise<DetectedBarcodeLike[]>;
}

interface NativeBarcodeDetectorConstructor {
  new (options?: { formats?: string[] }): DetectorLike;
  getSupportedFormats?: () => Promise<string[]>;
}

const ALL_PREFERRED_FORMATS = [
  'code_128',
  'code_39',
  'code_93',
  'ean_13',
  'ean_8',
  'upc_a',
  'upc_e',
  'itf',
  'codabar',
  'qr_code',
  'data_matrix',
  'pdf417',
  'aztec',
  'micro_qr_code',
  'databar',
  'databar_expanded',
] as const;

let zxingOverridesConfigured = false;
let cachedWasmDetectorPromise: Promise<DetectorLike | null> | null = null;

async function getNativeDetector(): Promise<DetectorLike | null> {
  if (typeof window === 'undefined' || !('BarcodeDetector' in window)) {
    return null;
  }
  try {
    const NativeCtor = (
      window as unknown as { BarcodeDetector?: NativeBarcodeDetectorConstructor }
    ).BarcodeDetector;
    if (!NativeCtor) return null;

    let formats: string[] | undefined;
    if (typeof NativeCtor.getSupportedFormats === 'function') {
      const supported = await NativeCtor.getSupportedFormats();
      if (Array.isArray(supported) && supported.length > 0) {
        const filtered = supported.filter((f) => f && f !== 'unknown');
        if (filtered.length > 0) {
          formats = filtered;
        }
      }
    }

    return formats ? new NativeCtor({ formats }) : new NativeCtor();
  } catch {
    return null;
  }
}

async function getWasmDetector(): Promise<DetectorLike | null> {
  if (cachedWasmDetectorPromise) {
    return cachedWasmDetectorPromise;
  }

  cachedWasmDetectorPromise = (async () => {
    try {
      const mod = await import('barcode-detector/ponyfill');
      if (!zxingOverridesConfigured) {
        mod.setZXingModuleOverrides({
          locateFile: (path: string) =>
            path.endsWith('.wasm') ? '/wasm/zxing_reader.wasm' : path,
        });
        zxingOverridesConfigured = true;
      }

      await mod.prepareZXingModule({ fireImmediately: true });

      const supported = await mod.BarcodeDetector.getSupportedFormats();
      const formats = ALL_PREFERRED_FORMATS.filter((fmt) =>
        (supported as readonly string[]).includes(fmt)
      );

      return new mod.BarcodeDetector({
        formats: formats.length > 0 ? formats : undefined,
      }) as unknown as DetectorLike;
    } catch {
      cachedWasmDetectorPromise = null;
      return null;
    }
  })();

  return cachedWasmDetectorPromise;
}

async function openRearCameraStream(): Promise<MediaStream> {
  // 1. Prefer Full HD rear camera for sharp 1D/2D barcode focus
  try {
    return await navigator.mediaDevices.getUserMedia({
      audio: false,
      video: {
        facingMode: { ideal: 'environment' },
        width: { ideal: 1920, min: 640 },
        height: { ideal: 1080, min: 480 },
      },
    });
  } catch (err) {
    const errName =
      typeof err === 'object' && err !== null && 'name' in err
        ? String((err as { name?: unknown }).name)
        : '';
    // Do not swallow permission denied or missing camera errors
    if (
      errName === 'NotAllowedError' ||
      errName === 'PermissionDeniedError' ||
      errName === 'NotFoundError' ||
      errName === 'DevicesNotFoundError' ||
      errName === 'NotReadableError'
    ) {
      throw err;
    }
  }

  // 2. Fallback: basic rear camera constraint
  try {
    return await navigator.mediaDevices.getUserMedia({
      audio: false,
      video: { facingMode: 'environment' },
    });
  } catch {
    // 3. Final fallback: any available camera (e.g. desktop webcam)
    return await navigator.mediaDevices.getUserMedia({
      audio: false,
      video: true,
    });
  }
}

export function BarcodeScannerModal({
  isOpen,
  t,
  requireDescription = false,
  language = 'en',
  onClose,
  onScanSuccess,
}: BarcodeScannerModalProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const videoRef = useRef<HTMLVideoElement | null>(null);

  const [manualCode, setManualCode] = useState('');
  const [cameraStatus, setCameraStatus] = useState<CameraStatus>('idle');
  const [cameraError, setCameraError] = useState<string | null>(null);
  const [scanError, setScanError] = useState<string | null>(null);
  const [torchSupported, setTorchSupported] = useState(false);
  const [torchOn, setTorchOn] = useState(false);
  const [torchBusy, setTorchBusy] = useState(false);
  const [zoomRange, setZoomRange] = useState<{ min: number; max: number } | null>(null);
  const [zoomLevel, setZoomLevel] = useState(1);
  const [pendingHint, setPendingHint] = useState<string | null>(null);
  const [retryCounter, setRetryCounter] = useState(0);

  // Refs for synchronous single-scan lock, animation loop control & guaranteed cleanup
  const activeStreamRef = useRef<MediaStream | null>(null);
  const videoTrackRef = useRef<MediaStreamTrack | null>(null);
  const scanTimerRef = useRef<number | null>(null);
  const scanLockedRef = useRef(false);
  const closingRef = useRef(false);
  const sessionIdRef = useRef(0);
  const cleanupPromiseRef = useRef<Promise<void> | null>(null);
  const pending1dRef = useRef<{ parsed: ParsedBarcodeSuccess; detectedAt: number } | null>(null);

  // Latest callbacks in refs so active camera session never restarts on parent re-render
  const onCloseRef = useRef(onClose);
  const onScanSuccessRef = useRef(onScanSuccess);
  const requireDescriptionRef = useRef(requireDescription);
  const tRef = useRef(t);
  const languageRef = useRef(language);

  onCloseRef.current = onClose;
  onScanSuccessRef.current = onScanSuccess;
  requireDescriptionRef.current = requireDescription;
  tRef.current = t;
  languageRef.current = language;

  const stopScanLoop = useCallback(() => {
    if (scanTimerRef.current !== null) {
      window.clearTimeout(scanTimerRef.current);
      scanTimerRef.current = null;
    }
  }, []);

  const stopAndCleanup = useCallback(async () => {
    stopScanLoop();

    if (cleanupPromiseRef.current) {
      await cleanupPromiseRef.current;
      return;
    }

    const activeStream = activeStreamRef.current;
    const containerEl = containerRef.current;

    activeStreamRef.current = null;
    videoTrackRef.current = null;

    const promise = cleanupScannerResources({
      scanner: null,
      containerEl,
      activeStream,
    }).finally(() => {
      if (videoRef.current) {
        try {
          videoRef.current.pause();
          videoRef.current.srcObject = null;
        } catch {
          // ignore
        }
      }
      cleanupPromiseRef.current = null;
    });

    cleanupPromiseRef.current = promise;
    await promise;
  }, [stopScanLoop]);

  const handleRequestClose = useCallback(async () => {
    if (closingRef.current) return;
    closingRef.current = true;
    scanLockedRef.current = true;
    sessionIdRef.current += 1;

    setTorchOn(false);
    setTorchSupported(false);
    setZoomRange(null);
    setZoomLevel(1);
    setCameraStatus('closing');

    await stopAndCleanup();
    onCloseRef.current();
  }, [stopAndCleanup]);

  const completeValidScan = useCallback(
    async (parsed: ParsedBarcodeSuccess) => {
      // Synchronous lock guarantees only ONE scan per session
      if (scanLockedRef.current || closingRef.current) return;
      scanLockedRef.current = true;
      closingRef.current = true;
      sessionIdRef.current += 1;

      // Subtle tactile confirmation on Android devices
      try {
        navigator.vibrate?.(35);
      } catch {
        // ignore vibration unsupported
      }

      setScanError(null);
      setPendingHint(null);
      pending1dRef.current = null;
      setTorchOn(false);
      setTorchSupported(false);
      setZoomRange(null);
      setZoomLevel(1);
      setCameraStatus('closing');

      // Turn off flashlight, stop every MediaStreamTrack, and clear video.srcObject BEFORE returning
      await stopAndCleanup();

      onScanSuccessRef.current({
        partNumber: parsed.partNumber,
        description: parsed.description,
        raw: parsed.raw,
      });
      onCloseRef.current();
    },
    [stopAndCleanup]
  );

  useEffect(() => {
    if (!isOpen) return;

    // Fresh scanner session on every open or retry
    const currentSessionId = sessionIdRef.current + 1;
    sessionIdRef.current = currentSessionId;
    scanLockedRef.current = false;
    closingRef.current = false;

    setManualCode('');
    setCameraStatus('starting');
    setCameraError(null);
    setScanError(null);
    setPendingHint(null);
    pending1dRef.current = null;
    setTorchSupported(false);
    setTorchOn(false);
    setTorchBusy(false);
    setZoomRange(null);
    setZoomLevel(1);

    const resolveCameraErrorMessage = (err: unknown): string => {
      const kind = classifyCameraError(err);
      switch (kind) {
        case 'insecure_context':
          return tRef.current('barcodeInsecureContext');
        case 'permission_denied':
          return tRef.current('barcodePermissionDenied');
        case 'not_found':
          return tRef.current('barcodeNoCamera');
        case 'in_use':
          return tRef.current('barcodeCameraInUse');
        default:
          return tRef.current('barcodeCameraError');
      }
    };

    const startCameraAndScanner = async () => {
      if (
        typeof navigator === 'undefined' ||
        !navigator.mediaDevices ||
        typeof navigator.mediaDevices.getUserMedia !== 'function'
      ) {
        if (sessionIdRef.current === currentSessionId) {
          setCameraStatus('error');
          setCameraError(tRef.current('barcodeInsecureContext'));
        }
        return;
      }

      try {
        // Start camera stream and initialize both decoders in parallel for instant startup
        const [stream, nativeDetector, wasmDetector] = await Promise.all([
          openRearCameraStream(),
          getNativeDetector(),
          getWasmDetector(),
        ]);

        // Startup race guard: if closed/unmounted while camera was opening, immediately stop tracks
        if (sessionIdRef.current !== currentSessionId) {
          await cleanupScannerResources({
            scanner: null,
            containerEl: containerRef.current,
            activeStream: stream,
          });
          return;
        }

        if (!nativeDetector && !wasmDetector) {
          await cleanupScannerResources({
            scanner: null,
            containerEl: containerRef.current,
            activeStream: stream,
          });
          setCameraStatus('error');
          setCameraError(tRef.current('barcodeCameraError'));
          return;
        }

        const videoEl = videoRef.current;
        if (!videoEl) {
          await cleanupScannerResources({
            scanner: null,
            containerEl: containerRef.current,
            activeStream: stream,
          });
          return;
        }

        activeStreamRef.current = stream;
        const videoTrack = stream.getVideoTracks()[0] ?? null;
        videoTrackRef.current = videoTrack;

        videoEl.srcObject = stream;
        videoEl.muted = true;
        videoEl.playsInline = true;
        await videoEl.play();

        if (sessionIdRef.current !== currentSessionId) {
          await stopAndCleanup();
          return;
        }

        // Apply continuous autofocus & exposure if supported so tiny barcodes sharpen immediately
        if (videoTrack && typeof videoTrack.getCapabilities === 'function') {
          try {
            const caps = videoTrack.getCapabilities() as {
              focusMode?: string[];
              exposureMode?: string[];
              zoom?: { min?: number; max?: number };
            };
            const advancedConstraints: Record<string, unknown>[] = [];
            if (Array.isArray(caps.focusMode) && caps.focusMode.includes('continuous')) {
              advancedConstraints.push({ focusMode: 'continuous' });
            }
            if (Array.isArray(caps.exposureMode) && caps.exposureMode.includes('continuous')) {
              advancedConstraints.push({ exposureMode: 'continuous' });
            }
            if (advancedConstraints.length > 0) {
              await videoTrack.applyConstraints({
                advanced: advancedConstraints as MediaTrackConstraintSet[],
              });
            }

            if (
              caps.zoom &&
              typeof caps.zoom.min === 'number' &&
              typeof caps.zoom.max === 'number' &&
              caps.zoom.max >= 2
            ) {
              setZoomRange({ min: caps.zoom.min, max: caps.zoom.max });
              setZoomLevel(Math.max(caps.zoom.min, 1));
            }
          } catch {
            // Optional focus/zoom constraint not supported on this lens
          }
        }

        // Real hardware torch capability detection
        const hasTorch = detectTorchSupport(videoTrack, null);
        setTorchSupported(hasTorch);
        setTorchOn(false);
        setCameraStatus('active');

        // Prepare reusable offscreen canvases:
        // 1. Center ROI canvas at 1:1 native resolution so tiny Tata DataMatrix/QR codes decode clearly
        // 2. Full-frame canvas capped at 1280px for wider fallback pickup
        const centerCanvas = document.createElement('canvas');
        const centerCtx = centerCanvas.getContext('2d', {
          willReadFrequently: true,
        });
        const offscreenCanvas = document.createElement('canvas');
        const offscreenCtx = offscreenCanvas.getContext('2d', {
          willReadFrequently: true,
        });

        const PENDING_1D_SETTLE_MS = 900;
        let frameCount = 0;

        const parseOptions = () => ({
          requireDescription: requireDescriptionRef.current,
          language: languageRef.current,
        });

        const collectFromCenterCrop = async (useWasm: boolean): Promise<string[]> => {
          if (!centerCtx || !videoEl.videoWidth || !videoEl.videoHeight) {
            return [];
          }
          const vw = videoEl.videoWidth;
          const vh = videoEl.videoHeight;
          const sw = Math.max(1, Math.round(vw * 0.68));
          const sh = Math.max(1, Math.round(vh * 0.56));
          const sx = Math.max(0, Math.round((vw - sw) / 2));
          const sy = Math.max(0, Math.round((vh - sh) / 2));

          if (centerCanvas.width !== sw || centerCanvas.height !== sh) {
            centerCanvas.width = sw;
            centerCanvas.height = sh;
          }
          centerCtx.drawImage(videoEl, sx, sy, sw, sh, 0, 0, sw, sh);

          const values: string[] = [];
          if (nativeDetector) {
            try {
              const detections = await nativeDetector.detect(centerCanvas);
              for (const d of detections ?? []) {
                if (d.rawValue) values.push(d.rawValue);
              }
            } catch {
              // Ignore transient frame error
            }
          }
          if (useWasm && wasmDetector) {
            try {
              const detections = await wasmDetector.detect(centerCanvas);
              for (const d of detections ?? []) {
                if (d.rawValue) values.push(d.rawValue);
              }
            } catch {
              // Ignore transient WASM decode frame error
            }
          }
          return values;
        };

        const collectFromFullFrame = async (useWasm: boolean): Promise<string[]> => {
          const values: string[] = [];
          if (nativeDetector) {
            try {
              const detections = await nativeDetector.detect(videoEl);
              for (const d of detections ?? []) {
                if (d.rawValue) values.push(d.rawValue);
              }
            } catch {
              // Ignore transient native frame errors
            }
          }
          if (useWasm && wasmDetector && offscreenCtx && videoEl.videoWidth && videoEl.videoHeight) {
            const maxDim = 1280;
            const scale = Math.min(1, maxDim / Math.max(videoEl.videoWidth, videoEl.videoHeight));
            const targetW = Math.max(1, Math.round(videoEl.videoWidth * scale));
            const targetH = Math.max(1, Math.round(videoEl.videoHeight * scale));

            if (offscreenCanvas.width !== targetW || offscreenCanvas.height !== targetH) {
              offscreenCanvas.width = targetW;
              offscreenCanvas.height = targetH;
            }
            offscreenCtx.drawImage(videoEl, 0, 0, targetW, targetH);
            try {
              const barcodes = await wasmDetector.detect(offscreenCanvas);
              for (const b of barcodes ?? []) {
                if (b.rawValue) values.push(b.rawValue);
              }
            } catch {
              // Ignore transient WASM decode frame errors
            }
          }
          return values;
        };

        const scanNextFrame = async () => {
          if (
            scanLockedRef.current ||
            closingRef.current ||
            sessionIdRef.current !== currentSessionId
          ) {
            return;
          }

          if (videoEl.readyState >= 2 && videoEl.videoWidth > 0 && videoEl.videoHeight > 0) {
            frameCount += 1;
            const hasPending1d = pending1dRef.current !== null;
            const runWasmCenter = Boolean(wasmDetector) && (!nativeDetector || hasPending1d || frameCount % 2 === 1);
            const runWasmFull = Boolean(wasmDetector) && (!nativeDetector || hasPending1d || frameCount % 3 === 0);

            // 1. Scan 1:1 native-resolution center frame first so dense Tata QR/DataMatrix decodes sharply
            const centerValues = await collectFromCenterCrop(runWasmCenter);
            let evaluated = selectBestBarcodeCandidate(centerValues, parseOptions());

            // 2. If no description-rich Tata QR/DataMatrix found in center crop yet, also inspect full frame
            if (!evaluated.best || evaluated.best.rank < 3) {
              const fullValues = await collectFromFullFrame(runWasmFull);
              const mergedValues = [...centerValues, ...fullValues];
              evaluated = selectBestBarcodeCandidate(mergedValues, parseOptions());
            }

            if (
              scanLockedRef.current ||
              closingRef.current ||
              sessionIdRef.current !== currentSessionId
            ) {
              return;
            }

            if (evaluated.best) {
              if (evaluated.best.rank >= 3) {
                // Best match: `#`-delimited Tata Part Number + Description (or multiline QR / explicit map)
                pending1dRef.current = null;
                setPendingHint(null);
                setScanError(null);
                void completeValidScan(evaluated.best.parsed);
                return;
              }

              if (evaluated.best.rank === 1) {
                // Unmapped 10-digit Tata SAP delivery code (e.g. 8126041650): never overwrite Part Number;
                // guide user inside viewfinder to align the adjacent QR / DataMatrix code.
                setScanError(null);
                if (!pending1dRef.current) {
                  setPendingHint(tRef.current('barcodeTataDeliveryHint'));
                }
              } else if (evaluated.best.rank === 2) {
                // Standard 1D barcode without Description: hold briefly so an adjacent QR/DataMatrix wins if present
                if (!pending1dRef.current) {
                  pending1dRef.current = {
                    parsed: evaluated.best.parsed,
                    detectedAt: Date.now(),
                  };
                  setScanError(null);
                  setPendingHint(tRef.current('barcodeWaitingForQr'));
                }
              }
            } else if (evaluated.firstError && !pending1dRef.current) {
              setScanError(evaluated.firstError);
            }

            // If we held a standard non-delivery 1D barcode for 900ms and no QR/DataMatrix appeared, accept it
            if (
              pending1dRef.current &&
              Date.now() - pending1dRef.current.detectedAt >= PENDING_1D_SETTLE_MS
            ) {
              const settled = pending1dRef.current.parsed;
              pending1dRef.current = null;
              setPendingHint(null);
              void completeValidScan(settled);
              return;
            }
          }

          if (
            !scanLockedRef.current &&
            !closingRef.current &&
            sessionIdRef.current === currentSessionId
          ) {
            // Fast 50ms cadence (~20 scans/sec) for immediate instant capture
            scanTimerRef.current = window.setTimeout(() => {
              void scanNextFrame();
            }, 50);
          }
        };

        // Kick off instant continuous full-frame scanning loop
        void scanNextFrame();
      } catch (err) {
        if (sessionIdRef.current !== currentSessionId) return;
        await stopAndCleanup();
        setCameraStatus('error');
        setTorchSupported(false);
        setTorchOn(false);
        setZoomRange(null);
        setCameraError(resolveCameraErrorMessage(err));
      }
    };

    void startCameraAndScanner();

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        void handleRequestClose();
      }
    };

    const handleVisibilityChange = () => {
      if (document.visibilityState === 'hidden') {
        void handleRequestClose();
      }
    };

    const handlePageHide = () => {
      sessionIdRef.current += 1;
      scanLockedRef.current = true;
      void stopAndCleanup();
    };

    window.addEventListener('keydown', handleKeyDown);
    document.addEventListener('visibilitychange', handleVisibilityChange);
    window.addEventListener('pagehide', handlePageHide);

    return () => {
      sessionIdRef.current += 1;
      scanLockedRef.current = true;
      window.removeEventListener('keydown', handleKeyDown);
      document.removeEventListener('visibilitychange', handleVisibilityChange);
      window.removeEventListener('pagehide', handlePageHide);
      void stopAndCleanup();
    };
  }, [
    isOpen,
    retryCounter,
    completeValidScan,
    handleRequestClose,
    stopAndCleanup,
  ]);

  if (!isOpen) return null;

  const handleToggleTorch = async () => {
    if (cameraStatus !== 'active' || !torchSupported || torchBusy || closingRef.current) {
      return;
    }

    setTorchBusy(true);
    const nextState = !torchOn;

    try {
      const track =
        videoTrackRef.current ??
        activeStreamRef.current?.getVideoTracks()[0] ??
        null;

      if (!track || track.readyState === 'ended') {
        setTorchOn(false);
        setTorchSupported(false);
        return;
      }

      const applied = await setTrackTorch(track, nextState, null);
      if (applied) {
        setTorchOn(nextState);
      } else {
        setTorchOn(false);
        setTorchSupported(false);
      }
    } finally {
      setTorchBusy(false);
    }
  };

  const handleToggleZoom = async () => {
    if (cameraStatus !== 'active' || !zoomRange || !videoTrackRef.current) return;
    const nextZoom = zoomLevel >= 1.8 ? Math.max(zoomRange.min, 1) : Math.min(zoomRange.max, 2);
    try {
      await videoTrackRef.current.applyConstraints({
        advanced: [{ zoom: nextZoom } as unknown as MediaTrackConstraintSet],
      });
      setZoomLevel(nextZoom);
    } catch {
      // Ignore unsupported zoom transition
    }
  };

  const handleManualSubmit = (e: FormEvent) => {
    e.preventDefault();
    if (scanLockedRef.current || closingRef.current) return;

    const parsed = parseTataBarcode(manualCode, {
      requireDescription: requireDescriptionRef.current,
      language: languageRef.current,
    });

    if (!parsed.ok) {
      setScanError(parsed.error);
      return;
    }

    void completeValidScan(parsed);
  };

  const flashlightDisabled = cameraStatus !== 'active' || !torchSupported || torchBusy;

  return (
    <div
      className="rs-modal-backdrop fixed inset-0 z-50 flex items-end sm:items-center justify-center sm:p-4 bg-slate-950/60"
      role="dialog"
      aria-modal="true"
      aria-labelledby="barcode-scanner-title"
      onClick={(e) => {
        if (e.target === e.currentTarget) {
          void handleRequestClose();
        }
      }}
    >
      <div className="rs-modal-zoom rs-surface w-full sm:max-w-lg rounded-t-xl sm:rounded-xl overflow-hidden max-h-[94vh] flex flex-col">
        <div className="sm:hidden pt-3 pb-1 flex justify-center">
          <div className="w-10 h-1 rounded-full bg-slate-300 dark:bg-slate-700" />
        </div>

        {/* Top Bar with Back/Close + Title + Flashlight Control */}
        <div className="px-4 py-3.5 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between gap-2">
          <div className="flex items-center gap-2 min-w-0">
            <button
              type="button"
              onClick={() => void handleRequestClose()}
              aria-label={t('barcodeBack')}
              className="min-h-[38px] px-2.5 rounded-lg inline-flex items-center gap-1 text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 shrink-0"
            >
              <ArrowLeft className="w-4 h-4" />
              <span className="hidden sm:inline">{t('barcodeBack')}</span>
            </button>
            <div className="flex items-center gap-2 min-w-0">
              <Camera
                className="w-4 h-4 text-blue-700 dark:text-blue-400 shrink-0"
                aria-hidden="true"
              />
              <h2
                id="barcode-scanner-title"
                className="text-sm sm:text-base font-semibold text-slate-900 dark:text-slate-100 truncate"
              >
                {t('barcodeScannerTitle')}
              </h2>
            </div>
          </div>

          <div className="flex items-center gap-1.5 shrink-0">
            <button
              type="button"
              disabled={flashlightDisabled}
              onClick={() => void handleToggleTorch()}
              aria-pressed={torchOn}
              title={
                torchSupported
                  ? torchOn
                    ? t('barcodeFlashlightOn')
                    : t('barcodeFlashlightOff')
                  : t('barcodeFlashlightUnavailable')
              }
              className={`min-h-[38px] px-3 py-1.5 rounded-lg text-xs font-semibold inline-flex items-center gap-1.5 transition-colors ${
                flashlightDisabled
                  ? 'bg-slate-100 dark:bg-slate-800 text-slate-400 dark:text-slate-500 border border-slate-200 dark:border-slate-700 cursor-not-allowed'
                  : torchOn
                    ? 'bg-amber-400 hover:bg-amber-300 text-slate-950 border border-amber-500'
                    : 'bg-slate-900 hover:bg-slate-800 dark:bg-slate-800 dark:hover:bg-slate-700 text-white border border-slate-700'
              }`}
            >
              {torchOn ? (
                <Flashlight className="w-4 h-4 shrink-0" aria-hidden="true" />
              ) : (
                <FlashlightOff className="w-4 h-4 shrink-0" aria-hidden="true" />
              )}
              <span>
                {!torchSupported && cameraStatus === 'active'
                  ? t('barcodeFlashlightUnavailable')
                  : torchOn
                    ? t('barcodeFlashlightOn')
                    : t('barcodeFlashlightOff')}
              </span>
            </button>

            <button
              type="button"
              onClick={() => void handleRequestClose()}
              aria-label={t('close')}
              className="min-h-[38px] min-w-[38px] rounded-lg flex items-center justify-center text-slate-500 hover:text-slate-900 hover:bg-slate-100 dark:text-slate-400 dark:hover:text-slate-100 dark:hover:bg-slate-800"
            >
              <X className="w-5 h-5" />
            </button>
          </div>
        </div>

        <div className="p-4 sm:p-5 space-y-4 overflow-y-auto pb-safe">
          <p className="text-xs text-slate-600 dark:text-slate-400">
            {t('barcodeScannerHint')}
          </p>

          {/* Invalid Barcode Inline Error Banner (does not overwrite existing inputs) */}
          {scanError && (
            <div
              role="alert"
              className="p-3 rounded-lg bg-red-50 dark:bg-red-950/50 border border-red-200 dark:border-red-900 text-xs text-red-700 dark:text-red-300 flex items-start gap-2"
            >
              <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" aria-hidden="true" />
              <div className="flex-1 min-w-0">
                <p className="font-medium">{scanError}</p>
              </div>
              <button
                type="button"
                onClick={() => setScanError(null)}
                aria-label={t('close')}
                className="text-red-500 hover:text-red-700 p-0.5"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </div>
          )}

          {/* Full-Frame HD Camera Viewfinder */}
          <div
            ref={containerRef}
            className="relative rounded-xl overflow-hidden bg-slate-950 border border-slate-200 dark:border-slate-800 h-[300px] sm:h-[320px] flex items-center justify-center"
          >
            <video
              ref={videoRef}
              muted
              playsInline
              autoPlay
              className={`w-full h-full object-cover ${cameraStatus === 'error' ? 'hidden' : 'block'}`}
            />

            {/* Starting state */}
            {cameraStatus === 'starting' && (
              <div className="absolute inset-0 z-10 flex flex-col items-center justify-center gap-2 bg-slate-950/90 text-slate-200 text-xs">
                <Camera className="w-6 h-6 animate-pulse text-blue-400" />
                <span>{t('barcodeStartingCamera')}</span>
              </div>
            )}

            {/* Clear scanning guide overlay (visual guide only — full frame is decoded for instant pickup) */}
            {cameraStatus === 'active' && (
              <>
                <div
                  aria-hidden="true"
                  className="pointer-events-none absolute inset-0 z-10 flex flex-col items-center justify-center p-6"
                >
                  <div className="relative w-full max-w-[300px] h-[160px]">
                    <span className="absolute top-0 left-0 w-7 h-7 border-t-4 border-l-4 border-blue-400 rounded-tl-md" />
                    <span className="absolute top-0 right-0 w-7 h-7 border-t-4 border-r-4 border-blue-400 rounded-tr-md" />
                    <span className="absolute bottom-0 left-0 w-7 h-7 border-b-4 border-l-4 border-blue-400 rounded-bl-md" />
                    <span className="absolute bottom-0 right-0 w-7 h-7 border-b-4 border-r-4 border-blue-400 rounded-br-md" />
                    <span className="absolute left-3 right-3 top-1/2 -translate-y-1/2 h-0.5 bg-blue-400/85 shadow-[0_0_8px_rgba(96,165,250,0.9)]" />
                  </div>
                  <span className="mt-3 px-2.5 py-1 rounded bg-slate-950/75 text-[11px] font-medium text-slate-100">
                    {pendingHint ?? t('barcodeScanFrameHint')}
                  </span>
                </div>

                {/* Hardware Zoom toggle (only shown when rear lens supports optical/digital zoom) */}
                {zoomRange && (
                  <button
                    type="button"
                    onClick={() => void handleToggleZoom()}
                    className="absolute bottom-3 right-3 z-20 min-h-[34px] px-2.5 py-1 rounded-lg bg-slate-950/80 hover:bg-slate-900 text-white border border-slate-700 text-xs font-mono font-semibold inline-flex items-center gap-1"
                    title={t('barcodeZoomTooltip')}
                  >
                    <ZoomIn className="w-3.5 h-3.5" aria-hidden="true" />
                    <span>{zoomLevel >= 1.8 ? '2x' : '1x'}</span>
                  </button>
                )}
              </>
            )}

            {/* Camera error state with Retry */}
            {cameraStatus === 'error' && (
              <div className="p-6 text-center space-y-3 max-w-sm">
                <AlertCircle className="w-7 h-7 text-amber-400 mx-auto" aria-hidden="true" />
                <p className="text-xs text-slate-200 leading-relaxed">
                  {cameraError ?? t('barcodeCameraError')}
                </p>
                <button
                  type="button"
                  onClick={() => setRetryCounter((c) => c + 1)}
                  className="min-h-[38px] px-4 py-1.5 rounded-lg bg-blue-600 hover:bg-blue-500 text-white text-xs font-medium inline-flex items-center gap-1.5"
                >
                  <RefreshCw className="w-3.5 h-3.5" aria-hidden="true" />
                  <span>{t('barcodeRetryCamera')}</span>
                </button>
              </div>
            )}
          </div>

          {/* Manual / Handheld USB Barcode Scanner Input */}
          <form onSubmit={handleManualSubmit} className="flex items-center gap-2">
            <div className="relative flex-1">
              <Search
                className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none"
                aria-hidden="true"
              />
              <input
                type="text"
                value={manualCode}
                onChange={(e) => {
                  setManualCode(e.target.value);
                  if (scanError) setScanError(null);
                }}
                placeholder={t('barcodeManualPlaceholder')}
                className="w-full min-h-[42px] pl-9 pr-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-sm font-mono text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-blue-700/20 focus:border-blue-700"
              />
            </div>
            <button
              type="submit"
              className="min-h-[42px] px-4 py-2 rounded-lg bg-blue-700 hover:bg-blue-800 dark:bg-blue-600 text-white text-sm font-medium whitespace-nowrap shrink-0"
            >
              {t('barcodeApplyCode')}
            </button>
          </form>
        </div>
      </div>
    </div>
  );
}
