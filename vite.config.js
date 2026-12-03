import { defineConfig } from "vite";
import { resolve } from "node:path";
import { VitePWA } from "vite-plugin-pwa";

const build = new Date().toISOString().replace(/[-:T]/g, "").slice(0, 12);

export default defineConfig({
  // Served from https://ourokan.github.io/nyc-trip-planner/
  base: "/nyc-trip-planner/",
  define: { __BUILD__: JSON.stringify(build) },
  build: {
    rollupOptions: {
      input: {
        index: resolve(__dirname, "index.html"),
        itinerary: resolve(__dirname, "itinerary.html"),
        settle: resolve(__dirname, "settle.html"),
      },
    },
  },
  plugins: [
    VitePWA({
      registerType: "autoUpdate",
      manifest: false,   // public/manifest.webmanifest is the manifest
      includeAssets: ["icon-192.png", "icon-512.png", "icon-maskable-512.png", "apple-touch-icon.png", "manifest.webmanifest"],
      workbox: {
        // Every built page and asset is precached by hash, so a new deploy never serves a stale script.
        globPatterns: ["**/*.{js,css,html,png,webmanifest}"],
        navigateFallback: null,
        cleanupOutdatedCaches: true,
        runtimeCaching: [
          { // Trip data: network first, last copy when offline or very slow (one bar in a subway station).
            urlPattern: ({ url }) => url.hostname.endsWith(".supabase.co") && url.pathname.startsWith("/rest/v1/"),
            handler: "NetworkFirst",
            options: { cacheName: "data-v2", networkTimeoutSeconds: 5, expiration: { maxEntries: 200, maxAgeSeconds: 60 * 60 * 24 * 60 } },
          },
          { // Map tiles rarely change.
            urlPattern: ({ url }) => url.hostname === "tile.openstreetmap.org",
            handler: "CacheFirst",
            options: { cacheName: "tiles-v2", expiration: { maxEntries: 600, maxAgeSeconds: 60 * 60 * 24 * 90 }, cacheableResponse: { statuses: [0, 200] } },
          },
          { // Fonts and the OCR engine from CDNs.
            urlPattern: ({ url }) => ["fonts.googleapis.com", "fonts.gstatic.com", "cdn.jsdelivr.net"].includes(url.hostname),
            handler: "StaleWhileRevalidate",
            options: { cacheName: "cdn-v2", expiration: { maxEntries: 60, maxAgeSeconds: 60 * 60 * 24 * 90 }, cacheableResponse: { statuses: [0, 200] } },
          },
        ],
      },
    }),
  ],
  test: {
    environment: "node",
    include: ["test/**/*.test.js"],
  },
});
