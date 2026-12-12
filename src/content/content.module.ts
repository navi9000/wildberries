import { Module } from '@nestjs/common';
import { HttpClientsModule } from '../http-clients/http-clients.module.js';
import { ContentController } from './content.controller.js';
import { ContentService } from './content.service.js';
import { ListingsCacheInitializer } from './listings-cache.js';

@Module({
  imports: [HttpClientsModule],
  controllers: [ContentController],
  providers: [ContentService, ListingsCacheInitializer],
  exports: [ContentService],
})
export class ContentModule {}
