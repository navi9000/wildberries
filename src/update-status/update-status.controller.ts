import { Controller, Get, Header } from '@nestjs/common';
import { UpdateStatusService } from './update-status.service.js';

@Controller()
export class UpdateStatusController {
  constructor(private readonly updateStatusService: UpdateStatusService) {}

  @Get()
  @Header('Content-Type', 'text/html; charset=utf-8')
  getStatusPage(): Promise<string> {
    return this.updateStatusService.renderPage();
  }
}
