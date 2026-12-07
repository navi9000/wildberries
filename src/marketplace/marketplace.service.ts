import { HttpService } from '@nestjs/axios';
import { Inject, Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { isAxiosError } from 'axios';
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
const SANDBOX_REQUEST_INTERVAL_MS = 1_100;
const MAX_STOCK_CHRT_IDS_PER_REQUEST = 1_000;
const INVENTORY_REQUEST_INTERVAL_MS = 200;
const INVENTORY_REQUEST_BURST = 20;
const INVENTORY_REQUEST_LIMIT_PER_MINUTE = 300;
const INVENTORY_REQUEST_WINDOW_MS = 60_000;

interface InventoryRequestRecord {
  timestamp: number;
  weight: number;
}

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
  private readonly sandboxMode: boolean;
  private lastSandboxRequestAt: number | undefined;
  private sandboxRequestQueue: Promise<void> = Promise.resolve();
  private lastInventoryRequestAt: number | undefined;
  private inventoryRequestQueue: Promise<void> = Promise.resolve();
  private inventoryRequestTokens = INVENTORY_REQUEST_BURST;
  private lastInventoryTokenRefillAt: number | undefined;
  private inventoryRequestHistory: InventoryRequestRecord[] = [];
  private inventoryRetryAfterUntil = 0;

  constructor(
    @Inject(MARKETPLACE_API) private readonly marketplaceApi: HttpService,
    @Inject(LISTINGS_REDIS)
    private readonly listingsRedis: Pick<RedisClientType, 'sMembers' | 'set'>,
    configService: ConfigService,
  ) {
    this.sandboxMode =
      configService.get<string>('WILDBERRIES_SANDBOX') === 'true';
  }

  async getWarehouses(): Promise<number[]> {
    const { data } = await this.withSandboxRateLimit(() =>
      requestWithLogging({
        method: 'GET',
        url: WAREHOUSES_ENDPOINT,
        context: MarketplaceService.name,
        request: () =>
          firstValueFrom(
            this.marketplaceApi.get<Warehouse[]>(WAREHOUSES_ENDPOINT),
          ),
      }),
    );
    return data.map(({ id }) => id);
  }

  async getStocks(
    warehouseId: number,
    chrtIds: number[],
  ): Promise<WarehouseStock[] | null> {
    try {
      const url = `${STOCKS_ENDPOINT}/${warehouseId}`;
      const stocks: WarehouseStock[] = [];
      for (
        let offset = 0;
        offset < chrtIds.length;
        offset += MAX_STOCK_CHRT_IDS_PER_REQUEST
      ) {
        const body = {
          chrtIds: chrtIds.slice(
            offset,
            offset + MAX_STOCK_CHRT_IDS_PER_REQUEST,
          ),
        };
        const { data } = await this.withInventoryRateLimit(() =>
          this.withSandboxRateLimit(() =>
            requestWithLogging({
              method: 'POST',
              url,
              context: MarketplaceService.name,
              request: () =>
                firstValueFrom(
                  this.marketplaceApi.post<WarehouseStocksResponse>(url, body),
                ),
            }),
          ),
        );
        stocks.push(...data.stocks);
      }

      return stocks;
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
        this.withSandboxRateLimit(() =>
          requestWithLogging({
            method: 'PUT',
            url,
            context: MarketplaceService.name,
            request: () => firstValueFrom(this.marketplaceApi.put(url, body)),
          }),
        ),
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
      await this.waitForInventoryRateLimit();

      const requestRecord = { timestamp: Date.now(), weight: 1 };
      this.lastInventoryRequestAt = requestRecord.timestamp;
      this.inventoryRequestTokens -= 1;
      this.inventoryRequestHistory.push(requestRecord);

      try {
        return await request();
      } catch (error) {
        const response = isAxiosError(error) ? error.response : undefined;
        const status = response?.status;
        if (status !== undefined && status >= 400 && status < 500) {
          const responseAt = Date.now();
          this.refillInventoryRequestTokens(responseAt);
          this.inventoryRequestTokens -= 9;
          requestRecord.weight += 9;
          if (status === 429 && response !== undefined) {
            const headers = response.headers;
            const retryAfter =
              'get' in headers && typeof headers.get === 'function'
                ? headers.get('retry-after')
                : (headers['retry-after'] ?? headers['Retry-After']);
            const retryAfterDelay = this.getRetryAfterDelay(
              retryAfter,
              responseAt,
            );
            if (retryAfterDelay !== undefined) {
              this.inventoryRetryAfterUntil = Math.max(
                this.inventoryRetryAfterUntil,
                responseAt + retryAfterDelay,
              );
            }
          }
        }
        throw error;
      }
    });

    this.inventoryRequestQueue = queuedRequest.then(
      () => undefined,
      () => undefined,
    );
    return queuedRequest;
  }

  private withSandboxRateLimit<T>(request: () => Promise<T>): Promise<T> {
    if (!this.sandboxMode) {
      return request();
    }

    const queuedRequest = this.sandboxRequestQueue.then(async () => {
      const elapsed =
        this.lastSandboxRequestAt === undefined
          ? SANDBOX_REQUEST_INTERVAL_MS
          : Date.now() - this.lastSandboxRequestAt;
      const waitMs = Math.max(0, SANDBOX_REQUEST_INTERVAL_MS - elapsed);

      if (waitMs > 0) {
        await new Promise<void>((resolve) =>
          setTimeout(resolve, Math.ceil(waitMs)),
        );
      }

      this.lastSandboxRequestAt = Date.now();
      return request();
    });

    this.sandboxRequestQueue = queuedRequest.then(
      () => undefined,
      () => undefined,
    );
    return queuedRequest;
  }

  private async waitForInventoryRateLimit(): Promise<void> {
    while (true) {
      const now = Date.now();
      this.refillInventoryRequestTokens(now);
      this.inventoryRequestHistory = this.inventoryRequestHistory.filter(
        ({ timestamp }) => timestamp > now - INVENTORY_REQUEST_WINDOW_MS,
      );

      const intervalWait =
        this.lastInventoryRequestAt === undefined
          ? 0
          : Math.max(
              0,
              INVENTORY_REQUEST_INTERVAL_MS -
                (now - this.lastInventoryRequestAt),
            );
      const tokenWait =
        this.inventoryRequestTokens >= 1
          ? 0
          : (1 - this.inventoryRequestTokens) * INVENTORY_REQUEST_INTERVAL_MS;
      const usedRequests = this.inventoryRequestHistory.reduce(
        (total, { weight }) => total + weight,
        0,
      );
      const quotaWait = this.getInventoryQuotaWait(now, usedRequests);
      const retryAfterWait = Math.max(0, this.inventoryRetryAfterUntil - now);
      const waitMs = Math.max(
        intervalWait,
        tokenWait,
        quotaWait,
        retryAfterWait,
      );

      if (waitMs <= 0) {
        return;
      }

      await new Promise<void>((resolve) =>
        setTimeout(resolve, Math.ceil(waitMs)),
      );
    }
  }

  private refillInventoryRequestTokens(now: number): void {
    if (this.lastInventoryTokenRefillAt === undefined) {
      this.lastInventoryTokenRefillAt = now;
      return;
    }

    const elapsed = now - this.lastInventoryTokenRefillAt;
    if (elapsed > 0) {
      this.inventoryRequestTokens = Math.min(
        INVENTORY_REQUEST_BURST,
        this.inventoryRequestTokens + elapsed / INVENTORY_REQUEST_INTERVAL_MS,
      );
      this.lastInventoryTokenRefillAt = now;
    }
  }

  private getInventoryQuotaWait(now: number, usedRequests: number): number {
    if (usedRequests < INVENTORY_REQUEST_LIMIT_PER_MINUTE) {
      return 0;
    }

    let remainingRequests = usedRequests;
    for (const request of this.inventoryRequestHistory) {
      remainingRequests -= request.weight;
      if (remainingRequests < INVENTORY_REQUEST_LIMIT_PER_MINUTE) {
        return Math.max(
          0,
          request.timestamp + INVENTORY_REQUEST_WINDOW_MS - now,
        );
      }
    }

    return 0;
  }

  private getRetryAfterDelay(
    retryAfter: unknown,
    now: number,
  ): number | undefined {
    if (typeof retryAfter !== 'string' && typeof retryAfter !== 'number') {
      return undefined;
    }

    const value = String(retryAfter).trim();
    if (/^\d+$/.test(value)) {
      return Number(value) * 1_000;
    }

    const retryAt = Date.parse(value);
    return Number.isNaN(retryAt) ? undefined : Math.max(0, retryAt - now);
  }
}
