import { HttpModule, HttpService } from '@nestjs/axios';
import { Module, type FactoryProvider } from '@nestjs/common';

export const CONTENT_API = 'CONTENT_API';
export const MARKETPLACE_API = 'MARKETPLACE_API';
export const COMMON_API = 'COMMON_API';

type ApiRootEnvironmentVariable =
  | 'CONTENT_API_ROOT'
  | 'MARKETPLACE_API_ROOT'
  | 'COMMON_API_ROOT';

function createHttpClientProvider(
  token: string,
  environmentVariable: ApiRootEnvironmentVariable,
): FactoryProvider<HttpService> {
  return {
    provide: token,
    inject: [HttpService],
    useFactory: (httpService: HttpService) =>
      new HttpService(
        httpService.axiosRef.create({
          baseURL: process.env[environmentVariable],
        }),
      ),
  };
}

@Module({
  imports: [HttpModule],
  providers: [
    createHttpClientProvider(CONTENT_API, 'CONTENT_API_ROOT'),
    createHttpClientProvider(MARKETPLACE_API, 'MARKETPLACE_API_ROOT'),
    createHttpClientProvider(COMMON_API, 'COMMON_API_ROOT'),
  ],
  exports: [CONTENT_API, MARKETPLACE_API, COMMON_API],
})
export class HttpClientsModule {}
