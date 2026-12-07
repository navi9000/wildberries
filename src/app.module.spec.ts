import { Test, TestingModule } from '@nestjs/testing';
import { AppModule } from './app.module.js';

interface ConfiguredHttpClient {
  axiosRef: {
    defaults: {
      baseURL?: string;
      headers: {
        common: {
          Authorization?: string;
        };
      };
    };
  };
}

const testToken = 'test-wildberries-token';

const clients = [
  {
    token: 'CONTENT_API',
    env: 'CONTENT_API_ROOT',
    baseURL: 'https://content.example.test',
  },
  {
    token: 'MARKETPLACE_API',
    env: 'MARKETPLACE_API_ROOT',
    baseURL: 'https://marketplace.example.test',
  },
  {
    token: 'COMMON_API',
    env: 'COMMON_API_ROOT',
    baseURL: 'https://common.example.test',
  },
] as const;

describe('AppModule HTTP clients', () => {
  let app: TestingModule;
  let previousToken: string | undefined;
  const previousValues = new Map<string, string | undefined>();

  beforeEach(() => {
    previousToken = process.env.WILDBERRIES_TOKEN;
    process.env.WILDBERRIES_TOKEN = testToken;

    for (const client of clients) {
      previousValues.set(client.env, process.env[client.env]);
      process.env[client.env] = client.baseURL;
    }
  });

  afterEach(async () => {
    await app?.close();

    for (const client of clients) {
      const previousValue = previousValues.get(client.env);
      if (previousValue === undefined) {
        delete process.env[client.env];
      } else {
        process.env[client.env] = previousValue;
      }
    }
    previousValues.clear();

    if (previousToken === undefined) {
      delete process.env.WILDBERRIES_TOKEN;
    } else {
      process.env.WILDBERRIES_TOKEN = previousToken;
    }
  });

  it.each(clients)(
    'registers $token with the $env base URL',
    async ({ token, env, baseURL }) => {
      app = await Test.createTestingModule({
        imports: [AppModule],
      }).compile();

      const client = app.get<ConfiguredHttpClient>(token);

      expect(client.axiosRef.defaults.baseURL).toBe(process.env[env]);
      expect(client.axiosRef.defaults.baseURL).toBe(baseURL);
      expect(client.axiosRef.defaults.headers.common.Authorization).toBe(
        `Bearer ${testToken}`,
      );
    },
  );
});
