const NAME_KEY = 'pawnguin:name';
const tokenKey = (code: string) => `pawnguin:token:${code}`;

function read(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

function write(key: string, value: string): void {
  try {
    localStorage.setItem(key, value);
  } catch {
    // Private mode or storage full: the player simply gets a new seat next time.
  }
}

export const savedName = (): string => read(NAME_KEY) ?? '';
export const saveName = (name: string): void => write(NAME_KEY, name);
export const savedToken = (code: string): string | null => read(tokenKey(code));
export const saveToken = (code: string, token: string): void => write(tokenKey(code), token);
