import { Module } from '@nestjs/common'
import { GatewayModule } from '~/processors/gateway/gateway.module'
import { BaseOptionController } from './controllers/base.option.controller'
import { EmailOptionController } from './controllers/email.option.controller'
import { NotebookInternalController } from './controllers/notebook-internal.controller'
import { NotebookOptionController } from './controllers/notebook.option.controller'

@Module({
  imports: [GatewayModule],
  controllers: [
    NotebookOptionController,
    NotebookInternalController,
    BaseOptionController,
    EmailOptionController,
  ],
})
export class OptionModule {}
