import { readFile, readdir, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

const expected = process.env.RELEASE_HEAD || process.env.GITHUB_SHA;
const repository = process.env.GITHUB_REPOSITORY || 'SVMKVPV/BLVCK-OAK';
const isPreview = process.env.RELEASE_EVENT === 'pull_request';
const result = { expectedCommit: expected, environment: isPreview ? 'preview' : 'production', checks: [], externalLinks: [] };
function trusted(value) {
  try {
    const u = new URL(value);
    return u.protocol === 'https:' && !u.username && !u.password && !u.port && (['blvckoak.com.au','www.blvckoak.com.au','blvckoak.netlify.app'].includes(u.hostname) || /^deploy-preview-\d+--blvckoak\.netlify\.app$/.test(u.hostname) || /^deploy-preview-\d+\.blvckoak\.site\.blvckoak\.com\.au$/.test(u.hostname));
  } catch { return false; }
}
async function request(url, options={}) {
  return fetch(url, { ...options, signal: AbortSignal.timeout(15000), headers: { 'User-Agent':'BLVCK-OAK-release-verification', ...options.headers } });
}
async function deployment() {
  if (!/^[a-f0-9]{40}$/i.test(expected || '')) throw new Error('An exact release commit is required.');
  for (let attempt=0; attempt<42; attempt++) {
    const candidates = [];
    if (isPreview) {
      const headers = process.env.GH_TOKEN ? {Authorization: `Bearer ${process.env.GH_TOKEN}`} : {};
      const response = await request(`https://api.github.com/repos/${repository}/commits/${expected}/status`, {headers});
      if (!response.ok) throw new Error(`Cannot read deployment status: ${response.status}`);
      const status = await response.json();
      for (const item of status.statuses || []) if (item.state === 'success' && item.context.includes('netlify') && trusted(item.target_url)) candidates.push(new URL(item.target_url).origin);
      // SAM-61: Netlify can serve a preview's files a few seconds before it reports the
      // deploy as ready, while redirects are still being applied (the intermittent
      // /marketplace 404). Only probe any preview host once Netlify says it is ready.
      if (candidates.length && /^\d+$/.test(process.env.RELEASE_PR || '')) candidates.push(`https://deploy-preview-${process.env.RELEASE_PR}--blvckoak.netlify.app`);
    } else candidates.push('https://blvckoak.com.au');
    for (const candidate of [...new Set(candidates)]) {
      try {
        const response = await request(candidate + '/release-status.json');
        if (!response.ok) continue;
        const metadata = await response.json();
        if (metadata.commit === expected && metadata.version === 'community-live-2026-10-10') {
          if (metadata.shops !== 'live' || metadata.marketplace !== 'live' || metadata.community !== 'live' || metadata.nearby !== 'coming_soon') continue;
          result.metadata = metadata;
          return candidate;
        }
      } catch { /* Deployment or DNS propagation not ready yet. */ }
    }
    console.log(`Waiting for the exact ${isPreview ? 'preview' : 'production'} release (${attempt+1}/42).`);
    await delay(7000);
  }
  throw new Error('The exact deployed release could not be verified; do not claim it is live.');
}
async function check(base,path,allowed,pattern,options={}) {
  const response = await request(base + path,options);
  const text = await response.text();
  const ok = allowed.includes(response.status) && (!pattern || pattern.test(text));
  result.checks.push({path,status:response.status,ok});
  console.log(`${ok ? 'PASS' : 'FAIL'} ${options.method || 'GET'} ${path}: ${response.status}`);
  if (!ok) throw new Error(`Unexpected deployed response for ${path}`);
  return text;
}
// SAM-64: each response must carry exactly one capability policy, scoped by page.
async function policyCheck(base,path,{mic,geo,loopback},options={}) {
  const response = await request(base + path,options);
  await response.body?.cancel();
  const pp = response.headers.get('permissions-policy') || '';
  const csp = response.headers.get('content-security-policy') || '';
  const one = (value, key) => value.split(key).length === 2;
  const ok = one(pp,'microphone=') && one(csp,'default-src') &&
    pp.includes(`microphone=${mic ? '(self)' : '()'}`) && pp.includes(`geolocation=${geo ? '(self)' : '()'}`) &&
    csp.includes('127.0.0.1:11434') === loopback;
  result.checks.push({path,policy:true,ok});
  console.log(`${ok ? 'PASS' : 'FAIL'} policy ${path}: ${pp}${loopback ? ' +loopback' : ''}`);
  if (!ok) throw new Error(`Unexpected capability policy for ${path}: ${pp} | loopback=${csp.includes('127.0.0.1:11434')}`);
}
async function allHtml(directory) {
  const list=[];
  for (const entry of await readdir(directory,{withFileTypes:true})) {
    const path=resolve(directory,entry.name);
    if(entry.isDirectory()) list.push(...await allHtml(path));
    else if(entry.name.endsWith('.html')) {
      const html = await readFile(path,'utf8');
      // Private workspaces legitimately link to authenticated third-party tools.
      // Only publicly indexable content belongs in the public external-link audit.
      if (!/<meta\b[^>]*name=["']robots["'][^>]*content=["'][^"']*noindex/i.test(html)) list.push(html);
    }
  }
  return list;
}
function externalLinkKey(value) {
  const url = new URL(value);
  const path = url.pathname.replace(/\/+$/, '') || '/';
  return url.origin + path;
}
async function externalLinks() {
  const html = (await allHtml(resolve('dist'))).join('\n');
  const config = await readFile('netlify.toml','utf8');
  const registry = JSON.parse(await readFile('portfolio-repositories.json','utf8'));
  const protectedPreviews = new Set((registry.sites || [])
    .filter(site => site.previewStatus === 'protected')
    .map(site => externalLinkKey(site.currentPreview)));
  const urls = new Set([...html.matchAll(/<a\b[^>]*href=["'](https?:\/\/[^"']+)["']/g)].map(m=>m[1].replaceAll('&amp;','&')));
  for(const match of config.matchAll(/to\s*=\s*"(https:\/\/[^\"]+)"/g)) urls.add(match[1]);
  for(const value of [...urls].filter(u=>!trusted(u)).slice(0,60)) {
    const url = new URL(value);
    if (!/^[a-z0-9.-]+\.[a-z]{2,}$/i.test(url.hostname) || /(?:^|\.)(?:localhost|local|internal)$/i.test(url.hostname) || url.username || url.password || url.port) continue;
    try {
      const response = await request(value);
      await response.body?.cancel();
      const key = externalLinkKey(value);
      const protectedPreview = protectedPreviews.has(key);
      const confirmedBroken = [404,410].includes(response.status) || ([401,403].includes(response.status) && !protectedPreview);
      const item = {url:key,status:response.status,confirmedBroken,protectedPreview};
      result.externalLinks.push(item);
      console.log(`External link ${item.status}: ${item.url}`);
    } catch { result.externalLinks.push({url:url.origin+url.pathname,status:null,confirmedBroken:false,unverified:true}); }
  }
}
try {
  const base = await deployment(); result.baseUrl=base;
  const home = await check(base,'/',[200],/discover-next/);
  if (/intro-video\.js|<video\b[^>]*autoplay|<video\b[^>]*(?:data-intro|startup)/i.test(home)) throw new Error('The deployed homepage still references an autoplay startup video.');
  for(const path of ['/marketplace','/marketplace.html','/shops','/shops.html']) await check(base,path,[200],/data-product-grid/);
  for(const path of ['/nearby.html','/login.html','/coming-soon.html']) await check(base,path,[200],/Coming soon/);
  await check(base,'/community.html',[200],/data-profile=/);
  await check(base,'/community/forma-habitat/',[200],/AI concept/);
  await check(base,'/community/profiles.json',[200],/ai-100/);
  await check(base,'/partners.html',[200],/data-lead-search[^>]+hidden/);
  await check(base,'/portfolio.html',[200],/Cinematic Wedding Invitation/);
  await check(base,'/websites-near-me-sydney',[200],/Website Designer Near You in Sydney/);
  await check(base,'/contact.html',[200],/4 Powlett Glade/);
  await check(base,'/automation.html',[200],/data-service-card=/);
  await check(base,'/automation.js',[200],/calculateAutomationEstimate/);
  await check(base,'/api/automation-quote',[405]);
  await check(base,'/analytics.html',[200],/noindex/);
  await check(base,'/operations.html',[200],/id="lead-dialog"/);
  await check(base,'/operations.js',[200],/owner-operations/);
  await check(base,'/api/owner-operations',[401,403]);
  await check(base,'/business-tools.html',[200],/id="record-form"/);
  await check(base,'/business-tools.js',[200],/api\/business-tools/);
  await check(base,'/api/business-tools',[401,403]);
  await check(base,'/.netlify/functions/owner-traffic',[401,403]);
  await check(base,'/.netlify/functions/owner-ga4',[401,403]);
  await check(base,'/previews/wedding-invitation.html',[200],/wedding-invitation\.css/);
  await check(base,'/previews/wedding-invitation.css',[200],/w-frame/);
  await check(base,'/previews/wedding-invitation.js',[200],/DOMContentLoaded/);
  await check(base,'/previews/bambis-bakery.html',[200],/bambis-bakery\.css/);
  await check(base,'/previews/bambis-bakery.css',[200],/b-cake/);
  await check(base,'/previews/bambis-bakery.js',[200],/DOMContentLoaded/);
  await check(base,'/marketplace.js',[200],/bo-market-cart/);
  await check(base,'/previews/ecommerce.html',[200],/Coming soon/);
  await check(base,'/release.css',[200],/coming-soon-chip/);
  await check(base,'/release.js',[200],/data-lead-search/);
  await check(base,'/unavailable-links.js',[200],/coming-soon-chip/);
  await check(base,'/api/partners/auth',[405]);
  await check(base,'/api/partners',[401,403]);
  // Public acquisition endpoints accept same-origin POSTs without an account;
  // this read-only probe must still be rejected without creating a lead.
  await check(base,'/api/contact',[405]);
  await check(base,'/api/stripe/webhook',[405]);
  await check(base,'/api/businesses/nearby',[503],/COMING_SOON/,{method:'POST',headers:{'Content-Type':'application/json','Origin':base},body:'{}'});
  await check(base,'/release-verification-missing-page',[404],/Coming soon/);
  // Anonymous probe: the loopback model origin is owner-only (verified session).
  await policyCheck(base,'/',{mic:true,geo:false,loopback:false});
  await policyCheck(base,'/partners.html',{mic:false,geo:true,loopback:false});
  for(const path of ['/pay.html','/oakpay-app.html','/progress.html','/operations.html','/quote.html','/contact.html','/marketplace.html'])
    await policyCheck(base,path,{mic:false,geo:false,loopback:false});
  await policyCheck(base,'/api/contact',{mic:false,geo:false,loopback:false});
  await externalLinks();
  if(result.externalLinks.some(item=>item.confirmedBroken)) throw new Error('A confirmed broken or inaccessible external link needs a Coming soon treatment.');
  result.ok=true;
  console.log(`Release smoke checks passed for ${expected} at ${base}. No payment, email or account was created.`);
} catch(error) { result.ok=false; result.error=error.message; console.error(error.message); process.exitCode=1; }
finally { await writeFile('release-smoke-results.json',JSON.stringify(result,null,2)); }
