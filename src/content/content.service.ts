import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { HttpService } from '@nestjs/axios';
import {
  BadRequestException,
  Inject,
  Injectable,
  Logger,
} from '@nestjs/common';
import type { RedisClientType } from 'redis';
import { firstValueFrom } from 'rxjs';
import { CONTENT_API } from '../http-clients/http-clients.module.js';
import { requestWithLogging } from '../http-clients/request-with-logging.js';
import { LISTINGS_CACHE_KEY } from './listings-cache.constants.js';
import { WAREHOUSES } from '../marketplace/marketplace.constants.js';
import { REDIS_CLIENT } from '../redis/redis.module.js';

const CARDS_LIST_ENDPOINT = '/content/v2/get/cards/list';
const DEFAULT_CURSOR_LIMIT = 100;
const MAX_CURSOR_LIMIT = 100;
const CONTENT_API_REQUEST_INTERVAL_MS = 600;

interface ListingsCursor {
  limit: number;
  updatedAt?: string;
  nmID?: number;
}

interface CardsListResponse {
  cards: Array<{
    sizes: Array<{
      chrtID: number;
      skus: string[];
    }>;
  }>;
  cursor?: {
    total?: number;
    updatedAt?: string;
    nmID?: number;
  };
}

interface StockItem {
  skus: string;
  warehouseId: number;
  inStock: number;
}

interface CachedListing {
  chrtID: number;
  inStock: number;
  warehouseId: number | undefined;
}

export interface StocksDiff {
  diff: Array<{
    chrtId: number;
    amount: number;
    amountDiff: number;
    warehouseId: number;
  }>;
  toAdd: Array<
    Record<string, { chrtID: number; inStock: number; warehouseId: number }>
  >;
  toRemove: string[];
}

function isListingsCursor(cursor: unknown): cursor is ListingsCursor {
  if (typeof cursor !== 'object' || cursor === null || Array.isArray(cursor)) {
    return false;
  }

  const value = cursor as Record<string, unknown>;
  return (
    Number.isInteger(value.limit) &&
    typeof value.limit === 'number' &&
    value.limit >= 1 &&
    value.limit <= MAX_CURSOR_LIMIT &&
    (value.updatedAt === undefined || typeof value.updatedAt === 'string') &&
    (value.nmID === undefined ||
      (typeof value.nmID === 'number' && Number.isInteger(value.nmID)))
  );
}

function parseCachedListing(sku: string, value: string): CachedListing {
  const parsed: unknown = JSON.parse(value);
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    throw new Error(`Invalid cached listing for barcode ${sku}`);
  }

  const listing = parsed as Record<string, unknown>;
  const warehouseId = listing.warehouseId;
  if (
    typeof listing.chrtID !== 'number' ||
    !Number.isInteger(listing.chrtID) ||
    typeof listing.inStock !== 'number' ||
    !Number.isFinite(listing.inStock) ||
    (warehouseId !== undefined &&
      (typeof warehouseId !== 'number' || !Number.isInteger(warehouseId)))
  ) {
    throw new Error(`Invalid cached listing for barcode ${sku}`);
  }

  return { chrtID: listing.chrtID, inStock: listing.inStock, warehouseId };
}

@Injectable()
export class ContentService {
  constructor(
    @Inject(CONTENT_API) private readonly contentApi: HttpService,
    @Inject(REDIS_CLIENT)
    private readonly redis: Pick<RedisClientType, 'hGetAll' | 'multi'>,
  ) {}

  async getStocks(): Promise<StockItem[]> {
    let csv: string;
    try {
      csv = await readFile(resolve(process.cwd(), 'csv', 'stocks.csv'), 'utf8');
    } catch (error) {
      if (
        error instanceof Error &&
        'code' in error &&
        error.code === 'ENOENT'
      ) {
        return [];
      }

      throw error;
    }

    const contents = csv.replace(/^\uFEFF/, '');
    if (contents.trim() === '') {
      return [];
    }

    const [header, ...rows] = contents.split(/\r?\n/);
    if (header?.trim() !== 'баркод;склад;остаток') {
      throw new Error('Invalid stock CSV header');
    }

    return rows.flatMap((row, index) => {
      if (row.trim() === '') {
        return [];
      }

      const columns = row.split(';');
      if (columns.length !== 3) {
        throw new Error(`Invalid stock CSV row ${index + 2}`);
      }

      const [skus, warehouseName, stock] = columns.map((column) =>
        column.trim(),
      );
      const warehouse = WAREHOUSES.find(([, name]) => name === warehouseName);
      if (warehouse === undefined) {
        throw new Error(`Unknown warehouse on stock CSV row ${index + 2}`);
      }

      const parsedStock = Number(stock);
      const inStock = Number.isFinite(parsedStock) ? parsedStock : 0;
      if (!skus) {
        throw new Error(`Invalid stock CSV row ${index + 2}`);
      }

      return [{ skus, warehouseId: warehouse[0], inStock }];
    });
  }

