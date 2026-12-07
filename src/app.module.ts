import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { AppController } from './app.controller.js';
import { ContentModule } from './content/content.module.js';
import { HttpClientsModule } from './http-clients/http-clients.module.js';
import { MarketplaceModule } from './marketplace/marketplace.module.js';

@Module({
  imports: [
    ConfigModule.forRoot({ isGlobal: true }),
    HttpClientsModule,
    ContentModule,
    MarketplaceModule,
  ],
  controllers: [AppController],
})
export class AppModule {}
