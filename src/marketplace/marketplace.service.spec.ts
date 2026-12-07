import { ConfigModule } from '@nestjs/config';
import { Test, type TestingModule } from '@nestjs/testing';
import { of } from 'rxjs';
import { MARKETPLACE_API } from '../http-clients/http-clients.module.js';
import { MarketplaceModule } from './marketplace.module.js';
import { MarketplaceService } from './marketplace.service.js';

describe('MarketplaceService', () => {
  let app: TestingModule;
  const marketplaceApi = {
    get: vi.fn(),
  };

  beforeEach(async () => {
    marketplaceApi.get.mockReset();
    marketplaceApi.get.mockReturnValue(
      of({
        data: [
          { id: 123, name: 'First warehouse' },
          { id: 456, name: 'Second warehouse' },
        ],
      }),
    );

    app = await Test.createTestingModule({
      imports: [
        ConfigModule.forRoot({ isGlobal: true, ignoreEnvFile: true }),
        MarketplaceModule,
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
});
