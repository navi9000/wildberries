import { Module } from '@nestjs/common';
import { AppController } from './app.controller.js';
import { HttpClientsModule } from './http-clients/http-clients.module.js';

@Module({
  imports: [HttpClientsModule],
  controllers: [AppController],
})
export class AppModule {}
