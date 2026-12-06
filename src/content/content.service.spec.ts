import { BadRequestException } from '@nestjs/common';
import { Test, type TestingModule } from '@nestjs/testing';
import { of } from 'rxjs';
import { CONTENT_API } from '../http-clients/http-clients.module.js';
import { ContentService } from './content.service.js';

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

  beforeEach(async () => {
    contentClient.post.mockReset();
    contentClient.post.mockReturnValue(of(cardsResponse));

    app = await Test.createTestingModule({
      providers: [
        ContentService,
        { provide: CONTENT_API, useValue: contentClient },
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
