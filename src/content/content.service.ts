import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { HttpService } from '@nestjs/axios';
import { BadRequestException, Inject, Injectable } from '@nestjs/common';
import { firstValueFrom } from 'rxjs';
import { CONTENT_API } from '../http-clients/http-clients.module.js';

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
  inStock: number;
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

@Injectable()
export class ContentService {
  constructor(@Inject(CONTENT_API) private readonly contentApi: HttpService) {}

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
    if (header?.trim() !== 'баркод;остаток') {
      throw new Error('Invalid stock CSV header');
    }

    return rows.flatMap((row, index) => {
      if (row.trim() === '') {
        return [];
      }

      const columns = row.split(';');
      if (columns.length !== 2) {
        throw new Error(`Invalid stock CSV row ${index + 2}`);
      }

      const [skus, stock] = columns.map((column) => column.trim());
      const parsedStock = Number(stock);
      const inStock = Number.isFinite(parsedStock) ? parsedStock : 0;
      if (!skus) {
        throw new Error(`Invalid stock CSV row ${index + 2}`);
      }

      return [{ skus, inStock }];
    });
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
    return firstValueFrom(
      this.contentApi.post<CardsListResponse>(CARDS_LIST_ENDPOINT, {
        settings: {
          cursor,
          filter: { withPhoto: -1 },
          sort: { ascending: true },
        },
      }),
    );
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
