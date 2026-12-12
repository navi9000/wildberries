import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { setImmediate as waitForIo } from 'node:timers/promises';
import { Logger, type INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { of, throwError } from 'rxjs';
import { AppModule } from '../src/app.module.js';
import { ContentService } from '../src/content/content.service.js';
import { LISTINGS_CACHE_KEY } from '../src/content/listings-cache.js';
import {
  CONTENT_API,
  MARKETPLACE_API,
} from '../src/http-clients/http-clients.module.js';
import { WAREHOUSES } from '../src/marketplace/marketplace.constants.js';
import { REDIS_CLIENT } from '../src/redis/redis.module.js';

const TARGET_CHRT_ID = 9001;
const STOCKS_CSV_HEADER = 'баркод;склад;остаток';

interface CsvStock {
  barcode: string;
  warehouseId: number;
  inStock: number;
}

async function readCsvStocks(): Promise<CsvStock[]> {
  const contents = (
    await readFile(resolve(process.cwd(), 'csv', 'stocks.csv'), 'utf8')
  ).replace(/^\uFEFF/, '');
  const [header, ...rows] = contents.split(/\r?\n/);
  if (header?.trim() !== STOCKS_CSV_HEADER) {
    throw new Error('Invalid stock CSV fixture');
  }

  return rows.flatMap((row) => {
    if (row.trim() === '') {
      return [];
    }

    const [barcode, rawWarehouse, rawInStock] = row.split(';');
    if (
      barcode === undefined ||
      rawWarehouse === undefined ||
      rawInStock === undefined
    ) {
      throw new Error('Invalid stock CSV row fixture');
    }

    const warehouseName = rawWarehouse.trim();
    const warehouse = WAREHOUSES.find(([, name]) => name === warehouseName);
    if (warehouse === undefined) {
      throw new Error(
        `Unknown warehouse in stock CSV fixture: ${warehouseName}`,
      );
    }

    const parsedInStock = Number(rawInStock.trim());
    return [
      {
        barcode: barcode.trim(),
        warehouseId: warehouse[0],
        inStock: Number.isFinite(parsedInStock) ? parsedInStock : 0,
      },
    ];
  });
}

function createRedisClient(initialListings: Record<string, string>) {
  const storedListings = { ...initialListings };
  const values = new Map<string, string>();
  const events: string[] = [];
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
      key === LISTINGS_CACHE_KEY ? { ...storedListings } : {},
    ),
    hSet: vi.fn(async (key: string, listings: Record<string, string>) => {
      if (key !== LISTINGS_CACHE_KEY) {
        return 0;
      }

      let addedListings = 0;
      for (const [barcode, value] of Object.entries(listings)) {
        if (!Object.prototype.hasOwnProperty.call(storedListings, barcode)) {
          addedListings += 1;
        }
        storedListings[barcode] = value;
      }
      return addedListings;
    }),
    multi: vi.fn(() => {
      const commands: Array<() => void> = [];
      return {
        hSet: vi.fn((key: string, listings: Record<string, string>) => {
          if (key === LISTINGS_CACHE_KEY) {
            commands.push(() => Object.assign(storedListings, listings));
          }
        }),
        hDel: vi.fn((key: string, barcodes: string[]) => {
          if (key === LISTINGS_CACHE_KEY) {
            commands.push(() => {
              for (const barcode of barcodes) {
                delete storedListings[barcode];
              }
            });
          }
        }),
        exec: vi.fn(async () => {
          for (const command of commands) {
            command();
          }
          events.push('redis-populated');
          return [];
        }),
      };
    }),
    set: vi.fn(async (key: string, value: string) => {
      values.set(key, value);
      return 'OK';
    }),
  };

  return { client, events, storedListings, values };
}

