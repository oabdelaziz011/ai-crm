import { execSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import path from 'path';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import { visualizer } from 'rollup-plugin-visualizer';
import { defineConfig, type ServerOptions } from 'vite';
import { resolveManualChunk } from './src/lib/bundle/manual-chunks';

// Dedicated FE port — do not reuse API PORT (often 3001).
const port = Number(process.env.VITE_DEV_PORT ?? process.env.FRONTEND_PORT ?? 5180);
const basePath = process.env.BASE_PATH ?? '/';

function envFlagTrue(raw: string | undefined): boolean {
  const v = String(raw ?? '').trim().toLowerCase();
  return v === '1' || v === 'true' || v === 'yes' || v === 'on';
}

/** Optional local HTTPS via mkcert PEMs. Default remains HTTP. */
function resolveDevHttps(): ServerOptions['https'] | undefined {
  if (!envFlagTrue(process.env.LOGIN_APP_DEV_HTTPS) && !envFlagTrue(process.env.VITE_DEV_HTTPS)) {
    return undefined;
  }

  const certFile =
    String(process.env.LOGIN_APP_HTTPS_CERT ?? '').trim() ||
    path.resolve(import.meta.dirname, 'certs/local/localhost.pem');
  const keyFile =
    String(process.env.LOGIN_APP_HTTPS_KEY ?? '').trim() ||
    path.resolve(import.meta.dirname, 'certs/local/localhost-key.pem');

  if (!existsSync(certFile) || !existsSync(keyFile)) {
    throw new Error(
      [
        'LOGIN_APP_DEV_HTTPS is enabled but mkcert files are missing.',
        `  cert: ${certFile}`,
        `  key:  ${keyFile}`,
        'Run: pnpm --dir artifacts/login-app run certs:https',
      ].join('\n'),
    );
  }

  return {
    cert: readFileSync(certFile),
    key: readFileSync(keyFile),
  };
}

function resolveBuildSha(): string {
  const fromEnv = process.env.VERCEL_GIT_COMMIT_SHA || process.env.GITHUB_SHA || '';
  if (/^[0-9a-f]{7,40}$/i.test(fromEnv)) return fromEnv.toLowerCase();
  try {
    const sha = execSync('git rev-parse HEAD', { encoding: 'utf8' }).trim();
    if (/^[0-9a-f]{40}$/i.test(sha)) return sha.toLowerCase();
  } catch {
    /* build can proceed without a git checkout */
  }
  return 'unknown';
}

function buildIdentityPlugin() {
  const sha = resolveBuildSha();
  const fullSha = /^[0-9a-f]{40}$/i.test(sha) ? sha.toLowerCase() : sha;
  const releaseId = process.env.VALUEOR_RELEASE_ID?.trim() || fullSha;
  return {
    name: 'valueor-build-identity',
    apply: 'build' as const,
    transformIndexHtml(html: string) {
      return html.replace('</head>', `    <meta name="valueor-build" content="${fullSha}" />\n  </head>`);
    },
    generateBundle() {
      this.emitFile({
        type: 'asset' as const,
        fileName: 'version.json',
        source: `${JSON.stringify({
          service: 'login-app',
          sha: fullSha,
          commit: fullSha,
          release_id: releaseId,
        })}\n`,
      });
    },
  };
}

export default defineConfig(({ mode }) => {
  const analyzeBundle = mode === 'analyze';
  const https = resolveDevHttps();

  return {
  base: basePath,
  plugins: [
    react(),
    tailwindcss(),
    buildIdentityPlugin(),
    analyzeBundle &&
      visualizer({
        filename: path.resolve(import.meta.dirname, 'dist/bundle-stats.html'),
        gzipSize: true,
        brotliSize: true,
        open: false,
      }),
  ].filter(Boolean),
  resolve: {
    alias: [
      {
        find: '@',
        replacement: path.resolve(import.meta.dirname, 'src'),
      },
      {
        find: '@assets',
        replacement: path.resolve(
          import.meta.dirname,
          '..',
          '..',
          'attached_assets',
        ),
      },
      {
        find: '@workspace/platform-crypto/client',
        replacement: path.resolve(
          import.meta.dirname,
          '..',
          '..',
          'lib/platform-crypto/src/runtime-env-client.ts',
        ),
      },
      {
        find: '@workspace/platform-crypto/server',
        replacement: path.resolve(
          import.meta.dirname,
          '..',
          '..',
          'lib/platform-crypto/src/runtime-env-server.ts',
        ),
      },
      // Import-time safety for node:crypto references accidentally pulled into the client graph.
      {
        find: /^node:crypto$/,
        replacement: path.resolve(
          import.meta.dirname,
          'src/lib/stubs/node-crypto.browser.ts',
        ),
      },
    ],
    dedupe: ['react', 'react-dom'],
  },
  root: path.resolve(import.meta.dirname),
  build: {
    outDir: path.resolve(import.meta.dirname, 'dist/public'),
    emptyOutDir: true,
    rollupOptions: {
      output: {
        manualChunks(id) {
          return resolveManualChunk(id);
        },
      },
    },
  },
  optimizeDeps: {
    include: [
      'react-day-picker',
      'date-fns',
      'date-fns/locale',
    ],
  },
  server: {
    port,
    strictPort: true,
    host: '0.0.0.0',
    allowedHosts: true,
    ...(https ? { https } : {}),
    fs: {
      strict: true,
      // Allow reading local mkcert PEMs outside the Vite root denial list when customized.
      allow: [
        path.resolve(import.meta.dirname),
        path.resolve(import.meta.dirname, 'certs/local'),
      ],
    },
  },
  preview: {
    port,
    host: '0.0.0.0',
    allowedHosts: true,
    ...(https ? { https } : {}),
  },
  };
});
