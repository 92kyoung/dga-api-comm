/**
 * 서비스 이름 조회 = package.json 의 name.
 */
import { readFileSync } from 'node:fs';
import * as path from 'node:path';

const FALLBACK = 'unknown-service';

function readServiceName(): string {
  const candidates = [
    // src/common/utils, dist/common/utils 모두 3단계 위가 프로젝트 루트 (Docker: /app)
    path.resolve(__dirname, '../../../package.json'),
    path.resolve(process.cwd(), 'package.json'),
  ];
  for (const file of candidates) {
    try {
      const pkg = JSON.parse(readFileSync(file, 'utf8')) as { name?: unknown };
      if (typeof pkg.name === 'string' && pkg.name) return pkg.name;
    } catch {
      // 파일이 없거나 읽을 수 없으면 다음 후보
    }
  }
  return FALLBACK;
}

export const SERVICE_NAME: string = readServiceName();
