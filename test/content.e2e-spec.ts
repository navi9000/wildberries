import { createServer, type Server } from 'node:http';
import { Test, type TestingModule } from '@nestjs/testing';
import { ContentService } from '../src/content/content.service.js';

const pageCursor = {
  updatedAt: '2026-01-01T00:00:00Z',
  nmID: 100,
};

const secondPageCards = [
  { sizes: [{ chrtID: 1001, skus: ['barcode-101'] }] },
  { sizes: [{ chrtID: 1002, skus: ['barcode-102', 'barcode-103'] }] },
];

interface ListCardsRequestBody {
  settings: {
    cursor: Record<string, unknown>;
  };
}

describe('Content cards list (e2e)', () => {
  let server: Server;
  let app: TestingModule;
  let baseUrl: string;
  let requests: Array<{ path: string; body: ListCardsRequestBody }>;
  let previousContentRoot: string | undefined;
  let previousToken: string | undefined;

  beforeAll(async () => {
    requests = [];
    server = createServer((request, response) => {
      const chunks: Buffer[] = [];
      request.on('data', (chunk: Buffer) => chunks.push(chunk));
      request.on('end', () => {
        const body = JSON.parse(
          Buffer.concat(chunks).toString(),
        ) as ListCardsRequestBody;
        requests.push({ path: request.url ?? '', body });

        const isSecondPage =
          body.settings.cursor.updatedAt === pageCursor.updatedAt;
        const result = isSecondPage
          ? {
              cards: secondPageCards,
              cursor: {
                ...pageCursor,
                nmID: 102,
                total: secondPageCards.length,
              },
            }
          : {
              cards: Array.from({ length: 100 }, (_, index) => ({
                sizes: [
                  {
                    chrtID: index + 1,
                    skus: [`barcode-${index + 1}`],
                  },
                ],
              })),
              cursor: { ...pageCursor, total: 100 },
            };

        response.writeHead(200, { 'content-type': 'application/json' });
        response.end(JSON.stringify(result));
      });
    });

    baseUrl = await new Promise<string>((resolve, reject) => {
      server.once('error', reject);
      server.listen(0, '127.0.0.1', () => {
        const address = server.address();
        if (!address || typeof address === 'string') {
          reject(new Error('Mock Content API server did not start'));
          return;
        }

        resolve(`http://127.0.0.1:${address.port}`);
      });
    });

    previousContentRoot = process.env.CONTENT_API_ROOT;
    previousToken = process.env.WILDBERRIES_TOKEN;
    process.env.CONTENT_API_ROOT = baseUrl;
    process.env.WILDBERRIES_TOKEN = 'e2e-test-token';

    const { AppModule } = await import('../src/app.module.js');
    app = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();
  });

  afterAll(async () => {
    await app?.close();
    await new Promise<void>((resolve, reject) => {
      server.close((error) => {
        if (error) {
          reject(error);
          return;
        }
        resolve();
      });
    });

    if (previousContentRoot === undefined) {
      delete process.env.CONTENT_API_ROOT;
    } else {
      process.env.CONTENT_API_ROOT = previousContentRoot;
    }

    if (previousToken === undefined) {
      delete process.env.WILDBERRIES_TOKEN;
    } else {
      process.env.WILDBERRIES_TOKEN = previousToken;
    }
  });

  it('fetches every page and maps all returned SKUs to chrtIDs', async () => {
    const service = app.get(ContentService);

    await expect(service.getBarcodeToChrtIdMap()).resolves.toEqual(
      new Map([
        ...Array.from(
          { length: 100 },
          (_, index) => [`barcode-${index + 1}`, index + 1] as const,
        ),
        ['barcode-101', 1001],
        ['barcode-102', 1002],
        ['barcode-103', 1002],
      ]),
    );

    expect(requests).toHaveLength(2);
    expect(requests.map(({ path }) => path)).toEqual([
      '/content/v2/get/cards/list',
      '/content/v2/get/cards/list',
    ]);
    expect(requests[0].body.settings.cursor).toMatchObject({ limit: 100 });
    expect(requests[1].body.settings.cursor).toMatchObject({
      limit: 100,
      ...pageCursor,
    });
  });
});
