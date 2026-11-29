import net from 'node:net';
import dns from 'node:dns/promises';
import * as cheerio from 'cheerio';
import TurndownService from 'turndown';
import { gfm } from 'turndown-plugin-gfm';

const MAX_HTML_BYTES = 2 * 1024 * 1024;
const FETCH_TIMEOUT_MS = 15000;
const HARD_JSON_BYTE_LIMIT = 8192;

const USER_AGENT =
  'Mozilla/5.0 (compatible; ATAFlowCleanMarkdownMCP/1.0; +https://ataflow-studio.pages.dev/)';

const BLOCKED_HOSTNAMES = new Set([
  'localhost',
  'localhost.localdomain',
  'ip6-localhost',
  'ip6-loopback',
  'metadata.google.internal',
]);

/**
 * Checks whether an IPv4 or IPv6 literal belongs to loopback, link-local,
 * private RFC-1918, or reserved non-routable ranges.
 */
function isPrivateOrReservedIp(ip) {
  const cleaned = String(ip || '').trim().toLowerCase().replace(/^\[|\]$/g, '');
  if (!cleaned) return true;

  if (net.isIPv4(cleaned)) {
    const parts = cleaned.split('.').map(Number);
    if (parts.length !== 4 || parts.some((n) => Number.isNaN(n) || n < 0 || n > 255)) {
      return true;
    }
    const [a, b] = parts;
    if (a === 0 || a === 10 || a === 127) return true;
    if (a === 169 && b === 254) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a === 100 && b >= 64 && b <= 127) return true;
    if (a >= 224) return true;
    return false;
  }

  if (net.isIPv6(cleaned)) {
    if (cleaned === '::' || cleaned === '::1') return true;
    if (cleaned.startsWith('fe80:') || cleaned.startsWith('fc') || cleaned.startsWith('fd')) {
      return true;
    }
    if (cleaned.startsWith('::ffff:')) {
      return isPrivateOrReservedIp(cleaned.slice(7));
    }
    return false;
  }

  return false;
}

/**
 * Validates that a URL is a public http/https target safe against SSRF.
 */
export function validatePublicUrl(rawUrl, options = {}) {
  const { allowPrivateForTest = false } = options;
  if (typeof rawUrl !== 'string' || !rawUrl.trim()) {
    return { ok: false, reason: 'URL must be a non-empty string.' };
  }

  let parsed;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    return { ok: false, reason: 'Malformed URL.' };
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return { ok: false, reason: `Unsupported protocol: ${parsed.protocol}` };
  }

  const host = parsed.hostname.toLowerCase().replace(/\.$/, '');
  if (!host) {
    return { ok: false, reason: 'Missing hostname.' };
  }

  if (!allowPrivateForTest) {
    if (
      BLOCKED_HOSTNAMES.has(host) ||
      host.endsWith('.localhost') ||
      host.endsWith('.local') ||
      host.endsWith('.internal')
    ) {
      return { ok: false, reason: `Blocked internal hostname: ${host}` };
    }
    const bareHost = host.replace(/^\[|\]$/g, '');
    if (net.isIP(bareHost) && isPrivateOrReservedIp(bareHost)) {
      return { ok: false, reason: `Blocked private/reserved IP: ${bareHost}` };
    }
  }

  return { ok: true, url: parsed.toString(), parsed };
}

function cleanText(value) {
  return String(value || '')
    .replace(/\s+/g, ' ')
    .trim();
}

function resolveAbsoluteUrl(href, baseUrl) {
  if (!href) return '';
  try {
    const resolved = new URL(href, baseUrl);
    if (resolved.protocol !== 'http:' && resolved.protocol !== 'https:') {
      return '';
    }
    return resolved.toString();
  } catch {
    return '';
  }
}

/**
 * Extracts structured metadata and clean GitHub-Flavored Markdown from HTML.
 */
