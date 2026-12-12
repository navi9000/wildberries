import { ConfigModule } from '@nestjs/config';
import { Logger } from '@nestjs/common';
import { Test, type TestingModule } from '@nestjs/testing';
import { of, throwError } from 'rxjs';
import { MARKETPLACE_API } from '../http-clients/http-clients.module.js';
import { MarketplaceModule } from './marketplace.module.js';
import { MarketplaceService } from './marketplace.service.js';
import { RedisModule } from '../redis/redis.module.js';

describe('MarketplaceService', () => {
  let app: TestingModule;
  const marketplaceApi = {
    get: vi.fn(),
    post: vi.fn(),
    put: vi.fn(),
  };

  beforeEach(async () => {
    marketplaceApi.get.mockReset();
    marketplaceApi.post.mockReset();
    marketplaceApi.put.mockReset();
    marketplaceApi.get.mockReturnValue(
      of({
        data: [
          { id: 123, name: 'First warehouse' },
          { id: 456, name: 'Second warehouse' },
        ],
      }),
    );
    marketplaceApi.post.mockReturnValue(
      of({
        data: {
          stocks: [
            { chrtId: 12345, amount: 4 },
            { chrtId: 67890, amount: 9 },
          ],
        },
      }),
    );
    marketplaceApi.put.mockReturnValue(of({ data: {} }));

    app = await Test.createTestingModule({
      imports: [
        ConfigModule.forRoot({ isGlobal: true }),
        MarketplaceModule,
        RedisModule,
      ],
    })
      .overrideProvider(MARKETPLACE_API)
      .useValue(marketplaceApi)
      .compile();
  });

  afterEach(async () => {
    await app.close();
  });

  it('returns only warehouse IDs from the Marketplace API', async () => {
    await expect(app.get(MarketplaceService).getWarehouses()).resolves.toEqual([
      123, 456,
    ]);

    expect(marketplaceApi.get).toHaveBeenCalledOnce();
    expect(marketplaceApi.get).toHaveBeenCalledWith('/api/v3/warehouses');
  });

  it('returns an empty array when the account has no warehouses', async () => {
    marketplaceApi.get.mockReturnValue(of({ data: [] }));

    await expect(app.get(MarketplaceService).getWarehouses()).resolves.toEqual(
      [],
    );
  });

  it('fetches stocks for the requested warehouse and size IDs', async () => {
    const warehouseId = 789;
    const chrtIds = [12345, 67890];
    const stocks = [
      { chrtId: 12345, amount: 4 },
      { chrtId: 67890, amount: 9 },
    ];
    marketplaceApi.post.mockReturnValue(of({ data: { stocks } }));

    await expect(
      app.get(MarketplaceService).getStocks(warehouseId, chrtIds),
    ).resolves.toEqual(stocks);
    expect(marketplaceApi.post).toHaveBeenCalledOnce();
    expect(marketplaceApi.post).toHaveBeenCalledWith(
      `/api/v3/stocks/${warehouseId}`,
      { chrtIds },
    );
  });

  it('logs and returns null when the stock request fails', async () => {
    const requestError = new Error('Marketplace API unavailable');
    const logError = vi.spyOn(Logger, 'error').mockImplementation(() => {});
    marketplaceApi.post.mockReturnValue(throwError(() => requestError));

    try {
      await expect(
        app.get(MarketplaceService).getStocks(789, [12345]),
      ).resolves.toBeNull();
      expect(logError).toHaveBeenCalled();
    } finally {
      logError.mockRestore();
    }
  });

  it('updates stock in the selected warehouse', async () => {
    const warehouseId = 789;
    const stock = { chrtId: 12345, amount: 4 };

    await expect(
      app.get(MarketplaceService).updateWarehouseStock(warehouseId, stock),
    ).resolves.toEqual({ is_success: true });
    expect(marketplaceApi.put).toHaveBeenCalledOnce();
    expect(marketplaceApi.put).toHaveBeenCalledWith(
      `/api/v3/stocks/${warehouseId}`,
      { stocks: [stock] },
    );
  });

  it('logs and returns a failure result when the stock update fails', async () => {
    const requestError = new Error('Marketplace API unavailable');
    const logError = vi.spyOn(Logger, 'error').mockImplementation(() => {});
    marketplaceApi.put.mockReturnValue(throwError(() => requestError));

    try {
      await expect(
        app
          .get(MarketplaceService)
          .updateWarehouseStock(789, { chrtId: 12345, amount: 4 }),
      ).resolves.toEqual({ is_success: false });
      expect(logError).toHaveBeenCalled();
    } finally {
      logError.mockRestore();
    }
  });
});
