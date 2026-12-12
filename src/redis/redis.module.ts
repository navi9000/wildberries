import { Global, Module, OnApplicationShutdown } from '@nestjs/common';
import { createClient, RedisClientOptions, RedisClientType } from 'redis';
import { ModuleRef } from '@nestjs/core';
import { ConfigService } from '@nestjs/config';

const clientConfig: (configService: ConfigService) => RedisClientOptions = (
  configService: ConfigService,
) => ({
  url: `${configService.get('REDIS_HOST')}:${configService.get('REDIS_PORT')}`,
});

export const REDIS_CLIENT = 'REDIS_CLIENT';

@Global()
@Module({
  providers: [
    {
      provide: REDIS_CLIENT,
      inject: [ConfigService],
      useFactory: (configService: ConfigService) =>
        createClient(clientConfig(configService)),
    },
  ],
  exports: [REDIS_CLIENT],
})
export class RedisModule implements OnApplicationShutdown {
  constructor(private readonly moduleRef: ModuleRef) {}

  onApplicationShutdown() {
    const client = this.moduleRef.get<RedisClientType>(REDIS_CLIENT);
    if (client.isOpen) {
      client.quit();
    }
  }
}
