import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { of } from 'rxjs';
import request from 'supertest';
import { AppModule } from '../src/app.module.js';
import { LISTINGS_REDIS } from '../src/content/listings-cache.js';
import {
  CONTENT_API,
  MARKETPLACE_API,
} from '../src/http-clients/http-clients.module.js';
import { STOCK_UPDATE_STATUS_KEY } from '../src/marketplace/marketplace.constants.js';

function createRedisClient(updateStatus: string | null) {
  let isOpen = false;
  const warehouseIds = new Set<string>();

  return {
    get isOpen() {
      return isOpen;
    },
    connect: vi.fn(async () => {
      isOpen = true;
    }),
    quit: vi.fn(async () => {
      isOpen = false;
    }),
    get: vi.fn(async (key: string) =>
      key === STOCK_UPDATE_STATUS_KEY ? updateStatus : null,
    ),
    hGetAll: vi.fn(async () => ({
      'cached-sku': JSON.stringify({ chrtID: 1, inStock: 0 }),
    })),
    del: vi.fn(async () => {
      warehouseIds.clear();
      return 0;
    }),
    sAdd: vi.fn(async (_key: string, ids: string | string[]) => {
      const initialSize = warehouseIds.size;
      for (const id of Array.isArray(ids) ? ids : [ids]) {
        warehouseIds.add(id);
      }
      return warehouseIds.size - initialSize;
    }),
  };
}

describe('Update status page (e2e)', () => {
  let app: INestApplication | undefined;
  const marketplaceApi = {
    get: vi.fn(),
    post: vi.fn(),
    put: vi.fn(),
  };
  const contentApi = {
    post: vi.fn(),
  };

  beforeEach(() => {
    marketplaceApi.get.mockReset();
    marketplaceApi.get.mockReturnValue(of({ data: [{ id: 123 }] }));
    marketplaceApi.post.mockReset();
    marketplaceApi.put.mockReset();
    contentApi.post.mockReset();
    contentApi.post.mockReturnValue(
      of({
        data: {
          cards: [],
          cursor: { total: 0, updatedAt: '2026-01-01T00:00:00Z', nmID: 0 },
        },
      }),
    );
  });

  afterEach(async () => {
    await app?.close();
    app = undefined;
    vi.restoreAllMocks();
  });

  async function createApplication(updateStatus: string | null) {
    const redisClient = createRedisClient(updateStatus);
    const moduleRef = await Test.createTestingModule({
      imports: [AppModule],
    })
      .overrideProvider(LISTINGS_REDIS)
      .useValue(redisClient)
      .overrideProvider(CONTENT_API)
      .useValue(contentApi)
      .overrideProvider(MARKETPLACE_API)
      .useValue(marketplaceApi)
      .compile();

    app = moduleRef.createNestApplication();
    await app.init();
    return { application: app, redisClient };
  }

  it('renders the Russian update details and a working reload control from Redis', async () => {
    const lastRunAt = '2026-12-07T13:00:00.000Z';
    const failedItems = [
      'Failed to fetch stocks for warehouse 456',
      'Failed to update chrtId 99 in warehouse 123',
    ];
    const { application, redisClient } = await createApplication(
      JSON.stringify({
        lastRunAt,
        updatedPositions: 7,
        errors: failedItems,
      }),
    );

    const response = await request(application.getHttpServer())
      .get('/')
      .expect(200)
      .expect('Content-Type', /text\/html/);

    expect(redisClient.get).toHaveBeenCalledWith(STOCK_UPDATE_STATUS_KEY);
    expect(response.text).toContain('Последнее обновление');
    expect(response.text).toContain('Успешных обновлений');
    expect(response.text).toContain('Список неудачных элементов');
    expect(response.text).toContain(lastRunAt);
    expect(response.text).toContain('7');
    for (const failedItem of failedItems) {
      expect(response.text).toContain(failedItem);
    }
    expect(response.text).toMatch(/<button\b[^>]*>[\s\S]*?Обновить/i);
    expect(response.text).toMatch(/location\.reload\(/);
  });

  it('shows a dash for each value when Redis has no update status', async () => {
    const { application } = await createApplication(null);
    const response = await request(application.getHttpServer())
      .get('/')
      .expect(200)
      .expect('Content-Type', /text\/html/);
    const visibleText = response.text
      .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, ' ')
      .replace(/<[^>]+>/g, ' ')
      .replace(/\s+/g, ' ');

    expect(visibleText).toContain('Последнее обновление: -');
    expect(visibleText).toContain('Успешных обновлений: -');
    expect(visibleText).toContain('Список неудачных элементов: -');
  });
});
