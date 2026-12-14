import { HttpService } from '@nestjs/axios';
import {
  BadRequestException,
  Body,
  Controller,
  Get,
  Headers,
  Post,
  Req,
} from '@nestjs/common';
import type { Request } from 'express';
import { firstValueFrom } from 'rxjs';
import { trace } from '@opentelemetry/api';
import { AppLogger } from '../../common/logger/logger';
import { DemoLoggerService, type SignRequest } from './demo-logger.service';

/** 현재 OTel Span 의 traceId */
const currentTraceId = () => trace.getActiveSpan()?.spanContext().traceId;

/** traceparent 헤더(00-{traceId}-{spanId}-{flags})에서 traceId 부분 */
const traceIdOf = (traceparent?: string) => traceparent?.split('-')[1];

@Controller()
export class DemoLoggerController {
  private readonly logger = new AppLogger(DemoLoggerController.name);

  constructor(
    private readonly demoLoogerService: DemoLoggerService,
    private readonly http: HttpService,
  ) { }

  @Get('health')
  health(): { status: string } {
    return { status: 'ok' };
  }

  /** 마스킹 확인: digest/signature/publicKey 는 부분 마스킹, privateKey 등은 ******** */
  @Post('demo/sign')
  sign(@Body() body: SignRequest & Record<string, unknown>) {
    if (!body?.keyId) throw new BadRequestException('keyId is required');
    return this.demoLoogerService.sign(body);
  }

  /** TraceId 전파 확인: 하위 서비스 호출 시 동일 traceId 전달 */
  @Get('demo/chain')
  async chain(@Req() req: Request) {
    this.logger.info('Calling downstream service', {
      target: 'demo/downstream',
    });
    // DEMO_DOWNSTREAM_URL 이 있으면 다른 서비스(컨테이너)를, 없으면 자기 자신을 호출
    const base =
      process.env.DEMO_DOWNSTREAM_URL ?? `${req.protocol}://${req.get('host')}`;
    const url = `${base}/demo/downstream`;
    const { data } = await firstValueFrom(
      this.http.get<{ receivedTraceId?: string }>(url),
    );
    this.logger.info('Downstream service responded', {
      receivedTraceId: data.receivedTraceId,
    });
    return { traceId: currentTraceId(), downstream: data };
  }

  @Get('demo/downstream')
  downstream(@Headers('traceparent') traceparent?: string) {
    this.logger.info('Downstream request handled');
    return {
      // 상위 서비스(chain)가 traceparent 로 보낸 traceId
      receivedTraceId: traceIdOf(traceparent),
      currentTraceId: currentTraceId(),
    };
  }

  /** 5xx: stack 포함 ERROR, 예외 메시지 내 민감정보 마스킹 확인 */
  @Get('demo/error')
  error(): never {
    throw new Error(
      'HSM call failed: privateKey=0xdeadbeefcafebabe apiKey="sk-live-123" Authorization: Bearer abc.def.ghi',
    );
  }
}
