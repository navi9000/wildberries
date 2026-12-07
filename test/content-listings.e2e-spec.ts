import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { of, throwError } from 'rxjs';
import request from 'supertest';
import { AppModule } from '../src/app.module.js';
import { LISTINGS_REDIS } from '../src/content/listings-cache.js';
import {
  CONTENT_API,
  MARKETPLACE_API,
} from '../src/http-clients/http-clients.module.js';

const CARDS_LIST_ENDPOINT = '/content/v2/get/cards/list';
const firstPageCursor = {
  updatedAt: '2026-01-01T00:00:00Z',
  nmID: 100,
};

function createRedisClient(initialListings: Record<string, string> = {}) {
  const storedListings = { ...initialListings };
  const storedWarehouseIds = new Set<string>();

  return {
    storedListings,
    isOpen: false,
    connect: vi.fn(async () => undefined),
    hGetAll: vi.fn(async (_key: string) => ({ ...storedListings })),
    hSet: vi.fn(async (_key: string, listings: Record<string, string>) => {
      Object.assign(storedListings, listings);
      return Object.keys(listings).length;
    }),
    del: vi.fn(async (key: string) => {
      if (key !== 'wildberries:warehouses:ids') {
        return 0;
      }

      const hadWarehouseIds = storedWarehouseIds.size > 0;
      storedWarehouseIds.clear();
      return hadWarehouseIds ? 1 : 0;
    }),
    sAdd: vi.fn(async (key: string, ids: string | string[]) => {
      if (key !== 'wildberries:warehouses:ids') {
        return 0;
      }

      const initialSize = storedWarehouseIds.size;
      for (const id of Array.isArray(ids) ? ids : [ids]) {
        storedWarehouseIds.add(id);
      }
      return storedWarehouseIds.size - initialSize;
    }),
  };
}

function createCards(count: number, startChrtId = 1) {
  return Array.from({ length: count }, (_, index) => ({
    sizes: [
      {
        chrtID: startChrtId + index,
        skus: [`${startChrtId + index}`.padStart(13, '0')],
      },
    ],
  }));
}

describe('Content listings startup (e2e)', () => {
  let app: INestApplication | undefined;
  const contentClient = {
    post: vi.fn(),
  };
  const marketplaceClient = {
    get: vi.fn(),
  };

  beforeEach(() => {
    contentClient.post.mockReset();
    contentClient.post.mockReturnValue(
      of({
        data: {
          cards: [],
          cursor: { total: 0, updatedAt: '2026-01-01T00:00:00Z', nmID: 0 },
        },
      }),
    );
    marketplaceClient.get.mockReset();
    marketplaceClient.get.mockReturnValue(of({ data: [] }));
  });

  afterEach(async () => {
    await app?.close();
    app = undefined;
  });

  async function createApplication(
    redisClient: ReturnType<typeof createRedisClient>,
  ) {
    const moduleRef = await Test.createTestingModule({
      imports: [AppModule],
    })
      .overrideProvider(LISTINGS_REDIS)
      .useValue(redisClient)
      .overrideProvider(CONTENT_API)
      .useValue(contentClient)
      .overrideProvider(MARKETPLACE_API)
      .useValue(marketplaceClient)
      .compile();

    app = moduleRef.createNestApplication();
    return app;
  }

  it('uses the existing Redis map and responds with done without fetching cards', async () => {
    const redisClient = createRedisClient({
      '0123456789012': JSON.stringify({ chrtID: 101, inStock: 0 }),
      '1234567890123': JSON.stringify({ chrtID: 202, inStock: 0 }),
    });
    const application = await createApplication(redisClient);

    await application.init();

    expect(redisClient.hGetAll).toHaveBeenCalledOnce();
    expect(redisClient.hSet).not.toHaveBeenCalled();
    expect(contentClient.post).not.toHaveBeenCalled();

    await request(application.getHttpServer())
      .get('/content/listings')
      .expect(200, { status: 'done' });
  });

  it('fetches all cursor pages on a cache miss, stores the map, and responds with done', async () => {
    const redisClient = createRedisClient();
    const firstPageCards = createCards(100);
    const secondPageCards = createCards(2, 101);
    contentClient.post
      .mockReturnValueOnce(
        of({
          data: {
            cards: firstPageCards,
            cursor: { ...firstPageCursor, total: firstPageCards.length },
          },
        }),
      )
      .mockReturnValueOnce(
        of({
          data: {
            cards: secondPageCards,
            cursor: {
              ...firstPageCursor,
              nmID: 102,
              total: secondPageCards.length,
            },
          },
        }),
      );
    const application = await createApplication(redisClient);

    await application.init();

    const expectedListings = Object.fromEntries(
      [...firstPageCards, ...secondPageCards].map((card) => {
        const size = card.sizes[0];
        return [
          size.skus[0],
          JSON.stringify({ chrtID: size.chrtID, inStock: 0 }),
        ];
      }),
    );

    expect(contentClient.post).toHaveBeenCalledTimes(2);
    expect(contentClient.post).toHaveBeenNthCalledWith(
      1,
      CARDS_LIST_ENDPOINT,
      expect.objectContaining({
        settings: expect.objectContaining({ cursor: { limit: 100 } }),
      }),
    );
    expect(contentClient.post).toHaveBeenNthCalledWith(
      2,
      CARDS_LIST_ENDPOINT,
      expect.objectContaining({
        settings: expect.objectContaining({
          cursor: { limit: 100, ...firstPageCursor },
        }),
      }),
    );
    expect(redisClient.hSet).toHaveBeenCalledOnce();
    expect(redisClient.hSet.mock.calls[0][1]).toEqual(expectedListings);
    expect(redisClient.hGetAll.mock.calls[0][0]).toBe(
      redisClient.hSet.mock.calls[0][0],
    );

    await request(application.getHttpServer())
      .get('/content/listings')
      .expect(200, { status: 'done' });
  });

  it('fails application startup when the Content API returns an error', async () => {
    const redisClient = createRedisClient();
    const upstreamError = Object.assign(new Error('Content API unavailable'), {
      response: { status: 503 },
    });
    contentClient.post.mockReturnValue(throwError(() => upstreamError));
    const application = await createApplication(redisClient);

    await expect(application.init()).rejects.toMatchObject({
      response: { status: 503 },
    });
    expect(redisClient.hSet).not.toHaveBeenCalled();
  });
});
