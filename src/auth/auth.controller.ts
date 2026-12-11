import { Body, Controller, Get, HttpCode, Post, Res } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Throttle } from '@nestjs/throttler';
import type { Response } from 'express';
import type { PublicUser } from '../users/user.schema';
import { AUTH_COOKIE, cookieOptions } from './auth.constants';
import { LoginDto, RegisterDto } from './auth.dto';
import { AuthService } from './auth.service';
import { CurrentUser } from './current-user.decorator';
import { Public } from './public.decorator';

@Controller('auth')
export class AuthController {
  constructor(
    private readonly auth: AuthService,
    private readonly config: ConfigService,
  ) {}

  private setSession(res: Response, token: string) {
    res.cookie(AUTH_COOKIE, token, cookieOptions(this.config.get('JWT_EXPIRES_IN', '30d')));
  }

  /** GET /api/auth/options → { registrationOpen } so the UI can hide sign-up */
  @Public()
  @Get('options')
  options() {
    return { registrationOpen: this.auth.registrationOpen };
  }

  /** POST /api/auth/register → { user } and sets the session cookie */
  @Public()
  @Post('register')
  @Throttle({ default: { ttl: 60_000, limit: 10 } })
  async register(@Body() dto: RegisterDto, @Res({ passthrough: true }) res: Response) {
    const { user, token } = await this.auth.register(dto);
    this.setSession(res, token);
    return { user };
  }

  /** POST /api/auth/login → { user } and sets the session cookie */
  @Public()
  @Post('login')
  @HttpCode(200)
  @Throttle({ default: { ttl: 60_000, limit: 10 } })
  async login(@Body() dto: LoginDto, @Res({ passthrough: true }) res: Response) {
    const { user, token } = await this.auth.login(dto);
    this.setSession(res, token);
    return { user };
  }

  /** POST /api/auth/logout → clears the session cookie */
  @Public()
  @Post('logout')
  @HttpCode(204)
  logout(@Res({ passthrough: true }) res: Response) {
    const { maxAge: _ignored, ...opts } = cookieOptions('1m');
    res.clearCookie(AUTH_COOKIE, opts);
  }

  /** GET /api/auth/me → { user } for the current session (401 if signed out) */
  @Get('me')
  me(@CurrentUser() user: PublicUser) {
    return { user };
  }
}
