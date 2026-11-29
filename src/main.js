import { Actor } from 'apify';
import { fetchAndExtractUrl } from './extractor.js';

await Actor.init();

try {
  const input = (await Actor.getInput()) ?? {};
  const record = await fetchAndExtractUrl(input);

  // Push structured < 8KB record and tag the Pay-Per-Event trigger cleanly.
  await Actor.pushData(record, 'url-extracted');

  await Actor.exit(
    record.ok
      ? `Extracted ${record.byteSize}B Markdown from ${record.url} in ${record.elapsedMs}ms`
      : `Completed with errorCode=${record.errorCode} for ${record.url}`,
    { exitCode: 0 },
  );
} catch (err) {
  const message = err instanceof Error ? err.message : String(err);
  await Actor.pushData({
    ok: false,
    url: '',
    errorCode: 'ACTOR_RUNTIME_ERROR',
    message: message.slice(0, 300),
    extractedAt: new Date().toISOString(),
  });
  await Actor.exit(message, { exitCode: 1 });
}
