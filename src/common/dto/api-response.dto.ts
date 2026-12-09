export class ApiResponseDto<T> {
  success: boolean;
  data: T;
  timestamp: string;

  static success<T>(data: T): ApiResponseDto<T> {
    return {
      success: true,
      data,
      timestamp: new Date().toISOString(),
    };
  }
}

export class ApiErrorResponseDto {
  success: boolean;
  error: {
    code: string;
    message: string;
    details?: any;
  };
  timestamp: string;

  static fail(
    code: string,
    message: string,
    details?: any,
  ): ApiErrorResponseDto {
    return {
      success: false,
      error: {
        code,
        message,
        details: details || null,
      },
      timestamp: new Date().toISOString(),
    };
  }
}
