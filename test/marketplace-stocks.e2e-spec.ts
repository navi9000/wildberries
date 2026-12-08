import { INestApplication, Logger } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { of, throwError } from 'rxjs';
import { AppModule } from '../src/app.module.js';
import {
  LISTINGS_CACHE_KEY,
  LISTINGS_REDIS,
} from '../src/content/listings-cache.js';
import {
  CONTENT_API,
  MARKETPLACE_API,
} from '../src/http-clients/http-clients.module.js';
import { WAREHOUSES } from '../src/marketplace/marketplace.constants.js';
import { MarketplaceService } from '../src/marketplace/marketplace.service.js';

const STOCK_UPDATE_STATUS_KEY = 'wildberries:stocks:update:status';
const WAREHOUSE_IDS_KEY = 'wildberries:warehouses:ids';
const FIRST_WAREHOUSE_ID = WAREHOUSES[0][0];
const SECOND_WAREHOUSE_ID = WAREHOUSES[1][0];

function createRedisClient() {
  const values = new Map<string, string>();
  let isOpen = false;

  const client = {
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
      key === LISTINGS_CACHE_KEY
        ? {
            'cached-sku': JSON.stringify({ chrtID: 1, inStock: 0 }),
          }
        : {},
    ),
    sMembers: vi.fn(async () => []),
    set: vi.fn(async (key: string, value: string) => {
      values.set(key, value);
      return 'OK';
    }),
  };

  return { client, values };
}

function readUpdateStatus(values: Map<string, string>) {
  const serializedStatus = values.get(STOCK_UPDATE_STATUS_KEY);
  if (serializedStatus === undefined) {
    throw new Error('Stock update status was not saved to Redis');
  }

  return JSON.parse(serializedStatus) as {
    lastRunAt: string;
    updatedPositions: number;
    errors: unknown[];
  };
}

