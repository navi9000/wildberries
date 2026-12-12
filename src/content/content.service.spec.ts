const { readFileMock } = vi.hoisted(() => ({
  readFileMock:
    vi.fn<(path: string, encoding: BufferEncoding) => Promise<string>>(),
}));

vi.mock('node:fs/promises', async (importOriginal) => ({
  ...(await importOriginal<typeof import('node:fs/promises')>()),
  readFile: readFileMock,
}));

import { BadRequestException } from '@nestjs/common';
import { Test, type TestingModule } from '@nestjs/testing';
import { of } from 'rxjs';
import { CONTENT_API } from '../http-clients/http-clients.module.js';
import { WAREHOUSES } from '../marketplace/marketplace.constants.js';
import { ContentService } from './content.service.js';
import { LISTINGS_CACHE_KEY } from './listings-cache.js';
import { REDIS_CLIENT } from '../redis/redis.module.js';

const MAIN_WAREHOUSE_ID = WAREHOUSES[0][0];
const KHIMKI_WAREHOUSE_ID = WAREHOUSES[1][0];
const stocksCsv = [
  'баркод;склад;остаток',
  '2043496928494;Основной;194',
  '2022981930624;Химки;69',
  '2085667241704;Основной;0',
].join('\n');

const cardsResponse = {
  data: {
    cards: [
      {
        sizes: [
          { chrtID: 101, skus: ['0123456789012', '1234567890123'] },
          { chrtID: 202, skus: ['2345678901234'] },
        ],
      },
      {
        sizes: [{ chrtID: 303, skus: ['3456789012345'] }],
      },
    ],
  },
};

