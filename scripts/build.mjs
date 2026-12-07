import { cp, mkdir, rm, readdir, readFile, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { profiles } from '../community/profiles.mjs';
import { buildCommunity } from './build-community.mjs';
import { prepareRelease } from './prepare-release.mjs';
import { markUnavailableLinks } from './unavailable-links.mjs';
import { installFutureUi } from './install-future-ui.mjs';
import { buildAutomation } from './build-automation.mjs';
import { finalizeAssets } from './finalize-assets.mjs';

const root = resolve(import.meta.dirname, '..');
const output = resolve(root, 'dist');

await rm(output, { recursive: true, force: true });
await mkdir(output, { recursive: true });

for (const file of [
  'intelligence-preview.html','community.js','community.css','site-access.js','site-access.css','index.html','referrals.html','contact.html','privacy.html','terms.html','refunds.html',
  'portfolio.html','marketplace.html','marketplace.css','marketplace.js','quote.html','style.css','studio.css','studio-intro.css','studio-noscript.css','og.jpg','cinematic-intro.js','liquid-oak.js','script.js','studio.js',
  'partners.html','partners.js','portal.css','pay.html','pay.js','progress.html','progress.js','future-ui.css','future-ui.js','future-scene.js','voice-hud.css','voice-hud.js','voice-hud-core.js',
  'analytics.html','analytics.js','analytics.css','analytics-utils.js','analytics-tracking.js',
  'operations.html','operations.js','operations.css','operations-model.js',
  'business-tools.html','business-tools.js','business-tools.css','business-tools-model.js','business-tools-render.js',
  'websites-near-me-sydney.html','local-seo.css',
  'portfolio.js','quote-builder.js','audit.html','book.html','ai-generator.html','ai-generator.css','ai-generator.js','sales-config.js','sales.js',
  'oakpay.html','oakpay-app.html','oakpay.css','oakpay-app.js',
  'automation.html','automation.css','automation.js','automation-catalog.js','automation-estimate.js','automation-render.js',
  'robots.txt','sitemap.xml','llms.txt','favicon.ico','favicon.svg','apple-touch-icon.png','android-chrome-192x192.png','android-chrome-512x512.png','site.webmanifest'
]) {
  await cp(resolve(root, file), resolve(output, file));
}

await cp(resolve(root, 'assets'), resolve(output, 'assets'), { recursive: true });
await cp(resolve(root, 'previews'), resolve(output, 'previews'), { recursive: true });
await mkdir(resolve(output, 'vendor'), { recursive: true });
await cp(
  resolve(root, 'node_modules/three/build/three.module.min.js'),
  resolve(output, 'vendor/three.module.min.js'),
);
// Keep the loader on the exact installed Three.js version and the site's own origin.
for (const [source, target] of [
  ['loaders/GLTFLoader.js', 'GLTFLoader.js'],
  ['utils/BufferGeometryUtils.js', 'BufferGeometryUtils.js'],
]) {
  const module = (await readFile(resolve(root, 'node_modules/three/examples/jsm', source), 'utf8'))
    .replaceAll("from 'three'", "from './three.module.min.js'")
    .replaceAll("from '../utils/BufferGeometryUtils.js'", "from './BufferGeometryUtils.js'");
  await writeFile(resolve(output, 'vendor', target), module);
}
await buildCommunity(output);
await buildAutomation(output);
const sitemapPath = resolve(output, 'sitemap.xml');
const communityUrls = ['/community.html', ...profiles.map(p => `/community/${p.slug}/`)];
await writeFile(sitemapPath, (await readFile(sitemapPath, 'utf8')).replace('</urlset>', communityUrls.map(path => `<url><loc>https://blvckoak.com.au${path}</loc></url>`).join('\n') + '\n</urlset>'));
await prepareRelease(output);
await markUnavailableLinks(output);
await installFutureUi(output);

// Run before feature scripts on every published page, including generated pages.
async function installAccessGate(directory) {
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const path = resolve(directory, entry.name);
    if (entry.isDirectory()) await installAccessGate(path);
    else if (entry.name.endsWith('.html')) {
      const html = await readFile(path, 'utf8');
      await writeFile(path, html.replace(/<head([^>]*)>/i, '<head$1><link rel="stylesheet" href="/site-access.css"><script src="/site-access.js"></script><script src="/analytics-tracking.js" defer></script>'));
    }
  }
}
await installAccessGate(output);
await finalizeAssets(output, { turnstileSiteKey: process.env.TURNSTILE_SITE_KEY });

console.log('Black Oak public client built successfully. Marketplace is live; community is public; nearby discovery remains Coming soon.');
