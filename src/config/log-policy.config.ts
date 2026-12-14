import type { LogPolicy } from "../common/logger/log-policy";

export const LOG_POLICY: LogPolicy = {
  http: {
    excludeFields: ['remote_ip'], // IP미기록
  },
};
