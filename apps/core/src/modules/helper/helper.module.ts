import { Module } from '@nestjs/common'
import { HelperController } from './helper.controller'
import { HelperService } from './helper.service'
import { LinkMetaService } from './link-meta.service'

@Module({
  controllers: [HelperController],
  providers: [HelperService, LinkMetaService],
})
export class HelperModule {}
