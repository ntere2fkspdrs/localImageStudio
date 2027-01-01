import { fileURLToPath } from "node:url";
import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";

const target = process.env.IMA2_STUDIO_API ?? "http://127.0.0.1:3333";
const proxy = { target, changeOrigin: false, ws: false };

export default defineConfig({
  base: "./",
  plugins: [react(), tailwindcss()],
  resolve: { alias: { "@": fileURLToPath(new URL("./src", import.meta.url)), "@ima2/studio-kit": fileURLToPath(new URL("../kit/src/index.ts", import.meta.url)) } },
  server: {
    port: Number(process.env.PORT ?? 5191),
    strictPort: true,
    fs: { allow: [fileURLToPath(new URL("../..", import.meta.url))] },
    proxy: { "/api": proxy, "/generated": proxy, "/media-assets": proxy },
  },
  build: { outDir: "dist", sourcemap: true },
});
