import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { AppController } from './app.controller.js';
import { ContentModule } from './content/content.module.js';
import { HttpClientsModule } from './http-clients/http-clients.module.js';

@Module({
  imports: [
    ConfigModule.forRoot({ isGlobal: true }),
    HttpClientsModule,
    ContentModule,
  ],
  controllers: [AppController],
})
export class AppModule {}
