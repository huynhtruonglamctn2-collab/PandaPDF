import {
  AutoCaptureBlockReason,
  AutoCaptureEvaluation,
  Quad,
  ScannerDetectionResult,
} from './types';
import { clamp, quadCornerError } from './geometry';

export interface TemporalTrackerConfig {
  /** Enable velocity-aware smoothing + 2-frame outlier jump rejection */
  enableTemporalTracking: boolean;
  /** Minimum hold duration (ms) where ALL 6 quality gates pass before auto-capture fires */
  holdDurationMs: number;
  /** Cooldown between successive auto-captures (ms) */
  cooldownMs: number;
  /** Sliding window size (frames) for corner dispersion & velocity check */
  stabilityWindowFrames: number;
  /** Minimum overall detection confidence (0..1) */
  minConfidence: number;
  /** Minimum semantic document/screen structure score (0..1) */
  minDocumentScore: number;
  /** Maximum normalized corner dispersion across the temporal window */
  maxCornerDispersion: number;
  /** Maximum inter-frame pixel MAD motion (0..255) */
  maxMotionMad: number;
  /** Minimum acceptable interior luminance (0..255) */
  minBrightness: number;
  /** Maximum acceptable interior luminance before overexposure warning (0..255) */
  maxBrightness: number;
  /** Minimum Laplacian variance sharpness */
  minSharpness: number;
  /** Maximum acceptable edge occlusion / frame-clipping ratio (0..1) */
  maxOcclusionRatio: number;
  /** Maximum acceptable glare ratio (0..1) */
  maxGlareRatio: number;
}

export const DEFAULT_TRACKER_CONFIG: TemporalTrackerConfig = {
  enableTemporalTracking: true,
  holdDurationMs: 900,
  cooldownMs: 2200,
  stabilityWindowFrames: 6,
  minConfidence: 0.62,
  minDocumentScore: 0.36,
  maxCornerDispersion: 0.018,
  maxMotionMad: 9.5,
  minBrightness: 48,
  maxBrightness: 250,
  minSharpness: 12,
  maxOcclusionRatio: 0.34,
  maxGlareRatio: 0.24,
};

/**
 * Computes fast subsampled inter-frame luminance Mean Absolute Difference (MAD, 0..255)
 * to measure true camera/hand shake independently of detected corners.
 */
export function computeFrameMotionMad(
  prevThumb: Uint8Array | null,
  currRgba: Uint8ClampedArray,
  w: number,
  h: number
): { mad: number; thumb: Uint8Array } {
  const tw = 32;
  const th = 24;
  const thumb = new Uint8Array(tw * th);
  const stepX = Math.max(1, Math.floor(w / tw));
  const stepY = Math.max(1, Math.floor(h / th));
  let idx = 0;
  for (let ty = 0; ty < th; ty++) {
    const sy = Math.min(h - 1, ty * stepY);
    const row = sy * w;
    for (let tx = 0; tx < tw; tx++) {
      const sx = Math.min(w - 1, tx * stepX);
      const p = (row + sx) * 4;
      thumb[idx++] = (currRgba[p] * 77 + currRgba[p + 1] * 150 + currRgba[p + 2] * 29) >> 8;
    }
  }
  if (!prevThumb || prevThumb.length !== thumb.length) {
    return { mad: 0, thumb };
  }
  let diffSum = 0;
  for (let i = 0; i < thumb.length; i++) {
    diffSum += Math.abs(thumb[i] - prevThumb[i]);
  }
  return { mad: diffSum / thumb.length, thumb };
}

/**
 * Stateful Temporal Corner Stabilizer & 6-Gate Smart Auto-Capture Controller.
 *
 * Responsibilities:
 * 1) Velocity-aware per-corner One-Euro-style smoothing + 2-frame outlier jump rejection
 *    (zero micro-jitter when locked, fluid responsiveness when panning).
 * 2) Multi-frame sliding-window stability measurement across all 4 corners.
 * 3) Strict 6-condition Auto-Capture gate:
 *    document valid + corners stable + low camera motion + adequate lighting +
 *    sharp focus + low occlusion.
 */
export class TemporalCornerTracker {
  private cfg: TemporalTrackerConfig;
  private smoothedCorners: Quad | null = null;
  private pendingJumpCorners: Quad | null = null;
  private cornerHistory: Quad[] = [];
  private prevMotionThumb: Uint8Array | null = null;
  private smoothedMotionMad = 0;
  private lockFrames = 0;
  private missedFrames = 0;
  private steadyStartMs: number | null = null;
  private lastCaptureMs = 0;

  constructor(config?: Partial<TemporalTrackerConfig>) {
    this.cfg = { ...DEFAULT_TRACKER_CONFIG, ...(config ?? {}) };
  }

  public updateConfig(patch: Partial<TemporalTrackerConfig>): void {
    this.cfg = { ...this.cfg, ...patch };
  }

  public reset(): void {
    this.smoothedCorners = null;
    this.pendingJumpCorners = null;
    this.cornerHistory = [];
    this.prevMotionThumb = null;
    this.smoothedMotionMad = 0;
    this.lockFrames = 0;
    this.missedFrames = 0;
    this.steadyStartMs = null;
  }

