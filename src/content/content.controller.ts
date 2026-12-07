import { Controller, Get } from '@nestjs/common';

@Controller('content')
export class ContentController {
  @Get('listings')
  getListingsStatus(): { status: 'done' } {
    return { status: 'done' };
  }
}
