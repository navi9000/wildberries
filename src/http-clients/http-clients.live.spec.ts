import { existsSync } from 'node:fs';
import { HttpService } from '@nestjs/axios';
import { Test, TestingModule } from '@nestjs/testing';
import axios from 'axios';
import { firstValueFrom } from 'rxjs';

const clients = [
  { token: 'CONTENT_API', env: 'CONTENT_API_ROOT' },
  { token: 'MARKETPLACE_API', env: 'MARKETPLACE_API_ROOT' },
  { token: 'COMMON_API', env: 'COMMON_API_ROOT' },
] as const;

describe('Live API ping checks', () => {
  let app: TestingModule;

  beforeAll(async () => {
    if (existsSync('.env')) {
      process.loadEnvFile();
    }

    const missingRoots = clients
      .filter(({ env }) => !process.env[env])
      .map(({ env }) => env);

    if (missingRoots.length > 0) {
      throw new Error(
        `Missing API root environment variables: ${missingRoots.join(', ')}`,
      );
    }

    const { AppModule } = await import('../app.module.js');
    app = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();
  });

  afterAll(async () => {
    await app?.close();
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
});
