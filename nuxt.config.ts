import tailwindcss from "@tailwindcss/vite";
import { join, resolve } from 'node:path';
import { fileURLToPath } from "node:url";

const localizationPreview = process.env.EASYLC_LOCALIZATION_PREVIEW_DIR;
const previewDir = localizationPreview ? resolve(localizationPreview) : undefined;
const browserPreview = previewDir && process.env.EASYLC_LOCALIZATION_BROWSER_PREVIEW === '1';

export default defineNuxtConfig({
  compatibilityDate: "2026-10-07",
  devtools: { enabled: false },
  runtimeConfig: {
    workflowDatabasePath: '.data/workflow.sqlite',
    workflowAuthOrigin: '',
    workflowAuthMode: 'local',
    legacyDatabaseUrl: '',
    workflowLegacySource: 'remote',
    catalogSource: 'assets',
    cardLocalizationManifest: 'server/card-localization-assets/manifest.json',
    cardLocalizationOriginalOrigin: !previewDir && process.platform === 'linux' ? 'https://www.lycee-toolbox.top' : '',
    public: { cardLocalizationPreview: browserPreview ? '/localization-preview/manifest.json' : '' },
    workflowAuthPublicOrigin: '',
    workflowLegacyIdentitySocket: '',
    workflowPublicOrigin: '',
    workflowLegacyOrigin: 'https://lycee-toolbox.top',
  },
  modules: ["shadcn-nuxt"],
  shadcn: { prefix: "Ui", componentDir: "./app/components/ui" },
  css: ["~/assets/css/main.css"],
  ...(previewDir ? { buildDir: join(previewDir, '.nuxt') } : {}),
  vite: {
    plugins: [tailwindcss()], worker: { format: "es" },
    optimizeDeps: { include: ['fontkit', 'fast-png'] },
    ...(previewDir ? { cacheDir: join(previewDir, '.vite') } : {}),
  },
  nitro: {
    externals: { inline: [/[/\\]shared[/\\]card-localization[/\\]/] },
    ...(previewDir ? {
      output: { dir: join(previewDir, '.output') },
      publicAssets: [
        { dir: join(previewDir, 'images'), baseURL: '/localization-samples' },
        ...(browserPreview ? [{ dir: join(previewDir, 'browser-assets'), baseURL: '/localization-preview' }] : []),
      ],
    } : {}),
    serverAssets: [
      { baseName: 'rule-downloads', dir: fileURLToPath(new URL('./public/assets', import.meta.url)) },
      ...(previewDir ? [{ baseName: 'localization-samples', dir: join(previewDir, 'images') }] : []),
      {
        baseName: "catalog",
        dir: previewDir ? join(previewDir, 'catalog') : fileURLToPath(new URL("./data", import.meta.url)),
      },
    ],
    compressPublicAssets: true,
  },
  app: {
    head: {
      htmlAttrs: { lang: "zh-CN" },
      title: "EasyLc · LO卡查工具箱",
      meta: [
        {
          name: "description",
          content: "查询 Lycee Overture 中日文卡牌，构筑并保留你的本地卡组。",
        },
        { name: "robots", content: "noindex, nofollow" },
      ],
      link: [{ rel: "icon", type: "image/svg+xml", href: "/easylc/icon.svg" }],
    },
  },
  typescript: { strict: true },
});
