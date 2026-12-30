import { Module } from '@nestjs/common'
import { SlugTrackerModule } from '../slug-tracker/slug-tracker.module'
import { TopicBaseController } from './topic.controller'
import { TopicService } from './topic.service'

@Module({
  imports: [SlugTrackerModule],
  controllers: [TopicBaseController],
  exports: [TopicService],
  providers: [TopicService],
})
export class TopicModule {}
