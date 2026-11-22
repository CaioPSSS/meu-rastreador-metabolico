'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { X, Camera, RefreshCw, AlertCircle, Search, Sparkles } from 'lucide-react';
import { CatalogFoodItem } from '@/lib/foodCatalog/search';
import ModalPortal from '../ModalPortal';

interface BarcodeScannerModalProps {
  isOpen: boolean;
  onClose: () => void;
  onFoodFound: (food: CatalogFoodItem) => void;
  onOpenOcr: () => void;
}

interface DetectedBarcode {
  rawValue?: string;
}

interface BarcodeDetectorInstance {
  detect: (source: HTMLVideoElement) => Promise<DetectedBarcode[]>;
}

interface BrowserWithExtensions extends Window {
  webkitAudioContext?: typeof AudioContext;
  BarcodeDetector?: new (options: { formats: string[] }) => BarcodeDetectorInstance;
}

export default function BarcodeScannerModal({
  isOpen,
  onClose,
  onFoodFound,
  onOpenOcr,
}: BarcodeScannerModalProps) {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const isScanningRef = useRef(false);
  const loopTimeoutRef = useRef<number | null>(null);
  const rafIdRef = useRef<number | null>(null);
  const mountedRef = useRef(true);
  const restartDetectRef = useRef<(() => void) | null>(null);

  const [hasCamera, setHasCamera] = useState<boolean | null>(null);
  const [detectorSupported, setDetectorSupported] = useState<boolean>(true);
  const [cameraError, setCameraError] = useState<string | null>(null);
  const [facingMode, setFacingMode] = useState<'environment' | 'user'>('environment');
  const [searching, setSearching] = useState(false);
  const [manualBarcode, setManualBarcode] = useState('');
  const [searchError, setSearchError] = useState<string | null>(null);

  const clearScheduledDetection = useCallback(() => {
    if (loopTimeoutRef.current !== null) {
      window.clearTimeout(loopTimeoutRef.current);
      loopTimeoutRef.current = null;
    }
    if (rafIdRef.current !== null) {
      window.cancelAnimationFrame(rafIdRef.current);
      rafIdRef.current = null;
    }
  }, []);

  const stopCamera = useCallback(() => {
    isScanningRef.current = false;
    clearScheduledDetection();
    if (streamRef.current) {
      streamRef.current.getTracks().forEach((track) => track.stop());
      streamRef.current = null;
    }
    if (videoRef.current) {
      videoRef.current.srcObject = null;
    }
  }, [clearScheduledDetection]);

  const playBeep = useCallback(() => {
    try {
      const win = window as unknown as BrowserWithExtensions;
      const AudioCtx = window.AudioContext || win.webkitAudioContext;
      if (!AudioCtx) return;
      const audioCtx = new AudioCtx();
      const osc = audioCtx.createOscillator();
      const gain = audioCtx.createGain();
      osc.connect(gain);
      gain.connect(audioCtx.destination);
      osc.frequency.value = 880;
      gain.gain.value = 0.1;
      osc.onended = () => {
        void audioCtx.close().catch(() => {});
      };
      osc.start();
      osc.stop(audioCtx.currentTime + 0.12);
      if (navigator.vibrate) {
        navigator.vibrate(100);
      }
    } catch {
      // Áudio não essencial
    }
  }, []);

  const handleBarcodeLookup = useCallback(
    async (code: string) => {
      const cleanCode = code.trim().replace(/\D/g, '');
      if (!cleanCode) return;

      setSearching(true);
      setSearchError(null);

      try {
        const res = await fetch(`/api/foods/barcode/${cleanCode}`);
        const data = await res.json();

        if (!res.ok || !data.food) {
          setSearchError(
            `Produto com código ${cleanCode} não encontrado. Você pode tirar foto da tabela ou cadastrá-lo manualmente.`,
          );
          // Reinicia o loop de detecção após falha de busca (corrige congelamento permanente — AUD-P1-25)
          if (mountedRef.current && streamRef.current) {
            window.setTimeout(() => {
              restartDetectRef.current?.();
            }, 900);
          }
          return;
        }

        stopCamera();
        onFoodFound(data.food);
      } catch {
        setSearchError('Erro ao consultar banco de alimentos.');
        if (mountedRef.current && streamRef.current) {
          window.setTimeout(() => {
            restartDetectRef.current?.();
          }, 900);
        }
      } finally {
        if (mountedRef.current) {
          setSearching(false);
        }
      }
    },
    [onFoodFound, stopCamera],
  );

  const startBarcodeDetection = useCallback(() => {
    const win = window as unknown as BrowserWithExtensions;
    if (!win.BarcodeDetector) {
      setDetectorSupported(false);
      return;
    }

    setDetectorSupported(true);
    clearScheduledDetection();
    isScanningRef.current = true;

    const barcodeDetector = new win.BarcodeDetector({
      formats: ['ean_13', 'ean_8', 'upc_a', 'upc_e', 'qr_code', 'code_128'],
    });

    const detectLoop = async () => {
      if (!isScanningRef.current || !videoRef.current || !mountedRef.current) {
        return;
      }

      if (videoRef.current.readyState >= 2) {
        try {
          const barcodes = await barcodeDetector.detect(videoRef.current);
          if (barcodes.length > 0 && barcodes[0].rawValue) {
            const rawValue = barcodes[0].rawValue;
            isScanningRef.current = false;
            clearScheduledDetection();
            playBeep();
            void handleBarcodeLookup(rawValue);
            return;
          }
        } catch {
          // Frame skip
        }
      }

      if (isScanningRef.current && mountedRef.current) {
        loopTimeoutRef.current = window.setTimeout(() => {
          rafIdRef.current = window.requestAnimationFrame(detectLoop);
        }, 150);
      }
    };

    rafIdRef.current = window.requestAnimationFrame(detectLoop);
  }, [clearScheduledDetection, handleBarcodeLookup, playBeep]);

  useEffect(() => {
    restartDetectRef.current = startBarcodeDetection;
  }, [startBarcodeDetection]);

  const startCamera = useCallback(async () => {
    stopCamera();
    setCameraError(null);

    const win = window as unknown as BrowserWithExtensions;
    setDetectorSupported(Boolean(win.BarcodeDetector));

    try {
      if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
        throw new Error('Acesso à câmera não suportado neste navegador.');
      }

      const stream = await navigator.mediaDevices.getUserMedia({
        video: {
          facingMode: { ideal: facingMode },
          width: { ideal: 1280 },
          height: { ideal: 720 },
        },
        audio: false,
      });

      // Se o modal foi fechado enquanto getUserMedia resolvia, encerra stream imediatamente (evita leak — AUD-P1-25)
      if (!mountedRef.current) {
        stream.getTracks().forEach((track) => track.stop());
        return;
      }

      streamRef.current = stream;
      if (videoRef.current) {
        videoRef.current.srcObject = stream;
        videoRef.current.play().catch(() => {});
      }

      setHasCamera(true);
      startBarcodeDetection();
    } catch (err: unknown) {
      console.warn('[BarcodeScanner] Erro na câmera:', err);
      if (!mountedRef.current) return;
      setHasCamera(false);
      const isDenied = err instanceof DOMException && err.name === 'NotAllowedError';
      setCameraError(
        isDenied
          ? 'Permissão de câmera negada. Permita o acesso nas configurações do navegador ou digite o código de barras abaixo.'
          : 'Não foi possível acessar a câmera do dispositivo.',
      );
    }
  }, [facingMode, startBarcodeDetection, stopCamera]);

  useEffect(() => {
    mountedRef.current = true;
    if (!isOpen) {
      stopCamera();
      return () => {
        mountedRef.current = false;
      };
    }

    const timer = window.setTimeout(() => {
      void startCamera();
    }, 0);

    return () => {
      mountedRef.current = false;
      window.clearTimeout(timer);
      stopCamera();
    };
  }, [isOpen, startCamera, stopCamera]);

  const toggleCamera = () => {
    setFacingMode((prev) => (prev === 'environment' ? 'user' : 'environment'));
  };

  if (!isOpen) return null;

  return (
    <ModalPortal isOpen={isOpen} onClose={onClose} ariaLabel="Escanear Código de Barras">
      <div
        className="fixed inset-0 z-50 overflow-y-auto flex items-center justify-center bg-slate-950/90 p-4 backdrop-blur-md"
        onClick={(e) => {
          if (e.target === e.currentTarget) onClose();
        }}
      >
        <div className="w-full max-w-lg bg-slate-900 border border-slate-700/80 rounded-3xl p-5 shadow-2xl space-y-4 my-auto">
          {/* Header */}
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2 text-cyan-400">
              <Camera className="h-5 w-5" />
              <h3 className="text-base font-bold text-white">Escanear Código de Barras</h3>
            </div>
            <button
              type="button"
              onClick={onClose}
              aria-label="Fechar scanner"
              className="p-1 text-slate-400 hover:text-white rounded-lg hover:bg-slate-800 transition"
            >
              <X className="h-5 w-5" />
            </button>
          </div>

          {!detectorSupported && (
            <div className="p-3 bg-indigo-500/10 border border-indigo-500/30 rounded-xl text-indigo-200 text-xs space-y-1.5">
              <p>
                Seu navegador (ex.: iOS Safari ou Firefox) não suporta leitura automática de código de barras via câmera. Digite os números abaixo ou use o OCR da tabela nutricional.
              </p>
              <button
                type="button"
                onClick={() => {
                  stopCamera();
                  onClose();
                  onOpenOcr();
                }}
                className="inline-flex items-center gap-1.5 text-xs font-bold text-cyan-300 hover:underline"
              >
                <Sparkles className="h-3.5 w-3.5" /> Abrir Foto do Rótulo (IA)
              </button>
            </div>
          )}

          {/* Viewfinder da Câmera */}
          <div className="relative w-full aspect-[4/3] bg-black rounded-2xl overflow-hidden border border-slate-800 flex items-center justify-center">
            {hasCamera !== false ? (
              <>
                <video
                  ref={videoRef}
                  autoPlay
                  playsInline
                  muted
                  className="w-full h-full object-cover"
                />

                {/* Mira visual animada */}
                <div className="absolute inset-0 flex items-center justify-center pointer-events-none p-6">
                  <div className="relative w-64 h-36 border-2 border-cyan-400/70 rounded-xl shadow-[0_0_20px_rgba(6,182,212,0.3)]">
                    <div className="absolute top-1/2 left-2 right-2 h-0.5 bg-rose-500 shadow-[0_0_8px_rgba(244,63,94,0.8)] animate-pulse" />
                    <div className="absolute -top-1 -left-1 w-4 h-4 border-t-2 border-l-2 border-cyan-300" />
                    <div className="absolute -top-1 -right-1 w-4 h-4 border-t-2 border-r-2 border-cyan-300" />
                    <div className="absolute -bottom-1 -left-1 w-4 h-4 border-b-2 border-l-2 border-cyan-300" />
                    <div className="absolute -bottom-1 -right-1 w-4 h-4 border-b-2 border-r-2 border-cyan-300" />
                  </div>
                </div>

                {/* Botão de trocar câmera */}
                <button
                  type="button"
                  onClick={toggleCamera}
                  aria-label="Trocar câmera"
                  className="absolute top-3 right-3 p-2 rounded-full bg-slate-900/70 text-white backdrop-blur-sm border border-slate-700 hover:bg-slate-800 transition"
                  title="Trocar câmera"
                >
                  <RefreshCw className="h-4 w-4" />
                </button>

                {searching && (
                  <div className="absolute inset-0 bg-slate-950/80 backdrop-blur-sm flex flex-col items-center justify-center gap-2 text-cyan-300">
                    <div className="w-8 h-8 border-2 border-cyan-400 border-t-transparent rounded-full animate-spin" />
                    <span className="text-xs font-semibold">Identificando alimento...</span>
                  </div>
                )}
              </>
            ) : (
              <div className="p-6 text-center space-y-3">
                <AlertCircle className="h-10 w-10 text-amber-400 mx-auto" />
                <p className="text-xs text-slate-300">{cameraError}</p>
              </div>
            )}
          </div>

          {searchError && (
            <div className="p-3 bg-amber-500/10 border border-amber-500/25 rounded-xl text-amber-300 text-xs space-y-2">
              <p>{searchError}</p>
              <button
                type="button"
                onClick={() => {
                  stopCamera();
                  onClose();
                  onOpenOcr();
                }}
                className="flex items-center gap-1.5 text-xs font-bold text-cyan-300 hover:underline"
              >
                <Sparkles className="h-3.5 w-3.5" /> Tirar foto da tabela nutricional em vez disso
              </button>
            </div>
          )}

          {/* Busca Manual por Código */}
          <div className="space-y-2 pt-1 border-t border-slate-800/80">
            <label
              htmlFor="manual-barcode-input"
              className="block text-xs uppercase text-slate-400 font-semibold tracking-wider"
            >
              Ou digite os números do código de barras
            </label>
            <div className="flex gap-2">
              <input
                id="manual-barcode-input"
                type="text"
                inputMode="numeric"
                placeholder="Ex: 7891000100103"
                className="flex-1 bg-[#080d1a] border border-slate-700/70 rounded-xl px-3 py-2 text-white placeholder-slate-500 text-sm focus:outline-none focus:border-cyan-500/60"
                value={manualBarcode}
                onChange={(e) => setManualBarcode(e.target.value)}
                onKeyDown={(e) => e.key === 'Enter' && void handleBarcodeLookup(manualBarcode)}
              />
              <button
                type="button"
                disabled={!manualBarcode || searching}
                onClick={() => void handleBarcodeLookup(manualBarcode)}
                className="px-4 py-2 bg-cyan-600 hover:bg-cyan-500 text-white font-semibold rounded-xl text-xs transition disabled:opacity-50 flex items-center gap-1"
              >
                <Search className="h-3.5 w-3.5" /> Buscar
              </button>
            </div>
          </div>
        </div>
      </div>
    </ModalPortal>
  );
}
