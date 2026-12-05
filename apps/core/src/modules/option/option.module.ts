import { Module } from '@nestjs/common'
import { GatewayModule } from '~/processors/gateway/gateway.module'
import { BaseOptionController } from './controllers/base.option.controller'
import { EmailOptionController } from './controllers/email.option.controller'
import { NotebookOptionController } from './controllers/notebook.option.controller'

@Module({
  imports: [GatewayModule],
  controllers: [
    NotebookOptionController,
    BaseOptionController,
    EmailOptionController,
  ],
})
export class OptionModule {}
