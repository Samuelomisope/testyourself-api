import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { CORS_METHODS } from './cors-methods';

function controllers(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return controllers(path);
    return name.endsWith('.controller.ts') ? [path] : [];
  });
}

describe('CORS methods', () => {
  it('allows every HTTP verb the controllers use, so the browser does not block them', () => {
    const used = new Set<string>();
    for (const file of controllers(join(__dirname))) {
      for (const match of readFileSync(file, 'utf8').matchAll(/@(Get|Post|Put|Patch|Delete)\(/g)) used.add(match[1].toUpperCase());
    }
    expect(used.size).toBeGreaterThan(0);
    for (const method of used) expect(CORS_METHODS).toContain(method);
    expect(CORS_METHODS).toContain('OPTIONS');
  });
});
