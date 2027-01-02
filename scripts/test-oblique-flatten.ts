/**
 * 3D Pinhole Camera Oblique Flattening Verification Test
 *
 * Projects a real 3D A4 sheet (210×297mm, aspect=0.7071) and ID card (85.6×54mm, aspect=1.5852)
 * through a phone camera at single-axis pitch tilts (30°, 45°, 52°), single-axis yaw tilt (35°),
 * and dual-axis diagonal tilt (35° pitch + 25° yaw), verifying that `estimateTrueRectAspect`
 * and `resolveWarpOutputSize` recover the true perpendicular proportions (< 2.5% error)
 * without shrinking the sharp axis!
 *
 * Run: npx tsx scripts/test-oblique-flatten.ts
 */
import { Quad, estimateTrueRectAspect, resolveWarpOutputSize } from '../src/lib/scanner';

const IMG_W = 1500;
const IMG_H = 2000;
const PHONE_F = 0.78 * IMG_H; // Typical phone main camera (~26-28mm eq)

function project3DRect(
  physW: number,
  physH: number,
  pitchDeg: number,
  yawDeg: number,
  distZ = 520,
  f = PHONE_F
): { px: [number, number][]; norm: Quad } {
  const rx = (pitchDeg * Math.PI) / 180;
  const ry = (yawDeg * Math.PI) / 180;
  const cx = Math.cos(rx),
    sx = Math.sin(rx);
  const cy = Math.cos(ry),
    sy = Math.sin(ry);

  const hw = physW / 2;
  const hh = physH / 2;
  // TL, TR, BR, BL in sheet plane (z=0, y-down)
  const pts3D: [number, number, number][] = [
    [-hw, -hh, 0],
    [hw, -hh, 0],
    [hw, hh, 0],
    [-hw, hh, 0],
  ];

  const px: [number, number][] = pts3D.map(([x, y, z]) => {
    // Rotate X (pitch)
    const y1 = y * cx - z * sx;
    const z1 = y * sx + z * cx;
    // Rotate Y (yaw)
    const x2 = x * cy + z1 * sy;
    const z2 = -x * sy + z1 * cy + distZ;
    const u = IMG_W * 0.5 + (f * x2) / z2;
    const v = IMG_H * 0.5 + (f * y1) / z2;
    return [u, v];
  });

  const norm = px.map(([u, v]) => ({ x: u / IMG_W, y: v / IMG_H })) as Quad;
  return { px, norm };
}

let pass = 0;
let fail = 0;
function check(name: string, ok: boolean, detail: string) {
  if (ok) pass++;
  else fail++;
  console.log(`${ok ? '✅' : '❌'} ${name} — ${detail}`);
}

const A4_ASPECT = 210 / 297; // 0.7071
const ID_ASPECT = 85.6 / 54; // 1.5852

const cases: { name: string; w: number; h: number; pitch: number; yaw: number; fScale?: number }[] = [
  { name: '0° top-down A4', w: 210, h: 297, pitch: 0, yaw: 0 },
  { name: '30° single-axis pitch A4', w: 210, h: 297, pitch: 30, yaw: 0 },
  { name: '45° single-axis pitch A4 (classic desk tilt)', w: 210, h: 297, pitch: 45, yaw: 0 },
  { name: '52° steep single-axis pitch A4', w: 210, h: 297, pitch: 52, yaw: 0 },
  { name: '35° single-axis yaw A4 (side angle)', w: 210, h: 297, pitch: 0, yaw: 35 },
  { name: '35° pitch + 25° yaw diagonal A4', w: 210, h: 297, pitch: 35, yaw: 25 },
  { name: '40° pitch A4 on slightly wider 24mm lens (f=0.70)', w: 210, h: 297, pitch: 40, yaw: 0, fScale: 0.7 },
  { name: '40° pitch landscape ID card', w: 85.6, h: 54, pitch: 40, yaw: 0 },
];

for (const c of cases) {
  const trueAspect = c.w / c.h;
  const f = (c.fScale ?? 0.78) * IMG_H;
  const { px, norm } = project3DRect(c.w, c.h, c.pitch, c.yaw, 520, f);
  const est = estimateTrueRectAspect(px, IMG_W, IMG_H);
  const errPct = (Math.abs(est - trueAspect) / trueAspect) * 100;
  const tol = c.fScale ? 6.5 : 2.0;
  check(
    c.name,
    errPct <= tol,
    `true=${trueAspect.toFixed(4)} est=${est.toFixed(4)} err=${errPct.toFixed(2)}% (limit ${tol}%)`
  );

  if (c.pitch === 45 && c.yaw === 0) {
    const sized = resolveWarpOutputSize(IMG_W, IMG_H, norm, { aspectPreset: 'auto', maxDimension: 3508 });
    const outAspect = sized.outW / sized.outH;
    const botW = Math.hypot(px[2][0] - px[3][0], px[2][1] - px[3][1]);
    check(
      '45° pitch warp expands foreshortened height & preserves sharp width',
      sized.outW >= botW * 0.99 && Math.abs(outAspect - A4_ASPECT) / A4_ASPECT < 0.02,
      `botW=${botW.toFixed(0)}px -> output=${sized.outW}×${sized.outH} (aspect=${outAspect.toFixed(4)})`
    );
  }
}

console.log(`\n${fail === 0 ? '🎉 ALL OBLIQUE FLATTEN TESTS PASSED' : '⚠️ SOME FAILED'} — ${pass}/${pass + fail}`);
if (fail > 0) process.exit(1);
