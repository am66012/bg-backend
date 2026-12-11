import { SetMetadata } from '@nestjs/common';

export const IS_PUBLIC = 'isPublic';

/** Opts a route out of the global session requirement (JwtAuthGuard). */
export const Public = () => SetMetadata(IS_PUBLIC, true);
