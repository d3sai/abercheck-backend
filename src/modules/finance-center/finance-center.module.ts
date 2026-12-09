import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module';
import { PaymentsModule } from '../payments/payments.module';
import { TelegramModule } from '../telegram/telegram.module';
import { FinanceCenterController } from './finance-center.controller';
import { FinanceCenterService } from './finance-center.service';

@Module({
  imports: [AuthModule, PaymentsModule, TelegramModule],
  controllers: [FinanceCenterController],
  providers: [FinanceCenterService],
})
export class FinanceCenterModule {}
