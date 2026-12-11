import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import { isValidTimeZone } from '../common/dates';
import { User, UserDocument } from './user.schema';
import { UpdateMeDto } from './users.dto';

@Injectable()
export class UsersService {
  constructor(@InjectModel(User.name) private readonly users: Model<User>) {}

  findById(id: string): Promise<UserDocument | null> {
    return this.users.findById(id).exec();
  }

  /** Includes the password hash — only for credential checks. */
  findByEmailWithPassword(email: string): Promise<UserDocument | null> {
    return this.users.findOne({ email: email.toLowerCase().trim() }).select('+passwordHash').exec();
  }

  async create(name: string, email: string, passwordHash: string, timezone?: string): Promise<UserDocument> {
    const settings = timezone && isValidTimeZone(timezone) ? { timezone } : {};
    try {
      return await this.users.create({ name, email, passwordHash, settings });
    } catch (err: unknown) {
      if ((err as { code?: number }).code === 11000) throw new ConflictException('An account with this email already exists');
      throw err;
    }
  }

  async update(id: string, dto: UpdateMeDto): Promise<UserDocument> {
    const user = await this.users.findById(id).exec();
    if (!user) throw new NotFoundException('Account not found');
    if (dto.name !== undefined) user.name = dto.name;
    const s = dto.settings;
    if (s) {
      if (s.timezone !== undefined) {
        if (!isValidTimeZone(s.timezone)) throw new BadRequestException('Unknown time zone');
        user.settings.timezone = s.timezone;
      }
      if (s.readingDays !== undefined) {
        if (!s.readingDays.length) throw new BadRequestException('Pick at least one reading day');
        user.settings.readingDays = [...new Set(s.readingDays)].sort();
      }
      if (s.defaultSessionMinutes !== undefined) user.settings.defaultSessionMinutes = s.defaultSessionMinutes;
      if (s.reminderTime !== undefined) user.settings.reminderTime = s.reminderTime;
      user.markModified('settings');
    }
    return user.save();
  }
}
