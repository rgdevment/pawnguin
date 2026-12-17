import { execSync } from 'node:child_process';
import { existsSync } from 'node:fs';

// The Worker serves its client from dist/client; wrangler refuses to start without it.
export default function setup(): void {
  if (existsSync('dist/client/index.html')) return;
  execSync('npm run build', { stdio: 'inherit' });
}
