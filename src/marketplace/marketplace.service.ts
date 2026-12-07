import { HttpService } from '@nestjs/axios';
import { Inject, Injectable, Logger } from '@nestjs/common';
import type { RedisClientType } from 'redis';
import { firstValueFrom } from 'rxjs';
import type { StocksDiff } from '../content/content.service.js';
import { LISTINGS_REDIS } from '../content/listings-cache.constants.js';
import { MARKETPLACE_API } from '../http-clients/http-clients.module.js';
import { requestWithLogging } from '../http-clients/request-with-logging.js';
import {
  STOCK_UPDATE_STATUS_KEY,
  WAREHOUSE_IDS_KEY,
} from './marketplace.constants.js';

const WAREHOUSES_ENDPOINT = '/api/v3/warehouses';
const STOCKS_ENDPOINT = '/api/v3/stocks';
const INVENTORY_REQUEST_INTERVAL_MS = 200;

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
  private lastInventoryRequestAt: number | undefined;
  private inventoryRequestQueue: Promise<void> = Promise.resolve();

  constructor(
    @Inject(MARKETPLACE_API) private readonly marketplaceApi: HttpService,
    @Inject(LISTINGS_REDIS)
    private readonly listingsRedis: Pick<RedisClientType, 'sMembers' | 'set'>,
  ) {}

  async getWarehouses(): Promise<number[]> {
    const { data } = await requestWithLogging({
      method: 'GET',
      url: WAREHOUSES_ENDPOINT,
      context: MarketplaceService.name,
      request: () =>
        firstValueFrom(
          this.marketplaceApi.get<Warehouse[]>(WAREHOUSES_ENDPOINT),
        ),
    });
    return data.map(({ id }) => id);
  }

  async getStocks(
    warehouseId: number,
    chrtIds: number[],
  ): Promise<WarehouseStock[] | null> {
    try {
      const url = `${STOCKS_ENDPOINT}/${warehouseId}`;
      const body = { chrtIds };
      const { data } = await this.withInventoryRateLimit(() =>
        requestWithLogging({
          method: 'POST',
          url,
          context: MarketplaceService.name,
          request: () =>
            firstValueFrom(
              this.marketplaceApi.post<WarehouseStocksResponse>(url, body),
            ),
        }),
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
      const url = `${STOCKS_ENDPOINT}/${warehouseId}`;
      const body = { stocks: [stock] };
      await this.withInventoryRateLimit(() =>
        requestWithLogging({
          method: 'PUT',
          url,
          context: MarketplaceService.name,
          request: () => firstValueFrom(this.marketplaceApi.put(url, body)),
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

  async updateStocks(diff: StocksDiff['diff']): Promise<StocksDiff['diff']> {
    const lastRunAt = new Date().toISOString();
    const warehouseIds = (
      await this.listingsRedis.sMembers(WAREHOUSE_IDS_KEY)
    ).map(Number);
    const chrtIds = [...new Set(diff.map(({ chrtId }) => chrtId))];
    const stocksByWarehouse = new Map<number, Map<number, number>>();
    const errors: string[] = [];

    for (const warehouseId of warehouseIds) {
      const stocks = await this.getStocks(warehouseId, chrtIds);
      if (stocks === null) {
        errors.push(`Failed to fetch stocks for warehouse ${warehouseId}`);
        continue;
      }

      stocksByWarehouse.set(
        warehouseId,
        new Map(stocks.map(({ chrtId, amount }) => [chrtId, amount])),
      );
    }

    let updatedPositions = 0;
    const remainingDiff: StocksDiff['diff'] = [];

    for (const position of diff) {
      const direction = Math.sign(position.amountDiff);
      let remainingAmount = Math.abs(position.amountDiff);
      const availableWarehouses = [...stocksByWarehouse.entries()];

      while (remainingAmount > 0 && availableWarehouses.length > 0) {
        const warehouseIndex = Math.floor(
          Math.random() * availableWarehouses.length,
        );
        const warehouse = availableWarehouses.splice(warehouseIndex, 1)[0];
        if (warehouse === undefined) {
          break;
        }

        const [warehouseId, warehouseStocks] = warehouse;
        const currentAmount = warehouseStocks.get(position.chrtId) ?? 0;
        const amountToChange =
          direction > 0
            ? remainingAmount
            : Math.min(remainingAmount, Math.max(currentAmount, 0));

        if (amountToChange === 0) {
          continue;
        }

        const targetAmount = currentAmount + direction * amountToChange;
        const result = await this.updateWarehouseStock(warehouseId, {
          chrtId: position.chrtId,
          amount: targetAmount,
        });

        if (!result.is_success) {
          errors.push(
            `Failed to update chrtId ${position.chrtId} in warehouse ${warehouseId}`,
          );
          continue;
        }

        warehouseStocks.set(position.chrtId, targetAmount);
        remainingAmount -= amountToChange;
      }

      if (remainingAmount === 0) {
        updatedPositions += 1;
      } else {
        remainingDiff.push({
          ...position,
          amountDiff: direction * remainingAmount,
        });
      }
    }

    await this.listingsRedis.set(
      STOCK_UPDATE_STATUS_KEY,
      JSON.stringify({ lastRunAt, updatedPositions, errors }),
    );

    return remainingDiff;
  }

  private withInventoryRateLimit<T>(request: () => Promise<T>): Promise<T> {
    const queuedRequest = this.inventoryRequestQueue.then(async () => {
      const elapsed =
        this.lastInventoryRequestAt === undefined
          ? INVENTORY_REQUEST_INTERVAL_MS
          : Date.now() - this.lastInventoryRequestAt;
      const waitMs = INVENTORY_REQUEST_INTERVAL_MS - elapsed;
      if (waitMs > 0) {
        await new Promise<void>((resolve) => setTimeout(resolve, waitMs));
      }

      this.lastInventoryRequestAt = Date.now();
      return request();
    });

    this.inventoryRequestQueue = queuedRequest.then(
      () => undefined,
      () => undefined,
    );
    return queuedRequest;
  }
}
