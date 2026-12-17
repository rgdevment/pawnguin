# Pawnguin

Board games for groups, played live from any phone or browser. Nothing to install: someone creates a room, the rest join with a four-letter code or a QR, and everyone sees the same game at once.

The room is the authority. Every move is validated on the server and stored with the server's time; a phone only sends what the player tried, never a result.

## Stack

- TypeScript (strict), Tailwind CSS and Vite for the web client
- Cloudflare Workers with one Durable Object per room, over WebSockets
- Vitest for tests

## Develop

```sh
npm install
npm run dev        # builds the client and starts wrangler dev on http://localhost:8787
npm test
npm run typecheck
```

## Anticheat

The room calls an anticheat with every attempt, accepted or not (`src/server/anticheat.ts`). This repository ships only that seam and a default that accepts everything; the real checks live in a private Worker. To plug it in, add a service binding named `ANTICHEAT` whose entrypoint has a `review(attempt)` method returning `{ allow: true }` or `{ allow: false, reason }`:

```jsonc
"services": [{ "binding": "ANTICHEAT", "service": "<anticheat-worker>", "entrypoint": "Anticheat" }]
```

If that Worker fails or answers something unexpected, the room keeps playing and records the attempt as `unavailable`.

## Deploy

```sh
npm run deploy
```

## License

[AGPL-3.0](LICENSE). Contributions require signing the [CLA](CLA.md).
