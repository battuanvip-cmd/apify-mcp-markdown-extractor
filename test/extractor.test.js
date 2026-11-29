import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import {
  validatePublicUrl,
  extractMarkdownFromHtml,
  enforceByteBudget,
  fetchAndExtractUrl,
} from '../src/extractor.js';

test('validatePublicUrl accepts https/http public URLs and rejects SSRF/unsafe schemes', () => {
  assert.equal(validatePublicUrl('https://example.com/docs?a=1').ok, true);
  assert.equal(validatePublicUrl('http://ataflow-studio.pages.dev').ok, true);

  const rejected = [
    '',
    '   ',
    'file:///etc/passwd',
    'javascript:alert(1)',
    'ftp://example.com/file',
    'http://127.0.0.1:8080',
    'http://localhost:3000',
    'http://0.0.0.0',
    'http://169.254.169.254/latest/meta-data',
    'http://10.0.0.1/admin',
    'http://172.16.0.5/internal',
    'http://192.168.1.1/',
    'http://[::1]/',
    'https://sub.localhost/test',
  ];

  for (const bad of rejected) {
    const res = validatePublicUrl(bad);
    assert.equal(res.ok, false, `Expected rejection for: ${bad}`);
  }
});

test('extractMarkdownFromHtml strips boilerplate, keeps main/article, and converts GFM cleanly', () => {
  const html = `<!DOCTYPE html>
  <html lang="en">
  <head>
    <title>Test SaaS Launch | ATA Flow</title>
    <meta name="description" content="Clean markdown extraction for AI agents." />
    <meta name="author" content="Do Anh Tuan" />
    <meta property="article:published_time" content="2026-11-30T08:00:00Z" />
    <link rel="canonical" href="https://example.com/launch" />
    <style>body { color: red; }</style>
  </head>
  <body>
    <nav><a href="/home">Home</a><a href="/pricing">Pricing</a></nav>
    <aside class="cookie-banner">Accept cookies now</aside>
    <main>
      <article>
        <h1>Clean Markdown Extraction</h1>
        <p>Why parse megabytes of raw HTML when your agent only needs <strong>clean Markdown</strong>?</p>
        <h2>Feature Matrix</h2>
        <table>
          <thead><tr><th>Metric</th><th>Value</th></tr></thead>
          <tbody><tr><td>Latency</td><td>&lt; 2s</td></tr></tbody>
        </table>
        <pre><code class="language-js">console.log("hello mcp");</code></pre>
        <p>Check our <a href="/docs">documentation</a> and <a href="https://apify.com">Apify</a>.</p>
      </article>
    </main>
    <footer>Copyright 2026</footer>
    <script>window.__secret = "noise";</script>
  </body>
  </html>`;

  const result = extractMarkdownFromHtml(html, {
    url: 'https://example.com/launch',
    includeHeadings: true,
    includeLinks: true,
    maxChars: 5500,
  });

  assert.equal(result.ok, true);
  assert.equal(result.title, 'Test SaaS Launch | ATA Flow');
  assert.equal(result.description, 'Clean markdown extraction for AI agents.');
  assert.equal(result.canonicalUrl, 'https://example.com/launch');
  assert.equal(result.author, 'Do Anh Tuan');
  assert.equal(result.publishedAt, '2026-11-30T08:00:00Z');
  assert.equal(result.language, 'en');
  assert.ok(result.wordCount > 10);
  assert.ok(result.readingTimeMin >= 1);
  assert.ok(Array.isArray(result.headings));
  assert.ok(result.headings.some((h) => h.includes('Clean Markdown Extraction')));
  assert.ok(Array.isArray(result.links));
  assert.ok(result.links.some((l) => l.url === 'https://example.com/docs'));
  assert.match(result.markdown, /# Clean Markdown Extraction/);
  assert.match(result.markdown, /\| Metric \| Value \|/);
  assert.doesNotMatch(result.markdown, /Accept cookies now/);
  assert.doesNotMatch(result.markdown, /Copyright 2026/);
  assert.doesNotMatch(result.markdown, /window\.__secret/);
});

test('enforceByteBudget guarantees total serialized JSON stays strictly under 8192 UTF-8 bytes', () => {
  const bigParagraph = 'Autonomous agent workflow extraction benchmark data payload. '.repeat(1200);
  const bigHtml = `<!DOCTYPE html><html lang="en"><head><title>Large Article</title></head><body><main><h1>Big Title</h1>${
    '<h2>Section Heading</h2><p>' + bigParagraph + '</p>'
  }</main></body></html>`;

  assert.ok(Buffer.byteLength(bigHtml, 'utf8') > 60000);

  const extracted = extractMarkdownFromHtml(bigHtml, {
    url: 'https://example.com/big',
    includeHeadings: true,
    includeLinks: true,
    maxChars: 6800,
  });

  const bounded = enforceByteBudget(extracted, 8192);
  const serializedBytes = Buffer.byteLength(JSON.stringify(bounded), 'utf8');
  assert.ok(serializedBytes < 8192, `Expected < 8192 bytes, got ${serializedBytes}`);
  assert.equal(bounded.byteSize, serializedBytes);
  assert.equal(bounded.truncated, true);
});

test('fetchAndExtractUrl extracts real HTTP response in < 2000ms (with test-only allowPrivateForTest)', async () => {
  const server = http.createServer((req, res) => {
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end(`<!DOCTYPE html><html lang="en"><head><title>Local Smoke</title></head><body><main><h1>Hello MCP</h1><p>Fast structured extraction.</p></main></body></html>`);
  });

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  const targetUrl = `http://127.0.0.1:${port}/test-page`;

  try {
    // Confirm default SSRF protection blocks 127.0.0.1 even against live server
    const blockedRes = await fetchAndExtractUrl({ url: targetUrl });
    assert.equal(blockedRes.ok, false);
    assert.equal(blockedRes.errorCode, 'INVALID_OR_UNSAFE_URL');

    const t0 = Date.now();
    const res = await fetchAndExtractUrl(
      { url: targetUrl, includeHeadings: true, includeLinks: false, maxChars: 4000 },
      { allowPrivateForTest: true },
    );
    const elapsed = Date.now() - t0;

    assert.equal(res.ok, true);
    assert.equal(res.title, 'Local Smoke');
    assert.match(res.markdown, /Hello MCP/);
    assert.ok(res.byteSize < 8192);
    assert.ok(elapsed < 2000, `Expected < 2000ms, took ${elapsed}ms`);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});
