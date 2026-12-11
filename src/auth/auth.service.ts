import { ForbiddenException, Injectable, UnauthorizedException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import * as bcrypt from 'bcryptjs';
import { PublicUser, toPublicUser } from '../users/user.schema';
import { UsersService } from '../users/users.service';
import { LoginDto, RegisterDto } from './auth.dto';

export interface JwtPayload {
  sub: string;
}

// Used to keep login timing similar whether or not the email exists.
const DUMMY_HASH = bcrypt.hashSync('not-a-real-password', 12);

@Injectable()
export class AuthService {
  constructor(
    private readonly users: UsersService,
    private readonly jwt: JwtService,
    private readonly config: ConfigService,
  ) {}

  /** Bindgram is personal: set REGISTRATION_OPEN=false once your account exists. */
  get registrationOpen(): boolean {
    return this.config.get<string>('REGISTRATION_OPEN', 'true') !== 'false';
  }

  async register(dto: RegisterDto): Promise<{ user: PublicUser; token: string }> {
    if (!this.registrationOpen) throw new ForbiddenException('Sign-ups are closed');
    const hash = await bcrypt.hash(dto.password, 12);
    const user = await this.users.create(dto.name, dto.email, hash, dto.timezone);
    return { user: toPublicUser(user), token: this.sign(user.id) };
  }

  async login(dto: LoginDto): Promise<{ user: PublicUser; token: string }> {
    const user = await this.users.findByEmailWithPassword(dto.email);
    const ok = await bcrypt.compare(dto.password, user?.passwordHash ?? DUMMY_HASH);
    if (!user || !ok) throw new UnauthorizedException('Incorrect email or password');
    return { user: toPublicUser(user), token: this.sign(user.id) };
  }

  private sign(userId: string): string {
    return this.jwt.sign({ sub: userId } satisfies JwtPayload);
  }
}
