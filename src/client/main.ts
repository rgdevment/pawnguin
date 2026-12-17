import { normalizeCode } from '../shared/protocol';
import { roomExists } from './connection';
import { renderHome } from './home';
import { renderRoom } from './room';
import { savedName } from './storage';
import './styles.css';

const root = document.getElementById('app') as HTMLElement;
let cleanup: () => void = () => {};
let navigation = 0;

function go(path: string): void {
  history.pushState(null, '', path);
  void route();
}

async function route(): Promise<void> {
  const current = ++navigation;
  cleanup();
  cleanup = () => {};
  const roomMatch = /^\/r\/([^/]+)\/?$/.exec(location.pathname);
  const code = roomMatch?.[1] ? normalizeCode(roomMatch[1]) : null;
  if (code) {
    document.title = `Sala ${code} · Pawnguin`;
    if (!savedName()) {
      history.replaceState(null, '', `/?code=${code}`);
      return route();
    }
    const exists = await roomExists(code);
    if (current === navigation) cleanup = renderRoom(root, code, exists);
    return;
  }
  document.title = 'Pawnguin';
  if (location.pathname !== '/') history.replaceState(null, '', '/');
  renderHome(root, go, normalizeCode(new URLSearchParams(location.search).get('code') ?? '') ?? '');
}

window.addEventListener('popstate', () => void route());
void route();
