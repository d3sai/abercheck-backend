import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseIntPipe,
  Post,
  Query,
  Sse,
  UseFilters,
  UseGuards,
  type MessageEvent,
} from '@nestjs/common';
import type { Observable } from 'rxjs';
import { type Manager, ManagerRole } from '../../generated/prisma/client';
import { CurrentManager, Roles } from '../auth/auth.decorators';
import { SessionGuard } from '../auth/session.guard';
import { initiatorOf } from '../cabinet/cabinet-access';
import { type Page, type PaymentView, toPaymentView } from '../cabinet/cabinet.views';
import { DomainErrorFilter } from '../cabinet/controllers/domain-error.filter';
import { paging, PeriodQueryDto } from '../cabinet/dto/cabinet-query.dto';
import { periodRange } from '../cabinet/period';
import { PaymentsService } from '../payments/payments.service';
import { DismissPaymentsDto, ProblemDto } from './dto/finance-body.dto';
import { FinanceStream } from './finance-stream';
import { AttentionQueryDto, PaymentsSearchQueryDto } from './dto/finance-query.dto';
import {
  type ActionResult,
  type FinanceAttention,
  FinanceCenterService,
  type FinanceSummary,
} from './finance-center.service';

@Controller('cabinet/finance')
@UseGuards(SessionGuard)
@Roles(ManagerRole.ADMIN)
@UseFilters(DomainErrorFilter)
export class FinanceCenterController {
  constructor(
    private readonly center: FinanceCenterService,
    private readonly payments: PaymentsService,
    private readonly live: FinanceStream,
  ) {}

  @Sse('stream')
  stream(): Observable<MessageEvent> {
    return this.live.stream();
  }

  @Get('summary')
  summary(@Query() query: PeriodQueryDto): Promise<FinanceSummary> {
    return this.center.summary(periodRange(query.from, query.to));
  }

  @Get('attention')
  attention(@Query() query: AttentionQueryDto): Promise<FinanceAttention> {
    return this.center.attention(new Date(), query.older);
  }

  @Post('orders/:id/verify')
  @HttpCode(HttpStatus.OK)
  verify(
    @CurrentManager() me: Manager,
    @Param('id', ParseIntPipe) id: number,
  ): Promise<ActionResult> {
    return this.center.verify(id, initiatorOf(me));
  }

  @Post('orders/:id/unverify')
  @HttpCode(HttpStatus.OK)
  unverify(@Param('id', ParseIntPipe) id: number): Promise<ActionResult> {
    return this.center.unverify(id);
  }

  @Post('orders/:id/problem')
  @HttpCode(HttpStatus.OK)
  problem(
    @CurrentManager() me: Manager,
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: ProblemDto,
  ): Promise<ActionResult> {
    return this.center.problem(id, dto.codes, initiatorOf(me));
  }

  @Post('payments/dismiss')
  @HttpCode(HttpStatus.OK)
  async dismiss(
    @CurrentManager() me: Manager,
    @Body() dto: DismissPaymentsDto,
  ): Promise<{ dismissed: number }> {
    return { dismissed: await this.center.dismiss(dto.ids, dto.reason, initiatorOf(me)) };
  }

  @Post('payments/:id/review')
  @HttpCode(HttpStatus.OK)
  async review(
    @CurrentManager() me: Manager,
    @Param('id', ParseIntPipe) id: number,
  ): Promise<{ ok: true }> {
    await this.center.markReviewed(id, initiatorOf(me));
    return { ok: true };
  }

  @Get('payments')
  async search(@Query() query: PaymentsSearchQueryDto): Promise<Page<PaymentView>> {
    const range = query.from && query.to ? periodRange(query.from, query.to) : undefined;
    const { payments, total } = await this.payments.findPage({
      text: query.search,
      from: range?.start,
      to: range?.end,
      unmatchedOnly: false,
      ...paging(query),
    });
    return {
      items: payments.map(toPaymentView),
      total,
      page: query.page,
      pageSize: query.pageSize,
    };
  }
}
