import { Module } from '@nestjs/common'
import { GatewayModule } from '~/processors/gateway/gateway.module'
import { BaseOptionController } from './controllers/base.option.controller'
import { EmailOptionController } from './controllers/email.option.controller'
import { NotebookInternalController } from './controllers/notebook-internal.controller'
import { NotebookOptionController } from './controllers/notebook.option.controller'
import { YuujinchouInternalController } from './controllers/yuujinchou-internal.controller'
import { YuujinchouOptionController } from './controllers/yuujinchou.option.controller'

@Module({
  imports: [GatewayModule],
  controllers: [
    NotebookOptionController,
    NotebookInternalController,
    YuujinchouOptionController,
    YuujinchouInternalController,
    BaseOptionController,
    EmailOptionController,
  ],
})
export class OptionModule {}
