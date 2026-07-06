import { defineConfig } from "vite";
import { devtools } from "@tanstack/devtools-vite";
import { tanstackStart } from "@tanstack/react-start/plugin/vite";
import viteReact from "@vitejs/plugin-react";
import viteTsConfigPaths from "vite-tsconfig-paths";
import tailwindcss from "@tailwindcss/vite";
import { nitro } from "nitro/vite";

// Ports default to 3000 / 42069 but can be overridden via env so the dev server
// can coexist with another TanStack project already holding those ports.
const DEV_PORT = Number(process.env.PORT) || 3000;
const DEVTOOLS_BUS_PORT = Number(process.env.TSD_BUS_PORT) || 42069;

export default defineConfig({
  server: {
    port: DEV_PORT,
  },
  ssr: {
    noExternal: ["clsx", "tailwind-merge", "class-variance-authority"],
  },
  resolve: {
    conditions: ["node", "import", "module", "browser", "default"],
  },
  plugins: [
    viteTsConfigPaths({ projects: ["./tsconfig.json"] }),
    tailwindcss(),
    tanstackStart(),
    nitro(),
    viteReact(),
    devtools({ eventBusConfig: { port: DEVTOOLS_BUS_PORT } }),
  ],
});
