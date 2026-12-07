import { existsSync } from 'node:fs';
import { HttpService } from '@nestjs/axios';
import { INestApplication } from '@nestjs/common';
import { Test, TestingModule } from '@nestjs/testing';
import axios from 'axios';
import { firstValueFrom } from 'rxjs';
import {
  COMMON_API,
  CONTENT_API,
  MARKETPLACE_API,
} from '../src/http-clients/http-clients.module.js';
import { LISTINGS_REDIS } from '../src/content/listings-cache.js';
import { MarketplaceService } from '../src/marketplace/marketplace.service.js';

const clients = [
  { token: CONTENT_API, env: 'CONTENT_API_ROOT' },
  { token: MARKETPLACE_API, env: 'MARKETPLACE_API_ROOT' },
  { token: COMMON_API, env: 'COMMON_API_ROOT' },
] as const;

describe('External HTTP clients (e2e)', () => {
  let app: INestApplication;

  beforeAll(async () => {
    if (existsSync('.env')) {
      process.loadEnvFile();
    }

    const missingEnvironment = [
      ...clients.map(({ env }) => env),
      'WILDBERRIES_TOKEN',
    ].filter((name) => !process.env[name]);

    if (missingEnvironment.length > 0) {
      throw new Error(
        `Missing live API environment variables: ${missingEnvironment.join(', ')}`,
      );
    }

    const { AppModule } = await import('../src/app.module.js');
    const moduleFixture: TestingModule = await Test.createTestingModule({
      imports: [AppModule],
    })
      .overrideProvider(LISTINGS_REDIS)
      .useValue({
        isOpen: false,
        connect: async () => undefined,
        hGetAll: async () => ({ '0123456789012': '101' }),
        hSet: async () => 1,
        del: async () => 0,
        sAdd: async () => 0,
      })
      .overrideProvider(MarketplaceService)
      .useValue({ getWarehouses: async () => [] })
      .compile();
    app = moduleFixture.createNestApplication();
    await app.init();
  });

  it.each(clients)(
    'GET /ping from $token returns HTTP 200',
    async ({ token }) => {
      const client = app.get<HttpService>(token);
      let status: number;

      try {
        const response = await firstValueFrom(
          client.get('/ping', {
            timeout: 10_000,
            validateStatus: () => true,
          }),
        );
        status = response.status;
      } catch (error) {
        if (axios.isAxiosError(error)) {
          throw new Error(
            `${token} /ping request failed (${error.code ?? 'AxiosError'})`,
          );
        }
        throw error;
      }

      expect(status).toBe(200);
    },
    15_000,
  );

  afterAll(async () => {
    await app?.close();
  });
});
