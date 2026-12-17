const NAME_KEY = 'pawnguin:name';
const tokenKey = (code: string) => `pawnguin:token:${code}`;
// Keeps the seat across reconnects in this tab even where localStorage is blocked.
const memory = new Map<string, string>();

function read(key: string): string | null {
  try {
    return localStorage.getItem(key) ?? memory.get(key) ?? null;
  } catch {
    return memory.get(key) ?? null;
  }
}

function write(key: string, value: string): void {
  memory.set(key, value);
  try {
    localStorage.setItem(key, value);
  } catch {
    // Storage blocked or full: the in-memory copy still covers this tab.
  }
}

export const savedName = (): string => read(NAME_KEY) ?? '';
export const saveName = (name: string): void => write(NAME_KEY, name);
export const savedToken = (code: string): string | null => read(tokenKey(code));
export const saveToken = (code: string, token: string): void => write(tokenKey(code), token);
