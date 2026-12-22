const SCRIPT_URL = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit';

interface TurnstileApi {
  render(container: HTMLElement, options: Record<string, unknown>): string;
  remove(widgetId: string): void;
  reset(widgetId: string): void;
}

declare global {
  interface Window {
    turnstile?: TurnstileApi;
  }
}

let loading: Promise<TurnstileApi> | null = null;

function loadTurnstile(): Promise<TurnstileApi> {
  loading ??= new Promise<TurnstileApi>((resolve, reject) => {
    const script = document.createElement('script');
    script.src = SCRIPT_URL;
    script.async = true;
    script.onload = () => (window.turnstile ? resolve(window.turnstile) : reject(new Error('turnstile missing')));
    script.onerror = () => {
      loading = null;
      reject(new Error('turnstile failed to load'));
    };
    document.head.append(script);
  });
  return loading;
}

export interface TurnstileWidget {
  token(): Promise<string>;
  spend(): void;
  remove(): void;
}

export async function mountTurnstile(container: HTMLElement, siteKey: string, action: 'account' | 'ranked'): Promise<TurnstileWidget> {
  const api = await loadTurnstile();
  let settle: { resolve: (token: string) => void; reject: (error: Error) => void } | null = null;
  let current: string | null = null;
  const id = api.render(container, {
    sitekey: siteKey,
    action,
    language: 'es',
    callback: (token: string) => {
      current = token;
      settle?.resolve(token);
    },
    'expired-callback': () => void (current = null),
    'error-callback': () => settle?.reject(new Error('turnstile error')),
  });
  return {
    token: () => (current ? Promise.resolve(current) : new Promise((resolve, reject) => void (settle = { resolve, reject }))),
    spend: () => {
      current = null;
      api.reset(id);
    },
    remove: () => api.remove(id),
  };
}