describe('Marketplace stocks update (e2e)', () => {
  let app: INestApplication | undefined;
  let originalSandboxSetting: string | undefined;
  const marketplaceApi = {
    get: vi.fn(),
    post: vi.fn(),
    put: vi.fn(),
  };
  const contentApi = {
    post: vi.fn(),
  };

  beforeEach(() => {
    originalSandboxSetting = process.env.WILDBERRIES_SANDBOX;
    process.env.WILDBERRIES_SANDBOX = 'false';
    marketplaceApi.get.mockReset();
    marketplaceApi.post.mockReset();
    marketplaceApi.put.mockReset();
    contentApi.post.mockReset();
    marketplaceApi.get.mockReturnValue(
      of({ data: [{ id: 123 }, { id: 456 }] }),
    );
    marketplaceApi.post.mockReturnValue(of({ data: { stocks: [] } }));
    marketplaceApi.put.mockReturnValue(of({ data: {} }));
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
    vi.useRealTimers();
    vi.restoreAllMocks();
    await app?.close();
    app = undefined;
    if (originalSandboxSetting === undefined) {
      delete process.env.WILDBERRIES_SANDBOX;
    } else {
      process.env.WILDBERRIES_SANDBOX = originalSandboxSetting;
    }
  });

  async function createApplication(
    redisClient: ReturnType<typeof createRedisClient>,
  ) {
    const moduleRef = await Test.createTestingModule({
      imports: [AppModule],
    })
      .overrideProvider(LISTINGS_REDIS)
      .useValue(redisClient.client)
      .overrideProvider(CONTENT_API)
      .useValue(contentApi)
      .overrideProvider(MARKETPLACE_API)
      .useValue(marketplaceApi)
      .compile();

    app = moduleRef.createNestApplication();
    await app.init();
    return app;
  }

  it('fetches all warehouse stocks, respects the API rate limit, and saves run status', async () => {
    const redisClient = createRedisClient();
    const postRequests: Array<{ url: string; body: { chrtIds: number[] } }> =
      [];
    const putRequests: Array<{
      url: string;
      body: { stocks: Array<{ chrtId: number; amount: number }> };
    }> = [];
    const requestTimes: number[] = [];
    marketplaceApi.post.mockImplementation(
      (url: string, body: { chrtIds: number[] }) => {
        requestTimes.push(Date.now());
        postRequests.push({ url, body });
        const warehouseId = Number(url.slice(url.lastIndexOf('/') + 1));
        return of({
          data: {
            stocks: body.chrtIds.map((chrtId) => ({
              chrtId,
              amount:
                chrtId === 99
                  ? warehouseId === FIRST_WAREHOUSE_ID
                    ? 3
                    : 1
                  : warehouseId === FIRST_WAREHOUSE_ID
                    ? 1
                    : 0,
            })),
          },
        });
      },
    );
    marketplaceApi.put.mockImplementation(
      (
        url: string,
        body: { stocks: Array<{ chrtId: number; amount: number }> },
      ) => {
        requestTimes.push(Date.now());
        putRequests.push({ url, body });
        return of({ data: {} });
      },
    );
    const application = await createApplication(redisClient);
    redisClient.client.sMembers.mockResolvedValue([]);

    vi.useFakeTimers();
    const random = vi.spyOn(Math, 'random').mockReturnValue(0);
    try {
      const updatePromise = application.get(MarketplaceService).updateStocks([
        { chrtId: 99, amount: 7, amountDiff: 3 },
        { chrtId: 100, amount: 2, amountDiff: 2 },
      ]);

      await vi.runAllTimersAsync();

      await expect(updatePromise).resolves.toEqual([]);
      expect(postRequests).toEqual([
        {
          url: `/api/v3/stocks/${FIRST_WAREHOUSE_ID}`,
          body: { chrtIds: [99, 100] },
        },
        {
          url: `/api/v3/stocks/${SECOND_WAREHOUSE_ID}`,
          body: { chrtIds: [99, 100] },
        },
      ]);
      expect(putRequests).toEqual([
        {
          url: `/api/v3/stocks/${FIRST_WAREHOUSE_ID}`,
          body: { stocks: [{ chrtId: 99, amount: 6 }] },
        },
        {
          url: `/api/v3/stocks/${FIRST_WAREHOUSE_ID}`,
          body: { stocks: [{ chrtId: 100, amount: 3 }] },
        },
      ]);
      expect(redisClient.client.sMembers).not.toHaveBeenCalledWith(
        WAREHOUSE_IDS_KEY,
      );
      expect(random).toHaveBeenCalled();
      expect(
        requestTimes
          .slice(1)
          .every((time, index) => time - requestTimes[index] >= 200),
      ).toBe(true);

      expect(redisClient.values.has(STOCK_UPDATE_STATUS_KEY)).toBe(true);
      const status = readUpdateStatus(redisClient.values);
      expect(status.updatedPositions).toBe(2);
      expect(status.errors).toEqual([]);
      expect(Number.isNaN(Date.parse(status.lastRunAt))).toBe(false);
    } finally {
      random.mockRestore();
    }
  });

  it('limits all Marketplace methods to one request per second in sandbox mode', async () => {
    const previousSandboxSetting = process.env.WILDBERRIES_SANDBOX;
    process.env.WILDBERRIES_SANDBOX = 'true';
    const redisClient = createRedisClient();
    const requestTimes: number[] = [];
    marketplaceApi.get.mockImplementation(() => {
      requestTimes.push(Date.now());
      return of({ data: [{ id: 123 }] });
    });
    marketplaceApi.post.mockImplementation(() => {
      requestTimes.push(Date.now());
      return of({ data: { stocks: [] } });
    });
    marketplaceApi.put.mockImplementation(() => {
      requestTimes.push(Date.now());
      return of({ data: {} });
    });

    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-07T13:00:00.000Z'));
    try {
      const application = await createApplication(redisClient);
      const service = application.get(MarketplaceService);
      const warehouseRequest = service.getWarehouses();
      const stockRequest = service.getStocks(123, [99]);

      await expect(warehouseRequest).resolves.toEqual([123]);
      await vi.advanceTimersByTimeAsync(1_099);
      expect(marketplaceApi.post).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(1);
      await expect(stockRequest).resolves.toEqual([]);

      const stockUpdate = service.updateWarehouseStock(123, {
        chrtId: 99,
        amount: 1,
      });
      await vi.advanceTimersByTimeAsync(1_099);
      expect(marketplaceApi.put).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(1);
      await expect(stockUpdate).resolves.toEqual({ is_success: true });

      expect(requestTimes).toHaveLength(3);
      expect(requestTimes[1]! - requestTimes[0]!).toBeGreaterThanOrEqual(1_000);
      expect(requestTimes[2]! - requestTimes[1]!).toBeGreaterThanOrEqual(1_000);
    } finally {
      await app?.close();
      app = undefined;
      vi.useRealTimers();
      if (previousSandboxSetting === undefined) {
        delete process.env.WILDBERRIES_SANDBOX;
      } else {
        process.env.WILDBERRIES_SANDBOX = previousSandboxSetting;
      }
    }
  });

  it('keeps a large stock update loop within the shared Marketplace API limits', async () => {
    const redisClient = createRedisClient();
    const requestTimes: number[] = [];
    const rateLimitedRequests: number[] = [];
    const recordRequest = (): boolean => {
      const requestTime = Date.now();
      const requestsInWindow = requestTimes.filter(
        (time) => time > requestTime - 60_000,
      ).length;
      const isRateLimited =
        (requestTimes.length > 0 &&
          requestTime - requestTimes[requestTimes.length - 1]! < 200) ||
        requestsInWindow >= 300;
      requestTimes.push(requestTime);
      if (isRateLimited) {
        rateLimitedRequests.push(requestTime);
      }
      return !isRateLimited;
    };
    const rateLimitError = Object.assign(new Error('Too Many Requests'), {
      isAxiosError: true,
      response: { status: 429, data: {} },
    });
    marketplaceApi.post.mockImplementation(
      (_url: string, body: { chrtIds: number[] }) =>
        recordRequest()
          ? of({
              data: {
                stocks: body.chrtIds.map((chrtId) => ({ chrtId, amount: 0 })),
              },
            })
          : throwError(() => rateLimitError),
    );
    marketplaceApi.put.mockImplementation(() =>
      recordRequest() ? of({ data: {} }) : throwError(() => rateLimitError),
    );
    const application = await createApplication(redisClient);
    const diff = Array.from({ length: 302 }, (_, index) => ({
      chrtId: index + 1,
      amount: 1,
      amountDiff: 1,
    }));

    vi.useFakeTimers();
    try {
      const updatePromise = application
        .get(MarketplaceService)
        .updateStocks(diff);
      await vi.runAllTimersAsync();

      await expect(updatePromise).resolves.toEqual([]);
      expect(rateLimitedRequests).toEqual([]);
      expect(requestTimes).toHaveLength(diff.length + 2);
      expect(
        requestTimes
          .slice(1)
          .every((time, index) => time - requestTimes[index]! >= 200),
      ).toBe(true);
      expect(requestTimes[300]! - requestTimes[0]!).toBeGreaterThanOrEqual(
        60_000,
      );
    } finally {
      vi.useRealTimers();
    }
  });

  it('batches stock lookups so no POST contains more than 1000 chrtIds', async () => {
    const redisClient = createRedisClient();
    const rejectedBatchSizes: number[] = [];
    marketplaceApi.get.mockReturnValue(of({ data: [{ id: 123 }] }));
    marketplaceApi.post.mockImplementation(
      (_url: string, body: { chrtIds: number[] }) => {
        if (body.chrtIds.length > 1_000) {
          rejectedBatchSizes.push(body.chrtIds.length);
          return throwError(() =>
            Object.assign(new Error('Too many chrtIds'), {
              isAxiosError: true,
              response: { status: 400, data: {} },
            }),
          );
        }

        return of({
          data: {
            stocks: body.chrtIds.map((chrtId) => ({ chrtId, amount: 0 })),
          },
        });
      },
    );
    const diff = Array.from({ length: 1_001 }, (_, index) => ({
      chrtId: index + 1,
      amount: 1,
      amountDiff: 1,
    }));
    const application = await createApplication(redisClient);

    vi.useFakeTimers();
    try {
      const updatePromise = application
        .get(MarketplaceService)
        .updateStocks(diff);
      await vi.runAllTimersAsync();

      expect(rejectedBatchSizes).toHaveLength(0);
      const expectedBatchSizes = WAREHOUSES.flatMap(() => [1_000, 1]);
      expect(
        marketplaceApi.post.mock.calls.map(([, body]) => body.chrtIds.length),
      ).toEqual(expectedBatchSizes);
      const requestedChrtIds = marketplaceApi.post.mock.calls.flatMap(
        ([, body]) => body.chrtIds,
      );
      expect(requestedChrtIds).toHaveLength(1_001 * WAREHOUSES.length);
      expect(new Set(requestedChrtIds).size).toBe(1_001);
      await expect(updatePromise).resolves.toEqual([]);
      expect(marketplaceApi.put).toHaveBeenCalledTimes(1_001);
    } finally {
      vi.useRealTimers();
    }
  });

  it('honors Retry-After before sending another stock request after HTTP 429', async () => {
    const redisClient = createRedisClient();
    const requestTimes: number[] = [];
    const tooManyRequests = Object.assign(new Error('Too Many Requests'), {
      isAxiosError: true,
      response: {
        status: 429,
        headers: { 'retry-after': '2' },
        data: {},
      },
    });
    marketplaceApi.post.mockImplementation(() => {
      requestTimes.push(Date.now());
      if (requestTimes.length < 4) {
        return of({ data: { stocks: [] } });
      }

      return throwError(() => tooManyRequests);
    });
    marketplaceApi.put.mockImplementation(() => {
      requestTimes.push(Date.now());
      return of({ data: {} });
    });
    const logError = vi.spyOn(Logger, 'error').mockImplementation(() => {});
    const application = await createApplication(redisClient);

    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-07T13:00:00.000Z'));
    try {
      const service = application.get(MarketplaceService);
      for (let attempt = 0; attempt < 4; attempt += 1) {
        const stockRequest = service.getStocks(123, [99]);
        await vi.advanceTimersByTimeAsync(attempt === 0 ? 0 : 200);
        await expect(stockRequest).resolves.toEqual(attempt === 3 ? null : []);
      }

      const stockUpdate = service.updateWarehouseStock(123, {
        chrtId: 99,
        amount: 1,
      });
      await vi.advanceTimersByTimeAsync(1_999);
      const updatesBeforeRetryAfterElapsed =
        marketplaceApi.put.mock.calls.length;
      await vi.advanceTimersByTimeAsync(1);
      await expect(stockUpdate).resolves.toEqual({ is_success: true });

      expect(updatesBeforeRetryAfterElapsed).toBe(0);
      expect(requestTimes[4]! - requestTimes[3]!).toBeGreaterThanOrEqual(2_000);
      expect(logError).toHaveBeenCalledOnce();
    } finally {
      logError.mockRestore();
    }
  });

  it('delays the next request after HTTP 4XX responses exhaust burst capacity', async () => {
    const redisClient = createRedisClient();
    const requestTimes: number[] = [];
    const requestError = Object.assign(new Error('Bad Request'), {
      isAxiosError: true,
      response: { status: 400, data: {} },
    });
    marketplaceApi.post.mockImplementation(() => {
      requestTimes.push(Date.now());
      return throwError(() => requestError);
    });
    marketplaceApi.put.mockImplementation(() => {
      requestTimes.push(Date.now());
      return of({ data: {} });
    });
    const logError = vi.spyOn(Logger, 'error').mockImplementation(() => {});
    const application = await createApplication(redisClient);

    vi.useFakeTimers();
    try {
      const service = application.get(MarketplaceService);
      const firstRequest = service.getStocks(123, [99]);
      await vi.advanceTimersByTimeAsync(0);
      await expect(firstRequest).resolves.toBeNull();

      const secondRequest = service.getStocks(123, [99]);
      await vi.advanceTimersByTimeAsync(200);
      await expect(secondRequest).resolves.toBeNull();

      const thirdRequest = service.getStocks(123, [99]);
      await vi.advanceTimersByTimeAsync(200);
      await expect(thirdRequest).resolves.toBeNull();

      const stockUpdate = service.updateWarehouseStock(123, {
        chrtId: 99,
        amount: 1,
      });
      await vi.advanceTimersByTimeAsync(200);
      const updatesBeforeBurstRefill = marketplaceApi.put.mock.calls.length;
      await vi.advanceTimersByTimeAsync(1_600);
      await expect(stockUpdate).resolves.toEqual({ is_success: true });

      expect(updatesBeforeBurstRefill).toBe(0);
      expect(requestTimes[1]! - requestTimes[0]!).toBeGreaterThanOrEqual(200);
      expect(requestTimes[2]! - requestTimes[1]!).toBeGreaterThanOrEqual(200);
      expect(requestTimes[3]! - requestTimes[2]!).toBeGreaterThanOrEqual(1_800);
      expect(logError).toHaveBeenCalledTimes(3);
    } finally {
      logError.mockRestore();
    }
  });

  it('counts each HTTP 4XX response as ten requests toward the stock API minute limit', async () => {
    const redisClient = createRedisClient();
    const requestTimes: number[] = [];
    const requestError = Object.assign(new Error('Bad Request'), {
      isAxiosError: true,
      response: { status: 400, data: {} },
    });
    marketplaceApi.post.mockImplementation(() => {
      requestTimes.push(Date.now());
      return throwError(() => requestError);
    });
    marketplaceApi.put.mockImplementation(() => {
      requestTimes.push(Date.now());
      return of({ data: {} });
    });
    const logError = vi.spyOn(Logger, 'error').mockImplementation(() => {});
    const application = await createApplication(redisClient);

    vi.useFakeTimers();
    try {
      const service = application.get(MarketplaceService);
      for (let attempt = 0; attempt < 30; attempt += 1) {
        const stockRequest = service.getStocks(123, [99]);
        await vi.advanceTimersByTimeAsync(attempt === 0 ? 0 : 2_000);
        await expect(stockRequest).resolves.toBeNull();
      }

      const stockUpdate = service.updateWarehouseStock(123, {
        chrtId: 99,
        amount: 1,
      });
      await vi.advanceTimersByTimeAsync(200);
      const updatesBeforeMinuteElapsed = marketplaceApi.put.mock.calls.length;

      await vi.advanceTimersByTimeAsync(1_800);
      await expect(stockUpdate).resolves.toEqual({ is_success: true });

      expect(updatesBeforeMinuteElapsed).toBe(0);
      expect(marketplaceApi.put).toHaveBeenCalledOnce();
      expect(
        requestTimes
          .slice(1)
          .every((time, index) => time - requestTimes[index] >= 200),
      ).toBe(true);
      expect(logError).toHaveBeenCalledTimes(30);
    } finally {
      logError.mockRestore();
    }
  });

  it('returns the unapplied negative amount after exhausting warehouse stock', async () => {
    const redisClient = createRedisClient();
    marketplaceApi.post.mockImplementation((url: string) => {
      const warehouseId = Number(url.slice(url.lastIndexOf('/') + 1));
      return of({
        data: {
          stocks: [
            {
              chrtId: 42,
              amount: warehouseId === FIRST_WAREHOUSE_ID ? 3 : 2,
            },
          ],
        },
      });
    });
    const putRequests: Array<{
      url: string;
      body: { stocks: Array<{ chrtId: number; amount: number }> };
    }> = [];
    marketplaceApi.put.mockImplementation(
      (
        url: string,
        body: { stocks: Array<{ chrtId: number; amount: number }> },
      ) => {
        putRequests.push({ url, body });
        return of({ data: {} });
      },
    );
    const application = await createApplication(redisClient);

    vi.useFakeTimers();
    const random = vi.spyOn(Math, 'random').mockReturnValue(0);
    try {
      const updatePromise = application
        .get(MarketplaceService)
        .updateStocks([{ chrtId: 42, amount: 3, amountDiff: -7 }]);

      await vi.runAllTimersAsync();

      await expect(updatePromise).resolves.toEqual([
        { chrtId: 42, amount: 3, amountDiff: -2 },
      ]);
      expect(putRequests).toEqual([
        {
          url: `/api/v3/stocks/${FIRST_WAREHOUSE_ID}`,
          body: { stocks: [{ chrtId: 42, amount: 0 }] },
        },
        {
          url: `/api/v3/stocks/${SECOND_WAREHOUSE_ID}`,
          body: { stocks: [{ chrtId: 42, amount: 0 }] },
        },
      ]);
      expect(readUpdateStatus(redisClient.values).updatedPositions).toBe(0);
    } finally {
      random.mockRestore();
    }
  });

  it('retries a failed update in another warehouse and records the error', async () => {
    const redisClient = createRedisClient();
    marketplaceApi.post.mockImplementation((url: string) => {
      const warehouseId = Number(url.slice(url.lastIndexOf('/') + 1));
      return of({
        data: {
          stocks: [
            {
              chrtId: 55,
              amount: warehouseId === FIRST_WAREHOUSE_ID ? 3 : 4,
            },
          ],
        },
      });
    });
    const logError = vi.spyOn(Logger, 'error').mockImplementation(() => {});
    const putRequests: Array<{
      url: string;
      body: { stocks: Array<{ chrtId: number; amount: number }> };
    }> = [];
    marketplaceApi.put.mockImplementation(
      (
        url: string,
        body: { stocks: Array<{ chrtId: number; amount: number }> },
      ) => {
        putRequests.push({ url, body });
        if (putRequests.length === 1) {
          return throwError(() => new Error('Marketplace API unavailable'));
        }

        return of({ data: {} });
      },
    );
    const application = await createApplication(redisClient);

    vi.useFakeTimers();
    const random = vi.spyOn(Math, 'random').mockReturnValue(0);
    try {
      const updatePromise = application
        .get(MarketplaceService)
        .updateStocks([{ chrtId: 55, amount: 9, amountDiff: 2 }]);

      await vi.runAllTimersAsync();

      await expect(updatePromise).resolves.toEqual([]);
      expect(putRequests).toEqual([
        {
          url: `/api/v3/stocks/${FIRST_WAREHOUSE_ID}`,
          body: { stocks: [{ chrtId: 55, amount: 5 }] },
        },
        {
          url: `/api/v3/stocks/${SECOND_WAREHOUSE_ID}`,
          body: { stocks: [{ chrtId: 55, amount: 6 }] },
        },
      ]);
      const status = readUpdateStatus(redisClient.values);
      expect(status.updatedPositions).toBe(1);
      expect(status.errors).toHaveLength(1);
      expect(logError).toHaveBeenCalled();
    } finally {
      random.mockRestore();
      logError.mockRestore();
    }
  });
});
