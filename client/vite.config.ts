import path from "path";
import { fileURLToPath } from "url";
import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";
import { viteSingleFile } from "vite-plugin-singlefile";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

/**
 * Кадры банка Милы (public/bank/mila, ~963 файла) отдаются с Cache-Control:
 * no-cache — браузер на каждом кадре каждой сессии спрашивает сервер (304 или
 * полная загрузка), и смена кадра ждёт круга по сети (в Edge 130–240 мс).
 * С max-age кадры лежат в дисковом кэше между сессиями. Банк меняется редко;
 * после пересборки банка — обновить страницу с очисткой кэша (Ctrl+F5).
 */
const bankCache = {
  name: "bank-cache-headers",
  configureServer(server: { middlewares: { use: (fn: (req: { url?: string }, res: { setHeader: (k: string, v: string) => void }, next: () => void) => void) => void } }) {
    server.middlewares.use((req, res, next) => {
      if (req.url?.startsWith("/bank/")) res.setHeader("Cache-Control", "max-age=3600");
      next();
    });
  },
};

// https://vite.dev/config/
export default defineConfig({
  plugins: [react(), tailwindcss(), viteSingleFile(), bankCache],
  server: {
    host: "0.0.0.0",
    allowedHosts: [".e2b.app"],
  },
  resolve: {
    alias: {
      "@": path.resolve(__dirname, "src"),
    },
  },
});
