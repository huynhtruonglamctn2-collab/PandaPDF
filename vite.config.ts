import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import {execFile} from 'child_process';
import * as esbuild from 'esbuild';
import fs from 'fs';
import path from 'path';
import {defineConfig} from 'vite';
import {VitePWA} from 'vite-plugin-pwa';

export default defineConfig(() => {
  const rootDir = import.meta.dirname;
  const rawBase = process.env.VITE_BASE_PATH || '/';
  const basePath = rawBase.endsWith('/') ? rawBase : `${rawBase}/`;
  const buildDate = new Date();
  const buildTimeIso = buildDate.toISOString();
  const buildId = String(buildDate.getTime());

  const getLatestSourceVersion = () => {
    try {
      const srcDir = path.resolve(rootDir, 'src');
      let latestMs = buildDate.getTime();
      const walk = (dir: string) => {
        for (const entry of fs.readdirSync(dir, {withFileTypes: true})) {
          const full = path.join(dir, entry.name);
          if (entry.isDirectory()) {
            walk(full);
          } else {
            const mtime = fs.statSync(full).mtimeMs;
            if (mtime > latestMs) latestMs = mtime;
          }
        }
      };
      if (fs.existsSync(srcDir)) walk(srcDir);
      const latestDate = new Date(Math.round(latestMs));
      return {
        buildId: String(Math.round(latestMs)),
        buildTime: latestDate.toISOString(),
      };
    } catch {
      return {buildId, buildTime: buildTimeIso};
    }
  };

  return {
    base: basePath,
    define: {
      __APP_BUILD_ID__: JSON.stringify(buildId),
      __APP_BUILD_TIME__: JSON.stringify(buildTimeIso),
    },
    plugins: [
      react(),
      tailwindcss(),
      VitePWA({
        registerType: 'autoUpdate',
        includeAssets: ['favicon.png', 'icon.svg', 'apple-touch-icon.png', 'pwa-192x192.png', 'pwa-512x512.png', 'pwa-maskable-512x512.png', 'welcome-panda-opt.jpg'],
        manifest: {
          id: basePath,
          name: 'PandaPDF — Quét & Công Cụ PDF',
          short_name: 'PandaPDF',
          description: 'Ứng dụng quét tài liệu và bộ công cụ xử lý PDF toàn diện chủ đề gấu trúc dễ thương.',
          theme_color: '#2F855A',
          background_color: '#F7F9F5',
          display: 'standalone',
          start_url: basePath,
          scope: basePath,
          icons: [
            {
              src: 'pwa-192x192.png',
              sizes: '192x192',
              type: 'image/png',
              purpose: 'any',
            },
            {
              src: 'pwa-512x512.png',
              sizes: '512x512',
              type: 'image/png',
              purpose: 'any',
            },
            {
              src: 'pwa-maskable-512x512.png',
              sizes: '512x512',
              type: 'image/png',
              purpose: 'maskable',
            },
          ],
        },
        workbox: {
          cleanupOutdatedCaches: true,
          skipWaiting: true,
          clientsClaim: true,
          globPatterns: ['**/*.{js,css,html,ico,png,svg,jpg,woff,woff2,mjs}'],
          globIgnores: ['**/pandapdf-standalone.html', '**/version.json'],
          navigateFallbackDenylist: [/pandapdf-standalone\.html/, /version\.json/],
          maximumFileSizeToCacheInBytes: 5 * 1024 * 1024,
          runtimeCaching: [
            {
              urlPattern: /^https:\/\/fonts\.googleapis\.com\/.*/i,
              handler: 'CacheFirst',
              options: {
                cacheName: 'google-fonts-cache',
                expiration: {
                  maxEntries: 120,
                  maxAgeSeconds: 60 * 60 * 24 * 365,
                },
                cacheableResponse: {
                  statuses: [0, 200],
                },
              },
            },
            {
              urlPattern: /^https:\/\/fonts\.gstatic\.com\/.*/i,
              handler: 'CacheFirst',
              options: {
                cacheName: 'gstatic-fonts-cache',
                expiration: {
                  maxEntries: 400,
                  maxAgeSeconds: 60 * 60 * 24 * 365,
                },
                cacheableResponse: {
                  statuses: [0, 200],
                },
              },
            },
          ],
        },
        devOptions: {
          enabled: false,
        },
      }),
      // Copies src/assets into dist/ so root-relative URLs like
      // "/src/assets/images/..." (e.g. generate_image output) still resolve
      // in production builds. Do not remove.
      {
        name: 'copy-unbundled-src-assets',
        apply: 'build',
        closeBundle(error?: Error): void {
          if (error) {
            return;
          }
          const distDir = path.resolve(rootDir, 'dist');
          const srcAssets = path.resolve(rootDir, 'src/assets');
          const distAssets = path.resolve(distDir, 'src/assets');
          if (fs.existsSync(distDir) && fs.existsSync(srcAssets)) {
            fs.cpSync(srcAssets, distAssets, {recursive: true, force: true});
          }
        },
      },
      // Emits and serves an uncached /version.json so installed mobile PWAs can detect & apply updates immediately
      {
        name: 'app-version-manifest',
        configureServer(server) {
          server.middlewares.use('/version.json', (_req, res) => {
            res.setHeader('Content-Type', 'application/json; charset=utf-8');
            res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
            res.setHeader('Pragma', 'no-cache');
            res.end(JSON.stringify(getLatestSourceVersion()));
          });
        },
        closeBundle(error?: Error): void {
          if (error) return;
          const distDir = path.resolve(rootDir, 'dist');
          if (!fs.existsSync(distDir)) return;
          fs.writeFileSync(
            path.join(distDir, 'version.json'),
            JSON.stringify({buildId, buildTime: buildTimeIso}, null, 2),
            'utf-8'
          );
        },
      },
      // Builds a self-contained single-file HTML version of the app at
      // dist/pandapdf-standalone.html and serves it in dev mode at /pandapdf-standalone.html
      // (auto-building on demand if dist/ was cleared on container cold start or src/ changed).
      {
        name: 'generate-standalone-html',
        configureServer(server) {
          let pendingBuild: Promise<void> | null = null;
          const ensureStandaloneBuilt = async (standalonePath: string) => {
            const latestSrcMs = Number(getLatestSourceVersion().buildId) || 0;
            if (fs.existsSync(standalonePath)) {
              const outMs = fs.statSync(standalonePath).mtimeMs;
              if (outMs >= latestSrcMs - 1000) return;
            }
            if (!pendingBuild) {
              pendingBuild = new Promise<void>((resolve, reject) => {
                const viteBin = path.resolve(rootDir, 'node_modules/.bin/vite');
                execFile(
                  viteBin,
                  ['build'],
                  {cwd: rootDir, maxBuffer: 10 * 1024 * 1024},
                  (err) => {
                    if (err) reject(err);
                    else resolve();
                  }
                );
              }).finally(() => {
                pendingBuild = null;
              });
            }
            await pendingBuild;
          };

          server.middlewares.use('/pandapdf-standalone.html', (req, res, next) => {
            const standalonePath = path.resolve(rootDir, 'dist/pandapdf-standalone.html');
            if (req.method !== 'GET' && req.method !== 'HEAD') {
              next();
              return;
            }
            ensureStandaloneBuilt(standalonePath)
              .then(() => {
                if (!fs.existsSync(standalonePath)) {
                  res.statusCode = 503;
                  res.end('Standalone HTML bundle unavailable');
                  return;
                }
                res.setHeader('Content-Type', 'text/html; charset=utf-8');
                res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
                res.setHeader('X-PandaPDF-Standalone', '1');
                if (req.method === 'HEAD') {
                  res.end();
                  return;
                }
                fs.createReadStream(standalonePath).pipe(res);
              })
              .catch((err) => {
                res.statusCode = 500;
                res.setHeader('Content-Type', 'text/plain; charset=utf-8');
                res.end(`Failed to build standalone HTML: ${err?.message || 'unknown error'}`);
              });
          });
        },
        closeBundle(error?: Error): void {
          if (error) return;
          const distDir = path.resolve(rootDir, 'dist');
          const indexHtmlPath = path.join(distDir, 'index.html');
          const assetsDir = path.join(distDir, 'assets');
          if (!fs.existsSync(indexHtmlPath) || !fs.existsSync(assetsDir)) return;

          let html = fs.readFileSync(indexHtmlPath, 'utf-8');

          // Remove PWA manifest, modulepreload, & service-worker tags for standalone universal use
          html = html
            .replace(/<link[^>]+rel=["']manifest["'][^>]*>/gi, '')
            .replace(/<link[^>]+rel=["']modulepreload["'][^>]*>/gi, '')
            .replace(/<script[^>]+id=["']vite-plugin-pwa:register-sw["'][^>]*><\/script>/gi, '')
            .replace(/<link[^>]+rel=["']apple-touch-icon["'][^>]*>/gi, '');

          // Inline PNG or SVG favicon if present
          const faviconPngPath = path.join(distDir, 'favicon.png');
          const iconSvgPath = path.join(distDir, 'icon.svg');
          if (fs.existsSync(faviconPngPath)) {
            const pngB64 = fs.readFileSync(faviconPngPath).toString('base64');
            html = html.replace(
              /<link[^>]+href=["'][^"']*favicon\.png["'][^>]*>/i,
              () => `<link rel="icon" type="image/png" href="data:image/png;base64,${pngB64}" />`
            );
          } else if (fs.existsSync(iconSvgPath)) {
            const svgB64 = fs.readFileSync(iconSvgPath).toString('base64');
            html = html.replace(
              /<link[^>]+href=["'][^"']*icon\.svg["'][^>]*>/i,
              () => `<link rel="icon" type="image/svg+xml" href="data:image/svg+xml;base64,${svgB64}" />`
            );
          }

          // Inline main CSS stylesheet (works with both "/" and subpath bases like "/PandaPDF/")
          html = html.replace(
            /<link[^>]+rel=["']stylesheet["'][^>]+href=["'][^"']*\/(assets\/[^"']+\.css)["'][^>]*>/gi,
            (_match, relCssPath: string) => {
              const cssPath = path.join(distDir, relCssPath);
              if (!fs.existsSync(cssPath)) return '';
              const cssText = fs
                .readFileSync(cssPath, 'utf-8')
                .replace(/<\/style/gi, () => '<\\/style');
              return `<style>${cssText}</style>`;
            }
          );

          // Bundle pdf.worker.min-*.mjs into a universal classic IIFE (works in both Web Worker & main-thread fallback on file://)
          const assetFiles = fs.readdirSync(assetsDir);
          const workerFile = assetFiles.find((f) => /^pdf\.worker\.min.*\.mjs$/i.test(f));
          let workerTag = '';
          if (workerFile) {
            const workerPath = path.join(assetsDir, workerFile);
            const bundledWorker = esbuild.buildSync({
              entryPoints: [workerPath],
              bundle: true,
              write: false,
              format: 'iife',
              platform: 'browser',
              target: ['es2020'],
              minify: true,
              define: {
                'import.meta.url': '""',
              },
              logLevel: 'silent',
            });
            const workerCode = bundledWorker.outputFiles[0]?.text ?? fs.readFileSync(workerPath, 'utf-8');
            const workerB64 = Buffer.from(workerCode, 'utf-8').toString('base64');
            workerTag = `<script type="text/plain" id="pandapdf-pdf-worker">${workerB64}</script>`;
          }

          // Prepare base64 replacements for bundled Panda images & custom logo
          const srcImagesDir = path.resolve(rootDir, 'src/assets/images');
          const imageReplacements: [string, string][] = [];
          const pushAssetRepl = (relPath: string, dataUrl: string) => {
            imageReplacements.push([`${basePath}${relPath}`, dataUrl]);
            if (basePath !== '/') {
              imageReplacements.push([`/${relPath}`, dataUrl]);
            }
          };
          if (fs.existsSync(srcImagesDir)) {
            for (const imgFile of fs.readdirSync(srcImagesDir)) {
              const fullImgPath = path.join(srcImagesDir, imgFile);
              if (!fs.statSync(fullImgPath).isFile()) continue;
              const ext = path.extname(imgFile).toLowerCase();
              const mime =
                ext === '.png'
                  ? 'image/png'
                  : ext === '.webp'
                  ? 'image/webp'
                  : ext === '.svg'
                  ? 'image/svg+xml'
                  : 'image/jpeg';
              const b64 = fs.readFileSync(fullImgPath).toString('base64');
              pushAssetRepl(`src/assets/images/${imgFile}`, `data:${mime};base64,${b64}`);
            }
          }
          // Inline the custom Panda logo (crisp 512px PNG)
          const optimizedLogoPath = path.join(distDir, 'pwa-maskable-512x512.png');
          if (fs.existsSync(optimizedLogoPath)) {
            const logoB64 = fs.readFileSync(optimizedLogoPath).toString('base64');
            pushAssetRepl('pwa-maskable-512x512.png', `data:image/png;base64,${logoB64}`);
          }
          // Inline the Welcome Screen Panda artwork (optimized 900px JPEG)
          const optimizedWelcomePath = path.join(distDir, 'welcome-panda-opt.jpg');
          if (fs.existsSync(optimizedWelcomePath)) {
            const welcomeB64 = fs.readFileSync(optimizedWelcomePath).toString('base64');
            pushAssetRepl('welcome-panda-opt.jpg', `data:image/jpeg;base64,${welcomeB64}`);
          }

          // Bundle the entry module + all dynamic chunks (html2canvas, purify, canvg) into ONE classic IIFE <script>
          // so clicking the exported .html runs immediately on file:// AND any web server with zero module/CORS errors.
          let inlinedClassicScript = '';
          html = html.replace(
            /<script[^>]+type=["']module["'][^>]+src=["'][^"']*\/(assets\/[^"']+\.js)["'][^>]*><\/script>/gi,
            (_match, relJsPath: string) => {
              const jsPath = path.join(distDir, relJsPath);
              if (!fs.existsSync(jsPath)) return '';
              const bundledApp = esbuild.buildSync({
                entryPoints: [jsPath],
                bundle: true,
                write: false,
                format: 'iife',
                platform: 'browser',
                target: ['es2020'],
                minify: true,
                banner: {
                  js: 'var __PANDA_META_URL__=(typeof document!=="undefined"&&document.baseURI)||window.location.href;',
                },
                define: {
                  'import.meta.url': '__PANDA_META_URL__',
                  'import.meta.resolve': 'undefined',
                },
                logLevel: 'silent',
              });
              let jsCode = bundledApp.outputFiles[0]?.text ?? fs.readFileSync(jsPath, 'utf-8');
              for (const [assetUrl, dataUrl] of imageReplacements) {
                jsCode = jsCode.split(assetUrl).join(dataUrl);
              }
              jsCode = jsCode.replace(/<\/script/gi, () => '<\\/script');
              inlinedClassicScript = `<script>${jsCode}</script>`;
              return '';
            }
          );

          const injection = [workerTag, inlinedClassicScript].filter(Boolean).join('\n');
          // IMPORTANT: Use a callback function so special `$&`, `` $` ``, `$'`, `$$` sequences
          // inside the minified JS bundle are NEVER expanded by String.prototype.replace!
          html = html.replace('</body>', () => `${injection}\n</body>`);

          fs.writeFileSync(path.join(distDir, 'pandapdf-standalone.html'), html, 'utf-8');
        },
      },
    ],
    // Pre-bundle pre-installed React hook libraries at boot so lazy discovery
    // with HMR disabled cannot split React across mismatched .vite/deps hashes.
    optimizeDeps: {
      include: ['react', 'react-dom', 'react-dom/client', 'lucide-react'],
    },
    resolve: {
      dedupe: ['react', 'react-dom'],
      alias: {
        '@': path.resolve(rootDir, '.'),
      },
    },
    server: {
      // HMR is disabled in AI Studio via DISABLE_HMR env var.
      // Do not modify—file watching is disabled to prevent flickering during agent edits.
      hmr: process.env.DISABLE_HMR !== 'true',
      // Disable file watching when DISABLE_HMR is true to save CPU during agent edits.
      watch: process.env.DISABLE_HMR === 'true' ? null : {},
    },
  };
});
