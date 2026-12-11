import { Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { TelegrafModule } from 'nestjs-telegraf';
import type { EnvironmentVariables } from '../../common/config/env.validation';
import { AdminOrdersModule } from '../admin-orders/admin-orders.module';
import { AttachmentsModule } from '../attachments/attachments.module';
import { ManagersModule } from '../managers/managers.module';
import { OrdersModule } from '../orders/orders.module';
import { PaymentsModule } from '../payments/payments.module';
import { RefundsModule } from '../refunds/refunds.module';
import { RequisitesModule } from '../requisites/requisites.module';
import { ReportsModule } from '../reports/reports.module';
import { FinanceSyncModule } from '../finance-sync/finance-sync.module';
import { MiniappModule } from '../miniapp/miniapp.module';
import { AccessNotifier } from './access/access-notifier';
import { AdminFlowService } from './admin/admin-flow.service';
import { AdminUpdate } from './admin/admin.update';
import { BotLauncher } from './core/bot-launcher';
import { BotUpdate } from './core/bot.update';
import { DailyReportJob } from './reports/daily-report.job';
import { OrderVerificationService } from './verification/order-verification.service';
import { ProblemFixService } from './verification/problem-fix.service';
import { OrderNotifier } from './notifications/order-notifier';
import { PaymentNotifier } from './notifications/payment-notifier';
import { CashDraftService, CashDraftStore } from './order-draft/cash-draft.service';
import { DraftAttachmentNotifier } from './order-draft/draft-attachment-notifier';
import { ForeignDraftService, ForeignDraftStore } from './order-draft/foreign-draft.service';
import { KitDraftService, KitDraftStore } from './order-draft/kit-draft.service';
import {
  MinusClosingDraftService,
  MinusDraftStore,
} from './order-draft/minus-closing-draft.service';
import { OrderCreationFlowService } from './order-draft/order-creation-flow.service';
import { OrderDraftService } from './order-draft/order-draft.service';
import { PartOfferStore } from './order-draft/part-offer.store';
import { PendingFilesStore } from './order-draft/pending-files.store';
import { RequisitesDraftService } from './order-draft/requisites-draft.service';
import { RequisitesDraftStore } from './order-draft/requisites-draft.store';
import { OrderDeleteService } from './orders-list/order-delete.service';
import { OrderListService } from './orders-list/order-list.service';
import { GuideService } from './guides/guide.service';
import { TelegramSender } from './core/telegram-sender';

@Module({
  imports: [
    TelegrafModule.forRootAsync({
      inject: [ConfigService],
      useFactory: (config: ConfigService<EnvironmentVariables, true>) => ({
        token: config.get('TELEGRAM_BOT_TOKEN', { infer: true }),
        include: [TelegramModule, FinanceSyncModule, MiniappModule],
        launchOptions: false,
      }),
    }),
    AdminOrdersModule,
    AttachmentsModule,
    ManagersModule,
    OrdersModule,
    PaymentsModule,
    RefundsModule,
    ReportsModule,
    RequisitesModule,
  ],
  providers: [
    BotLauncher,
    BotUpdate,
    AdminUpdate,
    TelegramSender,
    PaymentNotifier,
    OrderNotifier,
    AccessNotifier,
    PendingFilesStore,
    PartOfferStore,
    RequisitesDraftStore,
    MinusDraftStore,
    KitDraftStore,
    CashDraftStore,
    ForeignDraftStore,
    DraftAttachmentNotifier,
    OrderCreationFlowService,
    RequisitesDraftService,
    MinusClosingDraftService,
    KitDraftService,
    CashDraftService,
    ForeignDraftService,
    OrderDraftService,
    OrderListService,
    OrderDeleteService,
    GuideService,
    AdminFlowService,
    DailyReportJob,
    OrderVerificationService,
    ProblemFixService,
  ],
  exports: [
    TelegramSender,
    DraftAttachmentNotifier,
    OrderVerificationService,
    KitDraftService,
    CashDraftService,
    ForeignDraftService,
    OrderDraftService,
  ],
})
export class TelegramModule {}