  public getLockedCorners(): Quad | null {
    return this.smoothedCorners;
  }

  public markCaptured(nowMs = Date.now()): void {
    this.lastCaptureMs = nowMs;
    this.steadyStartMs = null;
  }

  /**
   * Feeds a new frame's detection result + optional raw RGBA buffer (for inter-frame motion MAD)
   * and returns the stabilized quad + 6-gate Auto-Capture decision.
   */
  public update(
    det: ScannerDetectionResult,
    options?: {
      autoCaptureEnabled?: boolean;
      nowMs?: number;
      frameRgba?: Uint8ClampedArray;
      frameW?: number;
      frameH?: number;
      /** Optional external IMU motion magnitude (0..25) when DeviceMotion is available */
      imuMotion?: number;
    }
  ): AutoCaptureEvaluation {
    const now = options?.nowMs ?? Date.now();
    const autoCaptureEnabled = Boolean(options?.autoCaptureEnabled);

    // Measure inter-frame pixel motion MAD
    let frameMad = det.quality.motionScore || 0;
    if (options?.frameRgba && options.frameW && options.frameH) {
      const m = computeFrameMotionMad(
        this.prevMotionThumb,
        options.frameRgba,
        options.frameW,
        options.frameH
      );
      this.prevMotionThumb = m.thumb;
      frameMad = m.mad;
    }
    if (typeof options?.imuMotion === 'number' && options.imuMotion > 0) {
      frameMad = Math.max(frameMad, options.imuMotion);
    }
    this.smoothedMotionMad = this.smoothedMotionMad * 0.55 + frameMad * 0.45;

    // Case 1: Detection missed on this frame -> hysteresis release so brief autofocus pulses don't drop lock
    if (!det.detected) {
      this.missedFrames++;
      this.pendingJumpCorners = null;
      this.steadyStartMs = null;
      const releaseLimit = this.lockFrames >= 5 ? 5 : 3;
      if (this.missedFrames >= releaseLimit) {
        this.lockFrames = 0;
        this.smoothedCorners = null;
        this.cornerHistory = [];
      }
      const tooDark = det.quality.meanBrightness > 0 && det.quality.meanBrightness < this.cfg.minBrightness;
      return {
        shouldCapture: false,
        progress: 0,
        reason: tooDark ? 'too-dark' : 'no-document',
        hintVi: tooDark
          ? 'Môi trường thiếu sáng — bật đèn flash hoặc đưa ra nơi sáng hơn'
          : det.detectionMode === 'screen'
          ? 'Hướng camera vào màn hình máy chiếu / slide cần chụp'
          : 'Đưa tài liệu nằm gọn trong khung hình',
        smoothedCorners: this.smoothedCorners,
        locked: this.smoothedCorners !== null,
        cornerStability: 0,
        motionScore: this.smoothedMotionMad,
      };
    }

    // Case 2: Valid detection -> stabilize 4 corners temporally
    this.missedFrames = 0;
    const prev = this.smoothedCorners;
    let nextCorners: Quad;

    if (!this.cfg.enableTemporalTracking || !prev) {
      nextCorners = det.corners.map((p) => ({ x: p.x, y: p.y })) as Quad;
      this.lockFrames = 1;
      this.pendingJumpCorners = null;
    } else {
      const dists = det.corners.map((pt, i) => Math.hypot(pt.x - prev[i].x, pt.y - prev[i].y));
      const meanMove = (dists[0] + dists[1] + dists[2] + dists[3]) * 0.25;
      const maxJump = Math.max(...dists);
      const isFirmlyLocked = this.lockFrames >= 3;

      // 2-frame outlier jump rejection: ignore transient 1-frame snap to stray background lines
      const isAbruptJump = isFirmlyLocked && (maxJump > 0.11 || meanMove > 0.075);
      if (isAbruptJump) {
        const agreesPending =
          this.pendingJumpCorners !== null &&
          quadCornerError(det.corners, this.pendingJumpCorners).mean < 0.065;
        if (!agreesPending) {
          this.pendingJumpCorners = det.corners;
          nextCorners = prev;
        } else {
          // Confirmed deliberate move to new document/angle -> smoothly converge
          this.pendingJumpCorners = null;
          this.lockFrames = 1;
          this.cornerHistory = [];
          nextCorners = det.corners.map((pt, i) => ({
            x: prev[i].x + (pt.x - prev[i].x) * 0.62,
            y: prev[i].y + (pt.y - prev[i].y) * 0.62,
          })) as Quad;
        }
      } else {
        this.pendingJumpCorners = null;
        this.lockFrames = Math.min(120, this.lockFrames + 1);
        const calmCount = dists.filter((d) => d < 0.015).length;

        // Adaptive One-Euro-style velocity deadband per corner
        nextCorners = det.corners.map((pt, i) => {
          const d = dists[i];
          let alpha: number;
          if (isFirmlyLocked && calmCount >= 3 && d > 0.065) {
            // Single-corner noise spike while other 3 corners are rock steady -> damp hard
            alpha = 0.08;
          } else if (d < 0.004) {
            // Sub-pixel tremor deadband -> virtually frozen
            alpha = 0.025;
          } else if (d < 0.01) {
            // 1px quantization shimmer zone -> calm lock
            alpha = isFirmlyLocked ? 0.1 : 0.22;
          } else if (d < 0.026) {
            // Gentle hand drift -> smooth tracking
            alpha = isFirmlyLocked ? 0.26 : 0.42;
          } else if (d < 0.06) {
            alpha = 0.5;
          } else {
            alpha = 0.68;
          }
          return {
            x: prev[i].x + (pt.x - prev[i].x) * alpha,
            y: prev[i].y + (pt.y - prev[i].y) * alpha,
          };
        }) as Quad;
      }
    }

    this.smoothedCorners = nextCorners;
    this.cornerHistory.push(nextCorners);
    if (this.cornerHistory.length > this.cfg.stabilityWindowFrames) {
      this.cornerHistory.shift();
    }

    // Evaluate multi-frame sliding-window corner dispersion
    let maxDispersion = 1;
    if (this.cornerHistory.length >= Math.min(4, this.cfg.stabilityWindowFrames)) {
      let maxD = 0;
      const latest = this.cornerHistory[this.cornerHistory.length - 1];
      for (let h = 0; h < this.cornerHistory.length - 1; h++) {
        const err = quadCornerError(latest, this.cornerHistory[h]).max;
        if (err > maxD) maxD = err;
      }
      maxDispersion = maxD;
    }
    const cornerStability = clamp(1 - maxDispersion / (this.cfg.maxCornerDispersion * 2.2), 0, 1);

    // === 6-CONDITION SMART AUTO-CAPTURE GATE ===
    let blockReason: AutoCaptureBlockReason = 'ready';
    let hintVi = '';

    if (now - this.lastCaptureMs < this.cfg.cooldownMs) {
      blockReason = 'cooldown';
    } else if (
      det.confidence < this.cfg.minConfidence ||
      det.documentScore < this.cfg.minDocumentScore
    ) {
      blockReason = 'low-confidence';
      hintVi =
        det.detectionMode === 'screen'
          ? 'Căn gọn 4 góc màn hình rõ nét hơn'
          : 'Đưa tài liệu rõ chữ vào giữa khung';
    } else if (det.quality.meanBrightness < this.cfg.minBrightness) {
      blockReason = 'too-dark';
      hintVi = 'Thiếu sáng — bật đèn flash hoặc tăng ánh sáng';
    } else if (det.quality.meanBrightness > this.cfg.maxBrightness) {
      blockReason = 'too-bright';
      hintVi = 'Quá chói sáng — nghiêng nhẹ máy tránh nguồn đèn';
    } else if (det.quality.glareRatio > this.cfg.maxGlareRatio) {
      blockReason = 'glare';
      hintVi = 'Cảnh báo lóa đèn mạnh — nghiêng nhẹ máy 10–15°';
    } else if (det.quality.sharpness < this.cfg.minSharpness) {
      blockReason = 'blurry';
      hintVi = 'Ảnh đang mờ — giữ chắc tay hoặc chạm lấy nét';
    } else if (det.quality.occlusionRatio > this.cfg.maxOcclusionRatio) {
      blockReason = 'occluded';
      hintVi = 'Mép tài liệu bị che hoặc sát viền — lùi nhẹ máy ra';
    } else if (this.smoothedMotionMad > this.cfg.maxMotionMad) {
      blockReason = 'camera-moving';
      hintVi = 'Đang rung máy — giữ yên điện thoại';
    } else if (
      this.cornerHistory.length < Math.min(4, this.cfg.stabilityWindowFrames) ||
      maxDispersion > this.cfg.maxCornerDispersion
    ) {
      blockReason = 'unstable-corners';
      hintVi = 'Đang khóa 4 góc — giữ yên máy';
    }

    if (!autoCaptureEnabled || blockReason !== 'ready') {
      this.steadyStartMs = null;
      return {
        shouldCapture: false,
        progress: 0,
        reason: blockReason,
        hintVi,
        smoothedCorners: nextCorners,
        locked: true,
        cornerStability,
        motionScore: this.smoothedMotionMad,
      };
    }

    // All 6 conditions passed! Advance temporal steady countdown
    if (this.steadyStartMs === null) {
      this.steadyStartMs = now;
    }
    const elapsed = now - this.steadyStartMs;
    const progress = clamp(Math.round((elapsed / this.cfg.holdDurationMs) * 100), 0, 100);
    const shouldCapture = elapsed >= this.cfg.holdDurationMs;
    if (shouldCapture) {
      this.lastCaptureMs = now;
      this.steadyStartMs = null;
    }

    return {
      shouldCapture,
      progress: shouldCapture ? 100 : progress,
      reason: 'ready',
      hintVi: shouldCapture ? 'Đang chụp...' : `Giữ yên để tự chụp (${progress}%)`,
      smoothedCorners: nextCorners,
      locked: true,
      cornerStability,
      motionScore: this.smoothedMotionMad,
    };
  }
}
