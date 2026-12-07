import { utilities as nestWinstonUtilities } from 'nest-winston';
import { format, type Logform } from 'winston';

const STACK = Symbol('stack');
const MESSAGE = Symbol.for('message');

/**
 * Console: Nest 스타일 텍스트 (색상, Pretty Print).
 * 이미 standardFormat 으로 Schema 정규화/마스킹이 끝난 info 를 받아 출력 형태만 바꾼다.
 *
 *   [wallet-service] 1234  2026. 12. 3. 오전 10:28:12    LOG [TransactionService] Transaction submitted - { trace_id: '...', span_id: '...', data: {...} }
 */
export function consoleFormat(service: string): Logform.Format {
  const colors = !process.env.NO_COLOR;
  return format.combine(
    // service 는 prefix 로 표시하고, stack 은 메타가 아닌 별도 줄로 출력
    format((info) => {
      const rec = info as Logform.TransformableInfo &
        Record<string | symbol, unknown>;
      if (typeof rec.stack === 'string') {
        rec[STACK] = rec.stack;
        delete rec.stack;
      }
      return info;
    })(),
    nestWinstonUtilities.format.nestLike(service, {
      colors,
      prettyPrint: true,
      processId: true,
      appName: true,
    }),
    format((info) => {
      const rec = info as Logform.TransformableInfo &
        Record<string | symbol, unknown>;
      if (typeof rec[STACK] === 'string') {
        rec[MESSAGE] = `${String(rec[MESSAGE])}\n${rec[STACK] as string}`;
      }
      return info;
    })(),
  );
}
