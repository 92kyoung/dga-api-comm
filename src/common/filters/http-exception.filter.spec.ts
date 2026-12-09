import {
  BadRequestException,
  Body,
  Controller,
  Get,
  HttpException,
  type INestApplication,
  NotFoundException,
  Post,
} from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { emitHttpLog } from '../logger/logger';
import { LoggerModule } from '../logger/logger.module';

jest.mock('../logger/logger', () => {
  const actual =
    jest.requireActual<typeof import('../logger/logger')>('../logger/logger');
  return { ...actual, emitHttpLog: jest.fn() };
});

@Controller()
class TestController {
  @Get('bad')
  bad(): never {
    throw new BadRequestException('invalid chainId');
  }

  @Get('custom')
  custom(): never {
    throw new HttpException(
      { errorCode: 'KEY_NOT_FOUND', message: 'Key not found' },
      404,
    );
  }

  @Get('string')
  string(): never {
    throw new HttpException('Conflict occurred', 409);
  }

  @Get('boom')
  boom(): never {
    throw new Error('db down');
  }

  @Post('validate')
  validate(@Body() body: unknown): unknown {
    return body;
  }
}

/** ValidationPipe 가 던지는 형태 (message 배열) */
@Controller()
class ValidationController {
  @Get('validation')
  validation(): never {
    throw new BadRequestException(['chainId must be a number']);
  }
}

const fail = (code: string, message: string, details: unknown = null) => ({
  success: false,
  error: { code, message, details },
  timestamp: expect.any(String),
});

const filterLogs = () =>
  jest
    .mocked(emitHttpLog)
    .mock.calls.filter(([, context]) => context === 'ExceptionFilter');

describe('HttpExceptionFilter', () => {
  let app: INestApplication;

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [LoggerModule],
      controllers: [TestController, ValidationController],
    }).compile();
    app = moduleRef.createNestApplication({ logger: false });
    await app.init();
  });

  afterAll(async () => {
    await app.close();
  });

  beforeEach(() => {
    jest.mocked(emitHttpLog).mockClear();
  });

  it('4xx: Nest 기본 예외는 error 필드를 code 로 응답하고 사유만 기록한다', async () => {
    const res = await request(app.getHttpServer()).get('/bad').expect(400);

    expect(res.body).toEqual(fail('Bad Request', 'invalid chainId'));
    expect(filterLogs()).toEqual([
      [
        'error',
        'ExceptionFilter',
        'HTTP request failed',
        expect.objectContaining({ status_code: 400 }),
        {
          data: { errorName: 'BadRequestException', reason: 'invalid chainId' },
        },
      ],
    ]);
  });

  it('4xx: errorCode 를 지정한 HttpException 은 그 값을 code 로 쓴다', async () => {
    const res = await request(app.getHttpServer()).get('/custom').expect(404);
    expect(res.body).toEqual(fail('KEY_NOT_FOUND', 'Key not found'));
  });

  it('4xx: 문자열 응답 HttpException 은 그 문자열을 message 로 쓴다', async () => {
    const res = await request(app.getHttpServer()).get('/string').expect(409);
    expect(res.body).toEqual(
      fail('INTERNAL_SERVER_ERROR', 'Conflict occurred'),
    );
  });

  it('4xx: message 가 배열이면 VALIDATION_ERROR 로 응답한다', async () => {
    const res = await request(app.getHttpServer())
      .get('/validation')
      .expect(400);
    expect(res.body).toEqual(
      fail('VALIDATION_ERROR', 'Validation failed', [
        'chainId must be a number',
      ]),
    );
  });

  it('4xx: 잘못된 JSON Body 는 400 공통 형식으로 응답한다 (Nest 가 BadRequestException 으로 변환)', async () => {
    const res = await request(app.getHttpServer())
      .post('/validate')
      .set('Content-Type', 'application/json')
      .send('{bad json')
      .expect(400);
    expect(res.body).toMatchObject({
      success: false,
      error: { code: 'Bad Request' },
    });
  });

  it('404: 없는 라우트도 공통 형식으로 응답한다', async () => {
    const res = await request(app.getHttpServer()).get('/nope').expect(404);
    expect(res.body).toEqual(
      fail('Not Found', new NotFoundException('Cannot GET /nope').message),
    );
  });
  it('HttpMiddleware: 요청 요약 로그를 남긴다 (x-trace-id 는 OTel 이 필요해 e2e 에서 확인)', async () => {
    await request(app.getHttpServer()).get('/bad').expect(400);

    expect(emitHttpLog).toHaveBeenCalledWith(
      'info',
      'HttpLogger',
      'HTTP request completed',
      expect.objectContaining({
        method: 'GET',
        path: '/bad',
        status_code: 400,
      }),
    );
  });

  it('5xx: Error 의 message 로 응답하고 예외(stack)는 로그에 남긴다', async () => {
    const res = await request(app.getHttpServer()).get('/boom').expect(500);

    expect(res.body).toEqual(fail('INTERNAL_SERVER_ERROR', 'db down'));
    expect(filterLogs()).toEqual([
      [
        'error',
        'ExceptionFilter',
        'Unhandled exception',
        expect.objectContaining({ status_code: 500 }),
        { error: expect.any(Error) },
      ],
    ]);
  });
});
