import { CornerPoint, FilterPreset, InkLayerOptions, ScanAspectPreset } from '../../types';

export type Quad = [CornerPoint, CornerPoint, CornerPoint, CornerPoint];

export type ScanDetectionMode = 'document' | 'screen';

/**
 * Independent feature toggles allowing any CV module to be enabled/disabled
 * for side-by-side quality & latency comparison without breaking the pipeline.
 */
export interface ScannerPipelineFlags {
  /** Stage A: Multi-threshold Canny + Contour + Douglas-Peucker polygon candidate generator */
  enableContourDetector: boolean;
  /** Stage B: Directional Line-Segment / Hough + Trimmed-RANSAC quad generator */
  enableLineDetector: boolean;
  /** Stage C: Center-Outward Anchor-Edge & Paper-on-Paper crease candidate generator */
  enableAnchorEdgeDetector: boolean;
  /** Text-region, stroke-density & table-structure scoring (rejects empty desks/placemats/floors) */
  enableTextRegionScoring: boolean;
  /** Harris/Shi-Tomasi corner support scoring + sub-pixel corner snap */
  enableCornerFeatureScoring: boolean;
  /** 2D Iterative Trimmed-RANSAC line refitting (position + slope) on all 4 edges */
  enableSubpixelCornerRefinement: boolean;
  /** Temporal One-Euro / velocity-aware stabilization + outlier rejection */
  enableTemporalTracking: boolean;
  /** Overlapping paper-stack isolation (crease barrier, internal crossing penalty & text-angle lock) */
  enableTopSheetStackIsolation: boolean;
  /** Optional edge-preserving bilateral denoising before enhancement */
  enableAutoDenoise: boolean;
}

export const DEFAULT_SCANNER_FLAGS: ScannerPipelineFlags = {
  enableContourDetector: true,
  enableLineDetector: true,
  enableAnchorEdgeDetector: true,
  enableTextRegionScoring: true,
  enableCornerFeatureScoring: true,
  enableSubpixelCornerRefinement: true,
  enableTemporalTracking: true,
  enableTopSheetStackIsolation: true,
  enableAutoDenoise: false,
};

export interface FrameQualityMetrics {
  /** Center-weighted Laplacian variance (higher = sharper optical focus) */
  sharpness: number;
  /** Fraction (0..1) of blown-out specular glare pixels in interior */
  glareRatio: number;
  /** Mean luminance (0..255) of the detected document/screen interior */
  meanBrightness: number;
  /** Global inter-frame motion MAD (0..255, lower = steadier camera) */
  motionScore: number;
  /** Estimated edge occlusion / frame-clipping severity (0 = clear, 1 = severely occluded) */
  occlusionRatio: number;
  /** Estimated high-ISO sensor noise sigma (0..40) */
  noiseLevel: number;
}

export interface CandidateScoreBreakdown {
  source: 'contour' | 'line-hough' | 'anchor-edge' | 'region-grow';
  edgeSupport: number;
  cornerSupport: number;
  textStructureScore: number;
  interiorCoherence: number;
  geometryScore: number;
  temporalPrior: number;
  occlusionPenalty: number;
  totalScore: number;
}

export interface CandidateQuad {
  corners: Quad;
  breakdown: CandidateScoreBreakdown;
}

export interface ScannerDetectionOptions {
  /** Maximum working dimension for initial fast detection (default 260 live / 440 still) */
  maxSide?: number;
  /** Document Mode (A4/receipt/notes) vs Screen Mode (projector/monitor/slides) */
  detectionMode?: ScanDetectionMode;
  /** Optional focal seed point (default center 0.5, 0.5) */
  seedPoint?: CornerPoint;
  /** Previously locked corners for temporal continuity prior */
  prevCorners?: Quad;
  /** True when the live tracker has firmly locked onto prevCorners (raises sticky hysteresis) */
  trackingLocked?: boolean;
  /** Fast Lock & Track frame: refine & score prevCorners locally first, falling back to full search only if lock is lost */
  trackOnly?: boolean;
  /** Override Stage-4 subpixel edge refitting search radius (default 0.032; tighter 0.018 when live-locked) */
  refineSearchPct?: number;
  /** Glossy plastic sleeve glare-suppression mode */
  plasticSleeve?: boolean;
  /** Per-module algorithm toggles for comparison & tuning */
  flags?: Partial<ScannerPipelineFlags>;
  /** Include top ranked candidates in result for diagnostics/benchmarking */
  includeDiagnostics?: boolean;
}

export interface ScannerDetectionResult {
  corners: Quad;
  detected: boolean;
  confidence: number; // 0..1
  /** Semantic document/screen likelihood (0..1) distinguishing true documents from random rectangles */
  documentScore: number;
  /** Detection mode used */
  detectionMode: ScanDetectionMode;
  /** Winning candidate generator */
  winnerSource?: CandidateScoreBreakdown['source'];
  /** Inline frame quality metrics computed with zero extra image readback */
  quality: FrameQualityMetrics;
  /** Processing latency in milliseconds */
  processingMs: number;
  /** Convenience top-level aliases kept compatible with legacy CornerDetectionResult */
  sharpness: number;
  glareRatio: number;
  /** Optional ranked candidates & winning breakdown */
  candidates?: CandidateQuad[];
}

export type AutoCaptureBlockReason =
  | 'ready'
  | 'no-document'
  | 'low-confidence'
  | 'unstable-corners'
  | 'camera-moving'
  | 'too-dark'
  | 'too-bright'
  | 'blurry'
  | 'occluded'
  | 'glare'
  | 'cooldown';

export interface AutoCaptureEvaluation {
  shouldCapture: boolean;
  /** 0..100 countdown progress when all gates pass */
  progress: number;
  reason: AutoCaptureBlockReason;
  /** User-facing Vietnamese HUD hint */
  hintVi: string;
  /** Smoothed display-ready corners (null when not locked) */
  smoothedCorners: Quad | null;
  locked: boolean;
  /** True once corners have stayed locked >= 4 frames so camera can switch to Lock & Track Mode */
  firmlyLocked?: boolean;
  cornerStability: number; // 0..1 (1 = rock steady)
  motionScore: number;
}

export interface ImageEnhanceConfig {
  filter: FilterPreset;
  brightness: number;
  contrast: number;
  sharpness?: number;
  denoiseStrength?: number; // 0..1
  claheClipLimit?: number; // 1.2..4.5
  adaptiveThresholdK?: number; // 0.08..0.45 (Sauvola k)
  inkLayer?: InkLayerOptions;
  detectionMode?: ScanDetectionMode;
}

export interface PerspectiveWarpOptions {
  corners: Quad;
  aspectPreset?: ScanAspectPreset;
  detectionMode?: ScanDetectionMode;
  maxDimension?: number;
  autoTrimBorder?: boolean;
  useBicubic?: boolean;
}
