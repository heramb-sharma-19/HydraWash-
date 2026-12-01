import { useCallback, useEffect, useRef, useState } from 'react';
import jsQR from 'jsqr';
import { Camera, QrCode, RefreshCw, X, AlertCircle, CheckCircle2 } from 'lucide-react';

export default function QrScannerPanel({
  onDetected,
  onResetScan,
  onClose,
  scanningBusy = false,
  scanResult = null,
  scanError = null,
  autoStart = true,
}) {
  const videoRef = useRef(null);
  const canvasRef = useRef(null);
  const streamRef = useRef(null);
  const rafRef = useRef(null);
  const detectedLockRef = useRef(false);
  const barcodeDetectorRef = useRef(null);
  const onDetectedRef = useRef(onDetected);
  const onResetScanRef = useRef(onResetScan);
  const busyRef = useRef(scanningBusy);

  onDetectedRef.current = onDetected;
  onResetScanRef.current = onResetScan;
  busyRef.current = scanningBusy;

  const [cameraActive, setCameraActive] = useState(false);
  const [cameraStarting, setCameraStarting] = useState(false);
  const [cameraError, setCameraError] = useState(null);
  const [manualCode, setManualCode] = useState('');
  const [localError, setLocalError] = useState(null);

  const stopCamera = useCallback(() => {
    if (rafRef.current) {
      cancelAnimationFrame(rafRef.current);
      rafRef.current = null;
    }
    if (streamRef.current) {
      for (const track of streamRef.current.getTracks()) {
        try {
          track.stop();
        } catch {
          // ignore cleanup error
        }
      }
      streamRef.current = null;
    }
    if (videoRef.current) {
      videoRef.current.srcObject = null;
    }
    setCameraActive(false);
    setCameraStarting(false);
  }, []);

  const handleDecodedPayload = useCallback(
    (payload) => {
      if (!payload || detectedLockRef.current || busyRef.current) return;
      detectedLockRef.current = true;
      stopCamera();
      onDetectedRef.current?.(payload);
    },
    [stopCamera]
  );

  const startScanLoop = useCallback(() => {
    if (rafRef.current) {
      cancelAnimationFrame(rafRef.current);
      rafRef.current = null;
    }

    if (!barcodeDetectorRef.current && typeof window !== 'undefined' && 'BarcodeDetector' in window) {
      try {
        barcodeDetectorRef.current = new window.BarcodeDetector({ formats: ['qr_code'] });
      } catch {
        barcodeDetectorRef.current = null;
      }
    }

    let detectorPending = false;

    const tick = () => {
      const video = videoRef.current;
      const canvas = canvasRef.current;
      if (!video || !canvas || !streamRef.current || detectedLockRef.current) return;

      if (video.readyState >= video.HAVE_CURRENT_DATA && video.videoWidth > 0 && video.videoHeight > 0) {
        if (barcodeDetectorRef.current && !detectorPending) {
          detectorPending = true;
          barcodeDetectorRef.current
            .detect(video)
            .then((codes) => {
              detectorPending = false;
              const match = Array.isArray(codes) ? codes.find((c) => c?.rawValue) : null;
              if (match?.rawValue) {
                handleDecodedPayload(match.rawValue);
              }
            })
            .catch(() => {
              detectorPending = false;
            });
        }

        const scale = Math.min(1, 640 / video.videoWidth);
        const targetW = Math.max(1, Math.round(video.videoWidth * scale));
        const targetH = Math.max(1, Math.round(video.videoHeight * scale));
        if (canvas.width !== targetW) canvas.width = targetW;
        if (canvas.height !== targetH) canvas.height = targetH;

        const ctx = canvas.getContext('2d', { willReadFrequently: true });
        if (ctx) {
          ctx.drawImage(video, 0, 0, targetW, targetH);
          const imageData = ctx.getImageData(0, 0, targetW, targetH);
          const decoded = jsQR(imageData.data, imageData.width, imageData.height, {
            inversionAttempts: 'attemptBoth',
          });
          if (decoded?.data) {
            handleDecodedPayload(decoded.data);
            return;
          }
        }
      }

      rafRef.current = requestAnimationFrame(tick);
    };

    rafRef.current = requestAnimationFrame(tick);
  }, [handleDecodedPayload]);

  const startCamera = useCallback(async () => {
    stopCamera();
    detectedLockRef.current = false;
    setCameraError(null);
    setLocalError(null);
    onResetScanRef.current?.();

    if (typeof navigator === 'undefined' || !navigator.mediaDevices?.getUserMedia) {
      setCameraError('Live camera access requires HTTPS or localhost permission. Enter the 6-digit Order Code below.');
      return;
    }

    setCameraStarting(true);
    try {
      let stream;
      try {
        stream = await navigator.mediaDevices.getUserMedia({
          video: { facingMode: { ideal: 'environment' }, width: { ideal: 1280 }, height: { ideal: 720 } },
          audio: false,
        });
      } catch {
        stream = await navigator.mediaDevices.getUserMedia({
          video: true,
          audio: false,
        });
      }

      streamRef.current = stream;
      setCameraActive(true);
      setCameraStarting(false);
    } catch (err) {
      stopCamera();
      const msg =
        err?.name === 'NotAllowedError'
          ? 'Camera permission was denied. Allow camera access in browser settings or enter the Order Code below.'
          : err?.name === 'NotFoundError'
            ? 'No camera found on this device. Enter the QR payload or 6-digit Order Code below.'
            : err?.message || 'Unable to start camera scanner. Enter the Order Code below.';
      setCameraError(msg);
    }
  }, [stopCamera]);

  useEffect(() => {
    if (!cameraActive || !streamRef.current || !videoRef.current) return;
    const video = videoRef.current;
    video.setAttribute('playsinline', 'true');
    video.muted = true;
    video.srcObject = streamRef.current;
    video.play().catch(() => {});
    startScanLoop();
  }, [cameraActive, startScanLoop]);

  useEffect(() => {
    if (autoStart) {
      startCamera();
    }
    return () => {
      stopCamera();
    };
  }, [autoStart, startCamera, stopCamera]);

  useEffect(() => {
    if (scanError) {
      detectedLockRef.current = false;
    }
  }, [scanError]);

  const handleManualSubmit = (e) => {
    e.preventDefault();
    const cleaned = manualCode.trim();
    if (!cleaned) {
      setLocalError('Enter a QR payload or 6-digit Order Code.');
      return;
    }
    setLocalError(null);
    stopCamera();
    onDetectedRef.current?.(cleaned);
  };

  const activeError = scanError || localError || cameraError;

  return (
    <div className="p-5 sm:p-6 rounded-3xl bg-[#09090B] border border-[#FF7A1A]/45 shadow-[0_25px_80px_rgba(0,0,0,0.95)] space-y-4 w-full">
      <div className="flex items-start justify-between gap-3 border-b border-[#F4F1EA]/10 pb-3">
        <div className="flex items-center gap-2.5 min-w-0">
          <div className="w-9 h-9 rounded-xl bg-[#FF7A1A]/15 border border-[#FF7A1A]/35 flex items-center justify-center text-[#FF7A1A] flex-shrink-0">
            <QrCode className="w-5 h-5" />
          </div>
          <div className="min-w-0">
            <h3 className="text-base sm:text-lg font-display font-extrabold text-[#F4F1EA]">
              Scan Customer QR Code
            </h3>
            <p className="text-[11px] font-mono text-[#A89F91]">
              Point the camera at the customer QR to mark Delivered.
            </p>
          </div>
        </div>
        <button
          type="button"
          onClick={() => {
            stopCamera();
            onClose?.();
          }}
          className="p-2 rounded-full border border-[#F4F1EA]/15 text-[#DCD2C4]/70 hover:text-[#F4F1EA] hover:bg-[#F4F1EA]/10 transition cursor-pointer flex-shrink-0"
          aria-label="Close QR scanner"
        >
          <X className="w-4 h-4" />
        </button>
      </div>

      {activeError && (
        <div className="px-3.5 py-2.5 rounded-xl bg-red-500/10 border border-red-500/30 text-red-400 text-xs flex items-center gap-2">
          <AlertCircle className="w-4 h-4 flex-shrink-0" />
          <span>{activeError}</span>
        </div>
      )}

      {scanResult && (
        <div className="p-3.5 rounded-xl bg-[#22C55E]/10 border border-[#22C55E]/40 text-xs space-y-2">
          <div className="flex items-center gap-2 text-[#22C55E] font-bold">
            <CheckCircle2 className="w-4 h-4 flex-shrink-0" />
            <span>{scanResult.message}</span>
          </div>
          <p className="font-mono text-[#DCD2C4]">
            Order #{scanResult.order_code} · Reg ID #{scanResult.registered_id} · {scanResult.bag_id} · Status:{' '}
            <strong className="text-[#22C55E]">{scanResult.status}</strong>
          </p>
        </div>
      )}

      {/* Always mount video element so srcObject attaches immediately when stream opens */}
      <div
        className={`relative rounded-2xl overflow-hidden border border-[#FF7A1A]/40 bg-black flex items-center justify-center ${
          cameraActive ? 'aspect-[4/3] sm:aspect-video max-h-72 w-full' : 'hidden'
        }`}
      >
        <video
          ref={videoRef}
          playsInline
          muted
          autoPlay
          className="w-full h-full object-cover"
        />
        <div className="pointer-events-none absolute inset-6 sm:inset-8 border-2 border-dashed border-[#FF7A1A]/80 rounded-2xl shadow-[0_0_24px_rgba(255,122,26,0.2)]" />
        <span className="pointer-events-none absolute bottom-2.5 px-3 py-1 rounded-full bg-black/75 border border-[#F4F1EA]/15 text-[10px] font-mono text-[#F4F1EA]">
          Align QR inside frame
        </span>
      </div>

      <canvas ref={canvasRef} className="hidden" />

      <div className="flex flex-wrap items-center gap-2.5">
        {!cameraActive ? (
          <button
            type="button"
            onClick={startCamera}
            disabled={scanningBusy || cameraStarting}
            className="flex-1 flex items-center justify-center gap-2 py-3 px-4 rounded-xl bg-[#FF7A1A] text-black text-xs font-display font-bold hover:bg-[#ff8c38] transition cursor-pointer disabled:opacity-50"
          >
            <Camera className="w-4 h-4" />
            <span>
              {cameraStarting
                ? 'Starting Camera...'
                : scanResult
                  ? 'Scan Another QR'
                  : 'Start Camera Scanner'}
            </span>
          </button>
        ) : (
          <>
            <button
              type="button"
              onClick={stopCamera}
              className="flex-1 flex items-center justify-center gap-2 py-2.5 px-4 rounded-xl border border-red-500/40 bg-red-500/10 text-red-300 text-xs font-mono font-bold hover:bg-red-500/20 transition cursor-pointer"
            >
              <X className="w-4 h-4" />
              <span>Stop Camera</span>
            </button>
            <button
              type="button"
              onClick={startCamera}
              className="flex items-center justify-center gap-1.5 py-2.5 px-4 rounded-xl border border-[#F4F1EA]/20 bg-[#F4F1EA]/5 text-[#DCD2C4] text-xs font-mono hover:border-[#FF7A1A]/60 hover:text-[#F4F1EA] transition cursor-pointer"
            >
              <RefreshCw className="w-3.5 h-3.5" />
              <span>Restart</span>
            </button>
          </>
        )}
      </div>

      <form onSubmit={handleManualSubmit} className="flex flex-col sm:flex-row gap-2 pt-3 border-t border-[#F4F1EA]/10">
        <input
          type="text"
          value={manualCode}
          onChange={(e) => setManualCode(e.target.value)}
          placeholder="Or enter Order Code / QR text (e.g. 123456)"
          className="flex-1 px-3.5 py-2.5 rounded-xl bg-black/70 border border-[#F4F1EA]/15 text-[#F4F1EA] text-xs font-mono placeholder-[#DCD2C4]/40 focus:outline-none focus:border-[#FF7A1A]"
        />
        <button
          type="submit"
          disabled={scanningBusy}
          className="px-4 py-2.5 rounded-xl bg-[#F4F1EA] text-black text-xs font-display font-bold hover:bg-[#FF7A1A] transition cursor-pointer disabled:opacity-50"
        >
          {scanningBusy ? 'Verifying...' : 'Verify & Deliver'}
        </button>
      </form>
    </div>
  );
}