export function extractMarkdownFromHtml(html, options = {}) {
  const {
    url = '',
    maxChars = 5500,
    includeHeadings = true,
    includeLinks = false,
  } = options;

  const charBudget = Math.max(500, Math.min(6800, Number(maxChars) || 5500));
  const $ = cheerio.load(String(html || ''));

  const title =
    cleanText($('meta[property="og:title"]').attr('content')) ||
    cleanText($('title').first().text()) ||
    cleanText($('h1').first().text());

  const description =
    cleanText($('meta[name="description"]').attr('content')) ||
    cleanText($('meta[property="og:description"]').attr('content'));

  const canonicalRaw = cleanText($('link[rel="canonical"]').attr('href'));
  const canonicalUrl = resolveAbsoluteUrl(canonicalRaw, url) || url;

  const author =
    cleanText($('meta[name="author"]').attr('content')) ||
    cleanText($('meta[property="article:author"]').attr('content'));

  const publishedAt =
    cleanText($('meta[property="article:published_time"]').attr('content')) ||
    cleanText($('meta[name="pubdate"]').attr('content')) ||
    cleanText($('time[datetime]').first().attr('datetime'));

  const language = cleanText($('html').attr('lang')).slice(0, 16) || 'en';

  // Remove non-content boilerplate before Markdown conversion
  $(
    'script, style, noscript, template, svg, canvas, iframe, nav, footer, aside, [role="banner"], [role="navigation"], [role="contentinfo"], .cookie-banner, #cookie-banner, .consent-banner, .ad, .advertisement',
  ).remove();

  // Prefer semantic main/article container when substantial
  let root = $('main').first();
  if (!root.length || cleanText(root.text()).length < 80) {
    const article = $('article').first();
    if (article.length && cleanText(article.text()).length >= 80) {
      root = article;
    } else {
      const roleMain = $('[role="main"]').first();
      root = roleMain.length ? roleMain : $('body').first();
    }
  }
  if (!root.length) {
    root = $.root();
  }

  const headings = [];
  if (includeHeadings) {
    root.find('h1, h2, h3').each((_, el) => {
      if (headings.length >= 15) return false;
      const text = cleanText($(el).text());
      if (text && !headings.includes(text)) {
        headings.push(text.slice(0, 140));
      }
      return undefined;
    });
  }

  const links = [];
  if (includeLinks) {
    const seenUrls = new Set();
    root.find('a[href]').each((_, el) => {
      if (links.length >= 10) return false;
      const absUrl = resolveAbsoluteUrl($(el).attr('href'), url);
      if (!absUrl || seenUrls.has(absUrl)) return undefined;
      const linkText = cleanText($(el).text()).slice(0, 80);
      if (!linkText) return undefined;
      seenUrls.add(absUrl);
      links.push({ text: linkText, url: absUrl });
      return undefined;
    });
  }

  const turndown = new TurndownService({
    headingStyle: 'atx',
    codeBlockStyle: 'fenced',
    bulletListMarker: '-',
  });
  turndown.use(gfm);

  const rawMarkdown = turndown
    .turndown(root.html() || '')
    .replace(/\n{3,}/g, '\n\n')
    .trim();

  const words = rawMarkdown ? rawMarkdown.split(/\s+/).filter(Boolean) : [];
  const wordCount = words.length;
  const readingTimeMin = Math.max(1, Math.ceil(wordCount / 220));

  let markdown = rawMarkdown;
  let truncated = false;
  if (markdown.length > charBudget) {
    markdown = `${markdown.slice(0, Math.max(0, charBudget - 18)).trimEnd()}\n\n...[truncated]`;
    truncated = true;
  }

  const record = {
    ok: true,
    url,
    canonicalUrl,
    title: title.slice(0, 200),
    description: description.slice(0, 320),
    author: author.slice(0, 100),
    publishedAt: publishedAt.slice(0, 64),
    language,
    wordCount,
    readingTimeMin,
    headings,
    links,
    markdown,
    truncated,
    byteSize: 0,
    elapsedMs: 0,
    extractedAt: new Date().toISOString(),
  };

  return enforceByteBudget(record, HARD_JSON_BYTE_LIMIT);
}

/**
 * Guarantees total JSON record stays strictly under `maxBytes` UTF-8 bytes.
 */
export function enforceByteBudget(inputRecord, maxBytes = HARD_JSON_BYTE_LIMIT) {
  const record = { ...inputRecord };
  const measure = () => {
    record.byteSize = 0;
    let size = Buffer.byteLength(JSON.stringify(record), 'utf8');
    // Converge byteSize field length (usually 2 iterations) so byteSize === exact serialized byte length.
    for (let i = 0; i < 3; i++) {
      record.byteSize = size;
      const next = Buffer.byteLength(JSON.stringify(record), 'utf8');
      if (next === size) break;
      size = next;
    }
    return size;
  };

  if (measure() < maxBytes) {
    return record;
  }

  record.truncated = true;
  if (Array.isArray(record.links) && record.links.length > 5) {
    record.links = record.links.slice(0, 5);
  }
  if (Array.isArray(record.headings) && record.headings.length > 8) {
    record.headings = record.headings.slice(0, 8);
  }

  let lo = 0;
  let hi = String(record.markdown || '').length;
  const fullMd = String(record.markdown || '');

  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2);
    record.markdown = mid > 20 ? `${fullMd.slice(0, mid - 18).trimEnd()}\n\n...[truncated]` : '';
    if (measure() < maxBytes) {
      lo = mid;
    } else {
      hi = mid - 1;
    }
  }

  record.markdown = lo > 20 ? `${fullMd.slice(0, lo - 18).trimEnd()}\n\n...[truncated]` : '';
  while (measure() >= maxBytes && Array.isArray(record.links) && record.links.length > 0) {
    record.links.pop();
  }
  while (measure() >= maxBytes && Array.isArray(record.headings) && record.headings.length > 0) {
    record.headings.pop();
  }
  measure();
  return record;
}

