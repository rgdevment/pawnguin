// Fake anticheat for local integration tests. POST /check records the request and answers with the
// configured response after the configured delay. GET /_requests lists what was recorded;
// POST /_config {delayMs, status, body} sets the answer; POST /_reset clears everything.
interface Config {
  delayMs: number;
  status: number;
  body: unknown;
}

const DEFAULT: Config = { delayMs: 0, status: 200, body: { verdict: 'ok', reasons: [] } };
let config: Config = { ...DEFAULT };
let requests: unknown[] = [];

export default {
  async fetch(request: Request): Promise<Response> {
    const { pathname } = new URL(request.url);
    if (pathname === '/check' && request.method === 'POST') {
      requests.push({ method: request.method, contentType: request.headers.get('content-type'), body: await request.json() });
      if (config.delayMs > 0) await new Promise((r) => setTimeout(r, config.delayMs));
      return Response.json(config.body, { status: config.status });
    }
    if (pathname === '/_requests') return Response.json(requests);
    if (pathname === '/_config' && request.method === 'POST') {
      config = { ...DEFAULT, ...((await request.json()) as Partial<Config>) };
      return Response.json({ ok: true });
    }
    if (pathname === '/_reset') {
      requests = [];
      config = { ...DEFAULT };
      return Response.json({ ok: true });
    }
    return new Response('not found', { status: 404 });
  },
};
