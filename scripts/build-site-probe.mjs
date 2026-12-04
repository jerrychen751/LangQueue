import { build } from 'vite';

export async function buildSiteProbe() {
  const [result] = await build({
    configFile: false,
    logLevel: 'error',
    build: {
      write: false,
      minify: false,
      lib: { entry: 'tools/site_probe.ts', formats: ['iife'], name: 'LangQueueProbe' },
    },
  });
  return result.output[0].code;
}

/** The content script's controller as one page script, exposed as `LangQueuePage`, for pages where the extension itself is not installed */
export async function buildPageController() {
  const [result] = await build({
    configFile: false,
    logLevel: 'error',
    publicDir: false,
    define: { chrome: 'globalThis.__lqChrome' },
    build: {
      write: false,
      minify: false,
      lib: { entry: 'tools/page_controller.ts', formats: ['iife'], name: 'LangQueuePage' },
    },
  });
  return result.output[0].code;
}
