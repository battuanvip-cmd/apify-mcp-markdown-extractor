# Clean Markdown & Metadata Single-URL Extractor (MCP-Ready)

**Stop wasting LLM context windows and 15-second headless browser boots on a single URL.**

This lightweight Apify Actor converts any public web page (`http://` / `https://`) into **clean GitHub-Flavored Markdown** plus **structured SEO & article metadata** in under **3 seconds**, with a hard **`< 8KB` JSON record cap** engineered specifically for **AI Agents (MCP)**, **n8n workflows**, and **RAG pipelines**.

---

## Why AI Agents & n8n Builders Use This Actor

- **Zero Context Bloat (`< 8KB` Guaranteed):** Automatically strips `<script>`, `<style>`, `<nav>`, `<footer>`, `<aside>`, `<iframe>`, and cookie banners while prioritizing `<main>` and `<article>` content. Every dataset record is byte-checked to stay strictly under `8,192` bytes.
- **Built for MCP & Tool Calling:** Minimal 4-field input schema (`url`, `maxChars`, `includeHeadings`, `includeLinks`) prevents LLM hallucination on complex crawler parameters.
- **Fast HTTP + Cheerio + Turndown GFM:** Preserves headings, code blocks, lists, and Markdown tables without spinning up Chromium.
- **SSRF-Safe by Default:** Validates public URLs and blocks loopback, link-local, and private RFC-1918 IP ranges.

---

## Input Example

```json
{
  "url": "https://example.com",
  "maxChars": 5500,
  "includeHeadings": true,
  "includeLinks": false
}
```

| Field | Type | Required | Default | Description |
| :--- | :--- | :---: | :---: | :--- |
| `url` | `string` | Yes | `"https://example.com"` | Public `http://` or `https://` URL to extract |
| `maxChars` | `integer` | No | `5500` | Max Markdown characters (`500`–`6800`) |
| `includeHeadings` | `boolean` | No | `true` | Extract up to `15` H1–H3 outline headings |
| `includeLinks` | `boolean` | No | `false` | Extract up to `10` deduplicated content links |

---

## Output Example (`< 8KB` JSON)

```json
{
  "ok": true,
  "url": "https://example.com/",
  "canonicalUrl": "https://example.com/",
  "title": "Example Domain",
  "description": "Clean page summary",
  "author": "",
  "publishedAt": "",
  "language": "en",
  "wordCount": 24,
  "readingTimeMin": 1,
  "headings": ["Example Domain"],
  "links": [],
  "markdown": "# Example Domain\n\nThis domain is for use in illustrative examples...",
  "truncated": false,
  "byteSize": 612,
  "elapsedMs": 310,
  "extractedAt": "2026-11-30T08:00:00.000Z"
}
```

---

## Connect via Apify MCP Server

Point any MCP-compatible client (Claude Desktop, Cursor, Windsurf, OpenAI Agents SDK, LangGraph) to Apify's hosted MCP server:

```json
{
  "mcpServers": {
    "apify": {
      "url": "https://mcp.apify.com/?actors=anhtuananh/clean-markdown-url-extractor-mcp"
    }
  }
}
```

---

## Connect via n8n (`HTTP Request` or Apify Node)

1. Use an **HTTP Request** node (`POST`) pointing to:
   `https://api.apify.com/v2/acts/anhtuananh~clean-markdown-url-extractor-mcp/run-sync-get-dataset-items`
2. Authenticate using n8n's built-in **Bearer Auth** credential with your Apify API token.
3. Pass `{ "url": "{{ $json.targetUrl }}", "maxChars": 5500 }` in the JSON body.

---

## Pricing (Pay-Per-Event)

- **`url-extracted`**: **`$0.002 USD`** per extracted URL item (`$2.00 / 1,000` extracted URLs — transparent Pay-Per-Event pricing where you only pay when a URL record is pushed).

---

## FAQ

- **Does this work on JavaScript-heavy SPAs?** This Actor uses fast, lightweight HTTP + Cheerio extraction for `< 3s` latency and ultra-low memory (`128–256 MB`). Static, SSR, blog, docs, and Next.js/Astro pages extract cleanly.
- **Will it ever crash my LLM context window?** No. `enforceByteBudget()` strictly bounds the complete JSON object under `8,192` UTF-8 bytes and sets `truncated: true` if an article was trimmed.

---
Built by **Do Anh Tuan — [ATA Flow](https://ataflow-studio.pages.dev/)**
