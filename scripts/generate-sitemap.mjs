// Generates the XML sitemaps into dist/ after the site is built and prerendered.
//
//   sitemap.xml            sitemap index pointing at every non-empty child sitemap
//   page-sitemap.xml       general pages
//   service-sitemap.xml    service landing pages        (only once such pages exist)
//   location-sitemap.xml   location landing pages       (only once such pages exist)
//   blog-sitemap.xml       published blog articles      (only once such pages exist)
//   image-sitemap.xml      images found in the prerendered HTML of each page
//   video-sitemap.xml      eligible <video> elements found in the prerendered HTML
//
// To add a page: add its route to `routes` below. Everything else (image/video discovery,
// lastmod, which child sitemaps exist, the index) follows automatically on the next build.
// Only list real, canonical, indexable URLs: no redirects, no noindex pages, no #anchors.
import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';

// Canonical origin. The apex domain 308-redirects here, so never list naikmediaads.com URLs.
const siteUrl = (process.env.SITE_URL || 'https://www.naikmediaads.com').replace(/\/+$/, '');
const distDir = path.resolve('dist');

// group: page | service | location | blog
// sources: files/folders whose last git commit date becomes the page's <lastmod>.
// html: the prerendered file in dist/ to scan for images and videos.
const routes = [
  { path: '/', group: 'page', sources: ['src', 'index.html'], html: 'index.html' },
];

const groups = ['page', 'service', 'location', 'blog'];
const SITEMAP_NS = 'http://www.sitemaps.org/schemas/sitemap/0.9';
const IMAGE_NS = 'http://www.google.com/schemas/sitemap-image/1.1';
const VIDEO_NS = 'http://www.google.com/schemas/sitemap-video/1.1';

if (!existsSync(path.join(distDir, 'index.html'))) {
  throw new Error('generate-sitemap: dist/index.html not found. Run the build first.');
}

const pages = await Promise.all(
  routes.map(async (route) => {
    const html = route.html ? await readFile(path.join(distDir, route.html), 'utf8') : '';
    if (/<meta[^>]+name=["']robots["'][^>]+noindex/i.test(html)) {
      throw new Error(`generate-sitemap: ${route.path} is noindex; remove it from routes.`);
    }
    return {
      ...route,
      loc: siteUrl + route.path,
      lastmod: lastModified(route.sources),
      images: findImages(html),
      videos: findVideos(html),
    };
  }),
);

const files = {};

for (const group of groups) {
  const entries = pages.filter((p) => p.group === group);
  if (entries.length) {
    files[`${group}-sitemap.xml`] = urlset(
      entries.map((p) => `  <url>\n    <loc>${xml(p.loc)}</loc>\n    <lastmod>${p.lastmod}</lastmod>\n  </url>`),
    );
  }
}

const withImages = pages.filter((p) => p.images.length);
if (withImages.length) {
  files['image-sitemap.xml'] = urlset(
    withImages.map(
      (p) =>
        `  <url>\n    <loc>${xml(p.loc)}</loc>\n` +
        p.images.map((src) => `    <image:image>\n      <image:loc>${xml(src)}</image:loc>\n    </image:image>\n`).join('') +
        '  </url>',
    ),
    `xmlns:image="${IMAGE_NS}"`,
  );
}

const withVideos = pages.filter((p) => p.videos.length);
if (withVideos.length) {
  files['video-sitemap.xml'] = urlset(
    withVideos.map(
      (p) =>
        `  <url>\n    <loc>${xml(p.loc)}</loc>\n` +
        p.videos
          .map(
            (v) =>
              '    <video:video>\n' +
              `      <video:thumbnail_loc>${xml(v.thumbnail)}</video:thumbnail_loc>\n` +
              `      <video:title>${xml(v.title)}</video:title>\n` +
              `      <video:description>${xml(v.description)}</video:description>\n` +
              `      <video:content_loc>${xml(v.content)}</video:content_loc>\n` +
              '    </video:video>\n',
          )
          .join('') +
        '  </url>',
    ),
    `xmlns:video="${VIDEO_NS}"`,
  );
}

const newest = pages.map((p) => p.lastmod).sort().at(-1);
const index =
  `<?xml version="1.0" encoding="UTF-8"?>\n<sitemapindex xmlns="${SITEMAP_NS}">\n` +
  Object.keys(files)
    .map((name) => `  <sitemap>\n    <loc>${xml(`${siteUrl}/${name}`)}</loc>\n    <lastmod>${newest}</lastmod>\n  </sitemap>`)
    .join('\n') +
  '\n</sitemapindex>\n';

for (const [name, content] of Object.entries({ 'sitemap.xml': index, ...files })) {
  await writeFile(path.join(distDir, name), content);
}

console.log(`generate-sitemap: wrote sitemap.xml + ${Object.keys(files).join(', ')}`);

function urlset(entries, extraNs = '') {
  const ns = extraNs ? ` ${extraNs}` : '';
  return `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="${SITEMAP_NS}"${ns}>\n${entries.join('\n')}\n</urlset>\n`;
}

// Date (YYYY-MM-DD) of the last commit touching the page's sources; today if git is unavailable.
function lastModified(sources = []) {
  try {
    const date = execFileSync('git', ['log', '-1', '--format=%cs', '--', ...sources], { encoding: 'utf8' }).trim();
    if (date) return date;
  } catch {
    // fall through
  }
  return new Date().toISOString().slice(0, 10);
}

function findImages(html) {
  const found = new Set();
  for (const [, src] of html.matchAll(/<img\b[^>]*?\ssrc=["']([^"']+)["']/gi)) {
    const url = absolute(src);
    if (url) found.add(url);
  }
  return [...found];
}

// A video is listed only if Google's required fields can be filled from the element:
// a source, a poster (thumbnail), a title (title or aria-label) and data-description.
function findVideos(html) {
  const videos = [];
  for (const [, videoAttrs, inner] of html.matchAll(/<video\b([^>]*)>([\s\S]*?)<\/video>/gi)) {
    const content = absolute(attr(videoAttrs, 'src') || attr(inner, 'src'));
    const thumbnail = absolute(attr(videoAttrs, 'poster'));
    const title = attr(videoAttrs, 'title') || attr(videoAttrs, 'aria-label');
    const description = attr(videoAttrs, 'data-description');
    if (content && thumbnail && title && description) {
      videos.push({ content, thumbnail, title, description });
    } else {
      console.warn('generate-sitemap: skipped a <video> missing src, poster, title or data-description');
    }
  }
  return videos;
}

function attr(fragment, name) {
  const match = fragment.match(new RegExp(`\\s${name}=["']([^"']*)["']`, 'i'));
  return match ? decode(match[1]) : '';
}

function absolute(src) {
  if (!src || src.startsWith('data:')) return '';
  return new URL(decode(src), `${siteUrl}/`).href;
}

function decode(value) {
  return value.replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#x27;|&#39;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>');
}

function xml(value) {
  return String(value).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&apos;');
}
