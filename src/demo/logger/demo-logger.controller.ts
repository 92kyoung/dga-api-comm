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
import {
  AppLogger,
  parseTraceparent,
  TRACEPARENT_HEADER,
  TraceContext,
} from '../../utils/logger';
import { DemoLoggerService, type SignRequest } from './demo-logger.service';

@Controller()
export class DemoLoggerController {
  private readonly logger = new AppLogger(DemoLoggerController.name);

  constructor(
    private readonly demoLoogerService: DemoLoggerService,
    private readonly http: HttpService,
  ) {}

  @Get('health')
  health(): { status: string } {
    return { status: 'ok' };
  }

  /** 마스킹 확인: digest/signature/publicKey 는 부분 마스킹, privateKey 등은 [REDACTED] */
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
    const url = `${req.protocol}://${req.get('host')}/demo/downstream`;
    const { data } = await firstValueFrom(
      this.http.get<{ receivedTraceId?: string }>(url),
    );
    this.logger.info('Downstream service responded', {
      receivedTraceId: data.receivedTraceId,
    });
    return { traceId: TraceContext.getTraceId(), downstream: data };
  }

  @Get('demo/downstream')
  downstream(@Headers(TRACEPARENT_HEADER) traceparent?: string) {
    this.logger.info('Downstream request handled');
    return {
      // 상위 서비스(chain)가 traceparent 로 보낸 traceId
      receivedTraceId: parseTraceparent(traceparent),
      currentTraceId: TraceContext.getTraceId(),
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
