import {
  Inject,
  Injectable,
  Logger,
  type OnApplicationBootstrap,
  type OnApplicationShutdown,
  type OnModuleInit,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { FactoryProvider } from '@nestjs/common';
import { createClient, type RedisClientType } from 'redis';
import {
  LISTINGS_CACHE_KEY,
  LISTINGS_REDIS,
} from './listings-cache.constants.js';
import { ContentService } from './content.service.js';

export {
  LISTINGS_CACHE_KEY,
  LISTINGS_REDIS,
} from './listings-cache.constants.js';

export const listingsRedisProvider: FactoryProvider<RedisClientType> = {
  provide: LISTINGS_REDIS,
  inject: [ConfigService],
  useFactory: (configService: ConfigService) => {
    const client = createClient({
      url: configService.get<string>('REDIS_URL') ?? 'redis://127.0.0.1:6379',
    });
    client.on('error', (error: Error) => {
      Logger.error('Redis listings client error', error.stack);
    });
    return client;
  },
};

@Injectable()
export class ListingsRedisLifecycle
  implements OnModuleInit, OnApplicationShutdown
{
  constructor(
    @Inject(LISTINGS_REDIS) private readonly redis: RedisClientType,
  ) {}

  async onModuleInit(): Promise<void> {
    if (!this.redis.isOpen) {
      await this.redis.connect();
    }
  }

  async onApplicationShutdown(): Promise<void> {
    if (this.redis.isOpen) {
      await this.redis.quit();
    }
  }
}

@Injectable()
export class ListingsCacheInitializer implements OnApplicationBootstrap {
  constructor(
    @Inject(LISTINGS_REDIS)
    private readonly redis: Pick<RedisClientType, 'hGetAll' | 'hSet'>,
    private readonly contentService: ContentService,
  ) {}

  async onApplicationBootstrap(): Promise<void> {
    const cachedListings = await this.redis.hGetAll(LISTINGS_CACHE_KEY);
    if (Object.keys(cachedListings).length > 0) {
      return;
    }

    const listings = await this.contentService.getAllListings();
    if (Object.keys(listings).length > 0) {
      const stringListings = Object.fromEntries(
        Object.entries(listings).map(([sku, chrtID]) => [
          sku,
          JSON.stringify({ chrtID: chrtID, inStock: 0 }),
        ]),
      );
      await this.redis.hSet(LISTINGS_CACHE_KEY, stringListings);
    }
  }
}
