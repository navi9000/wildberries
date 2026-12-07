import { HttpService } from '@nestjs/axios';
import { Inject, Injectable, Logger } from '@nestjs/common';
import { firstValueFrom } from 'rxjs';
import { MARKETPLACE_API } from '../http-clients/http-clients.module.js';

const WAREHOUSES_ENDPOINT = '/api/v3/warehouses';
const STOCKS_ENDPOINT = '/api/v3/stocks';

interface Warehouse {
  id: number;
}

interface WarehouseStock {
  chrtId: number;
  amount: number;
}

interface WarehouseStocksResponse {
  stocks: WarehouseStock[];
}

@Injectable()
export class MarketplaceService {
  constructor(
    @Inject(MARKETPLACE_API) private readonly marketplaceApi: HttpService,
  ) {}

  async getWarehouses(): Promise<number[]> {
    const { data } = await firstValueFrom(
      this.marketplaceApi.get<Warehouse[]>(WAREHOUSES_ENDPOINT),
    );
    return data.map(({ id }) => id);
  }

  async getStocks(
    warehouseId: number,
    chrtIds: number[],
  ): Promise<WarehouseStock[] | null> {
    try {
      const { data } = await firstValueFrom(
        this.marketplaceApi.post<WarehouseStocksResponse>(
          `${STOCKS_ENDPOINT}/${warehouseId}`,
          { chrtIds },
        ),
      );
      return data.stocks;
    } catch (error) {
      if (error instanceof Error) {
        Logger.error(
          `Failed to fetch stocks for warehouse ${warehouseId}: ${error.message}`,
          error.stack,
        );
      } else {
        Logger.error(
          `Failed to fetch stocks for warehouse ${warehouseId}: ${String(error)}`,
        );
      }

      return null;
    }
  }

  async updateWarehouseStock(
    warehouseId: number,
    stock: WarehouseStock,
  ): Promise<{ is_success: boolean }> {
    try {
      await firstValueFrom(
        this.marketplaceApi.put(`${STOCKS_ENDPOINT}/${warehouseId}`, {
          stocks: [stock],
        }),
      );
      return { is_success: true };
    } catch (error) {
      if (error instanceof Error) {
        Logger.error(
          `Failed to update stock for warehouse ${warehouseId}: ${error.message}`,
          error.stack,
        );
      } else {
        Logger.error(
          `Failed to update stock for warehouse ${warehouseId}: ${String(error)}`,
        );
      }

      return { is_success: false };
    }
  }
}
