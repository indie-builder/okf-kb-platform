import { z } from "zod";

export const DocreaderPageSchema = z.object({
  page_number: z.number().int().positive(),
  text: z.string(),
});
export type DocreaderPage = z.infer<typeof DocreaderPageSchema>;

export const DocreaderMetadataSchema = z.looseObject({
  page_count: z.number().int().nonnegative(),
  char_count: z.number().int().nonnegative(),
  parser: z.string().min(1),
});
export type DocreaderMetadata = z.infer<typeof DocreaderMetadataSchema>;

export const DocreaderParseResponseSchema = z.object({
  filename: z.string().min(1),
  mime_type: z.string().min(1),
  markdown: z.string(),
  pages: z.array(DocreaderPageSchema),
  metadata: DocreaderMetadataSchema,
});
export type DocreaderParseResponse = z.infer<
  typeof DocreaderParseResponseSchema
>;

export const DocreaderParseJsonRequestSchema = z.object({
  filename: z.string().min(1),
  content_base64: z.string().min(1),
  mime_type: z.string().min(1).optional(),
});
export type DocreaderParseJsonRequest = z.infer<
  typeof DocreaderParseJsonRequestSchema
>;

export const DocreaderHealthResponseSchema = z.object({
  status: z.string().min(1),
  service: z.string().min(1),
  supported_formats: z.array(z.string().min(1)),
});
export type DocreaderHealthResponse = z.infer<
  typeof DocreaderHealthResponseSchema
>;
