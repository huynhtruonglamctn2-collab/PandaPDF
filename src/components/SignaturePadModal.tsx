import React, { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import {
  Camera,
  Check,
  Eraser,
  ImagePlus,
  PenTool,
  Redo2,
  Sparkles,
  Stamp,
  Undo2,
  Upload,
  X,
} from 'lucide-react';
import { useUndoRedoHotkeys } from '../hooks/useHistoryState';
import { useBackHandler } from '../lib/appBackNav';
import { imageFileToNormalizedDataUrl, isImageFile, loadImageFromUrl } from '../lib/imageProcessing';
import {
  OFFICE_STAMP_PRESETS,
  OfficeStampPresetId,
  SignatureInkTint,
  extractTransparentSignaturePro,
  renderOfficeStampPng,
} from '../lib/stampGenerator';
import { SavedSignature } from '../types';

export type SignatureModalTab = 'draw' | 'image' | 'stamp';

interface SignaturePadModalProps {
  open: boolean;
  initialTab?: SignatureModalTab;
  onClose: () => void;
  onSave: (sig: SavedSignature) => void;
}

const INK_COLORS = [
  { id: '#1C2420', label: 'Đen mực' },
  { id: '#1D4ED8', label: 'Xanh bút bi' },
  { id: '#B91C1C', label: 'Đỏ dấu' },
];

const STAMP_COLORS = [
  { id: '#B91C1C', label: 'Đỏ dấu' },
  { id: '#15803D', label: 'Xanh duyệt' },
  { id: '#1D4ED8', label: 'Xanh dương' },
  { id: '#1C2420', label: 'Đen' },
];

const INK_TINT_OPTIONS: { id: SignatureInkTint; label: string; dot: string }[] = [
  { id: 'original', label: 'Màu gốc', dot: '#6B7280' },
  { id: 'blue', label: 'Xanh bút bi', dot: '#1D4ED8' },
  { id: 'black', label: 'Đen đậm', dot: '#111827' },
  { id: 'red', label: 'Đỏ dấu', dot: '#B91C1C' },
];

function detectImageTransparency(img: HTMLImageElement): boolean {
  const sampleW = Math.min(160, Math.max(1, img.width));
  const sampleH = Math.min(160, Math.max(1, img.height));
  const canvas = document.createElement('canvas');
  canvas.width = sampleW;
  canvas.height = sampleH;
  const ctx = canvas.getContext('2d');
  if (!ctx) return false;
  ctx.drawImage(img, 0, 0, sampleW, sampleH);
  const data = ctx.getImageData(0, 0, sampleW, sampleH).data;
  let transparentCount = 0;
  for (let i = 3; i < data.length; i += 4) {
    if (data[i] < 240) transparentCount++;
  }
  return transparentCount > sampleW * sampleH * 0.03;
}

export const SignaturePadModal: React.FC<SignaturePadModalProps> = ({
  open,
  initialTab = 'draw',
  onClose,
  onSave,
}) => {
  const [activeTab, setActiveTab] = useState<SignatureModalTab>(initialTab);
  useBackHandler(open, onClose, 62);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const [inkColor, setInkColor] = useState('#1C2420');
  const [strokeWidth, setStrokeWidth] = useState(3.2);
  const [sigName, setSigName] = useState('Chữ ký chính');
  const [hasStroke, setHasStroke] = useState(false);

  // Image import state (with adaptive shadow-free paper removal + ink re-tinting)
  const [sourceImgEl, setSourceImgEl] = useState<HTMLImageElement | null>(null);
  const [processedImgUrl, setProcessedImgUrl] = useState<string | null>(null);
  const [removeWhiteBg, setRemoveWhiteBg] = useState(true);
  const [bgThreshold, setBgThreshold] = useState(214);
  const [boostInk, setBoostInk] = useState(true);
  const [inkTint, setInkTint] = useState<SignatureInkTint>('original');
  const [importError, setImportError] = useState<string | null>(null);

  // Office Stamp Builder state
  const [stampPreset, setStampPreset] = useState<OfficeStampPresetId>('approved');
  const [stampText, setStampText] = useState('ĐÃ DUYỆT');
  const [stampSubText, setStampSubText] = useState('APPROVED');
  const [stampColor, setStampColor] = useState('#15803D');
  const [stampShape, setStampShape] = useState<'rect' | 'round'>('rect');
  const [stampIncludeDate, setStampIncludeDate] = useState(true);

  const isDrawingRef = useRef(false);
  const lastPtRef = useRef<{ x: number; y: number } | null>(null);
  const drawUndoStackRef = useRef<ImageData[]>([]);
  const drawRedoStackRef = useRef<ImageData[]>([]);
  const [drawUndoCount, setDrawUndoCount] = useState(0);
  const [drawRedoCount, setDrawRedoCount] = useState(0);
  const sigGalleryId = useId();
  const sigCameraId = useId();

  const checkCanvasHasInk = (ctx: CanvasRenderingContext2D, w: number, h: number) => {
    const data = ctx.getImageData(0, 0, w, h).data;
    for (let i = 3; i < data.length; i += 4) {
      if (data[i] > 10) return true;
    }
    return false;
  };

  useEffect(() => {
    if (!open) return;
    setActiveTab(initialTab);
    setSourceImgEl(null);
    setProcessedImgUrl(null);
    setRemoveWhiteBg(true);
    setBgThreshold(214);
    setBoostInk(true);
    setInkTint('original');
    setImportError(null);
    setHasStroke(false);
    drawUndoStackRef.current = [];
    drawRedoStackRef.current = [];
    setDrawUndoCount(0);
    setDrawRedoCount(0);
    setSigName(
      initialTab === 'image'
        ? 'Ảnh chữ ký tách nền'
        : initialTab === 'stamp'
        ? 'Dấu ĐÃ DUYỆT'
        : 'Chữ ký chính'
    );
  }, [open, initialTab]);

  useEffect(() => {
    if (!open || activeTab !== 'draw' || !canvasRef.current) return;
    const canvas = canvasRef.current;
    const ctx = canvas.getContext('2d');
    if (ctx && !hasStroke) {
      ctx.clearRect(0, 0, canvas.width, canvas.height);
    }
  }, [open, activeTab, hasStroke]);

  useEffect(() => {
    if (!sourceImgEl) {
      setProcessedImgUrl(null);
      return;
    }
    const url = extractTransparentSignaturePro(sourceImgEl, {
      removeWhiteBg,
      threshold: bgThreshold,
      boostInk,
      tint: inkTint,
    });
    setProcessedImgUrl(url);
  }, [sourceImgEl, removeWhiteBg, bgThreshold, boostInk, inkTint]);

  const stampPreviewUrl = useMemo(() => {
    if (!open || activeTab !== 'stamp') return '';
    return renderOfficeStampPng({
      presetId: stampPreset,
      text: stampText,
      subText: stampSubText,
      includeDate: stampIncludeDate,
      shape: stampShape,
      color: stampColor,
    });
  }, [open, activeTab, stampPreset, stampText, stampSubText, stampIncludeDate, stampShape, stampColor]);

  const handleDrawUndo = useCallback(() => {
    const canvas = canvasRef.current;
    const ctx = canvas?.getContext('2d');
    if (!canvas || !ctx || drawUndoStackRef.current.length === 0) return;
    const current = ctx.getImageData(0, 0, canvas.width, canvas.height);
    const previous = drawUndoStackRef.current.pop()!;
    drawRedoStackRef.current.push(current);
    ctx.putImageData(previous, 0, 0);
    setDrawUndoCount(drawUndoStackRef.current.length);
    setDrawRedoCount(drawRedoStackRef.current.length);
    setHasStroke(checkCanvasHasInk(ctx, canvas.width, canvas.height));
  }, []);

  const handleDrawRedo = useCallback(() => {
    const canvas = canvasRef.current;
    const ctx = canvas?.getContext('2d');
    if (!canvas || !ctx || drawRedoStackRef.current.length === 0) return;
    const current = ctx.getImageData(0, 0, canvas.width, canvas.height);
    const next = drawRedoStackRef.current.pop()!;
    drawUndoStackRef.current.push(current);
    ctx.putImageData(next, 0, 0);
    setDrawUndoCount(drawUndoStackRef.current.length);
    setDrawRedoCount(drawRedoStackRef.current.length);
    setHasStroke(checkCanvasHasInk(ctx, canvas.width, canvas.height));
  }, []);

  useUndoRedoHotkeys({
    enabled: open && activeTab === 'draw',
    canUndo: drawUndoCount > 0,
    canRedo: drawRedoCount > 0,
    onUndo: handleDrawUndo,
    onRedo: handleDrawRedo,
  });

  if (!open) return null;

  const pushCanvasSnapshot = () => {
    const canvas = canvasRef.current;
    const ctx = canvas?.getContext('2d');
    if (!canvas || !ctx) return;
    drawUndoStackRef.current.push(ctx.getImageData(0, 0, canvas.width, canvas.height));
    if (drawUndoStackRef.current.length > 40) {
      drawUndoStackRef.current.shift();
    }
    drawRedoStackRef.current = [];
    setDrawUndoCount(drawUndoStackRef.current.length);
    setDrawRedoCount(0);
  };

  const getPoint = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const canvas = canvasRef.current!;
    const rect = canvas.getBoundingClientRect();
    return {
      x: ((e.clientX - rect.left) / rect.width) * canvas.width,
      y: ((e.clientY - rect.top) / rect.height) * canvas.height,
    };
  };

  const handlePointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    e.currentTarget.setPointerCapture(e.pointerId);
    pushCanvasSnapshot();
    isDrawingRef.current = true;
    lastPtRef.current = getPoint(e);
    setHasStroke(true);
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (!isDrawingRef.current || !lastPtRef.current || !canvasRef.current) return;
    const ctx = canvasRef.current.getContext('2d');
    if (!ctx) return;
    const pt = getPoint(e);
    ctx.strokeStyle = inkColor;
    ctx.lineWidth = strokeWidth;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.beginPath();
    ctx.moveTo(lastPtRef.current.x, lastPtRef.current.y);
    ctx.lineTo(pt.x, pt.y);
    ctx.stroke();
    lastPtRef.current = pt;
  };

  const handlePointerUp = () => {
    isDrawingRef.current = false;
    lastPtRef.current = null;
  };

  const handleClear = () => {
    if (!canvasRef.current) return;
    if (hasStroke) {
      pushCanvasSnapshot();
    }
    const ctx = canvasRef.current.getContext('2d');
    ctx?.clearRect(0, 0, canvasRef.current.width, canvasRef.current.height);
    setHasStroke(false);
  };

  const handleImportSignatureImage = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    if (!isImageFile(file)) {
      setImportError('Vui lòng chọn tệp ảnh (PNG, JPG, WebP...).');
      return;
    }

    setImportError(null);
    try {
      const normalized = await imageFileToNormalizedDataUrl(file, 1200);
      const img = await loadImageFromUrl(normalized);
      const alreadyTransparent = detectImageTransparency(img);
      setRemoveWhiteBg(!alreadyTransparent);
      setBoostInk(false);
      setBgThreshold(212);
      setSourceImgEl(img);
      setActiveTab('image');

      const baseName = file.name.replace(/\.[^.]+$/, '').trim();
      if (baseName && (sigName === 'Chữ ký chính' || sigName === 'Ảnh chữ ký')) {
        setSigName(baseName.slice(0, 32));
      }
    } catch {
      setImportError('Không đọc được ảnh đã chọn. Hãy thử ảnh khác.');
    }
  };

  const canSave =
    activeTab === 'draw'
      ? hasStroke
      : activeTab === 'stamp'
      ? Boolean(stampPreviewUrl && stampText.trim())
      : Boolean(processedImgUrl);

  const handleConfirm = () => {
    if (activeTab === 'draw') {
      if (!canvasRef.current || !hasStroke) return;
      const dataUrl = canvasRef.current.toDataURL('image/png');
      onSave({
        id: `sig_${Date.now()}`,
        name: sigName.trim() || 'Chữ ký mới',
        dataUrl,
        createdAt: Date.now(),
      });
      onClose();
      return;
    }

    if (activeTab === 'stamp') {
      if (!stampPreviewUrl) return;
      onSave({
        id: `stamp_${Date.now()}`,
        name: sigName.trim() || `Dấu ${stampText.trim()}`,
        dataUrl: stampPreviewUrl,
        createdAt: Date.now(),
      });
      onClose();
      return;
    }

    if (!processedImgUrl) return;
    onSave({
      id: `sig_${Date.now()}`,
      name: sigName.trim() || 'Ảnh chữ ký',
      dataUrl: processedImgUrl,
      createdAt: Date.now(),
    });
    onClose();
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-black/50 backdrop-blur-sm p-0 sm:p-4"
      onClick={onClose}
    >
      <div
        className="w-full sm:max-w-lg max-h-[92vh] overflow-y-auto rounded-t-3xl sm:rounded-3xl bg-white p-5 sm:p-6 space-y-4 animate-sheet-up"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="w-10 h-1.5 bg-[#DCE5D9] rounded-full mx-auto sm:hidden" />
        <div className="flex items-center justify-between gap-2">
          <h3 className="text-lg font-extrabold text-[#1C2420]">Kho chữ ký &amp; Con dấu nhanh</h3>
          <button
            type="button"
            onClick={onClose}
            aria-label="Đóng"
            className="min-h-[44px] min-w-[44px] flex items-center justify-center rounded-xl text-[#56655C] hover:bg-[#EEF3EC]"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Mode Switcher: Draw vs Photo Signature vs Office Stamp */}
        <div className="grid grid-cols-3 gap-1 p-1 rounded-2xl bg-[#EEF3EC]">
          <button
            type="button"
            onClick={() => setActiveTab('draw')}
            className={`min-h-[40px] rounded-xl text-xs font-bold inline-flex items-center justify-center gap-1 transition-all ${
              activeTab === 'draw'
                ? 'bg-white text-[#1C2420] shadow-xs'
                : 'text-[#56655C] hover:text-[#1C2420]'
            }`}
          >
            <PenTool className="w-3.5 h-3.5" />
            <span>Vẽ tay</span>
          </button>
          <button
            type="button"
            onClick={() => setActiveTab('image')}
            className={`min-h-[40px] rounded-xl text-xs font-bold inline-flex items-center justify-center gap-1 transition-all ${
              activeTab === 'image'
                ? 'bg-white text-[#1C2420] shadow-xs'
                : 'text-[#56655C] hover:text-[#1C2420]'
            }`}
          >
            <Camera className="w-3.5 h-3.5 text-[#2F855A]" />
            <span>Chụp / Ảnh</span>
          </button>
          <button
            type="button"
            onClick={() => {
              setActiveTab('stamp');
              if (!sigName || sigName === 'Chữ ký chính' || sigName === 'Ảnh chữ ký tách nền') {
                setSigName(`Dấu ${stampText}`);
              }
            }}
            className={`min-h-[40px] rounded-xl text-xs font-bold inline-flex items-center justify-center gap-1 transition-all ${
              activeTab === 'stamp'
                ? 'bg-white text-[#1C2420] shadow-xs'
                : 'text-[#56655C] hover:text-[#1C2420]'
            }`}
          >
            <Stamp className="w-3.5 h-3.5 text-[#B91C1C]" />
            <span>Con dấu</span>
          </button>
        </div>

        <label className="block space-y-1">
          <span className="text-xs font-semibold text-[#56655C]">Tên lưu trong kho</span>
          <input
            type="text"
            value={sigName}
            onChange={(e) => setSigName(e.target.value)}
            placeholder="Ví dụ: Chữ ký chính, Dấu ĐÃ DUYỆT..."
            className="w-full min-h-[42px] rounded-xl border border-[#DCE5D9] px-3 text-sm text-[#1C2420] focus:outline-none focus:border-[#2F855A]"
          />
        </label>

        <input
          id={sigGalleryId}
          type="file"
          accept="image/*"
          onChange={handleImportSignatureImage}
          className="sr-only"
        />
        <input
          id={sigCameraId}
          type="file"
          accept="image/*"
          capture="environment"
          onChange={handleImportSignatureImage}
          className="sr-only"
        />

        {activeTab === 'draw' ? (
          <>
            <div className="flex items-center justify-between gap-3 flex-wrap">
              <div className="flex items-center gap-2">
                {INK_COLORS.map((c) => (
                  <button
                    key={c.id}
                    type="button"
                    onClick={() => setInkColor(c.id)}
                    className={`min-h-[38px] px-3 rounded-xl text-xs font-semibold border transition-all ${
                      inkColor === c.id
                        ? 'border-[#1C2420] bg-[#EEF3EC] text-[#1C2420]'
                        : 'border-[#E2EAE0] text-[#56655C]'
                    }`}
                  >
                    <span
                      className="inline-block w-2.5 h-2.5 rounded-full mr-1.5 align-middle"
                      style={{ backgroundColor: c.id }}
                    />
                    {c.label}
                  </button>
                ))}
              </div>

              <div className="flex items-center gap-1.5">
                {[2.2, 3.4, 5].map((w) => (
                  <button
                    key={w}
                    type="button"
                    onClick={() => setStrokeWidth(w)}
                    className={`min-h-[36px] px-2.5 rounded-lg text-xs font-semibold ${
                      strokeWidth === w ? 'bg-[#1C2420] text-white' : 'bg-[#EEF3EC] text-[#56655C]'
                    }`}
                  >
                    {w === 2.2 ? 'Mảnh' : w === 3.4 ? 'Vừa' : 'Đậm'}
                  </button>
                ))}
              </div>
            </div>

            <div className="relative rounded-2xl border-2 border-dashed border-[#C7D5C4] bg-[#FAFBF9] overflow-hidden">
              <canvas
                ref={canvasRef}
                width={720}
                height={300}
                onPointerDown={handlePointerDown}
                onPointerMove={handlePointerMove}
                onPointerUp={handlePointerUp}
                onPointerCancel={handlePointerUp}
                className="w-full h-52 touch-none cursor-crosshair block"
              />
              {!hasStroke && (
                <div className="pointer-events-none absolute inset-0 flex items-center justify-center text-xs text-[#8A998F]">
                  Dùng ngón tay hoặc chuột ký vào khung này
                </div>
              )}
            </div>
          </>
        ) : activeTab === 'stamp' ? (
          <div className="space-y-3">
            {/* Quick Vietnamese Office Stamp Presets */}
            <div className="flex flex-wrap gap-1.5">
              {OFFICE_STAMP_PRESETS.map((preset) => (
                <button
                  key={preset.id}
                  type="button"
                  onClick={() => {
                    setStampPreset(preset.id);
                    setStampText(preset.defaultText);
                    setStampSubText(preset.defaultSubText);
                    setStampColor(preset.defaultColor);
                    setStampShape(preset.defaultShape);
                    setSigName(`Dấu ${preset.label}`);
                  }}
                  className={`px-2.5 py-1.5 rounded-xl text-xs font-extrabold border transition-all ${
                    stampPreset === preset.id
                      ? 'border-[#1C2420] bg-[#1C2420] text-white'
                      : 'border-[#DCE5D9] bg-[#F7F9F5] text-[#1C2420] hover:bg-[#EEF3EC]'
                  }`}
                >
                  {preset.label}
                </button>
              ))}
            </div>

            {/* Live transparent preview */}
            <div
              className="rounded-2xl border border-[#DCE5D9] p-4 flex items-center justify-center min-h-[150px]"
              style={{
                backgroundImage:
                  'linear-gradient(45deg, #EEF3EC 25%, transparent 25%), linear-gradient(-45deg, #EEF3EC 25%, transparent 25%), linear-gradient(45deg, transparent 75%, #EEF3EC 75%), linear-gradient(-45deg, transparent 75%, #EEF3EC 75%)',
                backgroundSize: '16px 16px',
                backgroundPosition: '0 0, 0 8px, 8px -8px, -8px 0px',
                backgroundColor: '#FFFFFF',
              }}
            >
              {stampPreviewUrl && (
                <img src={stampPreviewUrl} alt="Xem trước con dấu" className="max-h-36 max-w-full object-contain" />
              )}
            </div>

            <div className="rounded-2xl bg-[#F7F9F5] border border-[#E2EAE0] p-3.5 space-y-3">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                <label className="block space-y-1">
                  <span className="text-[11px] font-bold text-[#56655C]">Nội dung con dấu</span>
                  <input
                    type="text"
                    value={stampText}
                    onChange={(e) => {
                      setStampPreset('custom');
                      setStampText(e.target.value);
                    }}
                    className="w-full min-h-[38px] px-3 rounded-xl bg-white border border-[#DCE5D9] text-xs font-extrabold uppercase text-[#1C2420]"
                  />
                </label>
                <div className="space-y-1">
                  <span className="text-[11px] font-bold text-[#56655C]">Kiểu khung dấu</span>
                  <div className="grid grid-cols-2 gap-1.5">
                    <button
                      type="button"
                      onClick={() => setStampShape('rect')}
                      className={`min-h-[38px] rounded-xl text-xs font-bold ${
                        stampShape === 'rect' ? 'bg-[#1C2420] text-white' : 'bg-white border border-[#DCE5D9]'
                      }`}
                    >
                      Chữ nhật
                    </button>
                    <button
                      type="button"
                      onClick={() => setStampShape('round')}
                      className={`min-h-[38px] rounded-xl text-xs font-bold ${
                        stampShape === 'round' ? 'bg-[#1C2420] text-white' : 'bg-white border border-[#DCE5D9]'
                      }`}
                    >
                      Dấu tròn
                    </button>
                  </div>
                </div>
              </div>

              <div className="flex items-center justify-between gap-2 flex-wrap">
                <div className="flex items-center gap-1.5">
                  {STAMP_COLORS.map((c) => (
                    <button
                      key={c.id}
                      type="button"
                      onClick={() => setStampColor(c.id)}
                      className={`min-h-[34px] px-2.5 rounded-xl text-[11px] font-bold border ${
                        stampColor === c.id ? 'border-[#1C2420] bg-white' : 'border-transparent bg-white/60 text-[#56655C]'
                      }`}
                    >
                      <span
                        className="inline-block w-2.5 h-2.5 rounded-full mr-1 align-middle"
                        style={{ backgroundColor: c.id }}
                      />
                      {c.label}
                    </button>
                  ))}
                </div>
                <label className="inline-flex items-center gap-1.5 text-xs font-semibold text-[#1C2420] cursor-pointer">
                  <input
                    type="checkbox"
                    checked={stampIncludeDate}
                    onChange={(e) => setStampIncludeDate(e.target.checked)}
                    className="w-4 h-4 accent-[#2F855A]"
                  />
                  <span>Kèm ngày hôm nay</span>
                </label>
              </div>
            </div>
          </div>
        ) : (
          <div className="space-y-3">
            {!processedImgUrl ? (
              <div className="rounded-2xl border-2 border-dashed border-[#A6C7B3] bg-[#F5FBF7] p-5 text-center space-y-3.5">
                <div className="w-12 h-12 rounded-2xl bg-[#E2F3E9] text-[#2F855A] flex items-center justify-center mx-auto">
                  <Upload className="w-5 h-5" />
                </div>
                <div className="space-y-1">
                  <p className="text-sm font-extrabold text-[#1C2420]">Chụp chữ ký trên giấy trắng hoặc chọn ảnh</p>
                  <p className="text-xs text-[#56655C]">
                    Tự động cân bằng bóng sáng &amp; tách sạch nền giấy thành chữ ký PNG trong suốt sắc nét.
                  </p>
                </div>
                <div className="flex flex-wrap items-center justify-center gap-2">
                  <label
                    htmlFor={sigCameraId}
                    className="cursor-pointer min-h-[42px] px-4 rounded-xl bg-[#2F855A] text-white text-xs font-extrabold hover:bg-[#246A47] inline-flex items-center gap-1.5"
                  >
                    <Camera className="w-4 h-4" />
                    <span>Chụp chữ ký trên giấy</span>
                  </label>
                  <label
                    htmlFor={sigGalleryId}
                    className="cursor-pointer min-h-[42px] px-4 rounded-xl bg-[#1C2420] text-white text-xs font-bold hover:bg-[#2F3B35] inline-flex items-center gap-1.5"
                  >
                    <ImagePlus className="w-4 h-4" />
                    <span>Chọn từ Thư viện ảnh</span>
                  </label>
                </div>
              </div>
            ) : (
              <>
                {/* Checkerboard preview to verify clean transparency */}
                <div
                  className="relative rounded-2xl border border-[#DCE5D9] p-4 flex items-center justify-center min-h-[168px] overflow-hidden"
                  style={{
                    backgroundImage:
                      'linear-gradient(45deg, #EEF3EC 25%, transparent 25%), linear-gradient(-45deg, #EEF3EC 25%, transparent 25%), linear-gradient(45deg, transparent 75%, #EEF3EC 75%), linear-gradient(-45deg, transparent 75%, #EEF3EC 75%)',
                    backgroundSize: '16px 16px',
                    backgroundPosition: '0 0, 0 8px, 8px -8px, -8px 0px',
                    backgroundColor: '#FFFFFF',
                  }}
                >
                  <img
                    src={processedImgUrl}
                    alt="Xem trước ảnh chữ ký"
                    className="max-h-40 max-w-full object-contain"
                  />
                  <div className="absolute top-2.5 right-2.5 flex items-center gap-1.5">
                    <label
                      htmlFor={sigCameraId}
                      className="cursor-pointer min-h-[32px] px-2.5 rounded-xl bg-white/95 border border-[#DCE5D9] text-[11px] font-bold text-[#1C2420] hover:bg-[#EEF3EC] inline-flex items-center gap-1 shadow-xs"
                    >
                      <Camera className="w-3.5 h-3.5 text-[#2F855A]" />
                      <span>Chụp lại</span>
                    </label>
                    <label
                      htmlFor={sigGalleryId}
                      className="cursor-pointer min-h-[32px] px-2.5 rounded-xl bg-white/95 border border-[#DCE5D9] text-[11px] font-bold text-[#1C2420] hover:bg-[#EEF3EC] inline-flex items-center gap-1 shadow-xs"
                    >
                      <ImagePlus className="w-3.5 h-3.5 text-[#2F855A]" />
                      <span>Đổi ảnh</span>
                    </label>
                  </div>
                </div>

                {/* Clean transparency, ink tint & enhancement controls */}
                <div className="rounded-2xl bg-[#F7F9F5] border border-[#E2EAE0] p-3.5 space-y-3">
                  <div className="flex items-center justify-between gap-2 flex-wrap">
                    <label className="inline-flex items-center gap-2 cursor-pointer text-xs font-semibold text-[#1C2420]">
                      <input
                        type="checkbox"
                        checked={removeWhiteBg}
                        onChange={(e) => setRemoveWhiteBg(e.target.checked)}
                        className="w-4 h-4 accent-[#2F855A] rounded"
                      />
                      <span>Tách nền giấy khử bóng</span>
                    </label>

                    <label className="inline-flex items-center gap-2 cursor-pointer text-xs font-semibold text-[#1C2420]">
                      <input
                        type="checkbox"
                        checked={boostInk}
                        onChange={(e) => setBoostInk(e.target.checked)}
                        className="w-4 h-4 accent-[#2F855A] rounded"
                      />
                      <Sparkles className="w-3.5 h-3.5 text-[#2F855A]" />
                      <span>Làm đậm nét mực</span>
                    </label>
                  </div>

                  {/* Ink color tint selector */}
                  <div className="space-y-1">
                    <span className="text-[11px] font-semibold text-[#56655C]">Đổi màu mực chữ ký</span>
                    <div className="flex flex-wrap gap-1.5">
                      {INK_TINT_OPTIONS.map((opt) => (
                        <button
                          key={opt.id}
                          type="button"
                          onClick={() => setInkTint(opt.id)}
                          className={`min-h-[32px] px-2.5 rounded-xl text-[11px] font-bold border ${
                            inkTint === opt.id
                              ? 'border-[#1C2420] bg-white text-[#1C2420]'
                              : 'border-[#E2EAE0] bg-white/60 text-[#56655C]'
                          }`}
                        >
                          <span
                            className="inline-block w-2 h-2 rounded-full mr-1.5 align-middle"
                            style={{ backgroundColor: opt.dot }}
                          />
                          {opt.label}
                        </button>
                      ))}
                    </div>
                  </div>

                  {removeWhiteBg && (
                    <label className="block space-y-1">
                      <div className="flex items-center justify-between text-[11px] text-[#56655C]">
                        <span>Độ sạch nền giấy (tăng để xóa sạch hơn, giảm nếu nét bút mờ)</span>
                        <span className="font-mono font-semibold text-[#1C2420]">{bgThreshold}</span>
                      </div>
                      <input
                        type="range"
                        min={155}
                        max={245}
                        step={2}
                        value={bgThreshold}
                        onChange={(e) => setBgThreshold(Number(e.target.value))}
                        className="w-full accent-[#2F855A]"
                      />
                    </label>
                  )}
                </div>
              </>
            )}

            {importError && (
              <p className="text-xs font-medium text-[#B91C1C]">{importError}</p>
            )}
          </div>
        )}

        <div className="flex flex-wrap items-center gap-2 pt-1">
          {activeTab === 'draw' ? (
            <>
              <div className="flex items-center gap-1">
                <button
                  type="button"
                  disabled={drawUndoCount === 0}
                  onClick={handleDrawUndo}
                  aria-label="Hoàn tác nét ký"
                  title="Hoàn tác nét ký (Ctrl+Z)"
                  className="min-h-[44px] min-w-[44px] rounded-xl border border-[#DCE5D9] text-[#1C2420] hover:bg-[#EEF3EC] disabled:opacity-35 flex items-center justify-center"
                >
                  <Undo2 className="w-4 h-4" />
                </button>
                <button
                  type="button"
                  disabled={drawRedoCount === 0}
                  onClick={handleDrawRedo}
                  aria-label="Làm lại nét ký"
                  title="Làm lại nét ký (Ctrl+Y)"
                  className="min-h-[44px] min-w-[44px] rounded-xl border border-[#DCE5D9] text-[#1C2420] hover:bg-[#EEF3EC] disabled:opacity-35 flex items-center justify-center"
                >
                  <Redo2 className="w-4 h-4" />
                </button>
              </div>
              <button
                type="button"
                disabled={!hasStroke}
                onClick={handleClear}
                className="min-h-[44px] px-3 rounded-xl border border-[#DCE5D9] text-xs font-semibold text-[#1C2420] hover:bg-[#EEF3EC] disabled:opacity-35 flex items-center gap-1.5"
              >
                <Eraser className="w-4 h-4" />
                <span>Xóa hết</span>
              </button>
            </>
          ) : activeTab === 'image' ? (
            <label
              htmlFor={sigGalleryId}
              className="cursor-pointer min-h-[44px] px-3.5 rounded-xl border border-[#DCE5D9] text-xs font-semibold text-[#1C2420] hover:bg-[#EEF3EC] flex items-center gap-1.5"
            >
              <ImagePlus className="w-4 h-4 text-[#2F855A]" />
              <span>{processedImgUrl ? 'Chọn ảnh khác' : 'Chọn ảnh'}</span>
            </label>
          ) : null}
          <button
            type="button"
            disabled={!canSave}
            onClick={handleConfirm}
            className="flex-1 min-h-[44px] px-4 rounded-xl bg-[#2F855A] text-white text-sm font-bold disabled:opacity-40 hover:bg-[#246A47] flex items-center justify-center gap-1.5"
          >
            <Check className="w-4 h-4" />
            <span>{activeTab === 'stamp' ? 'Lưu & Dùng con dấu này' : 'Lưu & Dùng chữ ký này'}</span>
          </button>
        </div>
      </div>
    </div>
  );
};
