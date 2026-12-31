import { defineConfig } from "vite";

export default defineConfig({
  resolve: { dedupe: ["react", "react-dom", "@phosphor-icons/react", "@cloudflare/kumo"] },
  publicDir: "skill/maozai-assets",
  build: {
    target: "es2022",
    cssCodeSplit: false,
    rolldownOptions: {
      input: "gallery/main.jsx",
      onLog(level, log, logDefault) {
        // This is a client-only entry, so the React server boundary has no effect.
        if (log.code === "MODULE_LEVEL_DIRECTIVE" && log.message.includes("use client")) return;
        logDefault(level, log);
      },
      output: { entryFileNames: "gallery.js", assetFileNames: "gallery.[ext]" },
    },
  },
});
