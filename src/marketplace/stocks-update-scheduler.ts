import {
  Injectable,
  Logger,
  type OnApplicationBootstrap,
  type OnApplicationShutdown,
} from '@nestjs/common';
import { ContentService } from '../content/content.service.js';
import { MarketplaceService } from './marketplace.service.js';

const STOCK_UPDATE_INTERVAL_MS = 60_000;
const INITIAL_RETRY_DELAY_MS = 3_000;
const MAX_RETRY_DELAY_MS = 3_600_000;

@Injectable()
export class StocksUpdateScheduler
  implements OnApplicationBootstrap, OnApplicationShutdown
{
  private interval: ReturnType<typeof setInterval> | undefined;
  private isRunning = false;

  constructor(
    private readonly contentService: ContentService,
    private readonly marketplaceService: MarketplaceService,
  ) {}

  onApplicationBootstrap(): void {
    this.interval = setInterval(() => {
      void this.runScheduledUpdate();
    }, STOCK_UPDATE_INTERVAL_MS);
  }

  onApplicationShutdown(): void {
    if (this.interval !== undefined) {
      clearInterval(this.interval);
    }
  }

  private async runScheduledUpdate(): Promise<void> {
    if (this.isRunning) {
      return;
    }

    this.isRunning = true;
    try {
      const { diff, toAdd, toRemove } =
        await this.contentService.getStocksDiff();
      await this.contentService.updateStocksInRedis(toAdd, toRemove);
      console.log({ diff, toAdd, toRemove });

      if (diff.length === 0) {
        return;
      }

      let remainingDiff = await this.marketplaceService.updateStocks(diff);
      let retryDelayMs = INITIAL_RETRY_DELAY_MS;

      while (remainingDiff.length > 0) {
        await new Promise<void>((resolve) => setTimeout(resolve, retryDelayMs));
        remainingDiff =
          await this.marketplaceService.updateStocks(remainingDiff);
        retryDelayMs = Math.min(retryDelayMs * 2, MAX_RETRY_DELAY_MS);
      }
    } catch (error) {
      if (error instanceof Error) {
        Logger.error(
          `Scheduled stock update failed: ${error.message}`,
          error.stack,
        );
      } else {
        Logger.error(`Scheduled stock update failed: ${String(error)}`);
      }
    } finally {
      this.isRunning = false;
    }
  }
}
