# Pawnguin

Board games for groups, played live from any phone or browser. Nothing to install: someone creates a room, the rest join with a four-letter code or a QR, and everyone sees the same game at once.

The room is the authority. Every move is validated on the server and stored with the server's time, accepted or not; a phone only sends what the player tried, never a result.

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

The anticheat lives in a private Worker; this repository holds only its contract (`src/anticheat/contract.ts`) and the empty fallback. When a round ends, the room sends each player's attempt (every accepted move with its server time) to a service binding named `ANTICHEAT` as `POST /check`, and stores the verdict (`ok`, `suspect` or `reject`) next to the attempt:

```jsonc
"services": [{ "binding": "ANTICHEAT", "service": "pawnguin-anticheat" }]
```

When that Worker is missing, fails or takes more than 2 s, the room records the empty verdict (`ok`) and the game goes on. Deploy `pawnguin-anticheat` before this Worker, since the binding names it.

## Deploy

```sh
npm run deploy
```

## License

[AGPL-3.0](LICENSE). Contributions require signing the [CLA](CLA.md).
