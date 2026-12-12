import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { of } from 'rxjs';
import { AppModule } from '../src/app.module.js';
import { LISTINGS_CACHE_KEY } from '../src/content/listings-cache.js';
import { MARKETPLACE_API } from '../src/http-clients/http-clients.module.js';
import { REDIS_CLIENT } from '../src/redis/redis.module.js';

const WAREHOUSE_IDS_KEY = 'wildberries:warehouses:ids';

function createRedisClient(initialWarehouseIds: string[]) {
  const warehouseIds = new Set(initialWarehouseIds);
  let isOpen = false;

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
    hGetAll: vi.fn(async (key: string) =>
      key === LISTINGS_CACHE_KEY ? { 'cached-sku': 'cached-value' } : {},
    ),
    del: vi.fn(async (key: string) => {
      if (key !== WAREHOUSE_IDS_KEY) {
        return 0;
      }

      const hadValues = warehouseIds.size > 0;
      warehouseIds.clear();
      return hadValues ? 1 : 0;
    }),
    sAdd: vi.fn(async (key: string, ids: string | string[]) => {
      if (key !== WAREHOUSE_IDS_KEY) {
        return 0;
      }

      const initialSize = warehouseIds.size;
      for (const id of Array.isArray(ids) ? ids : [ids]) {
        warehouseIds.add(id);
      }
      return warehouseIds.size - initialSize;
    }),
    sMembers: vi.fn(async (key: string) =>
      key === WAREHOUSE_IDS_KEY ? [...warehouseIds] : [],
    ),
  };
}

describe('Marketplace warehouses startup (e2e)', () => {
  let app: INestApplication | undefined;
  const marketplaceApi = {
    get: vi.fn(),
  };

  beforeEach(() => {
    marketplaceApi.get.mockReset();
    marketplaceApi.get.mockReturnValue(
      of({ data: [{ id: 123 }, { id: 456 }] }),
    );
  });

  afterEach(async () => {
    await app?.close();
    app = undefined;
  });

  it('does not store warehouse IDs in Redis on startup', async () => {
    const redisClient = createRedisClient(['old-warehouse-id']);
    const moduleRef = await Test.createTestingModule({
      imports: [AppModule],
    })
      .overrideProvider(REDIS_CLIENT)
      .useValue(redisClient)
      .overrideProvider(MARKETPLACE_API)
      .useValue(marketplaceApi)
      .compile();
    app = moduleRef.createNestApplication();

    await app.init();

    expect(marketplaceApi.get).not.toHaveBeenCalled();
    expect(redisClient.del).not.toHaveBeenCalledWith(WAREHOUSE_IDS_KEY);
    expect(redisClient.sAdd).not.toHaveBeenCalledWith(
      WAREHOUSE_IDS_KEY,
      expect.anything(),
    );
  });
});
