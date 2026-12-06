import { createServer, type Server } from 'node:http';
import { HttpService } from '@nestjs/axios';
import { ConfigModule } from '@nestjs/config';
import { Test, type TestingModule } from '@nestjs/testing';
import { firstValueFrom } from 'rxjs';
import {
  COMMON_API,
  CONTENT_API,
  HttpClientsModule,
  MARKETPLACE_API,
} from './http-clients.module.js';

const mockToken = 'unit-test-token';

const clients = [
  { token: CONTENT_API },
  { token: MARKETPLACE_API },
  { token: COMMON_API },
] as const;

const environmentVariables = [
  'CONTENT_API_ROOT',
  'MARKETPLACE_API_ROOT',
  'COMMON_API_ROOT',
  'WILDBERRIES_TOKEN',
] as const;

describe('HTTP client ping responses', () => {
  let server: Server;
  let mockBaseUrl: string;

  beforeAll(async () => {
    server = createServer((request, response) => {
      const hasMockToken =
        request.headers.authorization === `Bearer ${mockToken}`;
      const status = request.url === '/ping' && hasMockToken ? 200 : 401;
      response.writeHead(status).end();
    });

    mockBaseUrl = await new Promise<string>((resolve, reject) => {
      server.once('error', reject);
      server.listen(0, '127.0.0.1', () => {
        const address = server.address();
        if (!address || typeof address === 'string') {
          reject(new Error('Mock HTTP server did not start'));
          return;
        }

        resolve(`http://127.0.0.1:${address.port}`);
      });
    });
  });

  afterAll(async () => {
    await new Promise<void>((resolve, reject) => {
      server.close((error) => {
        if (error) {
          reject(error);
          return;
        }
        resolve();
      });
    });
  });

  async function pingClient(
    tokenName: string,
    bearerToken?: string,
  ): Promise<number> {
    const previousValues = new Map(
      environmentVariables.map((name) => [name, process.env[name]]),
    );

    for (const name of environmentVariables.slice(0, 3)) {
      process.env[name] = mockBaseUrl;
    }

    if (bearerToken === undefined) {
      delete process.env.WILDBERRIES_TOKEN;
    } else {
      process.env.WILDBERRIES_TOKEN = bearerToken;
    }

    let app: TestingModule | undefined;
    try {
      app = await Test.createTestingModule({
        imports: [
          ConfigModule.forRoot({ isGlobal: true, ignoreEnvFile: true }),
          HttpClientsModule,
        ],
      }).compile();

      const client = app.get<HttpService>(tokenName);
      const response = await firstValueFrom(
        client.get('/ping', { validateStatus: () => true }),
      );
      return response.status;
    } finally {
      await app?.close();

      for (const [name, value] of previousValues) {
        if (value === undefined) {
          delete process.env[name];
        } else {
          process.env[name] = value;
        }
      }
    }
  }

  it.each(clients)(
    '$token returns HTTP 200 when configured with a mock token',
    async ({ token }) => {
      await expect(pingClient(token, mockToken)).resolves.toBe(200);
    },
  );

  it.each(clients)(
    '$token does not return HTTP 200 without a token',
    async ({ token }) => {
      await expect(pingClient(token)).resolves.not.toBe(200);
    },
  );
});
