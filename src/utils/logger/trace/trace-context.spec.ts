import {
  buildOutgoingTraceHeaders,
  parseTraceparent,
  resolveIncomingTraceId,
  TraceContext,
} from './trace-context';

describe('trace-context', () => {
  const traceId = '4bf92f3577b34da6a3ce929d0e0e4736';

  it('W3C traceparent 에서 traceId 를 추출한다', () => {
    expect(parseTraceparent(`00-${traceId}-00f067aa0ba902b7-01`)).toBe(traceId);
    expect(
      parseTraceparent(`00-${'0'.repeat(32)}-00f067aa0ba902b7-01`),
    ).toBeUndefined();
    expect(parseTraceparent('garbage')).toBeUndefined();
  });

  it('수신 traceId 우선순위: traceparent > 신규 생성', () => {
    expect(
      resolveIncomingTraceId({
        traceparent: `00-${traceId}-00f067aa0ba902b7-01`,
        'x-trace-id': 'other-trace-id',
      }),
    ).toBe(traceId);
    expect(resolveIncomingTraceId({})).toMatch(/^[0-9a-f]{32}$/);
    // 형식이 틀린 traceparent 는 무시하고 새로 생성
    expect(resolveIncomingTraceId({ traceparent: 'garbage' })).toMatch(
      /^[0-9a-f]{32}$/,
    );
  });

  it('수신 x-trace-id 는 사용하지 않는다', () => {
    const resolved = resolveIncomingTraceId({ 'x-trace-id': 'abc123-trace' });
    expect(resolved).not.toBe('abc123-trace');
    expect(resolved).toMatch(/^[0-9a-f]{32}$/);
  });

  it('비동기 경계를 넘어 traceId 를 유지하고 외부 호출 헤더를 만든다', async () => {
    expect(TraceContext.getTraceId()).toBeUndefined();
    expect(TraceContext.getSpanId()).toBeUndefined();
    await TraceContext.run(traceId, async () => {
      await new Promise((r) => setTimeout(r, 1));
      expect(TraceContext.getTraceId()).toBe(traceId);
      const spanId = TraceContext.getSpanId();
      expect(spanId).toMatch(/^[0-9a-f]{16}$/);
      // 송신 헤더는 traceparent 하나뿐이며, parent-id 는 현재 spanId
      expect(buildOutgoingTraceHeaders()).toEqual({
        traceparent: `00-${traceId}-${spanId}-01`,
      });
    });
    expect(buildOutgoingTraceHeaders()).toEqual({});
  });

  it('traceId 가 W3C 형식이 아니면 송신 헤더를 만들지 않는다', () => {
    TraceContext.run('queue-msg-0001', () => {
      expect(buildOutgoingTraceHeaders()).toEqual({});
    });
  });
});
