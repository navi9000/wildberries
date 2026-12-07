import { Module } from '@nestjs/common';
import { ContentModule } from '../content/content.module.js';
import { HttpClientsModule } from '../http-clients/http-clients.module.js';
import { MarketplaceWarehousesCacheInitializer } from './marketplace-warehouses-cache.js';
import { MarketplaceService } from './marketplace.service.js';
import { StocksUpdateScheduler } from './stocks-update-scheduler.js';

@Module({
  imports: [HttpClientsModule, ContentModule],
  providers: [
    MarketplaceService,
    MarketplaceWarehousesCacheInitializer,
    StocksUpdateScheduler,
  ],
  exports: [MarketplaceService],
})
export class MarketplaceModule {}
