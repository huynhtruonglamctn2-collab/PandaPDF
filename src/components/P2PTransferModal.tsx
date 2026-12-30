import React, { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import jsQR from 'jsqr';
import {
  ArrowDownLeft,
  ArrowUpRight,
  BookOpen,
  Camera,
  Check,
  Copy,
  Download,
  FileText,
  FolderOpen,
  Link2,
  Loader2,
  NotebookPen,
  QrCode,
  RefreshCw,
  Send,
  Smartphone,
  Upload,
  Wifi,
  WifiOff,
  X,
} from 'lucide-react';
import { useBackHandler } from '../lib/appBackNav';
import {
  P2PConnectionState,
  P2PTransferItemMeta,
  P2PTransferProgress,
  PandaP2PSession,
  generateSixDigitCode,
  normalizeRoomCode,
} from '../lib/p2pTransfer';
import { getPdfPageCount, renderPdfPage } from '../lib/pdfEngine';
import { generateQrSvgPath } from '../lib/qrCode';
import {
  downloadBlob,
  formatBytes,
  getAllNotebooks,
  saveNotebook,
} from '../lib/storage';
import { NoteBook, SavedDocument } from '../types';

interface P2PTransferModalProps {
  open: boolean;
  onClose: () => void;
  documents: SavedDocument[];
  initialDocToSend?: SavedDocument | null;
  initialJoinCode?: string | null;
  onReceiveDocument: (doc: SavedDocument) => Promise<void>;
  onOpenDocument?: (doc: SavedDocument) => void;
  onNotify: (msg: string) => void;
}

interface TransferEntry extends P2PTransferProgress {
  savedDoc?: SavedDocument;
}

const LIVE_FALLBACK_URL = 'https://huynhtruonglamctn2-collab.github.io/PandaPDF/';

function buildShareUrlForCode(code: string): string {
  if (typeof window === 'undefined') return `${LIVE_FALLBACK_URL}?p2p=${code}`;
  const proto = window.location.protocol;
  if (proto === 'http:' || proto === 'https:') {
    const base = import.meta.env.BASE_URL || '/';
    return `${window.location.origin}${base}?p2p=${code}`;
  }
  // When opened via file:// standalone HTML, point QR to the official web app so any phone opens it seamlessly
  return `${LIVE_FALLBACK_URL}?p2p=${code}`;
}

function formatCodeSpaced(code: string): string {
  const clean = normalizeRoomCode(code);
  if (clean.length <= 3) return clean;
  return `${clean.slice(0, 3)} ${clean.slice(3)}`;
}

function formatSpeed(bps: number): string {
  if (!bps || bps < 1024) return '';
  if (bps < 1024 * 1024) return `${(bps / 1024).toFixed(0)} KB/s`;
  return `${(bps / (1024 * 1024)).toFixed(1)} MB/s`;
}

export const P2PTransferModal: React.FC<P2PTransferModalProps> = ({
  open,
  onClose,
  documents,
  initialDocToSend,
  initialJoinCode,
  onReceiveDocument,
  onOpenDocument,
  onNotify,
}) => {
  const [modeTab, setModeTab] = useState<'host' | 'guest'>('host');
  const [connState, setConnState] = useState<P2PConnectionState>('idle');
  const [connDetail, setConnDetail] = useState<string>('');
  const [roomCode, setRoomCode] = useState<string>('');
  const [joinInput, setJoinInput] = useState<string>('');
  const [transfers, setTransfers] = useState<TransferEntry[]>([]);
  const [sendSourceTab, setSendSourceTab] = useState<'library' | 'notes' | 'device'>('library');
  const [notebooks, setNotebooks] = useState<NoteBook[]>([]);
  const [copiedKey, setCopiedKey] = useState<'code' | 'link' | null>(null);

  // Universal in-app camera QR scanner (works on iOS Safari, Android Chrome & Desktop via jsQR + BarcodeDetector)
  const [qrScanOpen, setQrScanOpen] = useState(false);
  const [qrScanSupported, setQrScanSupported] = useState(true);
  const qrVideoRef = useRef<HTMLVideoElement | null>(null);
  const qrStreamRef = useRef<MediaStream | null>(null);
  const qrCanvasRef = useRef<HTMLCanvasElement | null>(null);

  const sessionRef = useRef<PandaP2PSession | null>(null);
  const queuedAutoDocRef = useRef<SavedDocument | null>(null);
  const fileInputId = useId();

  useBackHandler(open, onClose, 62);

  useEffect(() => {
    setQrScanSupported(
      typeof navigator !== 'undefined' && Boolean(navigator.mediaDevices?.getUserMedia)
    );
  }, []);

  const stopQrCamera = useCallback(() => {
    if (qrStreamRef.current) {
      qrStreamRef.current.getTracks().forEach((t) => t.stop());
      qrStreamRef.current = null;
    }
    setQrScanOpen(false);
  }, []);

  const closeCurrentSession = useCallback(() => {
    stopQrCamera();
    if (sessionRef.current) {
      sessionRef.current.close();
      sessionRef.current = null;
    }
  }, [stopQrCamera]);

  const handleIncomingComplete = useCallback(
    async (item: P2PTransferItemMeta, blob: Blob) => {
      if (item.kind === 'notebook') {
        try {
          const text = await blob.text();
          const parsed = JSON.parse(text) as NoteBook;
          if (parsed && parsed.id && Array.isArray(parsed.pages)) {
            const imported: NoteBook = {
              ...parsed,
              id: `nb_p2p_${Date.now()}_${Math.random().toString(36).slice(2, 5)}`,
              updatedAt: Date.now(),
            };
            await saveNotebook(imported);
            onNotify(`Đã nhận Sổ ghi chú "${imported.title}" và lưu vào tab Ghi chú!`);
          }
        } catch {
          onNotify('Đã nhận dữ liệu sổ ghi chú!');
        }
        return;
      }

      const isPdf =
        item.kind === 'pdf' ||
        item.mimeType === 'application/pdf' ||
        /\.pdf$/i.test(item.name);

      if (isPdf) {
        try {
          const pdfBlob =
            blob.type === 'application/pdf'
              ? blob
              : new Blob([blob], { type: 'application/pdf' });
          let pageCount = item.pageCount || 1;
          let thumb = '';
          try {
            pageCount = await getPdfPageCount(pdfBlob);
            const first = await renderPdfPage(pdfBlob, 1, 0.55);
            thumb = first.dataUrl;
          } catch {
            // Keep basic metadata if preview fails
          }
          const now = Date.now();
          const cleanName = item.name.replace(/\.pdf$/i, '') || `PDF-nhan-${now.toString().slice(-4)}`;
          const savedDoc: SavedDocument = {
            id: `doc_p2p_${now}_${Math.random().toString(36).slice(2, 5)}`,
            name: cleanName,
            category: 'Đã xử lý',
            pageCount,
            sizeBytes: pdfBlob.size,
            createdAt: now,
            updatedAt: now,
            thumbnailDataUrl: thumb,
            blob: pdfBlob,
          };
          await onReceiveDocument(savedDoc);
          setTransfers((prev) =>
            prev.map((t) => (t.item.id === item.id ? { ...t, savedDoc } : t))
          );
          onNotify(`Đã nhận "${cleanName}.pdf" và lưu thẳng vào Thư viện!`);
        } catch {
          onNotify(`Đã nhận tệp "${item.name}"!`);
        }
      } else {
        onNotify(`Đã nhận tệp "${item.name}" (${formatBytes(blob.size)})!`);
      }
    },
    [onReceiveDocument, onNotify]
  );

  const upsertTransfer = useCallback((prog: P2PTransferProgress) => {
    setTransfers((prev) => {
      const idx = prev.findIndex((t) => t.item.id === prog.item.id);
      if (idx === -1) return [prog, ...prev];
      const next = [...prev];
      next[idx] = { ...next[idx], ...prog };
      return next;
    });
  }, []);

  const startHostSession = useCallback(
    (autoDoc?: SavedDocument | null) => {
      closeCurrentSession();
      const code = generateSixDigitCode();
      setRoomCode(code);
      setModeTab('host');
      setTransfers([]);
      setConnState('creating');
      setConnDetail('Đang tạo mã QR & mã ghép nối 6 số...');
      queuedAutoDocRef.current = autoDoc ?? null;

      const session = new PandaP2PSession(code, 'host', {
        onStateChange: (state, detail) => {
          setConnState(state);
          if (detail) setConnDetail(detail);
          if (state === 'connected' && queuedAutoDocRef.current) {
            const docToSend = queuedAutoDocRef.current;
            queuedAutoDocRef.current = null;
            session
              .sendBlob(docToSend.blob, {
                kind: 'pdf',
                name: `${docToSend.name.replace(/\.pdf$/i, '')}.pdf`,
                mimeType: 'application/pdf',
                pageCount: docToSend.pageCount,
              })
              .catch(() => {});
          }
        },
        onTransferProgress: upsertTransfer,
        onReceiveComplete: handleIncomingComplete,
      });
      sessionRef.current = session;
      session.start();
    },
    [closeCurrentSession, handleIncomingComplete, upsertTransfer]
  );

  const startGuestSession = useCallback(
    (rawCode: string) => {
      const code = normalizeRoomCode(rawCode);
      if (code.length !== 6) {
        onNotify('Vui lòng nhập đủ 6 chữ số mã ghép nối.');
        return;
      }
      closeCurrentSession();
      setRoomCode(code);
      setJoinInput(code);
      setModeTab('guest');
      setTransfers([]);
      setConnState('connecting');
      setConnDetail(`Đang tìm thiết bị mang mã ${formatCodeSpaced(code)}...`);

      const session = new PandaP2PSession(code, 'guest', {
        onStateChange: (state, detail) => {
          setConnState(state);
          if (detail) setConnDetail(detail);
        },
        onTransferProgress: upsertTransfer,
        onReceiveComplete: handleIncomingComplete,
      });
      sessionRef.current = session;
      session.start();
    },
    [closeCurrentSession, handleIncomingComplete, onNotify, upsertTransfer]
  );

  // Hydrate notebooks list and bootstrap session whenever modal opens
  useEffect(() => {
    if (!open) {
      closeCurrentSession();
      setConnState('idle');
      setConnDetail('');
      return;
    }
    getAllNotebooks().then(setNotebooks).catch(() => {});

    if (initialJoinCode && normalizeRoomCode(initialJoinCode).length === 6) {
      startGuestSession(initialJoinCode);
    } else {
      startHostSession(initialDocToSend);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, initialJoinCode, initialDocToSend?.id]);

  // Universal camera QR scanner loop (jsQR on offscreen canvas + native BarcodeDetector acceleration)
  useEffect(() => {
    if (!qrScanOpen) return;
    let cancelled = false;
    let timerId = 0;

    const extractRoomCode = (raw: string): string | null => {
      if (!raw) return null;
      const matchParam = raw.match(/[?&]p2p=(\d{6})/);
      if (matchParam?.[1]) return matchParam[1];
      const matchDigits = raw.match(/\b(\d{6})\b/);
      return matchDigits?.[1] ?? null;
    };

    const runScanner = async () => {
      try {
        const stream = await navigator.mediaDevices.getUserMedia({
          video: {
            facingMode: { ideal: 'environment' },
            width: { ideal: 1280 },
            height: { ideal: 720 },
          },
          audio: false,
        });
        if (cancelled) {
          stream.getTracks().forEach((t) => t.stop());
          return;
        }
        qrStreamRef.current = stream;
        if (qrVideoRef.current) {
          qrVideoRef.current.srcObject = stream;
          await qrVideoRef.current.play().catch(() => {});
        }

        const BarcodeDetectorCtor = (
          window as unknown as {
            BarcodeDetector?: new (opts: { formats: string[] }) => {
              detect: (src: HTMLVideoElement) => Promise<{ rawValue?: string }[]>;
            };
          }
        ).BarcodeDetector;
        const nativeDetector = BarcodeDetectorCtor
          ? new BarcodeDetectorCtor({ formats: ['qr_code'] })
          : null;

        if (!qrCanvasRef.current) {
          qrCanvasRef.current = document.createElement('canvas');
        }

        const tick = async () => {
          if (cancelled || !qrVideoRef.current) return;
          const video = qrVideoRef.current;
          if (video.readyState >= 2 && video.videoWidth > 0 && video.videoHeight > 0) {
            let foundCode: string | null = null;

            // Fast path 1: Native hardware BarcodeDetector (Android Chrome / Edge)
            if (nativeDetector) {
              try {
                const hits = await nativeDetector.detect(video);
                for (const h of hits) {
                  foundCode = extractRoomCode(h.rawValue || '');
                  if (foundCode) break;
                }
              } catch {
                // Fall through to universal jsQR
              }
            }

            // Fast path 2: Universal jsQR canvas decoder (iOS Safari, iPad, Firefox, WebViews, Desktop)
            if (!foundCode && qrCanvasRef.current) {
              const scale = Math.min(1, 520 / Math.max(video.videoWidth, video.videoHeight));
              const cw = Math.max(120, Math.round(video.videoWidth * scale));
              const ch = Math.max(120, Math.round(video.videoHeight * scale));
              const c = qrCanvasRef.current;
              if (c.width !== cw || c.height !== ch) {
                c.width = cw;
                c.height = ch;
              }
              const ctx = c.getContext('2d', { willReadFrequently: true });
              if (ctx) {
                ctx.drawImage(video, 0, 0, cw, ch);
                const imgData = ctx.getImageData(0, 0, cw, ch);
                const decoded = jsQR(imgData.data, cw, ch, {
                  inversionAttempts: 'attemptBoth',
                });
                if (decoded?.data) {
                  foundCode = extractRoomCode(decoded.data);
                }
              }
            }

            if (foundCode) {
              try {
                navigator.vibrate?.(35);
              } catch {
                // ignore
              }
              stopQrCamera();
              onNotify(`Đã quét mã QR phòng ${formatCodeSpaced(foundCode)} — đang kết nối!`);
              startGuestSession(foundCode);
              return;
            }
          }
          timerId = window.setTimeout(tick, 140);
        };
        tick();
      } catch {
        stopQrCamera();
        onNotify('Không mở được camera (cần cấp quyền Camera) — bạn hãy nhập 6 số trực tiếp nhé.');
      }
    };

    runScanner();
    return () => {
      cancelled = true;
      window.clearTimeout(timerId);
      if (qrStreamRef.current) {
        qrStreamRef.current.getTracks().forEach((t) => t.stop());
        qrStreamRef.current = null;
      }
    };
  }, [qrScanOpen, onNotify, startGuestSession, stopQrCamera]);

  const shareUrl = useMemo(() => (roomCode ? buildShareUrlForCode(roomCode) : ''), [roomCode]);
  const qrSvg = useMemo(() => {
    if (!shareUrl) return null;
    try {
      return generateQrSvgPath(shareUrl);
    } catch {
      return null;
    }
  }, [shareUrl]);

  const handleSendLibraryDoc = async (doc: SavedDocument) => {
    if (!sessionRef.current?.isConnected()) {
      onNotify('Chưa kết nối với thiết bị kia.');
      return;
    }
    try {
      await sessionRef.current.sendBlob(doc.blob, {
        kind: 'pdf',
        name: `${doc.name.replace(/\.pdf$/i, '')}.pdf`,
        mimeType: 'application/pdf',
        pageCount: doc.pageCount,
      });
    } catch {
      onNotify('Không thể gửi tài liệu lúc này.');
    }
  };

  const handleSendNotebook = async (nb: NoteBook) => {
    if (!sessionRef.current?.isConnected()) {
      onNotify('Chưa kết nối với thiết bị kia.');
      return;
    }
    try {
      const jsonBlob = new Blob([JSON.stringify(nb)], { type: 'application/json' });
      await sessionRef.current.sendBlob(jsonBlob, {
        kind: 'notebook',
        name: `${nb.title || 'So-ghi-chu'}.pandanote.json`,
        mimeType: 'application/json',
        pageCount: nb.pages.length,
      });
    } catch {
      onNotify('Không thể gửi sổ ghi chú lúc này.');
    }
  };

  const handleSendDeviceFiles = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(e.target.files || []);
    e.target.value = '';
    if (files.length === 0 || !sessionRef.current?.isConnected()) return;
    for (const file of files) {
      const isPdf = file.type === 'application/pdf' || /\.pdf$/i.test(file.name);
      await sessionRef.current
        .sendBlob(file, {
          kind: isPdf ? 'pdf' : 'file',
          name: file.name,
          mimeType: file.type || (isPdf ? 'application/pdf' : 'application/octet-stream'),
        })
        .catch(() => {});
    }
  };

  const copyText = (value: string, key: 'code' | 'link', toastMsg: string) => {
    navigator.clipboard?.writeText(value).catch(() => {});
    setCopiedKey(key);
    onNotify(toastMsg);
    window.setTimeout(() => setCopiedKey(null), 1800);
  };

  if (!open) return null;

  const isConnected = connState === 'connected';

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Chuyển file nhanh P2P qua QR và mã 6 số"
      className="fixed inset-0 z-[65] flex items-end sm:items-center justify-center bg-black/60 backdrop-blur-xs p-0 sm:p-4 text-[#1C2420]"
      onClick={onClose}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="w-full sm:max-w-2xl rounded-t-3xl sm:rounded-3xl bg-[#F7F9F5] border border-[#E2EAE0] shadow-2xl max-h-[90dvh] flex flex-col overflow-hidden animate-sheet-up"
      >
        {/* Header */}
        <div className="bg-white border-b border-[#E2EAE0] px-4 sm:px-5 py-3.5 flex items-center justify-between gap-3 shrink-0">
          <div className="flex items-center gap-2.5 min-w-0">
            <div
              className={`w-10 h-10 rounded-2xl flex items-center justify-center shrink-0 ${
                isConnected ? 'bg-[#2F855A] text-white' : 'bg-[#E6F4EC] text-[#2F855A]'
              }`}
            >
              {isConnected ? <Wifi className="w-5 h-5" /> : <QrCode className="w-5 h-5" />}
            </div>
            <div className="min-w-0">
              <h3 className="text-sm sm:text-base font-extrabold text-[#1C2420] truncate">
                Chuyển file nhanh ĐT ↔ Máy tính (P2P)
              </h3>
              <p className="text-[11px] text-[#56655C] truncate">
                {isConnected
                  ? `Đã kết nối trực tiếp · Phòng ${formatCodeSpaced(roomCode)}`
                  : 'Truyền trực tiếp không cần tài khoản · Không lưu trên máy chủ'}
              </p>
            </div>
          </div>
          <button
            type="button"
            aria-label="Đóng cửa sổ chuyển file"
            onClick={onClose}
            className="w-9 h-9 rounded-xl bg-[#F7F9F5] border border-[#DCE5D9] text-[#56655C] hover:text-[#1C2420] flex items-center justify-center shrink-0"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto p-4 sm:p-5 space-y-4">
          {!isConnected ? (
            <>
              {/* Mode Switcher: Create QR / 6-Digit Code vs Join by Code / QR */}
              <div className="grid grid-cols-2 gap-1.5 p-1 bg-[#E6EDE4] rounded-2xl">
                <button
                  type="button"
                  onClick={() => {
                    if (modeTab !== 'host') startHostSession(initialDocToSend);
                  }}
                  className={`min-h-[42px] rounded-xl text-xs sm:text-sm font-extrabold inline-flex items-center justify-center gap-1.5 transition-all ${
                    modeTab === 'host'
                      ? 'bg-white text-[#1C2420] shadow-xs'
                      : 'text-[#56655C] hover:text-[#1C2420]'
                  }`}
                >
                  <QrCode className="w-4 h-4 text-[#2F855A]" />
                  <span>Tạo mã QR / 6 số</span>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    closeCurrentSession();
                    setModeTab('guest');
                    setConnState('idle');
                    setConnDetail('');
                  }}
                  className={`min-h-[42px] rounded-xl text-xs sm:text-sm font-extrabold inline-flex items-center justify-center gap-1.5 transition-all ${
                    modeTab === 'guest'
                      ? 'bg-white text-[#1C2420] shadow-xs'
                      : 'text-[#56655C] hover:text-[#1C2420]'
                  }`}
                >
                  <Smartphone className="w-4 h-4 text-[#2F855A]" />
                  <span>Nhập mã / Quét QR</span>
                </button>
              </div>

              {/* HOST PANEL: Crisp Offline QR + 6-Digit Code */}
              {modeTab === 'host' && (
                <div className="bg-white border border-[#E2EAE0] rounded-3xl p-5 flex flex-col items-center text-center space-y-4">
                  {initialDocToSend && (
                    <div className="w-full rounded-2xl bg-[#E6F4EC] border border-[#B7DEC5] px-3.5 py-2.5 text-xs font-bold text-[#1D5B3B] flex items-center justify-center gap-2">
                      <Send className="w-4 h-4 shrink-0" />
                      <span className="truncate">
                        Sẽ tự động gửi ngay: <strong>{initialDocToSend.name}.pdf</strong>
                      </span>
                    </div>
                  )}

                  {/* Offline SVG QR Code */}
                  <div className="p-3 rounded-3xl bg-white border-2 border-[#2F855A]/25 shadow-sm">
                    {qrSvg ? (
                      <svg
                        viewBox={`0 0 ${qrSvg.viewBoxSize} ${qrSvg.viewBoxSize}`}
                        className="w-44 h-44 sm:w-52 sm:h-52 block"
                        shapeRendering="crispEdges"
                        aria-label={`Mã QR kết nối phòng ${roomCode}`}
                      >
                        <rect width="100%" height="100%" fill="#FFFFFF" />
                        <path d={qrSvg.pathD} fill="#122119" />
                      </svg>
                    ) : (
                      <div className="w-44 h-44 flex items-center justify-center">
                        <Loader2 className="w-6 h-6 animate-spin text-[#2F855A]" />
                      </div>
                    )}
                  </div>

                  {/* Big Readable 6-Digit Pairing Code */}
                  <div className="space-y-1">
                    <span className="text-[11px] font-bold uppercase tracking-wider text-[#56655C]">
                      Hoặc nhập mã 6 số trên máy kia
                    </span>
                    <div className="font-mono text-3xl sm:text-4xl font-extrabold tracking-[0.18em] text-[#1C2420] tabular-nums select-all">
                      {formatCodeSpaced(roomCode)}
                    </div>
                  </div>

                  {/* Quick Copy & Refresh Actions */}
                  <div className="flex flex-wrap items-center justify-center gap-2">
                    <button
                      type="button"
                      onClick={() => copyText(roomCode, 'code', `Đã sao chép mã ${roomCode}!`)}
                      className="min-h-[38px] px-3.5 rounded-xl bg-[#EEF3EC] hover:bg-[#E2EAE0] text-xs font-bold text-[#1C2420] inline-flex items-center gap-1.5"
                    >
                      {copiedKey === 'code' ? (
                        <Check className="w-3.5 h-3.5 text-[#2F855A]" />
                      ) : (
                        <Copy className="w-3.5 h-3.5 text-[#2F855A]" />
                      )}
                      <span>Sao chép mã</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => copyText(shareUrl, 'link', 'Đã sao chép link kết nối nhanh!')}
                      className="min-h-[38px] px-3.5 rounded-xl bg-[#EEF3EC] hover:bg-[#E2EAE0] text-xs font-bold text-[#1C2420] inline-flex items-center gap-1.5"
                    >
                      {copiedKey === 'link' ? (
                        <Check className="w-3.5 h-3.5 text-[#2F855A]" />
                      ) : (
                        <Link2 className="w-3.5 h-3.5 text-[#2F855A]" />
                      )}
                      <span>Sao chép link</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => startHostSession(initialDocToSend)}
                      className="min-h-[38px] px-3.5 rounded-xl bg-[#FAFBF9] border border-[#DCE5D9] hover:bg-[#EEF3EC] text-xs font-bold text-[#56655C] inline-flex items-center gap-1.5"
                    >
                      <RefreshCw className="w-3.5 h-3.5" />
                      <span>Đổi mã mới</span>
                    </button>
                  </div>

                  {/* Live Status Pill */}
                  <div
                    className={`w-full rounded-2xl px-3.5 py-2.5 text-xs font-semibold flex items-center justify-center gap-2 ${
                      connState === 'error'
                        ? 'bg-red-50 text-red-700 border border-red-200'
                        : 'bg-[#F7F9F5] text-[#56655C] border border-[#E2EAE0]'
                    }`}
                  >
                    {connState === 'error' ? (
                      <WifiOff className="w-4 h-4 shrink-0" />
                    ) : (
                      <Loader2 className="w-4 h-4 animate-spin text-[#2F855A] shrink-0" />
                    )}
                    <span>
                      {connDetail ||
                        'Giơ Camera điện thoại quét mã QR trên, hoặc mở PandaPDF rồi nhập 6 số để kết nối.'}
                    </span>
                  </div>
                </div>
              )}

              {/* GUEST PANEL: Enter 6-Digit Code or Scan QR */}
              {modeTab === 'guest' && (
                <div className="bg-white border border-[#E2EAE0] rounded-3xl p-5 space-y-4">
                  <div className="text-center space-y-1">
                    <h4 className="text-sm font-extrabold text-[#1C2420]">
                      Nhập mã 6 số đang hiển thị trên máy kia
                    </h4>
                    <p className="text-xs text-[#56655C]">
                      Sau khi ghép nối, cả điện thoại và máy tính đều gửi nhận file 2 chiều không giới hạn.
                    </p>
                  </div>

                  <form
                    onSubmit={(e) => {
                      e.preventDefault();
                      startGuestSession(joinInput);
                    }}
                    className="space-y-3"
                  >
                    <input
                      type="text"
                      inputMode="numeric"
                      autoComplete="one-time-code"
                      value={formatCodeSpaced(joinInput)}
                      onChange={(e) => setJoinInput(normalizeRoomCode(e.target.value))}
                      placeholder="000 000"
                      maxLength={7}
                      className="w-full min-h-[60px] rounded-2xl bg-[#F7F9F5] border-2 border-[#DCE5D9] focus:border-[#2F855A] focus:bg-white text-center font-mono text-3xl font-extrabold tracking-[0.2em] text-[#1C2420] focus:outline-none"
                    />
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                      <button
                        type="submit"
                        disabled={normalizeRoomCode(joinInput).length !== 6 || connState === 'connecting'}
                        className="min-h-[46px] px-4 rounded-2xl bg-[#2F855A] hover:bg-[#246A47] disabled:opacity-45 text-white text-sm font-extrabold inline-flex items-center justify-center gap-2"
                      >
                        {connState === 'connecting' ? (
                          <Loader2 className="w-4 h-4 animate-spin" />
                        ) : (
                          <Wifi className="w-4 h-4" />
                        )}
                        <span>{connState === 'connecting' ? 'Đang ghép nối...' : 'Kết nối ngay'}</span>
                      </button>

                      {qrScanSupported && (
                        <button
                          type="button"
                          onClick={() => setQrScanOpen((v) => !v)}
                          className={`min-h-[46px] px-4 rounded-2xl text-sm font-extrabold inline-flex items-center justify-center gap-2 transition-colors ${
                            qrScanOpen
                              ? 'bg-[#1C2420] text-white'
                              : 'bg-[#E6F4EC] hover:bg-[#D5ECDF] text-[#246A47] border border-[#2F855A]/25'
                          }`}
                        >
                          <Camera className="w-4 h-4" />
                          <span>{qrScanOpen ? 'Đóng camera quét' : 'Mở camera quét QR'}</span>
                        </button>
                      )}
                    </div>
                  </form>

                  {qrScanOpen && (
                    <div className="relative rounded-2xl overflow-hidden bg-black aspect-[4/3] sm:aspect-video max-h-72 mx-auto">
                      <video
                        ref={qrVideoRef}
                        playsInline
                        autoPlay
                        muted
                        className="w-full h-full object-cover"
                      />
                      <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center gap-3">
                        <div className="w-44 h-44 rounded-2xl border-2 border-[#4ADE80] shadow-[0_0_0_9999px_rgba(0,0,0,0.48)]" />
                        <span className="rounded-full bg-black/75 px-3 py-1 text-[11px] font-bold text-[#4ADE80]">
                          Đưa mã QR vào khung xanh — tự động kết nối
                        </span>
                      </div>
                    </div>
                  )}

                  {connDetail && (
                    <div
                      className={`rounded-2xl px-3.5 py-2.5 text-xs font-semibold flex items-center justify-center gap-2 ${
                        connState === 'error'
                          ? 'bg-red-50 text-red-700 border border-red-200'
                          : 'bg-[#F7F9F5] text-[#56655C] border border-[#E2EAE0]'
                      }`}
                    >
                      {connState === 'connecting' && (
                        <Loader2 className="w-4 h-4 animate-spin text-[#2F855A] shrink-0" />
                      )}
                      <span>{connDetail}</span>
                    </div>
                  )}
                </div>
              )}
            </>
          ) : (
            /* ============================================================
               CONNECTED BIDIRECTIONAL P2P TRANSFER ROOM
               ============================================================ */
            <div className="space-y-4">
              <div className="rounded-2xl bg-[#E6F4EC] border border-[#B7DEC5] px-4 py-3 flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2 text-xs font-extrabold text-[#1B5E3A]">
                  <span className="w-2.5 h-2.5 rounded-full bg-[#2F855A] animate-pulse" />
                  <span>Đang kết nối trực tiếp P2P · Phòng {formatCodeSpaced(roomCode)}</span>
                </div>
                <button
                  type="button"
                  onClick={() => {
                    closeCurrentSession();
                    setConnState('idle');
                    startHostSession(null);
                  }}
                  className="min-h-[32px] px-3 rounded-xl bg-white text-xs font-bold text-[#8C3B2B] border border-[#E6CFC9] hover:bg-[#FEF2F2]"
                >
                  Ngắt kết nối
                </button>
              </div>

              {/* Send Picker Tabs */}
              <div className="bg-white border border-[#E2EAE0] rounded-3xl p-4 space-y-3">
                <div className="flex items-center justify-between gap-2 flex-wrap">
                  <span className="text-xs font-extrabold text-[#1C2420]">Chọn dữ liệu muốn gửi sang máy kia</span>
                  <div className="flex items-center gap-1 p-1 bg-[#EEF3EC] rounded-xl">
                    {(
                      [
                        { id: 'library', label: `Thư viện (${documents.length})`, icon: FolderOpen },
                        { id: 'notes', label: `Ghi chú (${notebooks.length})`, icon: NotebookPen },
                        { id: 'device', label: 'Tệp từ máy', icon: Upload },
                      ] as const
                    ).map((t) => {
                      const Icon = t.icon;
                      return (
                        <button
                          key={t.id}
                          type="button"
                          onClick={() => setSendSourceTab(t.id)}
                          className={`min-h-[32px] px-2.5 rounded-lg text-[11px] font-bold inline-flex items-center gap-1 transition-colors ${
                            sendSourceTab === t.id
                              ? 'bg-white text-[#1C2420] shadow-xs'
                              : 'text-[#56655C] hover:text-[#1C2420]'
                          }`}
                        >
                          <Icon className="w-3.5 h-3.5 text-[#2F855A]" />
                          <span>{t.label}</span>
                        </button>
                      );
                    })}
                  </div>
                </div>

                {sendSourceTab === 'library' && (
                  <div className="space-y-1.5 max-h-48 overflow-y-auto pr-1">
                    {documents.length === 0 ? (
                      <p className="text-xs text-[#56655C] text-center py-5">
                        Thư viện đang trống — bạn có thể chọn tab "Tệp từ máy" để gửi bất kỳ file nào.
                      </p>
                    ) : (
                      documents.map((doc) => (
                        <div
                          key={doc.id}
                          className="rounded-xl border border-[#E2EAE0] bg-[#FAFBF9] px-3 py-2 flex items-center justify-between gap-2"
                        >
                          <div className="flex items-center gap-2.5 min-w-0">
                            <FileText className="w-4 h-4 text-[#2F855A] shrink-0" />
                            <div className="min-w-0">
                              <p className="text-xs font-extrabold text-[#1C2420] truncate">
                                {doc.name}.pdf
                              </p>
                              <p className="text-[10px] text-[#56655C] font-mono">
                                {doc.pageCount} trang · {formatBytes(doc.sizeBytes)}
                              </p>
                            </div>
                          </div>
                          <button
                            type="button"
                            onClick={() => handleSendLibraryDoc(doc)}
                            className="shrink-0 min-h-[34px] px-3 rounded-xl bg-[#2F855A] hover:bg-[#246A47] text-white text-xs font-bold inline-flex items-center gap-1"
                          >
                            <Send className="w-3.5 h-3.5" />
                            <span>Gửi</span>
                          </button>
                        </div>
                      ))
                    )}
                  </div>
                )}

                {sendSourceTab === 'notes' && (
                  <div className="space-y-1.5 max-h-48 overflow-y-auto pr-1">
                    {notebooks.length === 0 ? (
                      <p className="text-xs text-[#56655C] text-center py-5">
                        Chưa có sổ ghi chú nào trong mục Ghi chú.
                      </p>
                    ) : (
                      notebooks.map((nb) => (
                        <div
                          key={nb.id}
                          className="rounded-xl border border-[#E2EAE0] bg-[#FAFBF9] px-3 py-2 flex items-center justify-between gap-2"
                        >
                          <div className="flex items-center gap-2.5 min-w-0">
                            <span
                              className="w-6 h-7 rounded-md flex items-center justify-center text-white shrink-0"
                              style={{ backgroundColor: nb.coverColor }}
                            >
                              <NotebookPen className="w-3.5 h-3.5" />
                            </span>
                            <div className="min-w-0">
                              <p className="text-xs font-extrabold text-[#1C2420] truncate">{nb.title}</p>
                              <p className="text-[10px] text-[#56655C]">{nb.pages.length} trang ghi chú</p>
                            </div>
                          </div>
                          <button
                            type="button"
                            onClick={() => handleSendNotebook(nb)}
                            className="shrink-0 min-h-[34px] px-3 rounded-xl bg-[#2F855A] hover:bg-[#246A47] text-white text-xs font-bold inline-flex items-center gap-1"
                          >
                            <Send className="w-3.5 h-3.5" />
                            <span>Gửi sổ</span>
                          </button>
                        </div>
                      ))
                    )}
                  </div>
                )}

                {sendSourceTab === 'device' && (
                  <div className="text-center py-4">
                    <input
                      id={fileInputId}
                      type="file"
                      multiple
                      className="sr-only"
                      onChange={handleSendDeviceFiles}
                    />
                    <label
                      htmlFor={fileInputId}
                      className="cursor-pointer min-h-[46px] px-5 rounded-2xl bg-[#2F855A] hover:bg-[#246A47] text-white text-xs sm:text-sm font-extrabold inline-flex items-center gap-2"
                    >
                      <Upload className="w-4 h-4" />
                      <span>Chọn PDF, ảnh, Word, PPT hoặc file bất kỳ</span>
                    </label>
                    <p className="text-[11px] text-[#56655C] mt-2">
                      Hỗ trợ chọn cùng lúc nhiều tệp — truyền tốc độ cao trực tiếp ngang hàng.
                    </p>
                  </div>
                )}
              </div>

              {/* Transfer Activity Feed */}
              <div className="bg-white border border-[#E2EAE0] rounded-3xl p-4 space-y-2.5">
                <span className="block text-xs font-extrabold text-[#1C2420]">
                  Lịch sử gửi / nhận trong phiên ({transfers.length})
                </span>
                {transfers.length === 0 ? (
                  <p className="text-xs text-[#7E8D83] text-center py-4">
                    Chưa có tệp nào được truyền. Hãy chọn tệp ở trên hoặc gửi từ máy kia sang!
                  </p>
                ) : (
                  <div className="space-y-2 max-h-56 overflow-y-auto pr-1">
                    {transfers.map((tr) => (
                      <div
                        key={tr.item.id}
                        className="rounded-2xl border border-[#E2EAE0] bg-[#FAFBF9] p-3 space-y-1.5"
                      >
                        <div className="flex items-center justify-between gap-2">
                          <div className="flex items-center gap-2 min-w-0">
                            <span
                              className={`w-7 h-7 rounded-xl flex items-center justify-center shrink-0 ${
                                tr.direction === 'send'
                                  ? 'bg-[#EEF3EC] text-[#1C2420]'
                                  : 'bg-[#E6F4EC] text-[#2F855A]'
                              }`}
                            >
                              {tr.direction === 'send' ? (
                                <ArrowUpRight className="w-4 h-4" />
                              ) : (
                                <ArrowDownLeft className="w-4 h-4" />
                              )}
                            </span>
                            <div className="min-w-0">
                              <p className="text-xs font-extrabold text-[#1C2420] truncate">
                                {tr.item.name}
                              </p>
                              <p className="text-[10px] text-[#56655C] font-mono tabular-nums">
                                {tr.direction === 'send' ? 'Gửi đi' : 'Nhận về'} ·{' '}
                                {formatBytes(tr.item.sizeBytes)}
                                {tr.speedBps > 0 ? ` · ${formatSpeed(tr.speedBps)}` : ''}
                              </p>
                            </div>
                          </div>

                          <div className="flex items-center gap-1.5 shrink-0">
                            {tr.status === 'done' && tr.direction === 'receive' && tr.savedDoc && onOpenDocument && (
                              <button
                                type="button"
                                onClick={() => {
                                  onOpenDocument(tr.savedDoc!);
                                  onClose();
                                }}
                                className="min-h-[30px] px-2.5 rounded-lg bg-[#2F855A] text-white text-[11px] font-bold inline-flex items-center gap-1"
                              >
                                <BookOpen className="w-3 h-3" />
                                <span>Đọc</span>
                              </button>
                            )}
                            {tr.status === 'done' && tr.direction === 'receive' && tr.blob && tr.item.kind !== 'notebook' && (
                              <button
                                type="button"
                                onClick={() => downloadBlob(tr.blob!, tr.item.name)}
                                className="min-h-[30px] px-2.5 rounded-lg bg-[#EEF3EC] text-[#1C2420] text-[11px] font-bold inline-flex items-center gap-1"
                              >
                                <Download className="w-3 h-3 text-[#2F855A]" />
                                <span>Tải</span>
                              </button>
                            )}
                            {tr.status === 'done' && (
                              <span className="text-[10px] font-extrabold text-[#2F855A] inline-flex items-center gap-0.5">
                                <Check className="w-3.5 h-3.5" />
                                <span>Xong</span>
                              </span>
                            )}
                            {tr.status === 'transferring' && (
                              <span className="text-[11px] font-mono font-bold text-[#2F855A] tabular-nums">
                                {tr.percent}%
                              </span>
                            )}
                          </div>
                        </div>

                        {tr.status === 'transferring' && (
                          <div className="h-1.5 w-full rounded-full bg-[#E2EAE0] overflow-hidden">
                            <div
                              className="h-full bg-[#2F855A] transition-all duration-150"
                              style={{ width: `${tr.percent}%` }}
                            />
                          </div>
                        )}
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
