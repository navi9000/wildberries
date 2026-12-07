import { Inject, Injectable } from '@nestjs/common';
import type { RedisClientType } from 'redis';
import { LISTINGS_REDIS } from '../content/listings-cache.constants.js';
import { STOCK_UPDATE_STATUS_KEY } from '../marketplace/marketplace.constants.js';

interface StockUpdateStatus {
  lastRunAt?: string;
  updatedPositions?: number;
  errors?: unknown;
}

@Injectable()
export class UpdateStatusService {
  constructor(
    @Inject(LISTINGS_REDIS)
    private readonly redis: Pick<RedisClientType, 'get'>,
  ) {}

  async renderPage(): Promise<string> {
    const serializedStatus = await this.redis.get(STOCK_UPDATE_STATUS_KEY);
    const status =
      serializedStatus === null
        ? undefined
        : (JSON.parse(serializedStatus) as StockUpdateStatus);
    const lastRunAt = this.escapeHtml(status?.lastRunAt ?? '-');
    const updatedPositions = this.escapeHtml(status?.updatedPositions ?? '-');
    const errors = Array.isArray(status?.errors)
      ? status.errors.filter(
          (error): error is string => typeof error === 'string',
        )
      : [];
    const failedItemsMarkup =
      serializedStatus === null
        ? '<p>-</p>'
        : errors.length === 0
          ? '<p>Нет неудачных элементов</p>'
          : `<ul>${errors
              .map((error) => `<li>${this.escapeHtml(error)}</li>`)
              .join('')}</ul>`;

    return `<!doctype html>
<html lang="ru">
  <head>
    <meta charset="utf-8">
    <meta name="viewport" content="width=device-width, initial-scale=1">
    <title>Статус обновления остатков</title>
  </head>
  <body>
    <main>
      <h1>Статус обновления остатков</h1>
      <button type="button" onclick="window.location.reload()">Обновить</button>
      <p>Последнее обновление: ${lastRunAt}</p>
      <p>Успешных обновлений: ${updatedPositions}</p>
      <p>Список неудачных элементов:</p>
      ${failedItemsMarkup}
    </main>
  </body>
</html>`;
  }

  private escapeHtml(value: string | number): string {
    return String(value).replace(/[&<>"']/g, (character) => {
      switch (character) {
        case '&':
          return '&amp;';
        case '<':
          return '&lt;';
        case '>':
          return '&gt;';
        case '"':
          return '&quot;';
        case "'":
          return '&#39;';
        default:
          return character;
      }
    });
  }
}
