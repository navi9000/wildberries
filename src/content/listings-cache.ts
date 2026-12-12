import {
  Inject,
  Injectable,
  type OnApplicationBootstrap,
} from '@nestjs/common';
import { type RedisClientType } from 'redis';
import { LISTINGS_CACHE_KEY } from './listings-cache.constants.js';
import { ContentService } from './content.service.js';
import { REDIS_CLIENT } from '../redis/redis.module.js';

export { LISTINGS_CACHE_KEY } from './listings-cache.constants.js';

@Injectable()
export class ListingsCacheInitializer implements OnApplicationBootstrap {
  constructor(
    @Inject(REDIS_CLIENT)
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
