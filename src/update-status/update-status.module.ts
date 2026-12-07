import { Module } from '@nestjs/common';
import { ContentModule } from '../content/content.module.js';
import { UpdateStatusController } from './update-status.controller.js';
import { UpdateStatusService } from './update-status.service.js';

@Module({
  imports: [ContentModule],
  controllers: [UpdateStatusController],
  providers: [UpdateStatusService],
})
export class UpdateStatusModule {}
