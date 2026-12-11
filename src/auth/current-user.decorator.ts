import { createParamDecorator, ExecutionContext } from '@nestjs/common';
import type { PublicUser } from '../users/user.schema';

/** Injects the authenticated user set by JwtStrategy.validate(). */
export const CurrentUser = createParamDecorator((_: unknown, ctx: ExecutionContext): PublicUser => {
  return ctx.switchToHttp().getRequest().user as PublicUser;
});
