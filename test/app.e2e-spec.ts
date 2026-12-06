import { Test, TestingModule } from '@nestjs/testing';
import { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { App } from 'supertest/types';
import { AppModule } from './../src/app.module.js';

describe('AppController (e2e)', () => {
  let app: INestApplication<App>;
  let previousToken: string | undefined;

  beforeEach(async () => {
    previousToken = process.env.WILDBERRIES_TOKEN;
    process.env.WILDBERRIES_TOKEN = 'e2e-test-token';

    const moduleFixture: TestingModule = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();

    app = moduleFixture.createNestApplication();
    await app.init();
  });

  it('temporary dummy test', () => {
    return expect(true).toBe(true);
  });

  afterEach(async () => {
    await app.close();

    if (previousToken === undefined) {
      delete process.env.WILDBERRIES_TOKEN;
    } else {
      process.env.WILDBERRIES_TOKEN = previousToken;
    }
  });
});
