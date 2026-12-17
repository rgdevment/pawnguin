# Pawnguin

Board games for groups, played live from any phone or browser. Nothing to install: someone creates a room, the rest join with a four-letter code or a QR, and everyone sees the same game at once.

The room's host picks the game for everyone. The knight's tour and the magic square are individual trials played at the same time: each player gets the same board for the round and runs their own clock. Three in a row stays as a two-seat test board.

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

Every finished attempt of the knight's tour (`knight-tour`) and the magic square (`magic-square`) goes out with its seed, its accepted moves and `timeMs`, the server time of the last move minus `startedAt`. A `reject` marks that attempt as not valid in the room; `ok` and `suspect` change nothing a player sees. `test/fixtures/anticheat-contract.json` holds request and response examples, and the tests check what the room sends against them.

The tests run against a fake anticheat (`test/fixtures/anticheat/`) that only returns canned verdicts. To try the real one locally, clone `pawnguin-anticheat` next to this repository, copy its `.dev.vars.example` to `.dev.vars` and fill it in (without it every verdict is `suspect`), then:

```sh
npm run e2e:real   # ANTICHEAT_DIR=path/to/pawnguin-anticheat to use another folder
```

It starts both Workers with `wrangler dev -c wrangler.jsonc -c ../pawnguin-anticheat/wrangler.jsonc`, plays one attempt and fails unless the verdict came from the real Worker rather than the fallback. In that mode wrangler's binding table shows `[not connected]` for `ANTICHEAT`: the label is about other `wrangler dev` sessions, and the two Workers still talk to each other.

## Deploy

```sh
npm run deploy
```

## License

[AGPL-3.0](LICENSE). Contributions require signing the [CLA](CLA.md).