  async getStocksDiff(): Promise<StocksDiff> {
    const stocks = await this.getStocks();
    const cachedStocks = await this.redis.hGetAll(LISTINGS_CACHE_KEY);
    const currentSkus = new Set(stocks.map(({ skus }) => skus));
    const newStocks = stocks.filter(
      ({ skus }) => !Object.prototype.hasOwnProperty.call(cachedStocks, skus),
    );
    const listings = newStocks.length > 0 ? await this.getAllListings() : {};

    const diff: StocksDiff['diff'] = [];
    const toAdd: StocksDiff['toAdd'] = [];
    const toRemove: string[] = [];

    for (const { skus, inStock, warehouseId } of stocks) {
      const cachedValue = cachedStocks[skus];
      if (cachedValue === undefined) {
        const chrtID = listings[skus];
        if (chrtID === undefined) {
          Logger.warn(
            `Skipping stock barcode ${skus}: listing not found`,
            ContentService.name,
          );
          continue;
        }

        diff.push({
          chrtId: chrtID,
          amount: inStock,
          amountDiff: inStock,
          warehouseId,
        });
        toAdd.push({ [skus]: { chrtID, inStock, warehouseId } });
        continue;
      }

      const cached = parseCachedListing(skus, cachedValue);
      if (cached.inStock !== inStock || cached.warehouseId !== warehouseId) {
        if (cached.inStock !== inStock) {
          diff.push({
            chrtId: cached.chrtID,
            amount: inStock,
            amountDiff: inStock - cached.inStock,
            warehouseId,
          });
        }
        toAdd.push({
          [skus]: { chrtID: cached.chrtID, inStock, warehouseId },
        });
      }
    }

    for (const [sku, cachedValue] of Object.entries(cachedStocks)) {
      if (!currentSkus.has(sku)) {
        const cached = parseCachedListing(sku, cachedValue);
        if (cached.warehouseId === undefined) {
          Logger.error(
            `Missing warehouse ID for removed barcode ${sku} in listings cache`,
            undefined,
            ContentService.name,
          );
          continue;
        }
        diff.push({
          chrtId: cached.chrtID,
          amount: 0,
          amountDiff: -cached.inStock,
          warehouseId: cached.warehouseId,
        });
        toRemove.push(sku);
      }
    }

    return { diff, toAdd, toRemove };
  }

  async updateStocksInRedis(
    toAdd: StocksDiff['toAdd'],
    toRemove: StocksDiff['toRemove'],
  ): Promise<void> {
    const listings = Object.fromEntries(
      toAdd.flatMap((entry) =>
        Object.entries(entry).map(([sku, listing]) => [
          sku,
          JSON.stringify(listing),
        ]),
      ),
    );

    if (Object.keys(listings).length === 0 && toRemove.length === 0) {
      return;
    }

    const transaction = this.redis.multi();
    if (Object.keys(listings).length > 0) {
      transaction.hSet(LISTINGS_CACHE_KEY, listings);
    }
    if (toRemove.length > 0) {
      transaction.hDel(LISTINGS_CACHE_KEY, toRemove);
    }
    await transaction.exec();
  }

  async getListings(cursor?: ListingsCursor): Promise<Record<string, number>> {
    const requestCursor =
      cursor === undefined ? { limit: DEFAULT_CURSOR_LIMIT } : cursor;
    if (!isListingsCursor(requestCursor)) {
      throw new BadRequestException('Invalid cards list cursor');
    }

    const { data } = await this.fetchCards(requestCursor);
    return this.mapListings(data.cards);
  }

  async getAllListings(): Promise<Record<string, number>> {
    const listings: Record<string, number> = {};
    let cursor: ListingsCursor = { limit: DEFAULT_CURSOR_LIMIT };

    while (true) {
      const { data } = await this.fetchCards(cursor);
      Object.assign(listings, this.mapListings(data.cards));

      const total = data.cursor?.total ?? data.cards.length;
      if (total < cursor.limit) {
        return listings;
      }

      if (
        data.cursor?.updatedAt === undefined ||
        data.cursor.nmID === undefined
      ) {
        throw new Error(
          'Content API did not return a cursor for a full listings page',
        );
      }

      cursor = {
        limit: cursor.limit,
        updatedAt: data.cursor.updatedAt,
        nmID: data.cursor.nmID,
      };

      await new Promise<void>((resolve) =>
        setTimeout(resolve, CONTENT_API_REQUEST_INTERVAL_MS),
      );
    }
  }

  private async fetchCards(cursor: ListingsCursor) {
    const body = {
      settings: {
        cursor,
        filter: { withPhoto: -1 },
        sort: { ascending: true },
      },
    };

    return requestWithLogging({
      method: 'POST',
      url: CARDS_LIST_ENDPOINT,
      context: ContentService.name,
      request: () =>
        firstValueFrom(
          this.contentApi.post<CardsListResponse>(CARDS_LIST_ENDPOINT, body),
        ),
    });
  }

  private mapListings(
    cards: CardsListResponse['cards'],
  ): Record<string, number> {
    const listings: Record<string, number> = {};
    for (const card of cards) {
      for (const size of card.sizes) {
        for (const sku of size.skus) {
          listings[sku] = size.chrtID;
        }
      }
    }

    return listings;
  }
}
