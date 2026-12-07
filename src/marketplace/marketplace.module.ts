import { Module } from '@nestjs/common';
import { HttpClientsModule } from '../http-clients/http-clients.module.js';
import { MarketplaceService } from './marketplace.service.js';

@Module({
  imports: [HttpClientsModule],
  providers: [MarketplaceService],
  exports: [MarketplaceService],
})
export class MarketplaceModule {}
