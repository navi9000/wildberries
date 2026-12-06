import { Test, type TestingModule } from '@nestjs/testing';
import { of } from 'rxjs';
import { CONTENT_API } from '../http-clients/http-clients.module.js';
import { ContentService } from './content.service.js';

describe('ContentService', () => {
  let app: TestingModule;
  const contentClient = {
    post: vi.fn(),
  };

  beforeEach(async () => {
    contentClient.post.mockReset();
    contentClient.post.mockReturnValue(
      of({
        data: {
          cards: [
            {
              sizes: [
                { chrtID: 101, skus: ['barcode-1', 'barcode-2'] },
                { chrtID: 202, skus: ['barcode-3'] },
              ],
            },
          ],
          cursor: {
            total: 1,
            updatedAt: '2026-01-01T00:00:00Z',
            nmID: 42,
          },
        },
      }),
    );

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

  it('fetches one page and maps every SKU to its size chrtID', async () => {
    const service = app.get(ContentService);

    await expect(service.getBarcodeToChrtIdMap()).resolves.toEqual(
      new Map([
        ['barcode-1', 101],
        ['barcode-2', 101],
        ['barcode-3', 202],
      ]),
    );

    expect(contentClient.post).toHaveBeenCalledOnce();
    expect(contentClient.post).toHaveBeenCalledWith(
      '/content/v2/get/cards/list',
      expect.objectContaining({
        settings: expect.objectContaining({
          cursor: expect.objectContaining({ limit: 100 }),
        }),
      }),
    );
  });
});
