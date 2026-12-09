import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { EventEmitterModule } from '@nestjs/event-emitter';
import { ScheduleModule } from '@nestjs/schedule';
import { AdminOrdersModule } from './modules/admin-orders/admin-orders.module';
import { AuthModule } from './modules/auth/auth.module';
import { CabinetModule } from './modules/cabinet/cabinet.module';
import { FinanceCenterModule } from './modules/finance-center/finance-center.module';
import { validateEnv } from './common/config/env.validation';
import { FinanceSyncModule } from './modules/finance-sync/finance-sync.module';
import { HealthModule } from './modules/health/health.module';
import { ManagersModule } from './modules/managers/managers.module';
import { MiniappModule } from './modules/miniapp/miniapp.module';
import { OrdersModule } from './modules/orders/orders.module';
import { PaymentsModule } from './modules/payments/payments.module';
import { PrismaModule } from './common/prisma/prisma.module';
import { TelegramModule } from './modules/telegram/telegram.module';

@Module({
  imports: [
    ConfigModule.forRoot({ isGlobal: true, validate: validateEnv }),
    EventEmitterModule.forRoot(),
    ScheduleModule.forRoot(),
    PrismaModule,
    AdminOrdersModule,
    AuthModule,
    CabinetModule,
    FinanceSyncModule, // before TelegramModule: its text handler must run ahead of BotUpdate.text (test/app)
    HealthModule,
    ManagersModule,
    MiniappModule,
    OrdersModule,
    PaymentsModule,
    TelegramModule,
    FinanceCenterModule, // after FinanceSyncModule: it imports TelegramModule (test/app)
  ],
})
export class AppModule {}
