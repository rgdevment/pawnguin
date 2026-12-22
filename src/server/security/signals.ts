export interface ClientSignals {
  webdriver: boolean;
  trustedClick: boolean;
}

export function parseSignals(input: unknown): ClientSignals | null {
  if (typeof input !== 'object' || input === null) return null;
  const { webdriver, trustedClick } = input as Record<string, unknown>;
  if (typeof webdriver !== 'boolean' || typeof trustedClick !== 'boolean') return null;
  return { webdriver, trustedClick };
}

// Missing signals count as automation: only a script skips the page that collects them.
export function isAutomated(signals: ClientSignals | null): boolean {
  return !signals || signals.webdriver || !signals.trustedClick;
}
