import {
  Injectable,
  NestInterceptor,
  ExecutionContext,
  CallHandler,
} from '@nestjs/common';
import { Observable } from 'rxjs';
import { map } from 'rxjs/operators';
import { ApiResponseDto } from '../dto/api-response.dto';

@Injectable()
export class TransformInterceptor<T>
  implements NestInterceptor<T, ApiResponseDto<T>>
{
  intercept(
    context: ExecutionContext,
    next: CallHandler,
  ): Observable<ApiResponseDto<T>> {
    return next.handle().pipe(
      map((data) => {
        // Handle if response is already formatted as ApiResponseDto
        if (data && typeof data === 'object' && 'success' in data && 'timestamp' in data) {
          return data;
        }
        const wrapped = ApiResponseDto.success(data === undefined ? null : data);
        // tx-manager 무수정 1:1 완벽 호환을 위해 data 내의 서명/트랜잭션 필드를 최상위에도 노출
        if (data && typeof data === 'object') {
          if ('signature' in data) (wrapped as any).signature = (data as any).signature;
          if ('signedTx' in data) (wrapped as any).signedTx = (data as any).signedTx;
          if ('rawTransaction' in data) (wrapped as any).rawTransaction = (data as any).rawTransaction;
        }
        return wrapped;
      }),
    );
  }
}