function makeErrorRecord(url, errorCode, message, elapsedMs) {
  const record = {
    ok: false,
    url: String(url || ''),
    errorCode,
    message: String(message || '').slice(0, 300),
    byteSize: 0,
    elapsedMs,
    extractedAt: new Date().toISOString(),
  };
  record.byteSize = Buffer.byteLength(JSON.stringify(record), 'utf8');
  record.byteSize = Buffer.byteLength(JSON.stringify(record), 'utf8');
  return record;
}

async function assertPublicDns(hostname) {
  const bare = hostname.replace(/^\[|\]$/g, '');
  if (net.isIP(bare)) {
    if (isPrivateOrReservedIp(bare)) {
      throw new Error(`Resolved private IP blocked: ${bare}`);
    }
    return;
  }
  const records = await dns.lookup(bare, { all: true });
  for (const rec of records) {
    if (isPrivateOrReservedIp(rec.address)) {
      throw new Error(`DNS resolved to private/reserved IP: ${rec.address}`);
    }
  }
}

/**
 * Fetches a single public URL and returns a < 8KB structured Markdown record.
 */
export async function fetchAndExtractUrl(input = {}, options = {}) {
  const startedAt = Date.now();
  const { allowPrivateForTest = false } = options;

  const urlCheck = validatePublicUrl(input?.url, { allowPrivateForTest });
  if (!urlCheck.ok) {
    return makeErrorRecord(input?.url, 'INVALID_OR_UNSAFE_URL', urlCheck.reason, Date.now() - startedAt);
  }

  if (!allowPrivateForTest) {
    try {
      await assertPublicDns(urlCheck.parsed.hostname);
    } catch (err) {
      return makeErrorRecord(urlCheck.url, 'SSRF_DNS_BLOCKED', err.message, Date.now() - startedAt);
    }
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);

  try {
    const resp = await fetch(urlCheck.url, {
      method: 'GET',
      redirect: 'follow',
      signal: controller.signal,
      headers: {
        'User-Agent': USER_AGENT,
        Accept: 'text/html,application/xhtml+xml,text/plain;q=0.9,*/*;q=0.5',
      },
    });

    if (!allowPrivateForTest && resp.url) {
      const finalCheck = validatePublicUrl(resp.url, { allowPrivateForTest: false });
      if (!finalCheck.ok) {
        return makeErrorRecord(urlCheck.url, 'UNSAFE_REDIRECT', finalCheck.reason, Date.now() - startedAt);
      }
      await assertPublicDns(finalCheck.parsed.hostname);
    }

    if (!resp.ok) {
      return makeErrorRecord(
        resp.url || urlCheck.url,
        `HTTP_${resp.status}`,
        `Upstream returned HTTP ${resp.status} ${resp.statusText || ''}`.trim(),
        Date.now() - startedAt,
      );
    }

    const contentType = (resp.headers.get('content-type') || '').toLowerCase();
    if (
      contentType &&
      !contentType.includes('text/html') &&
      !contentType.includes('application/xhtml+xml') &&
      !contentType.includes('text/plain')
    ) {
      return makeErrorRecord(
        resp.url || urlCheck.url,
        'UNSUPPORTED_CONTENT_TYPE',
        `Expected HTML/text content, got: ${contentType}`,
        Date.now() - startedAt,
      );
    }

    const rawBytes = Buffer.from(await resp.arrayBuffer());
    const htmlSlice =
      rawBytes.byteLength > MAX_HTML_BYTES
        ? rawBytes.subarray(0, MAX_HTML_BYTES).toString('utf8')
        : rawBytes.toString('utf8');

    const extracted = extractMarkdownFromHtml(htmlSlice, {
      url: resp.url || urlCheck.url,
      maxChars: input?.maxChars,
      includeHeadings: input?.includeHeadings !== false,
      includeLinks: Boolean(input?.includeLinks),
    });

    extracted.elapsedMs = Date.now() - startedAt;
    return enforceByteBudget(extracted, HARD_JSON_BYTE_LIMIT);
  } catch (err) {
    const code = err?.name === 'AbortError' ? 'FETCH_TIMEOUT' : 'FETCH_ERROR';
    return makeErrorRecord(urlCheck.url, code, err?.message || 'Request failed', Date.now() - startedAt);
  } finally {
    clearTimeout(timer);
  }
}
