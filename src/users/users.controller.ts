import { Body, Controller, Get, Patch } from '@nestjs/common';
import { CurrentUser } from '../auth/current-user.decorator';
import { PublicUser, toPublicUser } from './user.schema';
import { UpdateMeDto } from './users.dto';
import { UsersService } from './users.service';

@Controller('users')
export class UsersController {
  constructor(private readonly users: UsersService) {}

  /** GET /api/users/me → { user } */
  @Get('me')
  me(@CurrentUser() user: PublicUser) {
    return { user };
  }

  /** PATCH /api/users/me → { user } (name and settings) */
  @Patch('me')
  async update(@CurrentUser() user: PublicUser, @Body() dto: UpdateMeDto) {
    return { user: toPublicUser(await this.users.update(user.id, dto)) };
  }
}
