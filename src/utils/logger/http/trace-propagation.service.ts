import { HttpService } from '@nestjs/axios';
import { Injectable, type OnModuleInit } from '@nestjs/common';
import { buildOutgoingTraceHeaders } from '../trace/trace-context';

/**
 * HttpService(axios) 로 다른 서비스를 호출할 때 traceparent 헤더를 자동으로 붙인다.
 * axios 를 직접 쓰거나 fetch 를 쓰는 경우 buildOutgoingTraceHeaders() 를 헤더에 병합하면 된다.
 */
@Injectable()
export class TracePropagationService implements OnModuleInit {
  constructor(private readonly http: HttpService) {}

  onModuleInit(): void {
    this.http.axiosRef.interceptors.request.use((config) => {
      for (const [key, value] of Object.entries(buildOutgoingTraceHeaders())) {
        if (!config.headers.has(key)) config.headers.set(key, value);
      }
      return config;
    });
  }
}
