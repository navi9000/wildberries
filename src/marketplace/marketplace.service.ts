import { HttpService } from '@nestjs/axios';
import { Inject, Injectable } from '@nestjs/common';
import { firstValueFrom } from 'rxjs';
import { MARKETPLACE_API } from '../http-clients/http-clients.module.js';

const WAREHOUSES_ENDPOINT = '/api/v3/warehouses';

interface Warehouse {
  id: number;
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
}
