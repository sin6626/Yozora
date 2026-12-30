export const ArticleType = Object.freeze({
  Post: 'post',
  Note: 'note',
  Page: 'page',
  Category: 'category',
  Topic: 'topic',
} as const)

export enum ArticleTypeEnum {
  Post = 'post',
  Note = 'note',
  Page = 'page',
  Category = 'category',
  Topic = 'topic',
}