describe('ContentService', () => {
  let app: TestingModule;
  const contentClient = {
    post: vi.fn(),
  };
  const redisTransaction = {
    hSet: vi.fn(),
    hDel: vi.fn(),
    exec: vi.fn(),
  };
  const listingsRedis = {
    hGetAll: vi.fn<(key: string) => Promise<Record<string, string>>>(),
    multi: vi.fn(() => redisTransaction),
  };

  beforeEach(async () => {
    contentClient.post.mockReset();
    contentClient.post.mockReturnValue(of(cardsResponse));
    listingsRedis.hGetAll.mockReset();
    listingsRedis.hGetAll.mockResolvedValue({});
    listingsRedis.multi.mockReset();
    listingsRedis.multi.mockReturnValue(redisTransaction);
    redisTransaction.hSet.mockReset();
    redisTransaction.hSet.mockReturnValue(redisTransaction);
    redisTransaction.hDel.mockReset();
    redisTransaction.hDel.mockReturnValue(redisTransaction);
    redisTransaction.exec.mockReset();
    redisTransaction.exec.mockResolvedValue([]);
    readFileMock.mockReset();
    readFileMock.mockResolvedValue(stocksCsv);

    app = await Test.createTestingModule({
      providers: [
        ContentService,
        { provide: CONTENT_API, useValue: contentClient },
        { provide: REDIS_CLIENT, useValue: listingsRedis },
      ],
    }).compile();
  });

  afterEach(async () => {
    await app.close();
  });

  it('unwraps the response and maps each numeric SKU string to its chrtID', async () => {
    const service = app.get(ContentService);

    await expect(service.getListings()).resolves.toEqual({
      '0123456789012': 101,
      '1234567890123': 101,
      '2345678901234': 202,
      '3456789012345': 303,
    });

    expect(contentClient.post).toHaveBeenCalledOnce();
    expect(contentClient.post).toHaveBeenCalledWith(
      '/content/v2/get/cards/list',
      expect.objectContaining({
        settings: expect.objectContaining({
          cursor: { limit: 100 },
        }),
      }),
    );
  });

  it('passes a supplied cursor to the Content API', async () => {
    const cursor = {
      limit: 25,
      updatedAt: '2026-01-01T00:00:00Z',
      nmID: 42,
    };
    const service = app.get(ContentService);

    await service.getListings(cursor);

    expect(contentClient.post).toHaveBeenCalledOnce();
    expect(contentClient.post).toHaveBeenCalledWith(
      '/content/v2/get/cards/list',
      expect.objectContaining({
        settings: expect.objectContaining({ cursor }),
      }),
    );
  });

  it('reads SKU, warehouse ID, and numeric stock values from csv/stocks.csv', async () => {
    const service = app.get(ContentService);

    const stocks = await service.getStocks();

    expect(stocks.slice(0, 2)).toEqual([
      {
        skus: '2043496928494',
        warehouseId: MAIN_WAREHOUSE_ID,
        inStock: 194,
      },
      {
        skus: '2022981930624',
        warehouseId: KHIMKI_WAREHOUSE_ID,
        inStock: 69,
      },
    ]);
    expect(stocks).toContainEqual({
      skus: '2085667241704',
      warehouseId: MAIN_WAREHOUSE_ID,
      inStock: 0,
    });
    expect(
      stocks.every(
        ({ skus, warehouseId, inStock }) =>
          typeof skus === 'string' &&
          typeof warehouseId === 'number' &&
          typeof inStock === 'number',
      ),
    ).toBe(true);
    expect(contentClient.post).not.toHaveBeenCalled();
  });

  it('returns an empty list when csv/stocks.csv is not found', async () => {
    readFileMock.mockRejectedValue(
      Object.assign(new Error('File not found'), { code: 'ENOENT' }),
    );

    await expect(app.get(ContentService).getStocks()).resolves.toEqual([]);
  });

  it('returns an empty list when csv/stocks.csv is empty', async () => {
    readFileMock.mockResolvedValue('');

    await expect(app.get(ContentService).getStocks()).resolves.toEqual([]);
  });

  it('uses zero when a CSV row has an empty stock column', async () => {
    readFileMock.mockResolvedValue(
      'баркод;склад;остаток\nempty-stock-sku;Основной;',
    );
    const stocks = await app.get(ContentService).getStocks();

    expect(stocks).toEqual([
      {
        skus: 'empty-stock-sku',
        warehouseId: MAIN_WAREHOUSE_ID,
        inStock: 0,
      },
    ]);
  });

  it('uses zero when a CSV row has a non-numeric stock value', async () => {
    readFileMock.mockResolvedValue(
      'баркод;склад;остаток\nnon-numeric-stock-sku;Основной;not-a-number',
    );
    const stocks = await app.get(ContentService).getStocks();

    expect(stocks).toEqual([
      {
        skus: 'non-numeric-stock-sku',
        warehouseId: MAIN_WAREHOUSE_ID,
        inStock: 0,
      },
    ]);
  });

  it('returns stock changes, new barcodes, and removed barcodes against Redis', async () => {
    readFileMock.mockResolvedValue(
      [
        'баркод;склад;остаток',
        'changed-sku;Основной;7',
        'unchanged-sku;Химки;3',
        'new-sku;Основной;8',
      ].join('\n'),
    );
    listingsRedis.hGetAll.mockResolvedValue({
      'changed-sku': JSON.stringify({
        chrtID: 501,
        inStock: 2,
        warehouseId: MAIN_WAREHOUSE_ID,
      }),
      'unchanged-sku': JSON.stringify({
        chrtID: 502,
        inStock: 3,
        warehouseId: KHIMKI_WAREHOUSE_ID,
      }),
      'removed-sku': JSON.stringify({
        chrtID: 503,
        inStock: 4,
        warehouseId: KHIMKI_WAREHOUSE_ID,
      }),
    });
    contentClient.post.mockReturnValueOnce(
      of({
        data: {
          cards: [{ sizes: [{ chrtID: 504, skus: ['new-sku'] }] }],
        },
      }),
    );

    const result = await app.get(ContentService).getStocksDiff();

    expect(result.diff).toEqual(
      expect.arrayContaining([
        {
          chrtId: 501,
          amount: 7,
          amountDiff: 5,
          warehouseId: MAIN_WAREHOUSE_ID,
        },
        {
          chrtId: 504,
          amount: 8,
          amountDiff: 8,
          warehouseId: MAIN_WAREHOUSE_ID,
        },
        {
          chrtId: 503,
          amount: 0,
          amountDiff: -4,
          warehouseId: KHIMKI_WAREHOUSE_ID,
        },
      ]),
    );
    expect(result.diff).toHaveLength(3);
    expect(result.toAdd).toEqual([
      {
        'changed-sku': {
          chrtID: 501,
          inStock: 7,
          warehouseId: MAIN_WAREHOUSE_ID,
        },
      },
      {
        'new-sku': {
          chrtID: 504,
          inStock: 8,
          warehouseId: MAIN_WAREHOUSE_ID,
        },
      },
    ]);
    expect(result.toRemove).toEqual(['removed-sku']);
    expect(listingsRedis.hGetAll).toHaveBeenCalledWith(LISTINGS_CACHE_KEY);
    expect(contentClient.post).toHaveBeenCalledOnce();
  });

  it('updates cached warehouse IDs even when stock amounts are unchanged', async () => {
    readFileMock.mockResolvedValue(
      [
        'баркод;склад;остаток',
        'legacy-sku;Основной;4',
        'moved-sku;Основной;5',
      ].join('\n'),
    );
    listingsRedis.hGetAll.mockResolvedValue({
      'legacy-sku': JSON.stringify({ chrtID: 501, inStock: 4 }),
      'moved-sku': JSON.stringify({
        chrtID: 502,
        inStock: 5,
        warehouseId: KHIMKI_WAREHOUSE_ID,
      }),
    });

    const result = await app.get(ContentService).getStocksDiff();

    expect(result.diff).toEqual([]);
    expect(result.toAdd).toEqual([
      {
        'legacy-sku': {
          chrtID: 501,
          inStock: 4,
          warehouseId: MAIN_WAREHOUSE_ID,
        },
      },
      {
        'moved-sku': {
          chrtID: 502,
          inStock: 5,
          warehouseId: MAIN_WAREHOUSE_ID,
        },
      },
    ]);
    expect(contentClient.post).not.toHaveBeenCalled();
  });

  it('preserves removed cached listings without a warehouse ID and continues valid diffs', async () => {
    readFileMock.mockResolvedValue(
      ['баркод;склад;остаток', 'present-sku;Основной;8'].join('\n'),
    );
    listingsRedis.hGetAll.mockResolvedValue({
      'present-sku': JSON.stringify({
        chrtID: 501,
        inStock: 4,
        warehouseId: MAIN_WAREHOUSE_ID,
      }),
      '2047646000320': JSON.stringify({ chrtID: 502, inStock: 3 }),
    });

    const result = await app.get(ContentService).getStocksDiff();

    expect(result.diff).toEqual([
      {
        chrtId: 501,
        amount: 8,
        amountDiff: 4,
        warehouseId: MAIN_WAREHOUSE_ID,
      },
    ]);
    expect(result.toAdd).toEqual([
      {
        'present-sku': {
          chrtID: 501,
          inStock: 8,
          warehouseId: MAIN_WAREHOUSE_ID,
        },
      },
    ]);
    expect(result.toRemove).toEqual([]);
  });

  it('skips barcodes missing from listings and continues processing mapped stocks', async () => {
    readFileMock.mockResolvedValue(
      [
        'баркод;склад;остаток',
        'changed-sku;Основной;7',
        'missing-listing-sku;Химки;9',
        'new-sku;Основной;8',
      ].join('\n'),
    );
    listingsRedis.hGetAll.mockResolvedValue({
      'changed-sku': JSON.stringify({ chrtID: 501, inStock: 2 }),
    });
    contentClient.post.mockReturnValueOnce(
      of({
        data: {
          cards: [{ sizes: [{ chrtID: 504, skus: ['new-sku'] }] }],
        },
      }),
    );

    const result = await app.get(ContentService).getStocksDiff();

    expect(result).toEqual({
      diff: [
        {
          chrtId: 501,
          amount: 7,
          amountDiff: 5,
          warehouseId: MAIN_WAREHOUSE_ID,
        },
        {
          chrtId: 504,
          amount: 8,
          amountDiff: 8,
          warehouseId: MAIN_WAREHOUSE_ID,
        },
      ],
      toAdd: [
        {
          'changed-sku': {
            chrtID: 501,
            inStock: 7,
            warehouseId: MAIN_WAREHOUSE_ID,
          },
        },
        {
          'new-sku': {
            chrtID: 504,
            inStock: 8,
            warehouseId: MAIN_WAREHOUSE_ID,
          },
        },
      ],
      toRemove: [],
    });
  });

  it('adds and removes stock entries in one Redis transaction', async () => {
    const toAdd: Array<
      Record<string, { chrtID: number; inStock: number; warehouseId: number }>
    > = [
      {
        'new-sku': {
          chrtID: 504,
          inStock: 8,
          warehouseId: MAIN_WAREHOUSE_ID,
        },
      },
      {
        'another-new-sku': {
          chrtID: 505,
          inStock: 12,
          warehouseId: KHIMKI_WAREHOUSE_ID,
        },
      },
    ];
    const toRemove = ['removed-sku', 'another-removed-sku'];
    const operations: string[] = [];
    listingsRedis.multi.mockImplementation(() => {
      operations.push('multi');
      return redisTransaction;
    });
    redisTransaction.hSet.mockImplementation(() => {
      operations.push('hSet');
      return redisTransaction;
    });
    redisTransaction.hDel.mockImplementation(() => {
      operations.push('hDel');
      return redisTransaction;
    });

    let finishExec: () => void = () => {};
    const execCompletion = new Promise<void>((resolve) => {
      finishExec = resolve;
    });
    redisTransaction.exec.mockImplementation(async () => {
      operations.push('exec');
      await execCompletion;
      return [];
    });

    let completed = false;
    const operation = app
      .get(ContentService)
      .updateStocksInRedis(toAdd, toRemove)
      .then(
        () => {
          completed = true;
        },
        (error: unknown) => error,
      );

    expect(operations).toEqual(['multi', 'hSet', 'hDel', 'exec']);
    expect(completed).toBe(false);
    expect(redisTransaction.hSet).toHaveBeenCalledWith(LISTINGS_CACHE_KEY, {
      'new-sku': JSON.stringify({
        chrtID: 504,
        inStock: 8,
        warehouseId: MAIN_WAREHOUSE_ID,
      }),
      'another-new-sku': JSON.stringify({
        chrtID: 505,
        inStock: 12,
        warehouseId: KHIMKI_WAREHOUSE_ID,
      }),
    });
    expect(redisTransaction.hDel).toHaveBeenCalledWith(
      LISTINGS_CACHE_KEY,
      toRemove,
    );

    finishExec();
    await operation;

    expect(completed).toBe(true);
    expect(listingsRedis.multi).toHaveBeenCalledOnce();
  });

  it('spaces paginated Content API requests by at least 600 ms', async () => {
    const firstPageCards = Array.from({ length: 100 }, (_, index) => ({
      sizes: [{ chrtID: index + 1, skus: [String(index + 1)] }],
    }));
    contentClient.post
      .mockReturnValueOnce(
        of({
          data: {
            cards: firstPageCards,
            cursor: {
              total: firstPageCards.length,
              updatedAt: '2026-01-01T00:00:00Z',
              nmID: 100,
            },
          },
        }),
      )
      .mockReturnValueOnce(
        of({
          data: {
            cards: [],
            cursor: {
              total: 0,
              updatedAt: '2026-01-01T00:00:00Z',
              nmID: 100,
            },
          },
        }),
      );
    vi.useFakeTimers();

    try {
      const listingsPromise = app.get(ContentService).getAllListings();
      await vi.advanceTimersByTimeAsync(0);

      expect(contentClient.post).toHaveBeenCalledOnce();

      await vi.advanceTimersByTimeAsync(599);
      expect(contentClient.post).toHaveBeenCalledOnce();

      await vi.advanceTimersByTimeAsync(1);
      await expect(listingsPromise).resolves.toHaveProperty('1', 1);
      expect(contentClient.post).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it.each([{ limit: 0 }, { limit: 101 }])(
    'rejects invalid cursor $limit with HTTP 400',
    async (cursor) => {
      const service = app.get(ContentService);
      const error = await service.getListings(cursor).then(
        () => undefined,
        (cause: unknown) => cause,
      );

      expect(error).toBeInstanceOf(BadRequestException);
      if (!(error instanceof BadRequestException)) {
        throw new Error('Expected an HTTP 400 Bad Request');
      }
      expect(error.getStatus()).toBe(400);
      expect(contentClient.post).not.toHaveBeenCalled();
    },
  );
});
