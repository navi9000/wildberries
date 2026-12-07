import {
  Inject,
  Injectable,
  type OnApplicationBootstrap,
} from '@nestjs/common';
import type { RedisClientType } from 'redis';
import { LISTINGS_REDIS } from '../content/listings-cache.constants.js';
import { WAREHOUSE_IDS_KEY } from './marketplace.constants.js';
import { MarketplaceService } from './marketplace.service.js';

export { WAREHOUSE_IDS_KEY } from './marketplace.constants.js';

@Injectable()
export class MarketplaceWarehousesCacheInitializer implements OnApplicationBootstrap {
  constructor(
    @Inject(LISTINGS_REDIS)
    private readonly redis: Pick<RedisClientType, 'del' | 'sAdd'>,
    private readonly marketplaceService: MarketplaceService,
  ) {}

  async onApplicationBootstrap(): Promise<void> {
    const warehouseIds = await this.marketplaceService.getWarehouses();
    await this.redis.del(WAREHOUSE_IDS_KEY);

    if (warehouseIds.length > 0) {
      await this.redis.sAdd(
        WAREHOUSE_IDS_KEY,
        warehouseIds.map((id) => String(id)),
      );
    }
  }
}
