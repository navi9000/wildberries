import { Module } from '@nestjs/common';
import { HttpClientsModule } from '../http-clients/http-clients.module.js';
import { ContentService } from './content.service.js';

@Module({
  imports: [HttpClientsModule],
  providers: [ContentService],
  exports: [ContentService],
})
export class ContentModule {}
