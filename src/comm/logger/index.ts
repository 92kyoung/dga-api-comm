/**
 * comm/logger 공개 API. 서비스 코드는 이 파일에서만 import 한다.
 * (main.ts 첫 줄의 `import './comm/logger/trace'` 는 예외)
 */

// 로그 작성 / 부트스트랩
export {
  AppLogger,
  closeLogger,
  NestLoggerAdapter,
  setupLogger,
  type LogData,
} from './logger';
export { LoggerModule } from './logger.module';

// 로그 외 용도의 마스킹 (예: 감사 로그 저장 전)
export { maskData, maskText } from './masking';

// 공통 응답 형식
export { ApiErrorResponseDto, ApiResponseDto } from '../dto/api-response.dto';
