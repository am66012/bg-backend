import { DeleteObjectCommand, PutObjectCommand, S3Client } from '@aws-sdk/client-s3';
import { Injectable, Logger, ServiceUnavailableException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { randomUUID } from 'node:crypto';

/**
 * Cloudflare R2 (S3-compatible) file storage. Objects are served from the bucket's public URL
 * (an r2.dev URL or a custom domain), so the API only stores the object key.
 */
@Injectable()
export class StorageService {
  private readonly logger = new Logger(StorageService.name);
  private readonly client: S3Client | null;
  private readonly bucket: string;
  private readonly publicUrl: string;

  constructor(config: ConfigService) {
    const accountId = config.get<string>('R2_ACCOUNT_ID');
    const accessKeyId = config.get<string>('R2_ACCESS_KEY_ID');
    const secretAccessKey = config.get<string>('R2_SECRET_ACCESS_KEY');
    this.bucket = config.get<string>('R2_BUCKET', 'bindgram');
    this.publicUrl = (config.get<string>('R2_PUBLIC_URL') ?? '').replace(/\/+$/, '');

    if (accountId && accessKeyId && secretAccessKey && this.publicUrl) {
      this.client = new S3Client({
        region: 'auto',
        endpoint: `https://${accountId}.r2.cloudflarestorage.com`,
        credentials: { accessKeyId, secretAccessKey },
      });
    } else {
      this.client = null;
      this.logger.warn('R2 is not configured — cover uploads are disabled');
    }
  }

  get enabled(): boolean {
    return this.client !== null;
  }

  url(key: string | undefined | null): string | null {
    return key && this.publicUrl ? `${this.publicUrl}/${key}` : null;
  }

  /** Uploads under `${prefix}/<uuid>.<ext>` and returns the key. */
  async upload(prefix: string, body: Buffer, contentType: string, ext: string): Promise<string> {
    if (!this.client) throw new ServiceUnavailableException("File storage isn't configured");
    const key = `${prefix}/${randomUUID()}.${ext}`;
    await this.client.send(
      new PutObjectCommand({
        Bucket: this.bucket,
        Key: key,
        Body: body,
        ContentType: contentType,
        CacheControl: 'public, max-age=31536000, immutable',
      }),
    );
    return key;
  }

  /** Best-effort delete: a leftover object is harmless, a failed request shouldn't be. */
  async remove(key: string | undefined | null): Promise<void> {
    if (!this.client || !key) return;
    try {
      await this.client.send(new DeleteObjectCommand({ Bucket: this.bucket, Key: key }));
    } catch (err) {
      this.logger.warn(`Couldn't delete ${key}: ${(err as Error).message}`);
    }
  }
}