describe('Stock update scheduler (e2e)', () => {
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
    marketplaceApi.get.mockReturnValue(of({ data: [{ id: 123 }] }));
    marketplaceApi.post.mockImplementation(
      (_url: string, body: { chrtIds: number[] }) =>
        of({
          data: {
            stocks: body.chrtIds.map((chrtId) => ({ chrtId, amount: 0 })),
          },
        }),
    );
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
    await app?.close();
    app = undefined;
    vi.useRealTimers();
    vi.restoreAllMocks();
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
      .overrideProvider(REDIS_CLIENT)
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

  it('reports a removed legacy listing but continues updating known warehouses', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-07T13:00:00.000Z'));
    const currentWarehouseId = WAREHOUSES[0][0];
    const legacyListing = JSON.stringify({ chrtID: 9010, inStock: 3 });
    const redisClient = createRedisClient({
      '2047646000320': legacyListing,
      'current-sku': JSON.stringify({
        chrtID: 9011,
        inStock: 3,
        warehouseId: currentWarehouseId,
      }),
    });
    const logError = vi.spyOn(Logger, 'error').mockImplementation(() => {});
    const application = await createApplication(redisClient);
    vi.spyOn(application.get(ContentService), 'getStocks').mockResolvedValue([
      {
        skus: 'current-sku',
        warehouseId: currentWarehouseId,
        inStock: 8,
      },
    ]);

    await vi.advanceTimersByTimeAsync(60_000);
    await waitForIo();
    await vi.advanceTimersByTimeAsync(0);

    expect(redisClient.storedListings['2047646000320']).toBe(legacyListing);
    expect(redisClient.storedListings['current-sku']).toBe(
      JSON.stringify({
        chrtID: 9011,
        inStock: 8,
        warehouseId: currentWarehouseId,
      }),
    );
    expect(marketplaceApi.post).not.toHaveBeenCalled();
    expect(marketplaceApi.put).toHaveBeenCalledWith(
      `/api/v3/stocks/${currentWarehouseId}`,
      { stocks: [{ chrtId: 9011, amount: 8 }] },
    );
    expect(logError).toHaveBeenCalledWith(
      expect.stringContaining(
        'Missing warehouse ID for removed barcode 2047646000320 in listings cache',
      ),
      undefined,
      ContentService.name,
    );
  });

  it('replaces startup zero stock values in Redis with CSV values on the first scheduled run', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-07T13:00:00.000Z'));
    const stocks = await readCsvStocks();
    const target = stocks.find(({ inStock }) => inStock > 0);
    if (target === undefined) {
      throw new Error('The stock CSV fixture has no positive stock');
    }

    contentApi.post.mockReturnValue(
      of({
        data: {
          cards: [
            {
              sizes: [{ chrtID: TARGET_CHRT_ID, skus: [target.barcode] }],
            },
          ],
          cursor: { total: 1 },
        },
      }),
    );
    const redisClient = createRedisClient({});
    const application = await createApplication(redisClient);
    expect(redisClient.storedListings[target.barcode]).toBe(
      JSON.stringify({ chrtID: TARGET_CHRT_ID, inStock: 0 }),
    );

    const contentService = application.get(ContentService);
    const getStocks = contentService.getStocks.bind(contentService);
    const csvRead = vi
      .spyOn(contentService, 'getStocks')
      .mockImplementation(async () =>
        (await getStocks()).filter(
          ({ skus, warehouseId }) =>
            skus === target.barcode && warehouseId === target.warehouseId,
        ),
      );

    await vi.advanceTimersByTimeAsync(60_000);
    const firstCsvRead = csvRead.mock.results[0];
    if (firstCsvRead?.type === 'return') {
      await firstCsvRead.value;
    }
    await vi.advanceTimersByTimeAsync(400);
    await waitForIo();

    expect(redisClient.storedListings[target.barcode]).toBe(
      JSON.stringify({
        chrtID: TARGET_CHRT_ID,
        inStock: target.inStock,
        warehouseId: target.warehouseId,
      }),
    );
    expect(marketplaceApi.put).toHaveBeenCalledTimes(1);
    expect(marketplaceApi.put.mock.calls[0]?.[0]).toBe(
      `/api/v3/stocks/${target.warehouseId}`,
    );
    expect(marketplaceApi.post).not.toHaveBeenCalled();
    expect(marketplaceApi.put).toHaveBeenCalledWith(expect.any(String), {
      stocks: [{ chrtId: TARGET_CHRT_ID, amount: target.inStock }],
    });
  });

  it('reads the CSV every minute, updates Redis before Marketplace, and skips the next empty diff', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-07T13:00:00.000Z'));
    const stocks = await readCsvStocks();
    const target = stocks.find(({ inStock }) => inStock > 0);
    if (target === undefined) {
      throw new Error('The stock CSV fixture has no positive stock');
    }

    const removedBarcode = 'removed-sku';
    const redisClient = createRedisClient({
      [target.barcode]: JSON.stringify({
        chrtID: TARGET_CHRT_ID,
        inStock: target.inStock,
        warehouseId: target.warehouseId,
      }),
    });
    redisClient.storedListings[removedBarcode] = JSON.stringify({
      chrtID: TARGET_CHRT_ID,
      inStock: 1,
      warehouseId: target.warehouseId,
    });
    const putRequests: Array<{
      url: string;
      body: { stocks: Array<{ chrtId: number; amount: number }> };
    }> = [];
    const storedTargetAtUpdate: Array<string | undefined> = [];
    marketplaceApi.post.mockImplementation(
      (_url: string, body: { chrtIds: number[] }) =>
        of({
          data: {
            stocks: body.chrtIds.map((chrtId) => ({
              chrtId,
              amount: chrtId === TARGET_CHRT_ID ? 1 : 0,
            })),
          },
        }),
    );
    marketplaceApi.put.mockImplementation(
      (
        url: string,
        body: { stocks: Array<{ chrtId: number; amount: number }> },
      ) => {
        redisClient.events.push('stock-update');
        storedTargetAtUpdate.push(redisClient.storedListings[removedBarcode]);
        putRequests.push({ url, body });
        return of({ data: {} });
      },
    );
    const application = await createApplication(redisClient);
    const contentService = application.get(ContentService);
    const getStocks = contentService.getStocks.bind(contentService);
    const csvRead = vi
      .spyOn(contentService, 'getStocks')
      .mockImplementation(async () => {
        redisClient.events.push('csv-read');
        return (await getStocks()).filter(
          ({ skus, warehouseId }) =>
            skus === target.barcode && warehouseId === target.warehouseId,
        );
      });
    redisClient.events.length = 0;

    await vi.advanceTimersByTimeAsync(60_000);
    const firstCsvRead = csvRead.mock.results[0];
    if (firstCsvRead?.type === 'return') {
      await firstCsvRead.value;
    }
    await vi.advanceTimersByTimeAsync(400);
    await waitForIo();
    await vi.advanceTimersByTimeAsync(59_600);
    const secondCsvRead = csvRead.mock.results[1];
    if (secondCsvRead?.type === 'return') {
      await secondCsvRead.value;
    }
    await waitForIo();

    expect(csvRead).toHaveBeenCalledTimes(2);
    expect(putRequests).toHaveLength(1);
    expect(putRequests[0]?.url).toBe(`/api/v3/stocks/${target.warehouseId}`);
    expect(marketplaceApi.post).not.toHaveBeenCalled();
    expect(putRequests[0]?.body).toEqual({
      stocks: [{ chrtId: TARGET_CHRT_ID, amount: 0 }],
    });
    expect(storedTargetAtUpdate).toEqual([undefined]);
    expect(redisClient.events.indexOf('csv-read')).toBeLessThan(
      redisClient.events.indexOf('redis-populated'),
    );
    expect(redisClient.events.indexOf('redis-populated')).toBeLessThan(
      redisClient.events.indexOf('stock-update'),
    );
    expect(redisClient.storedListings[removedBarcode]).toBeUndefined();
  });

  it('retries remaining diff with exponential backoff, capped at one hour, without overlapping minute runs', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-07T13:00:00.000Z'));
    const stocks = await readCsvStocks();
    const target = stocks.find(({ inStock }) => inStock > 0);
    if (target === undefined) {
      throw new Error('The stock CSV fixture has no positive stock');
    }

    const redisClient = createRedisClient({
      [target.barcode]: JSON.stringify({
        chrtID: TARGET_CHRT_ID,
        inStock: target.inStock,
        warehouseId: target.warehouseId,
      }),
    });
    redisClient.storedListings['removed-sku'] = JSON.stringify({
      chrtID: TARGET_CHRT_ID,
      inStock: 1,
      warehouseId: target.warehouseId,
    });
    const updateRequestTimes: number[] = [];
    marketplaceApi.put.mockImplementation(
      (
        _url: string,
        _body: { stocks: Array<{ chrtId: number; amount: number }> },
      ) => {
        updateRequestTimes.push(Date.now());
        if (updateRequestTimes.length <= 12) {
          return throwError(() => new Error('Temporary Marketplace failure'));
        }

        return of({ data: {} });
      },
    );
    const logError = vi.spyOn(Logger, 'error').mockImplementation(() => {});
    const application = await createApplication(redisClient);
    const contentService = application.get(ContentService);
    const getStocks = contentService.getStocks.bind(contentService);
    const csvRead = vi
      .spyOn(contentService, 'getStocks')
      .mockImplementation(async () =>
        (await getStocks()).filter(
          ({ skus, warehouseId }) =>
            skus === target.barcode && warehouseId === target.warehouseId,
        ),
      );

    await vi.advanceTimersByTimeAsync(60_000);
    const firstCsvRead = csvRead.mock.results[0];
    if (firstCsvRead?.type === 'return') {
      await firstCsvRead.value;
    }
    await waitForIo();
    await vi.advanceTimersByTimeAsync(0);
    expect(marketplaceApi.post).not.toHaveBeenCalled();
    expect(updateRequestTimes).toHaveLength(1);

    const retryDelaysMs = [
      3_000, 6_000, 12_000, 24_000, 48_000, 96_000, 192_000, 384_000, 768_000,
      1_536_000, 3_072_000, 3_600_000,
    ];
    for (const [index, delayMs] of retryDelaysMs.entries()) {
      const completedRuns = index + 1;
      await vi.advanceTimersByTimeAsync(delayMs - 1);
      expect(updateRequestTimes).toHaveLength(completedRuns);

      await vi.advanceTimersByTimeAsync(1);
      await vi.advanceTimersByTimeAsync(0);
      expect(updateRequestTimes).toHaveLength(completedRuns + 1);
    }

    for (const [index, delayMs] of retryDelaysMs.entries()) {
      expect(updateRequestTimes[index + 1]! - updateRequestTimes[index]!).toBe(
        delayMs,
      );
    }

    expect(csvRead).toHaveBeenCalledOnce();
    expect(logError).toHaveBeenCalledTimes(retryDelaysMs.length);
  });
});
