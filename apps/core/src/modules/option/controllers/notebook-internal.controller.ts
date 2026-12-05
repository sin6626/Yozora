import { Get, Header, UseGuards } from '@nestjs/common'
import { ApiController } from '~/common/decorators/api-controller.decorator'
import { HttpCache } from '~/common/decorators/cache.decorator'
import { HTTPDecorators } from '~/common/decorators/http.decorator'
import { YozoraInternalGuard } from '~/common/guards/yozora-internal.guard'
import { ConfigsService } from '~/modules/configs/configs.service'

export interface NotebookRuntimeConfigResponse {
  repo: string
  ref: string
  token: string
  webhookSecret: string
  updatedAt: string
}

@ApiController('internal')
export class NotebookInternalController {
  constructor(private readonly configsService: ConfigsService) {}

  @Get('/notebook-config')
  @UseGuards(YozoraInternalGuard)
  @HttpCache.disable
  @HTTPDecorators.Bypass
  @Header('Cache-Control', 'private, no-store, no-cache, must-revalidate')
  @Header('CDN-Cache-Control', 'no-store')
  @Header('Vary', 'x-yozora-internal-key')
  async getNotebookRuntimeConfig(): Promise<NotebookRuntimeConfigResponse> {
    const config = await this.configsService.get('notebookOptions')
    return {
      repo: config.repo?.trim() ?? '',
      ref: config.ref?.trim() ?? '',
      token: config.token?.trim() ?? '',
      webhookSecret: config.webhookSecret?.trim() ?? '',
      updatedAt: config.updatedAt?.trim() ?? '',
    }
  }
}
