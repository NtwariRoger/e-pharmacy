import { HydratedDocument, InferSchemaType, Schema } from 'mongoose';
import { CMS_PAGE_TYPES } from '@ropharma/shared';
import { ModelName } from '../model-names';

/** { en, rw?, fr? } — English is mandatory, the web app falls back to it. */
const Localized = (max: number, required = true) =>
  new Schema(
    {
      en: { type: String, required, maxlength: max },
      rw: { type: String, maxlength: max },
      fr: { type: String, maxlength: max },
    },
    { _id: false },
  );

/** Static pages, blog posts, health tips, FAQs and legal texts. Body is Markdown (rendered without raw HTML). */
export const CmsPageSchema = new Schema(
  {
    type: { type: String, enum: CMS_PAGE_TYPES, required: true },
    slug: { type: String, required: true, lowercase: true, trim: true, match: /^[a-z0-9-]{2,120}$/ },
    title: { type: Localized(300), required: true },
    excerpt: { type: Localized(300, false) },
    body: { type: Localized(100_000), required: true },
    coverImageUrl: { type: String, maxlength: 500 },
    tags: { type: [String], default: [] },
    status: { type: String, enum: ['draft', 'published', 'archived'], default: 'draft' },
    publishedAt: { type: Date },
    seo: { title: { type: String, maxlength: 70 }, description: { type: String, maxlength: 160 } },
    position: { type: Number, default: 0 },
    authorId: { type: Schema.Types.ObjectId, ref: ModelName.User },
    updatedBy: { type: Schema.Types.ObjectId, ref: ModelName.User },
  },
  { collection: 'cmsPages', timestamps: true },
);

CmsPageSchema.index({ type: 1, slug: 1 }, { unique: true });
CmsPageSchema.index({ type: 1, status: 1, publishedAt: -1 });
CmsPageSchema.index({ tags: 1, status: 1 });

export const BannerSchema = new Schema(
  {
    placement: { type: String, enum: ['home_hero', 'home_strip', 'category_top', 'checkout'], required: true },
    title: { type: Localized(300), required: true },
    subtitle: { type: Localized(300, false) },
    imageUrl: { type: String, required: true, maxlength: 500 },
    linkUrl: { type: String, maxlength: 500 },
    startsAt: { type: Date },
    endsAt: { type: Date },
    position: { type: Number, default: 0 },
    isActive: { type: Boolean, default: true },
    createdBy: { type: Schema.Types.ObjectId, ref: ModelName.User },
  },
  { collection: 'banners', timestamps: true },
);

BannerSchema.index({ placement: 1, isActive: 1, position: 1 });

export type CmsPage = InferSchemaType<typeof CmsPageSchema>;
export type CmsPageDocument = HydratedDocument<CmsPage>;
export type Banner = InferSchemaType<typeof BannerSchema>;
export type BannerDocument = HydratedDocument<Banner>;
