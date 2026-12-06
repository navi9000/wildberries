import { HttpService } from '@nestjs/axios';
import { BadRequestException, Inject, Injectable } from '@nestjs/common';
import { firstValueFrom } from 'rxjs';
import { CONTENT_API } from '../http-clients/http-clients.module.js';

const CARDS_LIST_ENDPOINT = '/content/v2/get/cards/list';
const DEFAULT_CURSOR_LIMIT = 100;
const MAX_CURSOR_LIMIT = 100;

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

  async getListings(cursor?: ListingsCursor): Promise<Record<string, number>> {
    const requestCursor =
      cursor === undefined ? { limit: DEFAULT_CURSOR_LIMIT } : cursor;
    if (!isListingsCursor(requestCursor)) {
      throw new BadRequestException('Invalid cards list cursor');
    }

    const { data } = await firstValueFrom(
      this.contentApi.post<CardsListResponse>(CARDS_LIST_ENDPOINT, {
        settings: {
          cursor: requestCursor,
          filter: { withPhoto: -1 },
          sort: { ascending: true },
        },
      }),
    );

    const listings: Record<string, number> = {};
    for (const card of data.cards) {
      for (const size of card.sizes) {
        for (const sku of size.skus) {
          listings[sku] = size.chrtID;
        }
      }
    }

    return listings;
  }
}
