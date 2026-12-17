// src/server/anticheat.ts names the Workers `Fetcher` type, which the node/dom test config does not load.
interface Fetcher {
  fetch(input: string | URL | Request, init?: RequestInit): Promise<Response>;
}
