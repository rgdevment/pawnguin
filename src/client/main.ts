import { normalizeCode } from '../shared/protocol';
import { currentHandle } from './account';
import { roomExists } from './connection';
import { renderAccount } from './account-page';
import { renderHome } from './home';
import { renderRanking } from './ranking-page';
import { renderRecords } from './records-page';
import { renderReview } from './review-page';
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
  if (renderExtraPage()) return;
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

function renderExtraPage(): boolean {
  const ranking = /^\/ranking(?:\/([a-z0-9-]+))?\/?$/.exec(location.pathname);
  if (ranking) {
    document.title = 'Ranking · Pawnguin';
    cleanup = renderRanking(root, go, ranking[1] ?? null);
    return true;
  }
  if (/^\/records\/?$/.test(location.pathname)) {
    document.title = 'Tus récords · Pawnguin';
    cleanup = renderRecords(root);
    return true;
  }
  if (/^\/cuenta\/?$/.test(location.pathname)) {
    document.title = 'Tu cuenta · Pawnguin';
    cleanup = renderAccount(root, go);
    return true;
  }
  if (/^\/revisar\/?$/.test(location.pathname)) {
    document.title = 'Revisar récords · Pawnguin';
    cleanup = renderReview(root);
    return true;
  }
  return false;
}

void currentHandle();
window.addEventListener('popstate', () => void route());
void route();
