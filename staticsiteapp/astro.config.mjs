import mdx from "@astrojs/mdx";
import react from "@astrojs/react";
import tailwindcss from "@tailwindcss/vite";
import { defineConfig } from "astro/config";

// GitHub Pages project site today (staticsiteapp SPEC §4); a custom domain later means base "/".
export default defineConfig({
  site: process.env.PUBLIC_SITE_URL ?? "https://floriniulianpopescu.github.io",
  base: process.env.PUBLIC_BASE_PATH ?? "/carpathum-gridv2",
  trailingSlash: "always",
  output: "static",
  integrations: [react(), mdx()],
  i18n: { defaultLocale: "en", locales: ["en"], routing: { prefixDefaultLocale: false } }, // "ro" reserved
  vite: { plugins: [tailwindcss()] },
});
