# Pawnguin

Board games for groups, played live from any phone or browser. Nothing to install: someone creates a room, the rest join with a four-letter code or a QR, and everyone sees the same game at once.

The room's host picks the game for everyone. The knight's tour and the magic square are individual trials played at the same time: each player gets the same board for the round and runs their own clock. Three in a row stays as a two-seat test board.

Checkers (Brazilian rules, 8×8, 5 minutes each) and chess (10 minutes each) are games for two: two players sit, the rest watch. The clocks run on the server's time from the first move, and a player whose time ends loses, except in chess against a bare king, which is a draw. Players can also offer a draw or resign. While a game runs its seats are locked, so whoever leaves loses on time.

The room is the authority. Every move is validated on the server and every accepted one is stored with the server's time; a phone only sends what the player tried, never a result. Rejected moves are only counted.

"Play alone" opens a room for one player, where every attempt at the knight's tour or the magic square draws a new board.

## Competitions

With two or more people connected, the host can turn the game at hand into a competition. Everyone connected at that moment takes part, and it ends on a podium with 1st, 2nd and 3rd place, also between two.

- **Race** (knight's tour, magic square): everyone plays the same board. Whoever finishes goes first, by time; then whoever got further: squares visited, or lines that add up. In the knight's tour, equal squares are ordered by time. An attempt the anticheat rejects has no place. The race ends when nobody connected is left to play, or when the host closes it; whoever loses the connection before starting keeps their turn for 30 seconds.
- **Knockout** (checkers, chess): the draw is random, some go straight to the second round when the numbers do not fit, and the matches of a round are played at the same time. After a draw there is a rematch with sides swapped; after a second one, whoever used less time goes on. A match has to start within 2 minutes: whoever is away loses it or, if both or neither are, whoever had to move first, who always gets 30 seconds from the moment the rival is back. Semifinal losers play for 3rd place. Leaving the knockout loses every match still to come.

Either one can be played in **teams**, from 2 to 6. Each player picks a team or the host deals them at random. With N players, 1st place is worth N points, the next one N − 1 and so on down to 1; no place is worth 0. A team is worth the average of its members, so teams of different sizes compare. On an equal average, the team with the best placed member goes first. Teams are fixed when the competition opens: whoever chose none is placed where there are fewer people, whoever leaves still counts, and whoever arrives later watches until the next round. `pointsFor` in `src/shared/competition/teams.ts` is the only place that says what a place is worth.

The rules are pure functions in `src/shared/competition/`; `src/server/competition.ts` and `src/server/teams.ts` tie them to a room.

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

## Storage

Each room is one SQLite Durable Object, billed by rows written, so the room writes as little as it can. An attempt is one row: its accepted moves wait in the player's WebSocket attachment, which survives hibernation, and reach that row every 32 moves, when the attempt ends and when the socket closes. If the room restarts in between, the attempt goes back to its last saved move and stays replayable. A full 8×8 knight's tour writes 4 rows, start and verdict included; `test/writes.test.ts` fails above 6.

A game of checkers or chess is one row for both players, written with the first move and then in the same way: every 32 moves between both, when a player's socket closes and at the end. Rejected moves and draw offers write nothing. No alarm watches the clocks: the room settles an expired one before handling any message, at the exact time it ran out, and every client sends `flag` when it sees a clock reach zero. A restart sends the game back to its last saved move, and the player to move gets back all the time since it. `npx wrangler dev --var DUEL_CLOCK_MS:15000` shortens both clocks to try it.

A competition lives in the room's game record, which already gets written when a game is picked, so opening one costs that same row. A race adds one row when it ends, since its order comes from the attempts. A knockout adds one per game, written together with the game's own last row, and one per withdrawal, match nobody started or rival back at the last moment. Leaving a race before starting writes one row, and coming back another; a restart counts as leaving. Each of its games takes a round number of its own, reserved when the draw is made. After a restart the bracket is as it was, games being played go back to their last saved move, and matches still to start get their 2 minutes again.

The best marks of a room, per game and board size, are never stored: they are read from the attempts it already keeps, once per wake and again when an attempt ends or is rejected. Everyone sees the whole table for the board at hand and who leads on the other sizes. They last as long as the room.

Teams are one row, written when somebody changes them: joining, leaving, dealing or changing how many there are costs 1, and nothing when it changes nothing. They stay for the next round. Opening a competition in teams costs the same row as without them, plus 1 if somebody had to be placed; the result is worked out from the places and writes nothing. A restart loses none of it.

## Anticheat

The anticheat lives in a private Worker; this repository holds only its contract (`src/anticheat/contract.ts`) and the empty fallback. When a round ends, the room sends each player's attempt (every accepted move with its server time) to a service binding named `ANTICHEAT` as `POST /check`, and stores the verdict (`ok`, `suspect` or `reject`) next to the attempt:

```jsonc
"services": [{ "binding": "ANTICHEAT", "service": "pawnguin-anticheat" }]
```

When that Worker is missing, fails or takes more than 2 s, the room records the empty verdict (`ok`) and the game goes on. Deploy `pawnguin-anticheat` before this Worker, since the binding names it.

Every finished attempt of the knight's tour (`knight-tour`) and the magic square (`magic-square`) goes out with its seed, its accepted moves and `timeMs`, the server time of the last move minus `startedAt`. A `reject` marks that attempt as not valid in the room; `ok` and `suspect` change nothing a player sees. `test/fixtures/anticheat-contract.json` holds request and response examples, and the tests check what the room sends against them.

Checkers (`checkers`) and chess (`chess`) send one request per player with only that player's moves, each with its `ply` in the game, and no seed. A draw, also in three in a row, is `won: false` with `draw: true`.

Once the verdict of a knight's tour or magic square attempt is stored, the room calls `onAttemptFinished` (`src/server/attempts/finished.ts`), with the common result and the verdict, in a room or alone. Records and the ranking hang from there (`src/server/records/hook.ts`). It may run twice for one attempt after a restart, so whatever it does must be idempotent by `attemptId`.

The tests run against a fake anticheat (`test/fixtures/anticheat/`) that only returns canned verdicts. To try the real one locally, clone `pawnguin-anticheat` next to this repository, copy its `.dev.vars.example` to `.dev.vars` and fill it in (without it every verdict is `suspect`), then:

```sh
npm run e2e:real   # ANTICHEAT_DIR=path/to/pawnguin-anticheat to use another folder
```

It starts both Workers with `wrangler dev -c wrangler.jsonc -c ../pawnguin-anticheat/wrangler.jsonc`, plays five games at once in under a minute (a knight's tour, a magic square, checkers, and chess won and drawn), and fails unless each verdict is `ok` and came from the real Worker rather than the fallback. In that mode wrangler's binding table shows `[not connected]` for `ANTICHEAT`: the label is about other `wrangler dev` sessions, and the two Workers still talk to each other.

## Accounts and solo ranking

Accounts have no password: a player picks a handle and gets a recovery code once. The device keeps a signed `HttpOnly` cookie tied to that code, so a session costs no storage writes; every route that needs an account checks it against the current code, with one read. The only exception is confirming a change of code, described below. A ranked attempt needs a Turnstile pass first. The pass returns a signed ticket, and the room hands that ticket back when the attempt ends. Only attempts with an account, a ticket and an `ok` verdict from the anticheat service enter the public ranking. `suspect` attempts and records reported by 3 different accounts (`REPORTS_TO_HIDE` in `src/server/records/leaderboard.ts`) stay hidden until the owner reviews them at `/revisar`. A better mark keeps the reports already counted; the owner's decision on the public record clears them, and reports no longer hide a mark it approved, though a better mark starts counting again.

An account can be open on several devices at once. `POST /api/accounts/login` takes the handle and the recovery code and opens a session: it writes nothing, keeps the code and closes no other session. `GET /api/accounts/me` adds `closed: true` when the cookie is genuine but the code has changed since, so the account page can say why the device is out; the cookie stays, because confirming again after a lost answer needs it.

Changing the code closes every other session. It takes two steps, because there is no email to rescue an account, and needs both an open session and the current code, so a borrowed device cannot lock its owner out. `POST /api/accounts/code` answers with a new code and a signed proof that lasts 10 minutes, and changes nothing. Once the player says the new code is saved, `POST /api/accounts/code/confirm` swaps the codes in one write, only if the old one is still current, and renews this device's cookie. A lost answer is safe: before the swap the old code works, after it the new one does, and confirming again with the same proof writes nothing and signs this device back in. That is why confirming accepts the cookie of the code being replaced: it must belong to the account and to one of the two codes in the proof.

Storage is one SQLite Durable Object for accounts and one per ranked board. Writing a row happens only when something changes: 1 row per new account, 1 per record that improves, 0 per attempt that does not, 1 per new report, 0 per repeated one, 0 per sign-in, and 1 per changed code, on confirming. `test/ranking-writes.test.ts` pins these numbers.

Secrets, set with `npx wrangler secret put NAME`:

| Name | What it is |
| :-- | :-- |
| `ACCOUNT_SECRET` | Long random string that signs cookies and tickets |
| `TURNSTILE_SITE_KEY` | Turnstile widget site key |
| `TURNSTILE_SECRET` | Turnstile secret key |
| `ADMIN_TOKEN` | Long random owner key for `/revisar` |

Without them, accounts and ranked attempts answer `503 not-configured`. For local runs, `npx wrangler dev --env-file .dev.vars.example` uses Cloudflare's Turnstile test keys.

## Deploy

```sh
npm run deploy
```

## License

[AGPL-3.0](LICENSE). Contributions require signing the [CLA](CLA.md).
