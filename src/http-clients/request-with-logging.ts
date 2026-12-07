import { isAxiosError, type AxiosResponse } from 'axios';
import { Logger } from '@nestjs/common';

interface RequestWithLoggingOptions<T> {
  method: 'GET' | 'POST' | 'PUT';
  url: string;
  context: string;
  request: () => Promise<AxiosResponse<T>>;
}

export async function requestWithLogging<T>({
  method,
  url,
  context,
  request,
}: RequestWithLoggingOptions<T>): Promise<AxiosResponse<T>> {
  Logger.log(`Wildberries API request: ${method} ${url}`, context);

  try {
    const response = await request();
    Logger.log(`Wildberries API response: ${response.status} Success`, context);
    return response;
  } catch (error) {
    const status = isAxiosError(error) ? error.response?.status : undefined;
    Logger.error(
      `Wildberries API response: ${status ?? 'unknown'} ${
        error instanceof Error ? error.message : String(error)
      }`,
      undefined,
      context,
    );
    throw error;
  }
}
