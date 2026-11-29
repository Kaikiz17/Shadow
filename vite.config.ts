import { copyFileSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import { defineConfig, type Plugin } from "vite";
import { VitePWA } from "vite-plugin-pwa";

const root = path.dirname(fileURLToPath(import.meta.url));

function resolveBase(): string {
  const fromEnv = process.env.VITE_BASE?.trim();
  if (fromEnv) return fromEnv.endsWith("/") ? fromEnv : `${fromEnv}/`;
  if (process.env.GITHUB_PAGES !== "true") return "/";
  const repo = (process.env.GITHUB_REPOSITORY ?? "").split("/")[1] ?? "";
  if (!repo || repo.endsWith(".github.io")) return "/";
  return `/${repo}/`;
}

const base = resolveBase();
const pages = process.env.GITHUB_PAGES === "true" || process.env.VITE_MODEL_SOURCE === "huggingface";
const wakeOrigin = (process.env.VITE_WAKE_ORIGIN ?? "").trim().replace(/\/$/, "");
const connectSrc = [
  "connect-src 'self' https://*.trycloudflare.com",
  pages ? "https://huggingface.co https://*.huggingface.co https://*.hf.co" : "",
  wakeOrigin,
].filter(Boolean).join(" ");

const CSP = [
  "default-src 'self'",
  "script-src 'self' 'wasm-unsafe-eval'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob:",
  "font-src 'self'",
  connectSrc,
  "worker-src 'self' blob:",
  "child-src 'self' blob:",
  "manifest-src 'self'",
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'self'",
].join("; ");

const HEADER_CSP = `${CSP}; frame-ancestors 'none'`;

const SECURITY_HEADERS: { key: string; value: string }[] = [
  { key: "Content-Security-Policy", value: HEADER_CSP },
  { key: "Referrer-Policy", value: "no-referrer" },
  { key: "X-Content-Type-Options", value: "nosniff" },
  { key: "Cross-Origin-Opener-Policy", value: "same-origin" },
  { key: "Cross-Origin-Embedder-Policy", value: "require-corp" },
  { key: "Cross-Origin-Resource-Policy", value: "same-origin" },
  { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=()" },
];

function applyHeaders(res: { setHeader: (name: string, value: string) => void }) {
  for (const header of SECURITY_HEADERS) res.setHeader(header.key, header.value);
}

function prepareStaticRequest(req: { url?: string; headers: Record<string, string | string[] | undefined> }) {
  const url = req.url ?? "";
  if (url.includes("/models/") || url.includes("/ort/")) {
    delete req.headers["accept-encoding"];
  }
}

function stripOversize(dir: string) {
  let entries: string[] = [];
  try {
    entries = readdirSync(dir);
  } catch {
    return;
  }
  for (const name of entries) {
    const full = path.join(dir, name);
    const info = statSync(full);
    if (info.isDirectory()) {
      stripOversize(full);
      continue;
    }
    const tooBig = info.size > 45 * 1024 * 1024;
    const weights = name.endsWith(".onnx") || name.endsWith(".onnx_data");
    if (tooBig || weights) rmSync(full);
  }
}

function securityPlugin(): Plugin {
  return {
    name: "shadow-security",
    transformIndexHtml(html) {
      return html.replaceAll("__SHADOW_CSP__", CSP);
    },
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        prepareStaticRequest(req);
        applyHeaders(res);
        next();
      });
    },
    configurePreviewServer(server) {
      server.middlewares.use((req, res, next) => {
        prepareStaticRequest(req);
        applyHeaders(res);
        next();
      });
    },
    buildStart() {
      const headerFile = ["/*", ...SECURITY_HEADERS.map((header) => `  ${header.key}: ${header.value}`), "", "/cloud.json", "  Cache-Control: no-store, no-cache, must-revalidate", ""].join("\n");
      writeFileSync(path.join(root, "public/_headers"), headerFile);
      writeFileSync(
        path.join(root, "vercel.json"),
        `${JSON.stringify({ headers: [{ source: "/(.*)", headers: SECURITY_HEADERS }] }, null, 2)}\n`,
      );
      const src = path.join(root, "node_modules/onnxruntime-web/dist");
      const dest = path.join(root, "public/ort");
      mkdirSync(dest, { recursive: true });
      const keep = new Set([
        "ort-wasm-simd-threaded.asyncify.mjs",
        "ort-wasm-simd-threaded.asyncify.wasm",
      ]);
      for (const name of readdirSync(src)) {
        if (keep.has(name)) copyFileSync(path.join(src, name), path.join(dest, name));
      }
    },
    closeBundle() {
      if (!pages) return;
      const dist = path.join(root, "dist");
      stripOversize(dist);
      const manifestPath = path.join(dist, "manifest.webmanifest");
      try {
        const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
        manifest.start_url = base;
        manifest.scope = base;
        writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`);
      } catch {
        // A missing manifest is a build failure only if the file was supposed to ship.
      }
    },
  };
}

export default defineConfig({
  base,
  plugins: [
    react(),
    tailwindcss(),
    securityPlugin(),
    VitePWA({
      base,
      strategies: "injectManifest",
      srcDir: "src",
      filename: "sw.js",
      injectRegister: false,
      manifest: false,
      injectManifest: {
        rollupFormat: "iife",
        globPatterns: ["**/*.{js,css,html,svg,png,ico,webmanifest,wasm,mjs,woff2}"],
        globIgnores: ["**/models/**", "**/*.onnx", "**/*.onnx_data", "assets/*.wasm", "**/cloud.json"],
        maximumFileSizeToCacheInBytes: 32 * 1024 * 1024,
      },
    }),
  ],
  worker: { format: "es" },
  server: { host: "0.0.0.0", port: 47291, strictPort: true },
  preview: { host: "0.0.0.0", port: 47291, strictPort: true },
});
